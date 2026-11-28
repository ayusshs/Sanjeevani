"""Clean operational analytics connected to MongoDB (with honest demo labeling)."""

from __future__ import annotations

from flask import Blueprint, current_app, jsonify
from flask_jwt_extended import jwt_required

from app.config import Config
from app.db import get_db
from app.queue_engine.engine import ACTIVE_WAITING_STATUSES
from app.utils.time_utils import ist_today_str

analytics_bp = Blueprint("analytics", __name__, url_prefix="/api/analytics")


@analytics_bp.get("/overview")
@jwt_required(optional=True)
def overview():
    db = get_db()
    today = ist_today_str()
    doctors = list(db.doctors.find({}))
    entries = list(db.queue_entries.find({"appointment_date": today}))

    waiting_entries = [e for e in entries if e.get("status") in ACTIVE_WAITING_STATUSES]
    completed_entries = [e for e in entries if e.get("status") == "COMPLETED"]
    in_consult = [e for e in entries if e.get("status") == "IN_CONSULTATION"]
    completed_events = list(db.consultation_events.find({"event_type": "completed"}))

    actual_waits = [float(ev["actual_wait_min"]) for ev in completed_events if ev.get("actual_wait_min") is not None]
    avg_actual_wait = round(sum(actual_waits) / len(actual_waits), 1) if actual_waits else None

    avg_pred_wait = (
        round(sum(float(e.get("estimated_wait_minutes") or 0) for e in waiting_entries) / len(waiting_entries), 1)
        if waiting_entries
        else 0.0
    )
    active_entries = waiting_entries + in_consult + completed_entries
    avg_pred_duration = (
        round(sum(float(e.get("predicted_duration_min") or 0) for e in active_entries) / len(active_entries), 1)
        if active_entries
        else 0.0
    )

    paused_doctors = sum(1 for d in doctors if d.get("status") in {"PAUSED", "EMERGENCY"})
    queue_status = "Paused" if paused_doctors > 0 else ("Busy" if len(waiting_entries) >= 8 else "Normal")

    is_demo = bool(current_app.config.get("DEMO_MODE", Config.DEMO_MODE))
    return jsonify(
        {
            "appointment_date": today,
            "data_label": (
                "Demo simulation — synthetic patient records"
                if is_demo
                else "Live hospital operational metrics"
            ),
            "total_appointments": len(active_entries),
            "waiting_patients": len(waiting_entries),
            "in_consultation": len(in_consult),
            "completed_consultations": len(completed_entries),
            "active_doctors": sum(1 for d in doctors if d.get("status") in {"AVAILABLE", "BUSY"}),
            "paused_doctors": paused_doctors,
            "avg_actual_wait_min": avg_actual_wait,
            "avg_predicted_wait_min": avg_pred_wait,
            "avg_predicted_duration_min": avg_pred_duration,
            "queue_status": queue_status,
        }
    ), 200
