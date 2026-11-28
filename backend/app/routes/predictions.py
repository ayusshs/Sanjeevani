"""ML inference, wait-time estimation, departure calculation, and model metrics routes."""

from __future__ import annotations

from datetime import timedelta

from bson import ObjectId
from flask import Blueprint, jsonify, request
from flask_jwt_extended import get_jwt_identity, jwt_required

from app.db import get_db
from app.queue_engine.engine import ACTIVE_WAITING_STATUSES, get_doctor_queue
from app.services.ml_service import get_model_metrics, get_model_status, run_duration_prediction
from app.services.travel_service import calculate_departure_recommendation, resolve_travel_estimate
from app.utils.time_utils import effective_opd_now, ensure_utc, ist_today_str
from ml.predict import ModelUnavailableError

predictions_bp = Blueprint("predictions", __name__, url_prefix="/api/predictions")


@predictions_bp.get("/model-status")
def model_status():
    status = get_model_status()
    code = 200 if status.get("model_available") else 503
    return jsonify(status), code


@predictions_bp.get("/model-metrics")
def model_metrics():
    try:
        metadata = get_model_metrics()
        return jsonify(metadata), 200
    except ModelUnavailableError as exc:
        return jsonify({"error": "Model metadata unavailable", "details": str(exc)}), 503


@predictions_bp.post("/consultation-duration")
@jwt_required(optional=True)
def predict_duration():
    data = request.get_json(silent=True) or {}
    try:
        result = run_duration_prediction(
            features=data,
            patient_id=get_jwt_identity(),
            persist=bool(data.get("persist", False)),
        )
        return jsonify(result), 200
    except ModelUnavailableError as exc:
        return jsonify({"error": "ML model unavailable", "details": str(exc)}), 503
    except (TypeError, ValueError) as exc:
        return jsonify({"error": f"Invalid feature input: {exc}"}), 400


@predictions_bp.post("/wait-time")
@jwt_required(optional=True)
def predict_wait_time():
    data = request.get_json(silent=True) or {}
    doctor_id = str(data.get("doctor_id") or "").strip()
    if not doctor_id:
        return jsonify({"error": "doctor_id is required"}), 400

    try:
        duration_res = run_duration_prediction(features=data, persist=False)
    except ModelUnavailableError as exc:
        return jsonify({"error": "ML model unavailable", "details": str(exc)}), 503

    db = get_db()
    doc_oid = ObjectId(doctor_id) if ObjectId.is_valid(doctor_id) else doctor_id
    doctor = db.doctors.find_one({"_id": doc_oid})
    now = effective_opd_now(doctor)

    queue = get_doctor_queue(doctor_id, data.get("appointment_date") or ist_today_str())
    waiting = [q for q in queue if q["status"] in ACTIVE_WAITING_STATUSES]

    if waiting:
        last_item = waiting[-1]
        last_start = ensure_utc(last_item.get("estimated_consultation_start")) or now
        expected_start = last_start + timedelta(minutes=float(last_item.get("predicted_duration_min") or 12.0))
    else:
        in_consult = next((q for q in queue if q["status"] == "IN_CONSULTATION"), None)
        if in_consult:
            started = ensure_utc(in_consult.get("consultation_started_at")) or now
            elapsed = max(0.0, (now - started).total_seconds() / 60.0)
            rem = max(1.0, float(in_consult.get("predicted_duration_min") or 12.0) - elapsed)
            expected_start = now + timedelta(minutes=rem)
        else:
            expected_start = now

    wait_minutes = round(max(0.0, (expected_start - now).total_seconds() / 60.0), 1)
    return jsonify(
        {
            "doctor_id": doctor_id,
            "projected_queue_position": len(waiting) + 1,
            "estimated_wait_minutes": wait_minutes,
            "estimated_consultation_start": expected_start.isoformat(),
            "duration_prediction": duration_res,
        }
    ), 200


@predictions_bp.post("/departure-time")
@jwt_required(optional=True)
def predict_departure():
    data = request.get_json(silent=True) or {}
    start_raw = data.get("predicted_consultation_start")
    if not start_raw:
        return jsonify({"error": "predicted_consultation_start (ISO timestamp) is required"}), 400

    try:
        start_dt = ensure_utc(start_raw)
    except ValueError:
        return jsonify({"error": "Invalid predicted_consultation_start format"}), 400

    travel = resolve_travel_estimate(
        patient_id=get_jwt_identity(),
        patient_provided_minutes=(
            float(data["travel_duration_min"]) if data.get("travel_duration_min") is not None else None
        ),
        reference_time=start_dt,
    )
    dep = calculate_departure_recommendation(
        predicted_consultation_start=start_dt,
        travel_duration_min=travel["travel_duration_min"],
        arrival_buffer_min=(
            int(data["arrival_buffer_min"]) if data.get("arrival_buffer_min") is not None else None
        ),
        travel_source=travel["travel_source"],
    )
    return jsonify(dep), 200
