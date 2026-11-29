"""ML inference, wait-time estimation, departure calculation, retraining, and metrics routes."""

from __future__ import annotations

from datetime import timedelta

from bson import ObjectId
from flask import Blueprint, jsonify, request
from flask_jwt_extended import get_jwt_identity, jwt_required

from app.auth.decorators import role_required
from app.db import get_db
from app.queue_engine.engine import ACTIVE_WAITING_STATUSES, compute_pause_overhead_minutes, get_doctor_queue
from app.services.ml_service import (
    get_model_metrics,
    get_model_status,
    predict_appointment_duration_smart,
    run_duration_prediction,
)
from app.services.training_scheduler import trigger_retrain_if_needed
from app.services.travel_service import calculate_departure_recommendation, resolve_travel_estimate
from app.utils.time_utils import effective_opd_now, ensure_utc, format_ist_time, ist_today_str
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


@predictions_bp.post("/retrain")
@role_required("doctor", "admin")
def retrain_model():
    data = request.get_json(silent=True) or {}
    res = trigger_retrain_if_needed(
        force=bool(data.get("force", True)),
        sync=bool(data.get("sync", False)),
    )
    return jsonify(res), 202 if not res.get("sync") else 200


@predictions_bp.post("/consultation-duration")
@jwt_required(optional=True)
def predict_duration():
    data = request.get_json(silent=True) or {}
    try:
        # If symptom/doctor context is provided, run the smart adaptive -> historical -> Hangu hierarchy
        if data.get("doctor_id") or data.get("confirmed_symptom_text") or data.get("problem_description"):
            result = predict_appointment_duration_smart(
                features=data,
                patient_id=get_jwt_identity(),
                persist=bool(data.get("persist", False)),
                allow_fallback=bool(data.get("allow_fallback", True)),
            )
            return jsonify(result), 200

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

    db = get_db()
    doc_oid = ObjectId(doctor_id) if ObjectId.is_valid(doctor_id) else doctor_id
    doctor = db.doctors.find_one({"_id": doc_oid})

    if data.get("visit_no") is not None:
        try:
            visit_no_val = max(1, int(data.get("visit_no")))
        except (TypeError, ValueError):
            return jsonify({"error": "visit_no must be a valid integer"}), 400
    else:
        visit_no_val = 1

    enriched_features = {
        **data,
        "visit_no": visit_no_val,
        "department_id": data.get("department_id") or (str(doctor["department_id"]) if doctor else ""),
    }
    duration_res = predict_appointment_duration_smart(
        features=enriched_features,
        persist=False,
        allow_fallback=True,
    )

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
        pause_overhead = compute_pause_overhead_minutes(doctor or {}, now)
        if pause_overhead > 0:
            expected_start += timedelta(minutes=pause_overhead)

    wait_minutes = round(max(0.0, (expected_start - now).total_seconds() / 60.0), 1)
    return jsonify(
        {
            "doctor_id": doctor_id,
            "projected_queue_position": len(waiting) + 1,
            "patients_ahead": len(waiting) + (1 if any(q["status"] == "IN_CONSULTATION" for q in queue) else 0),
            "estimated_wait_minutes": wait_minutes,
            "estimated_consultation_start": expected_start.isoformat(),
            "estimated_consultation_start_ist": format_ist_time(expected_start),
            "predicted_duration_min": duration_res.get("predicted_duration_min"),
            "lower_bound_min": duration_res.get("lower_bound_min"),
            "upper_bound_min": duration_res.get("upper_bound_min"),
            "prediction_source": duration_res.get("prediction_source"),
            "prediction_label": duration_res.get("prediction_label"),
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

    patient_travel: float | None = None
    if data.get("travel_duration_min") is not None:
        try:
            patient_travel = float(data["travel_duration_min"])
        except (TypeError, ValueError):
            return jsonify({"error": "travel_duration_min must be a valid number"}), 400

    arrival_buffer: int | None = None
    if data.get("arrival_buffer_min") is not None:
        try:
            arrival_buffer = int(data["arrival_buffer_min"])
        except (TypeError, ValueError):
            return jsonify({"error": "arrival_buffer_min must be a valid integer"}), 400

    travel = resolve_travel_estimate(
        patient_id=get_jwt_identity(),
        patient_provided_minutes=patient_travel,
        reference_time=start_dt,
    )
    dep = calculate_departure_recommendation(
        predicted_consultation_start=start_dt,
        travel_duration_min=travel["travel_duration_min"],
        arrival_buffer_min=arrival_buffer,
        travel_source=travel["travel_source"],
    )
    return jsonify(dep), 200
