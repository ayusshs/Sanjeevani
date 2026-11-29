"""Appointment booking, symptom description, audio transcription, travel update, and cancellation."""

from __future__ import annotations

import requests
from bson import ObjectId
from flask import Blueprint, current_app, jsonify, request
from flask_jwt_extended import get_jwt, get_jwt_identity, jwt_required

from app.auth.decorators import get_current_user_doc
from app.config import Config
from app.db import get_db
from app.notifications.service import create_notification
from app.queue_engine.engine import recalculate_doctor_queue
from app.services.appointment_service import (
    DuplicateAppointmentError,
    create_appointment_and_enqueue,
)
from app.utils.time_utils import serialize_doc, utc_now
from ml.predict import ModelUnavailableError

appointments_bp = Blueprint("appointments", __name__, url_prefix="/api/appointments")


@appointments_bp.get("/slots")
def list_available_slots():
    return jsonify(
        {
            "slots": [
                "09:30 AM",
                "10:30 AM",
                "11:30 AM",
                "12:15 PM",
                "02:30 PM",
                "04:00 PM",
            ]
        }
    ), 200


@appointments_bp.post("/transcribe-audio")
@jwt_required()
def transcribe_audio():
    """Transcribe temporary patient audio in-memory without storing raw audio or logging text."""
    audio_file = request.files.get("audio") or request.files.get("file")
    if not audio_file:
        return jsonify({"error": "Audio file is required"}), 400

    audio_bytes = audio_file.read(10 * 1024 * 1024 + 1)
    if len(audio_bytes) > 10 * 1024 * 1024:
        return jsonify({"error": "Audio recording exceeds 10 MB limit"}), 400
    if not audio_bytes:
        return jsonify({"error": "Empty audio recording"}), 400

    api_key = current_app.config.get("OPENAI_API_KEY") or Config.OPENAI_API_KEY
    if not api_key:
        return jsonify(
            {
                "transcription_available": False,
                "transcript": "",
                "text": "",
                "message": (
                    "Server speech-to-text is not configured (OPENAI_API_KEY missing). "
                    "You can play back your recording and type or edit your symptoms below."
                ),
            }
        ), 200

    try:
        resp = requests.post(
            "https://api.openai.com/v1/audio/transcriptions",
            headers={"Authorization": f"Bearer {api_key}"},
            files={
                "file": (
                    audio_file.filename or "symptom-note.webm",
                    audio_bytes,
                    audio_file.mimetype or "audio/webm",
                )
            },
            data={"model": "whisper-1"},
            timeout=20,
        )
        if resp.ok:
            transcript = str(resp.json().get("text") or "").strip()
            return jsonify({"transcription_available": True, "transcript": transcript, "text": transcript}), 200
        return jsonify(
            {
                "transcription_available": False,
                "transcript": "",
                "text": "",
                "message": "Audio transcription service returned an error. Please type your description below.",
            }
        ), 502
    except Exception:
        return jsonify(
            {
                "transcription_available": False,
                "transcript": "",
                "text": "",
                "message": "Audio transcription service unavailable. Please type your description below.",
            }
        ), 503


@appointments_bp.post("")
@jwt_required()
def create_appointment():
    user = get_current_user_doc()
    if not user:
        return jsonify({"error": "Authenticated user not found"}), 404

    data = request.get_json(silent=True) or {}
    doctor_id = str(data.get("doctor_id") or "").strip()
    if not doctor_id:
        return jsonify({"error": "doctor_id is required"}), 400

    try:
        travel_val = (
            float(data["travel_duration_min"])
            if data.get("travel_duration_min") not in (None, "")
            else None
        )
        buffer_val = (
            int(data["arrival_buffer_min"])
            if data.get("arrival_buffer_min") not in (None, "")
            else None
        )
        visit_no_val = (
            max(1, int(data["visit_no"]))
            if data.get("visit_no") not in (None, "")
            else None
        )
    except (TypeError, ValueError):
        return jsonify({"error": "Invalid numeric booking field"}), 400

    try:
        result = create_appointment_and_enqueue(
            patient_user=user,
            doctor_id=doctor_id,
            visit_type=str(data.get("visit_type") or "appointment"),
            slot_label=str(data.get("slot_label") or "11:30 AM"),
            appointment_date=data.get("appointment_date"),
            travel_duration_min=travel_val,
            arrival_buffer_min=buffer_val,
            visit_no=visit_no_val,
            is_primary_cancer=data.get("is_primary_cancer"),
            is_secondary_cancer=data.get("is_secondary_cancer"),
            problem_description=data.get("problem_description"),
            confirmed_symptom_text=data.get("confirmed_symptom_text"),
        )
        return jsonify(result), 201
    except DuplicateAppointmentError as exc:
        return jsonify({"error": str(exc)}), 409
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 404
    except ModelUnavailableError as exc:
        return jsonify({"error": "ML model unavailable", "details": str(exc)}), 503


@appointments_bp.get("")
@jwt_required()
def list_appointments():
    claims = get_jwt()
    role = claims.get("role")
    user_id = get_jwt_identity()
    db = get_db()

    query: dict = {}
    mine_only = str(request.args.get("mine") or "").strip().lower() in {"1", "true", "yes"}
    if mine_only or role == "patient":
        query["patient_id"] = str(user_id)
    elif role == "doctor" and claims.get("doctor_id"):
        query["doctor_id"] = claims["doctor_id"]
    elif request.args.get("doctor_id"):
        query["doctor_id"] = request.args["doctor_id"]

    if request.args.get("date"):
        query["appointment_date"] = request.args["date"]

    appts = list(db.appointments.find(query).sort("created_at", -1))
    appt_ids = [str(a["_id"]) for a in appts]
    doctors_by_id = {str(d["_id"]): d for d in db.doctors.find({})}
    from app.queue_engine.engine import apply_live_timing_projection

    projected_entries = apply_live_timing_projection(
        [serialize_doc(q) for q in db.queue_entries.find({"appointment_id": {"$in": appt_ids}})],
        doctors_by_id,
    )
    queue_map = {q["appointment_id"]: q for q in projected_entries}

    enriched = []
    for a in appts:
        item = serialize_doc(a)
        item["queue_entry"] = queue_map.get(item["id"])
        enriched.append(item)

    return jsonify({"appointments": enriched}), 200


@appointments_bp.get("/<appointment_id>")
@jwt_required()
def get_appointment(appointment_id: str):
    if not ObjectId.is_valid(appointment_id):
        return jsonify({"error": "Invalid appointment ID"}), 400

    db = get_db()
    appt = db.appointments.find_one({"_id": ObjectId(appointment_id)})
    if not appt:
        return jsonify({"error": "Appointment not found"}), 404

    claims = get_jwt()
    if claims.get("role") == "patient" and appt["patient_id"] != get_jwt_identity():
        return jsonify({"error": "Access denied"}), 403

    q_entry = db.queue_entries.find_one({"appointment_id": appointment_id})
    out = serialize_doc(appt)
    if q_entry:
        from app.queue_engine.engine import apply_live_timing_projection

        doctors_by_id = {str(d["_id"]): d for d in db.doctors.find({})}
        out["queue_entry"] = apply_live_timing_projection([serialize_doc(q_entry)], doctors_by_id)[0]
    else:
        out["queue_entry"] = None
    return jsonify({"appointment": out}), 200


@appointments_bp.patch("/<appointment_id>")
@jwt_required()
def update_appointment(appointment_id: str):
    if not ObjectId.is_valid(appointment_id):
        return jsonify({"error": "Invalid appointment ID"}), 400

    db = get_db()
    appt = db.appointments.find_one({"_id": ObjectId(appointment_id)})
    if not appt:
        return jsonify({"error": "Appointment not found"}), 404

    claims = get_jwt()
    if claims.get("role") == "patient" and appt["patient_id"] != get_jwt_identity():
        return jsonify({"error": "Access denied"}), 403

    if appt.get("status") in {"CANCELLED", "COMPLETED"}:
        return jsonify({"error": f"Cannot update {appt['status']} appointment"}), 400

    data = request.get_json(silent=True) or {}
    updates: dict = {"updated_at": utc_now()}
    if data.get("travel_duration_min") is not None:
        try:
            travel = max(1.0, float(data["travel_duration_min"]))
        except (TypeError, ValueError):
            return jsonify({"error": "travel_duration_min must be a valid number"}), 400
        updates["travel_duration_min"] = travel
        updates["travel_source"] = str(data.get("travel_source") or "patient_provided")
    if data.get("arrival_buffer_min") is not None:
        try:
            updates["arrival_buffer_min"] = max(0, int(data["arrival_buffer_min"]))
        except (TypeError, ValueError):
            return jsonify({"error": "arrival_buffer_min must be a valid integer"}), 400
    if data.get("confirmed_symptom_text") is not None or data.get("problem_description") is not None:
        from app.services.ml_service import predict_appointment_duration_smart

        symptom = " ".join(
            str(data.get("confirmed_symptom_text") or data.get("problem_description") or "").split()
        )[:1000]
        updates["confirmed_symptom_text"] = symptom
        updates["problem_description"] = symptom
        pred = predict_appointment_duration_smart(
            features={
                "doctor_id": appt["doctor_id"],
                "department_id": appt.get("department_id", ""),
                "visit_type": appt.get("visit_type", "appointment"),
                "visit_no": appt.get("visit_no", 1),
                "confirmed_symptom_text": symptom,
            },
            appointment_id=appointment_id,
            patient_id=appt["patient_id"],
            persist=True,
            allow_fallback=True,
        )
        updates["predicted_duration_min"] = pred["predicted_duration_min"]
        updates["lower_bound_min"] = pred["lower_bound_min"]
        updates["upper_bound_min"] = pred["upper_bound_min"]
        updates["model_version"] = pred["model_version"]
        updates["prediction_source"] = pred.get("prediction_source")
        updates["prediction_label"] = pred.get("prediction_label")

    db.appointments.update_one({"_id": ObjectId(appointment_id)}, {"$set": updates})
    db.queue_entries.update_one({"appointment_id": appointment_id}, {"$set": updates})

    queue = recalculate_doctor_queue(
        appt["doctor_id"],
        appt["appointment_date"],
        notify_eta_changes=False,
        reason="appointment_updated",
    )
    updated_appt = db.appointments.find_one({"_id": ObjectId(appointment_id)})
    updated_q = next((q for q in queue if q["appointment_id"] == appointment_id), None)

    if data.get("travel_duration_min") is not None and updated_q and updated_q.get("recommended_departure_ist"):
        create_notification(
            user_id=str(appt["patient_id"]),
            notif_type="departure_recommended",
            title="Recommended Departure Updated",
            message=(
                f"With {updated_q['travel_duration_min']} min travel time, "
                f"leave around {updated_q['recommended_departure_ist']} "
                f"(consultation around {updated_q['estimated_consultation_start_ist']})."
            ),
            metadata={"appointment_id": appointment_id, "recommended_departure_ist": updated_q["recommended_departure_ist"]},
            dedup_key=f"travel_dep:{appointment_id}:{updated_q['recommended_departure_ist']}",
            dedup_window_minutes=2,
        )

    out = serialize_doc(updated_appt)
    out["queue_entry"] = updated_q
    return jsonify({"appointment": out}), 200


@appointments_bp.delete("/<appointment_id>")
@jwt_required()
def cancel_appointment(appointment_id: str):
    if not ObjectId.is_valid(appointment_id):
        return jsonify({"error": "Invalid appointment ID"}), 400

    db = get_db()
    appt = db.appointments.find_one({"_id": ObjectId(appointment_id)})
    if not appt:
        return jsonify({"error": "Appointment not found"}), 404

    claims = get_jwt()
    if claims.get("role") == "patient" and appt["patient_id"] != get_jwt_identity():
        return jsonify({"error": "Access denied"}), 403

    now = utc_now()
    db.appointments.update_one(
        {"_id": ObjectId(appointment_id)},
        {"$set": {"status": "CANCELLED", "updated_at": now}},
    )
    db.queue_entries.update_one(
        {"appointment_id": appointment_id},
        {
            "$set": {
                "status": "CANCELLED",
                "queue_position": None,
                "patients_ahead": None,
                "estimated_wait_minutes": None,
                "estimated_consultation_start": None,
                "estimated_consultation_start_ist": None,
                "recommended_departure_time": None,
                "recommended_departure_ist": None,
                "minutes_until_departure": None,
                "should_leave_now": False,
                "is_late": False,
                "updated_at": now,
            }
        },
    )

    recalculate_doctor_queue(
        appt["doctor_id"],
        appt["appointment_date"],
        notify_eta_changes=True,
        reason="appointment_cancelled",
    )
    return jsonify({"message": "Appointment cancelled and queue recalculated"}), 200
