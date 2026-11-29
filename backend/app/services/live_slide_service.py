"""Read-only telemetry aggregator for Sanjeevani Live AI & Queue Telemetry Slide (/live-slide).

Strictly read-only: performs zero database writes so refreshing `/api/live-slide/state`
never mutates appointments, queues, predictions, or metadata.
"""

from __future__ import annotations

import statistics
from typing import Any

from bson import ObjectId
from flask import current_app, has_app_context

from app.config import Config
from app.db import get_db, is_using_mock_db
from app.queue_engine.engine import (
    ACTIVE_WAITING_STATUSES,
    compute_pause_overhead_minutes,
    get_doctor_queue,
)
from app.services.ml_service import _read_adaptive_metadata, get_model_status
from app.utils.time_utils import (
    effective_opd_now,
    ensure_utc,
    format_ist_time,
    ist_today_str,
    serialize_doc,
)
from ml.feature_schema import ALL_MODEL_FEATURES, FEATURE_HUMAN_LABELS
from ml.predict import load_model_metadata


def _anonymized_token_label(entry: dict[str, Any], demo_mode: bool) -> str:
    token = entry.get("token_number")
    if demo_mode and entry.get("patient_name"):
        parts = str(entry["patient_name"]).split()
        short_name = f"{parts[0]} {parts[1][0]}." if len(parts) > 1 else parts[0]
        return f"#{token} {short_name}" if token else short_name
    return f"Token #{token}" if token else f"ID-{str(entry.get('patient_id', ''))[-4:]}"


def get_live_slide_state(doctor_id: str | None = None) -> dict[str, Any]:
    """Return complete graph-ready, anonymized live telemetry without writing to MongoDB."""
    db = get_db()
    today = ist_today_str()
    demo_mode = bool(
        current_app.config.get("DEMO_MODE", Config.DEMO_MODE) if has_app_context() else Config.DEMO_MODE
    )

    doctors = [serialize_doc(d) for d in db.doctors.find({})]
    selected_doc = next((d for d in doctors if d["id"] == doctor_id), None) or (doctors[0] if doctors else None)
    selected_doc_id = selected_doc["id"] if selected_doc else None

    selected_doc_raw = (
        db.doctors.find_one({"_id": ObjectId(selected_doc_id)})
        if selected_doc_id and ObjectId.is_valid(selected_doc_id)
        else None
    )
    opd_now = effective_opd_now(selected_doc_raw)

    model_status = get_model_status()
    try:
        metadata = load_model_metadata(str(Config.ML_METADATA_PATH))
    except Exception:
        metadata = {}
    adaptive_meta = _read_adaptive_metadata()

    # Read latest prediction record (sanitized, non-PII)
    pred_docs = list(db.model_predictions.find({}).sort("created_at", -1).limit(10))
    latest_pred = serialize_doc(pred_docs[0]) if pred_docs else None
    if latest_pred:
        latest_pred.pop("patient_id", None)
        if isinstance(latest_pred.get("input_features"), dict):
            latest_pred["input_features"].pop("problem_description", None)
            latest_pred["input_features"].pop("confirmed_symptom_text", None)

    queue_entries = get_doctor_queue(selected_doc_id, today) if selected_doc_id else []
    appts_today = list(
        db.appointments.find(
            {"appointment_date": today, **({"doctor_id": selected_doc_id} if selected_doc_id else {})}
        )
    )
    appt_by_id = {str(a["_id"]): a for a in appts_today}

    # Build Graph 1 (Queue Timeline) & Graph 2 (Predicted vs Actual Accuracy) series
    queue_timeline: list[dict[str, Any]] = []
    accuracy_series: list[dict[str, Any]] = []
    departure_windows: list[dict[str, Any]] = []

    in_consult = next((e for e in queue_entries if e.get("status") == "IN_CONSULTATION"), None)
    pause_overhead = compute_pause_overhead_minutes(selected_doc_raw or {}, opd_now)

    for entry in sorted(queue_entries, key=lambda x: int(x.get("token_number") or 9999)):
        status = entry.get("status", "WAITING")
        if status in {"CANCELLED", "NO_SHOW"}:
            continue

        appt_doc = appt_by_id.get(str(entry.get("appointment_id") or ""))
        pred_dur = round(float(entry.get("predicted_duration_min") or 0.0), 2)
        low_dur = round(float(entry.get("lower_bound_min") or max(2.0, pred_dur - 4.0)), 2)
        high_dur = round(float(entry.get("upper_bound_min") or pred_dur + 5.0), 2)

        actual_dur: float | None = None
        if status == "COMPLETED":
            raw_act = entry.get("actual_duration_min") or (appt_doc.get("actual_duration_min") if appt_doc else None)
            if raw_act is not None:
                actual_dur = round(float(raw_act), 2)

        abs_err = round(abs(actual_dur - pred_dur), 2) if actual_dur is not None else None
        tok_label = f"#{entry.get('token_number')}"
        anon_label = _anonymized_token_label(entry, demo_mode)

        accuracy_series.append(
            {
                "token_number": entry.get("token_number"),
                "token_label": tok_label,
                "anonymized_label": anon_label,
                "status": status,
                "predicted_duration_min": pred_dur,
                "lower_bound_min": low_dur,
                "upper_bound_min": high_dur,
                "actual_duration_min": actual_dur,
                "abs_error_min": abs_err,
            }
        )

        if status in ACTIVE_WAITING_STATUSES or status == "IN_CONSULTATION":
            wait_m = round(float(entry.get("estimated_wait_minutes") or 0.0), 1)
            if status == "IN_CONSULTATION":
                rem_m = round(float(entry.get("remaining_duration_min") or pred_dur), 1)
                consult_bar = rem_m
            else:
                consult_bar = pred_dur

            queue_timeline.append(
                {
                    "token_number": entry.get("token_number"),
                    "token_label": tok_label,
                    "anonymized_label": anon_label,
                    "status": status,
                    "wait_minutes": wait_m,
                    "consult_minutes": consult_bar,
                    "lower_bound_min": low_dur,
                    "upper_bound_min": high_dur,
                    "estimated_start_ist": entry.get("estimated_consultation_start_ist"),
                    "travel_duration_min": entry.get("travel_duration_min"),
                    "recommended_departure_ist": entry.get("recommended_departure_ist"),
                    "should_leave_now": bool(entry.get("should_leave_now", False)),
                    "is_late": bool(entry.get("is_late", False)),
                    "prediction_source": entry.get("prediction_source"),
                }
            )

        if status in {"WAITING", "DELAYED"}:
            departure_windows.append(
                {
                    "token_number": entry.get("token_number"),
                    "token_label": tok_label,
                    "anonymized_label": anon_label,
                    "estimated_start_ist": entry.get("estimated_consultation_start_ist"),
                    "travel_duration_min": entry.get("travel_duration_min"),
                    "arrival_buffer_min": entry.get("arrival_buffer_min"),
                    "recommended_departure_ist": entry.get("recommended_departure_ist"),
                    "should_leave_now": bool(entry.get("should_leave_now", False)),
                    "is_late": bool(entry.get("is_late", False)),
                }
            )

    # Observed error metrics strictly from COMPLETED consultations with recorded actual duration
    completed_appts = [
        a
        for a in db.appointments.find({"status": "COMPLETED"})
        if a.get("actual_duration_min") is not None and a.get("predicted_duration_min") is not None
    ]
    obs_errors: list[float] = []
    within_5 = 0
    covered = 0
    for ca in completed_appts:
        act = float(ca["actual_duration_min"])
        pred = float(ca["predicted_duration_min"])
        err = abs(act - pred)
        obs_errors.append(err)
        if err <= 5.0:
            within_5 += 1
        low = ca.get("lower_bound_min")
        high = ca.get("upper_bound_min")
        if low is not None and high is not None and float(low) <= act <= float(high):
            covered += 1

    observed_metrics = {
        "label": "Demo observations — synthetic data" if demo_mode else "Observed outcomes — completed visits",
        "is_synthetic_demo": demo_mode,
        "completed_count": len(obs_errors),
        "observed_mae": round(sum(obs_errors) / len(obs_errors), 2) if obs_errors else None,
        "observed_medae": round(statistics.median(obs_errors), 2) if obs_errors else None,
        "within_5_min_pct": round((within_5 / len(obs_errors)) * 100.0, 1) if obs_errors else None,
        "interval_coverage_pct": round((covered / len(obs_errors)) * 100.0, 1) if obs_errors else None,
    }

    # Held-out offline baseline comparison strictly from model_metadata.json
    test_metrics = metadata.get("selected_model_metrics", {}).get("test", {})
    offline_evaluation = {
        "label": "Offline held-out evaluation (1,412 test visits)",
        "dataset_name": metadata.get("dataset", {}).get("name", "Hangu Open Data (Data.csv)"),
        "model_name": metadata.get("model_name") or model_status.get("model_name"),
        "model_version": metadata.get("model_version") or model_status.get("model_version"),
        "mae": test_metrics.get("mae"),
        "rmse": test_metrics.get("rmse"),
        "r2": test_metrics.get("r2"),
        "medae": test_metrics.get("medae"),
        "empirical_coverage_pct": metadata.get("uncertainty", {})
        .get("test_interval_metrics", {})
        .get("empirical_coverage_pct"),
        "baseline_comparison": [
            {
                "model_name": item.get("model_name"),
                "test_mae": item.get("test", {}).get("mae"),
                "test_rmse": item.get("test", {}).get("rmse"),
                "is_selected": item.get("model_name") == metadata.get("model_name"),
            }
            for item in metadata.get("model_comparison", [])
        ],
    }

    # Feature impact drivers (real TreeSHAP factors or global feature importance)
    shap_factors = (latest_pred or {}).get("explanation", {}).get("top_factors", [])
    global_importance = metadata.get("feature_importance", [])[:6]
    feature_drivers = {
        "source": "TreeSHAP (Latest Prediction)" if shap_factors else "Global Feature Importance (Random_Forest)",
        "items": (
            [
                {
                    "feature": f.get("feature"),
                    "label": f.get("label"),
                    "value": round(float(f["impact_minutes"]), 2) if f.get("impact_minutes") is not None else 0.0,
                    "unit": "min",
                }
                for f in shap_factors
            ]
            if shap_factors
            else [
                {
                    "feature": g.get("feature"),
                    "label": g.get("label"),
                    "value": round(float(g.get("importance") or 0.0) * 100.0, 1),
                    "unit": "%",
                }
                for g in global_importance
            ]
        ),
        "schema_fallback": [{"feature": f, "label": FEATURE_HUMAN_LABELS.get(f, f)} for f in ALL_MODEL_FEATURES[:6]],
    }

    # Latest real system action summary
    latest_doc_event = next(
        db.doctor_status_events.find({"doctor_id": selected_doc_id} if selected_doc_id else {})
        .sort("created_at", -1)
        .limit(1),
        None,
    )
    next_wait_entry = next((q for q in queue_timeline if q["status"] in ACTIVE_WAITING_STATUSES), None)

    waiting_count = sum(1 for q in queue_entries if q.get("status") in ACTIVE_WAITING_STATUSES)
    paused_docs = sum(1 for d in doctors if d.get("status") in {"PAUSED", "EMERGENCY"})
    queue_health = "Paused" if paused_docs > 0 else ("Busy" if waiting_count >= 8 else ("Normal" if queue_entries else "Idle"))

    return {
        "system_status": {
            "model_status": "Loaded" if model_status.get("model_available") else "Unavailable",
            "model_name": (adaptive_meta or {}).get("model_name") if (adaptive_meta or {}).get("status") == "active" else model_status.get("model_name"),
            "model_version": (adaptive_meta or {}).get("model_version") if (adaptive_meta or {}).get("status") == "active" else model_status.get("model_version"),
            "active_strategy": model_status.get("active_strategy"),
            "dataset_name": offline_evaluation["dataset_name"],
            "last_inference_at": (latest_pred or {}).get("created_at"),
            "last_prediction_id": (latest_pred or {}).get("prediction_id"),
            "inference_latency_ms": (latest_pred or {}).get("inference_latency_ms"),
            "demo_mode": demo_mode,
            "database_mode": "mongomock_demo" if is_using_mock_db() else "mongodb",
            "environment_label": "Demo environment — synthetic records" if demo_mode else "Connected hospital database",
            "queue_status": queue_health,
            "current_opd_time_ist": format_ist_time(opd_now),
            "pause_overhead_min": pause_overhead,
        },
        "doctors": doctors,
        "selected_doctor": selected_doc,
        "latest_pipeline_action": {
            "prediction": latest_pred,
            "next_waiting_token": next_wait_entry,
            "in_consultation_token": f"#{in_consult['token_number']}" if in_consult else None,
            "latest_doctor_event": serialize_doc(latest_doc_event) if latest_doc_event else None,
        },
        "queue_timeline": queue_timeline,
        "departure_windows": departure_windows[:6],
        "accuracy_series": accuracy_series,
        "observed_metrics": observed_metrics,
        "offline_evaluation": offline_evaluation,
        "feature_drivers": feature_drivers,
    }
