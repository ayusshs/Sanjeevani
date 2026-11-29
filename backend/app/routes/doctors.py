"""Doctor status, consultation start/complete, pause/resume, and emergency endpoints."""

from __future__ import annotations

from datetime import timedelta

from bson import ObjectId
from flask import Blueprint, jsonify, request
from flask_jwt_extended import jwt_required

from app.auth.decorators import role_required
from app.db import get_db
from app.notifications.service import create_notification
from app.queue_engine.engine import ACTIVE_WAITING_STATUSES, get_doctor_queue, recalculate_doctor_queue
from app.services.training_scheduler import trigger_retrain_if_needed
from app.socket_events.events import emit_event
from app.utils.time_utils import effective_opd_now, ensure_utc, ist_today_str, serialize_doc

doctors_bp = Blueprint("doctors", __name__, url_prefix="/api/doctors")


@doctors_bp.get("")
@jwt_required(optional=True)
def list_doctors():
    db = get_db()
    query: dict = {}
    if request.args.get("department_id"):
        query["department_id"] = request.args["department_id"]
    if request.args.get("hospital_id"):
        query["hospital_id"] = request.args["hospital_id"]

    doctors = list(db.doctors.find(query))
    today = ist_today_str()
    enriched = []
    for d in doctors:
        item = serialize_doc(d)
        waiting_count = db.queue_entries.count_documents(
            {
                "doctor_id": item["id"],
                "appointment_date": today,
                "status": {"$in": list(ACTIVE_WAITING_STATUSES)},
            }
        )
        active_consult = db.queue_entries.find_one(
            {"doctor_id": item["id"], "appointment_date": today, "status": "IN_CONSULTATION"}
        )
        item["waiting_count"] = waiting_count
        item["current_patient"] = serialize_doc(active_consult) if active_consult else None
        enriched.append(item)
    return jsonify({"doctors": enriched}), 200


@doctors_bp.get("/<doctor_id>/status")
@jwt_required(optional=True)
def doctor_status(doctor_id: str):
    if not ObjectId.is_valid(doctor_id):
        return jsonify({"error": "Invalid doctor ID"}), 400
    db = get_db()
    doctor = db.doctors.find_one({"_id": ObjectId(doctor_id)})
    if not doctor:
        return jsonify({"error": "Doctor not found"}), 404

    recent_events = list(
        db.doctor_status_events.find({"doctor_id": doctor_id}).sort("created_at", -1).limit(10)
    )
    return jsonify({"doctor": serialize_doc(doctor), "recent_events": serialize_doc(recent_events)}), 200


@doctors_bp.post("/<doctor_id>/start-consultation")
@role_required("doctor", "admin")
def start_consultation(doctor_id: str):
    if not ObjectId.is_valid(doctor_id):
        return jsonify({"error": "Invalid doctor ID"}), 400

    db = get_db()
    doctor = db.doctors.find_one({"_id": ObjectId(doctor_id)})
    if not doctor:
        return jsonify({"error": "Doctor not found"}), 404

    today = ist_today_str()
    existing_active = db.queue_entries.find_one(
        {"doctor_id": doctor_id, "appointment_date": today, "status": "IN_CONSULTATION"}
    )
    if existing_active:
        return jsonify({"error": "Complete the active consultation before starting the next"}), 409

    data = request.get_json(silent=True) or {}
    entry_id = data.get("queue_entry_id")
    if entry_id and ObjectId.is_valid(str(entry_id)):
        target = db.queue_entries.find_one({"_id": ObjectId(entry_id), "doctor_id": doctor_id})
    else:
        ordered = get_doctor_queue(doctor_id, today)
        next_item = next((q for q in ordered if q["status"] in ACTIVE_WAITING_STATUSES), None)
        target = db.queue_entries.find_one({"_id": ObjectId(next_item["id"])}) if next_item else None

    if not target:
        return jsonify({"error": "No waiting patient in queue"}), 404

    now = effective_opd_now(doctor)
    db.queue_entries.update_one(
        {"_id": target["_id"]},
        {
            "$set": {
                "status": "IN_CONSULTATION",
                "consultation_started_at": now,
                "queue_position": 0,
                "estimated_wait_minutes": 0.0,
                "updated_at": now,
            }
        },
    )
    db.appointments.update_one(
        {"_id": ObjectId(target["appointment_id"])},
        {
            "$set": {
                "status": "IN_CONSULTATION",
                "actual_consultation_start_time": now,
                "updated_at": now,
            }
        },
    )
    db.doctors.update_one(
        {"_id": ObjectId(doctor_id)},
        {
            "$set": {
                "status": "BUSY",
                "pause_reason": None,
                "pause_started_at": None,
                "expected_pause_duration_min": 0,
                "updated_at": now,
            }
        },
    )
    db.consultation_events.insert_one(
        {
            "doctor_id": doctor_id,
            "department_id": str(doctor["department_id"]),
            "patient_id": target["patient_id"],
            "appointment_id": target["appointment_id"],
            "event_type": "started",
            "predicted_duration_min": target["predicted_duration_min"],
            "timestamp": now,
        }
    )

    create_notification(
        user_id=target["patient_id"],
        notif_type="consultation_started",
        title="Consultation Started",
        message=f"Token #{target['token_number']}: {doctor['name']} is ready for you now.",
        metadata={"doctor_id": doctor_id, "token_number": target["token_number"]},
        dedup_key=f"start:{target['_id']}",
    )

    queue = recalculate_doctor_queue(doctor_id, today, notify_eta_changes=False, reason="consultation_started")
    emit_event("consultation_started", {"doctor_id": doctor_id, "token_number": target["token_number"]})
    emit_event("doctor_status_changed", {"doctor_id": doctor_id, "status": "BUSY"})
    return jsonify({"doctor": serialize_doc(db.doctors.find_one({"_id": ObjectId(doctor_id)})), "queue": queue}), 200


@doctors_bp.post("/<doctor_id>/complete-consultation")
@role_required("doctor", "admin")
def complete_consultation(doctor_id: str):
    if not ObjectId.is_valid(doctor_id):
        return jsonify({"error": "Invalid doctor ID"}), 400

    db = get_db()
    doctor = db.doctors.find_one({"_id": ObjectId(doctor_id)})
    if not doctor:
        return jsonify({"error": "Doctor not found"}), 404

    today = ist_today_str()
    data = request.get_json(silent=True) or {}
    entry_id = data.get("queue_entry_id")

    if entry_id and ObjectId.is_valid(str(entry_id)):
        active = db.queue_entries.find_one({"_id": ObjectId(entry_id), "doctor_id": doctor_id})
    else:
        active = db.queue_entries.find_one(
            {"doctor_id": doctor_id, "appointment_date": today, "status": "IN_CONSULTATION"}
        )

    if not active:
        return jsonify({"error": "No active consultation found to complete"}), 404

    now = effective_opd_now(doctor)
    started = ensure_utc(active.get("consultation_started_at")) or now
    actual_min = round(max(1.0, (now - started).total_seconds() / 60.0), 2)
    if data.get("actual_duration_min") is not None:
        actual_min = round(max(1.0, float(data["actual_duration_min"])), 2)
        end_time = started + timedelta(minutes=actual_min)
    else:
        end_time = now

    db.queue_entries.update_one(
        {"_id": active["_id"]},
        {
            "$set": {
                "status": "COMPLETED",
                "consultation_started_at": started,
                "consultation_completed_at": end_time,
                "actual_duration_min": actual_min,
                "queue_position": None,
                "updated_at": now,
            }
        },
    )
    db.appointments.update_one(
        {"_id": ObjectId(active["appointment_id"])},
        {
            "$set": {
                "status": "COMPLETED",
                "actual_consultation_start_time": started,
                "actual_consultation_end_time": end_time,
                "actual_duration_min": actual_min,
                "updated_at": now,
            }
        },
    )
    db.consultation_events.insert_one(
        {
            "doctor_id": doctor_id,
            "department_id": str(doctor["department_id"]),
            "patient_id": active["patient_id"],
            "appointment_id": active["appointment_id"],
            "event_type": "completed",
            "actual_consultation_start_time": started,
            "actual_consultation_end_time": end_time,
            "predicted_duration_min": active["predicted_duration_min"],
            "actual_duration_min": actual_min,
            "timestamp": now,
        }
    )

    # Trigger background adaptive retraining safely if enough new valid completed consultations exist
    trigger_retrain_if_needed(force=False, sync=False)

    remaining_waiting = db.queue_entries.count_documents(
        {
            "doctor_id": doctor_id,
            "appointment_date": today,
            "status": {"$in": list(ACTIVE_WAITING_STATUSES)},
        }
    )
    next_doc_status = "AVAILABLE" if remaining_waiting > 0 else "COMPLETED"
    db.doctors.update_one(
        {"_id": ObjectId(doctor_id)},
        {"$set": {"status": next_doc_status, "updated_at": now}},
    )

    create_notification(
        user_id=active["patient_id"],
        notif_type="consultation_completed",
        title="Consultation Completed",
        message=f"Your consultation with {doctor['name']} is complete ({actual_min} min).",
        metadata={"doctor_id": doctor_id, "actual_duration_min": actual_min},
        dedup_key=f"complete:{active['_id']}",
    )

    queue = recalculate_doctor_queue(
        doctor_id,
        today,
        notify_eta_changes=True,
        reason="consultation_completed",
    )
    emit_event("consultation_completed", {"doctor_id": doctor_id, "token_number": active["token_number"], "actual_duration_min": actual_min})
    emit_event("doctor_status_changed", {"doctor_id": doctor_id, "status": next_doc_status})
    return jsonify({"doctor": serialize_doc(db.doctors.find_one({"_id": ObjectId(doctor_id)})), "queue": queue}), 200


@doctors_bp.post("/<doctor_id>/pause")
@role_required("doctor", "admin")
def pause_doctor(doctor_id: str):
    if not ObjectId.is_valid(doctor_id):
        return jsonify({"error": "Invalid doctor ID"}), 400

    db = get_db()
    doctor = db.doctors.find_one({"_id": ObjectId(doctor_id)})
    if not doctor:
        return jsonify({"error": "Doctor not found"}), 404

    data = request.get_json(silent=True) or {}
    reason_category = str(data.get("reason") or "Meeting").strip()
    try:
        raw_duration = data.get("expected_duration_min")
        expected_duration_min = max(5.0, float(20.0 if raw_duration is None else raw_duration))
    except (TypeError, ValueError):
        return jsonify({"error": "expected_duration_min must be a valid number"}), 400
    status_code = "EMERGENCY" if reason_category.lower() == "emergency" else "PAUSED"
    notes = str(data.get("notes") or "").strip()

    now = effective_opd_now(doctor)
    today = ist_today_str(now)
    db.doctors.update_one(
        {"_id": ObjectId(doctor_id)},
        {
            "$set": {
                "status": status_code,
                "pause_reason": reason_category,
                "pause_started_at": now,
                "expected_pause_duration_min": expected_duration_min,
                "updated_at": now,
            }
        },
    )
    db.doctor_status_events.insert_one(
        {
            "doctor_id": doctor_id,
            "status": status_code,
            "reason": reason_category,
            "expected_duration_min": expected_duration_min,
            "notes": notes,
            "created_at": now,
        }
    )

    queue = recalculate_doctor_queue(
        doctor_id,
        today,
        notify_eta_changes=False,
        reason=f"doctor_paused_{reason_category.lower()}",
    )

    for entry in queue:
        if entry["status"] in ACTIVE_WAITING_STATUSES:
            est_ist = entry.get("estimated_consultation_start_ist", "Pending")
            dep_ist = entry.get("recommended_departure_ist")
            leave_part = f" Recommended time to leave: {dep_ist}." if dep_ist else ""
            create_notification(
                user_id=entry["patient_id"],
                notif_type="doctor_paused",
                title="Doctor Temporarily Unavailable",
                message=(
                    f"{doctor['name']} is temporarily paused ({reason_category}). "
                    f"Token #{entry['token_number']} estimated consultation: {est_ist}.{leave_part}"
                ),
                metadata={
                    "doctor_id": doctor_id,
                    "reason": reason_category,
                    "estimated_consultation_start_ist": est_ist,
                    "recommended_departure_ist": dep_ist,
                },
                dedup_key=f"pause:{doctor_id}:{entry['id']}:{est_ist}",
                dedup_window_minutes=5,
            )

    payload = {
        "doctor_id": doctor_id,
        "status": status_code,
        "reason": reason_category,
        "expected_duration_min": expected_duration_min,
    }
    emit_event("doctor_paused", payload)
    emit_event("doctor_status_changed", payload)
    return jsonify({"doctor": serialize_doc(db.doctors.find_one({"_id": ObjectId(doctor_id)})), "queue": queue}), 200


@doctors_bp.post("/<doctor_id>/resume")
@role_required("doctor", "admin")
def resume_doctor(doctor_id: str):
    if not ObjectId.is_valid(doctor_id):
        return jsonify({"error": "Invalid doctor ID"}), 400

    db = get_db()
    doctor = db.doctors.find_one({"_id": ObjectId(doctor_id)})
    if not doctor:
        return jsonify({"error": "Doctor not found"}), 404

    now = effective_opd_now(doctor)
    today = ist_today_str(now)
    pause_started = ensure_utc(doctor.get("pause_started_at"))
    actual_pause_min = round(max(0.0, (now - pause_started).total_seconds() / 60.0), 1) if pause_started else 0.0

    has_in_consult = db.queue_entries.count_documents(
        {"doctor_id": doctor_id, "appointment_date": today, "status": "IN_CONSULTATION"}
    ) > 0
    resumed_status = "BUSY" if has_in_consult else "AVAILABLE"

    db.doctors.update_one(
        {"_id": ObjectId(doctor_id)},
        {
            "$set": {
                "status": resumed_status,
                "pause_reason": None,
                "pause_started_at": None,
                "expected_pause_duration_min": 0,
                "updated_at": now,
            }
        },
    )
    db.doctor_status_events.insert_one(
        {
            "doctor_id": doctor_id,
            "status": resumed_status,
            "reason": "OPD resumed",
            "actual_pause_duration_min": actual_pause_min,
            "created_at": now,
        }
    )

    queue = recalculate_doctor_queue(
        doctor_id,
        today,
        notify_eta_changes=False,
        reason="doctor_resumed",
    )

    for entry in queue:
        if entry["status"] in ACTIVE_WAITING_STATUSES:
            est_ist = entry.get("estimated_consultation_start_ist", "")
            dep_ist = entry.get("recommended_departure_ist")
            leave_part = f" Recommended time to leave: {dep_ist}." if dep_ist else ""
            create_notification(
                user_id=entry["patient_id"],
                notif_type="doctor_resumed",
                title="Doctor Resumed OPD",
                message=(
                    f"{doctor['name']} has resumed consultations. "
                    f"Token #{entry['token_number']} estimated consultation: {est_ist}.{leave_part}"
                ),
                metadata={
                    "doctor_id": doctor_id,
                    "estimated_consultation_start_ist": est_ist,
                    "recommended_departure_ist": dep_ist,
                },
                dedup_key=f"resume:{doctor_id}:{entry['id']}:{est_ist}",
                dedup_window_minutes=5,
            )

    payload = {"doctor_id": doctor_id, "status": resumed_status, "actual_pause_duration_min": actual_pause_min}
    emit_event("doctor_resumed", payload)
    emit_event("doctor_status_changed", payload)
    return jsonify({"doctor": serialize_doc(db.doctors.find_one({"_id": ObjectId(doctor_id)})), "queue": queue}), 200
