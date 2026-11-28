"""Live queue viewing, recalculation, check-in, and status updates."""

from __future__ import annotations

from bson import ObjectId
from flask import Blueprint, jsonify, request
from flask_jwt_extended import get_jwt, get_jwt_identity, jwt_required

from app.auth.decorators import role_required
from app.db import get_db
from app.queue_engine.engine import get_doctor_queue, recalculate_doctor_queue
from app.utils.time_utils import ist_today_str, serialize_doc, utc_now

queue_bp = Blueprint("queue", __name__, url_prefix="/api/queue")


def _redact_for_public_queue(entries: list[dict], role: str | None, current_user_id: str | None) -> list[dict]:
    """Protect sensitive clinical flags and symptom text while showing operational queue columns."""
    out = []
    for item in entries:
        copy = dict(item)
        if role not in {"doctor", "admin"} and copy.get("patient_id") != current_user_id:
            parts = str(copy.get("patient_name") or "Patient").split()
            copy["patient_display_name"] = (
                f"{parts[0]} {parts[1][0]}." if len(parts) > 1 else parts[0]
            )
            copy.pop("problem_description", None)
            copy.pop("confirmed_symptom_text", None)
            copy.pop("prediction_explanation", None)
        else:
            copy["patient_display_name"] = copy.get("patient_name")
        out.append(copy)
    return out


@queue_bp.get("")
@jwt_required(optional=True)
def list_queue():
    doctor_id = request.args.get("doctor_id")
    date_str = request.args.get("date") or ist_today_str()
    entries = get_doctor_queue(doctor_id=doctor_id, appointment_date=date_str)

    claims = get_jwt() or {}
    user_id = get_jwt_identity()
    role = claims.get("role")
    return jsonify(
        {
            "appointment_date": date_str,
            "doctor_id": doctor_id,
            "queue": _redact_for_public_queue(entries, role, user_id),
        }
    ), 200


@queue_bp.get("/<entry_id>")
@jwt_required()
def get_queue_entry(entry_id: str):
    if not ObjectId.is_valid(entry_id):
        return jsonify({"error": "Invalid queue entry ID"}), 400
    db = get_db()
    entry = db.queue_entries.find_one({"_id": ObjectId(entry_id)})
    if not entry:
        return jsonify({"error": "Queue entry not found"}), 404

    claims = get_jwt()
    if claims.get("role") == "patient" and entry["patient_id"] != get_jwt_identity():
        return jsonify({"error": "Access denied"}), 403

    return jsonify({"queue_entry": serialize_doc(entry)}), 200


@queue_bp.post("/recalculate")
@role_required("doctor", "admin")
def force_recalculate():
    data = request.get_json(silent=True) or {}
    doctor_id = data.get("doctor_id")
    date_str = data.get("appointment_date") or ist_today_str()
    if not doctor_id:
        return jsonify({"error": "doctor_id is required"}), 400

    queue = recalculate_doctor_queue(
        str(doctor_id),
        date_str,
        notify_eta_changes=bool(data.get("notify", True)),
        reason=str(data.get("reason") or "manual_recalculation"),
    )
    return jsonify({"queue": queue}), 200


@queue_bp.post("/<entry_id>/check-in")
@jwt_required()
def check_in_patient(entry_id: str):
    if not ObjectId.is_valid(entry_id):
        return jsonify({"error": "Invalid queue entry ID"}), 400
    db = get_db()
    entry = db.queue_entries.find_one({"_id": ObjectId(entry_id)})
    if not entry:
        return jsonify({"error": "Queue entry not found"}), 404

    claims = get_jwt()
    if claims.get("role") == "patient" and entry["patient_id"] != get_jwt_identity():
        return jsonify({"error": "Access denied"}), 403

    if entry["status"] in {"COMPLETED", "CANCELLED", "IN_CONSULTATION", "NO_SHOW"}:
        return jsonify({"error": f"Cannot check in when status is {entry['status']}"}), 400

    now = utc_now()
    db.queue_entries.update_one(
        {"_id": ObjectId(entry_id)},
        {"$set": {"status": "CHECKED_IN", "checked_in_at": now, "updated_at": now}},
    )
    queue = recalculate_doctor_queue(
        entry["doctor_id"],
        entry["appointment_date"],
        notify_eta_changes=False,
        reason="patient_checked_in",
    )
    updated = next((q for q in queue if q["id"] == entry_id), None)
    return jsonify({"queue_entry": updated, "queue": queue}), 200


@queue_bp.patch("/<entry_id>/status")
@role_required("doctor", "admin")
def update_queue_status(entry_id: str):
    if not ObjectId.is_valid(entry_id):
        return jsonify({"error": "Invalid queue entry ID"}), 400
    data = request.get_json(silent=True) or {}
    new_status = str(data.get("status") or "").strip().upper()
    allowed = {"WAITING", "CHECKED_IN", "DELAYED", "NO_SHOW", "CANCELLED", "EMERGENCY"}
    if new_status not in allowed:
        return jsonify({"error": f"Status must be one of {sorted(allowed)}"}), 400

    db = get_db()
    entry = db.queue_entries.find_one({"_id": ObjectId(entry_id)})
    if not entry:
        return jsonify({"error": "Queue entry not found"}), 404

    now = utc_now()
    db.queue_entries.update_one(
        {"_id": ObjectId(entry_id)},
        {
            "$set": {
                "status": new_status,
                "is_emergency": new_status == "EMERGENCY",
                "updated_at": now,
            }
        },
    )
    if new_status in {"NO_SHOW", "CANCELLED"}:
        db.appointments.update_one(
            {"_id": ObjectId(entry["appointment_id"])},
            {"$set": {"status": new_status, "updated_at": now}},
        )

    queue = recalculate_doctor_queue(
        entry["doctor_id"],
        entry["appointment_date"],
        notify_eta_changes=True,
        reason=f"status_{new_status.lower()}",
    )
    return jsonify({"queue": queue}), 200
