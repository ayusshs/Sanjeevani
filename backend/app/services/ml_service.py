"""ML inference service bridging Flask routes/queue engine with HanguData & adaptive models."""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

from flask import current_app, has_app_context

from app.config import Config
from app.db import get_db, is_simulated_outage_active
from app.utils.time_utils import utc_now
from ml.adaptive_model import compute_historical_statistics, predict_with_adaptive_model
from ml.predict import (
    ModelUnavailableError,
    load_model_bundle,
    load_model_metadata,
    predict_consultation_duration,
)

logger = logging.getLogger(__name__)


def _cfg_path(key: str, default: Path) -> Path:
    if has_app_context() and key in current_app.config:
        return Path(current_app.config[key])
    return Path(default)


def _read_adaptive_metadata() -> dict[str, Any] | None:
    meta_path = _cfg_path("ADAPTIVE_METADATA_PATH", Config.ADAPTIVE_METADATA_PATH)
    if not meta_path.exists():
        return None
    try:
        with open(meta_path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def get_model_status() -> dict[str, Any]:
    """Check whether the pre-trained and adaptive models are present and loadable."""
    artifact_path = str(_cfg_path("ML_ARTIFACT_PATH", Config.ML_ARTIFACT_PATH))
    metadata_path = str(_cfg_path("ML_METADATA_PATH", Config.ML_METADATA_PATH))
    adaptive_model_path = _cfg_path("ADAPTIVE_MODEL_PATH", Config.ADAPTIVE_MODEL_PATH)
    adaptive_meta = _read_adaptive_metadata()

    try:
        db = get_db()
        hist = compute_historical_statistics(db)
        valid_records = hist["total_valid_records"]
    except Exception:
        valid_records = 0

    adaptive_active = adaptive_model_path.exists() and bool(
        adaptive_meta and adaptive_meta.get("status") == "active"
    )
    adaptive_status = {
        "model_available": adaptive_active,
        "status": adaptive_meta.get("status") if adaptive_meta else "cold_start",
        "model_version": adaptive_meta.get("model_version") if adaptive_meta else None,
        "selected_model": adaptive_meta.get("model_name") if adaptive_meta else None,
        "val_mae": adaptive_meta.get("validation_mae") if adaptive_meta else None,
        "record_count": valid_records,
        "valid_completed_records": valid_records,
        "min_required": Config.MIN_ADAPTIVE_TRAINING_RECORDS,
        "min_records_required": Config.MIN_ADAPTIVE_TRAINING_RECORDS,
        "metadata": adaptive_meta,
    }

    try:
        bundle = load_model_bundle(artifact_path)
        active_strategy = (
            "adaptive_ml_model"
            if adaptive_active
            else (
                "historical_average"
                if valid_records >= 5
                else "hangu_research_ml_model"
            )
        )
        return {
            "model_available": True,
            "model_name": bundle["model_name"],
            "model_version": bundle["model_version"],
            "trained_at": bundle["trained_at"],
            "artifact_path": artifact_path,
            "metadata_available": Config.ML_METADATA_PATH.exists(),
            "metadata_path": metadata_path,
            "active_strategy": active_strategy,
            "adaptive_model": adaptive_status,
        }
    except ModelUnavailableError as exc:
        active_strategy = (
            "adaptive_ml_model"
            if adaptive_active
            else ("historical_average" if valid_records >= 5 else "fallback_estimate")
        )
        return {
            "model_available": False,
            "error": str(exc),
            "artifact_path": artifact_path,
            "metadata_path": metadata_path,
            "active_strategy": active_strategy,
            "adaptive_model": adaptive_status,
        }


def get_model_metrics() -> dict[str, Any]:
    """Return actual saved evaluation metrics and sync metadata into MongoDB."""
    metadata = load_model_metadata(str(Config.ML_METADATA_PATH))
    adaptive_meta = _read_adaptive_metadata()
    if adaptive_meta:
        metadata["adaptive_clinic_model"] = adaptive_meta
    db = get_db()
    db.model_metadata.update_one(
        {"model_version": metadata["model_version"]},
        {"$set": {**metadata, "synced_at": utc_now()}},
        upsert=True,
    )
    return metadata


def run_duration_prediction(
    features: dict[str, Any],
    appointment_id: str | None = None,
    patient_id: str | None = None,
    persist: bool = True,
) -> dict[str, Any]:
    """Execute genuine ML inference on the saved HanguData model artifact."""
    result = predict_consultation_duration(features, artifact_path=str(Config.ML_ARTIFACT_PATH))
    result["prediction_source"] = "ml_model_research"
    result["prediction_label"] = "Pre-trained outpatient ML model (HanguData)"
    if persist:
        _persist_prediction(appointment_id, patient_id, features, result)
    return result


def predict_appointment_duration_smart(
    features: dict[str, Any],
    appointment_id: str | None = None,
    patient_id: str | None = None,
    persist: bool = True,
    allow_fallback: bool = True,
) -> dict[str, Any]:
    """Predict duration via adaptive symptom+doctor model, cold-start historical averages, Hangu model, or safe fallback."""
    if is_simulated_outage_active():
        result = _build_statistical_result(
            Config.DEFAULT_CONSULTATION_DURATION_MIN,
            source="fallback_estimate",
            label="Fallback estimate (simulated server / ML service outage)",
            version="fallback-outage-resilience",
            model_available=False,
        )
        if persist:
            _persist_prediction(appointment_id, patient_id, features, result)
        return result

    db = get_db()
    hist = compute_historical_statistics(db)
    doctor_id = str(features.get("doctor_id") or "")
    department_id = str(features.get("department_id") or "")

    # 1. Trained clinic-adaptive TF-IDF + historical model (when >= MIN_ADAPTIVE_TRAINING_RECORDS valid records trained)
    try:
        adaptive_model_path = _cfg_path("ADAPTIVE_MODEL_PATH", Config.ADAPTIVE_MODEL_PATH)
        adaptive_res = predict_with_adaptive_model(adaptive_model_path, features, hist)
        if adaptive_res:
            result = {
                **adaptive_res,
                "prediction_source": "ml_model",
                "prediction_label": "ML model prediction (trained on completed consultations)",
                "model_available": True,
                "explanation": {
                    "summary": "Estimated from confirmed symptom text, doctor history, and clinic consultation records.",
                    "top_factors": [],
                },
            }
            if persist:
                _persist_prediction(appointment_id, patient_id, features, result)
            return result
    except Exception as exc:
        logger.warning("Adaptive model inference failed, evaluating cold-start hierarchy: %s", exc)

    # 2. Cold-start historical averages from valid completed consultations
    doc_count = hist["doctor_counts"].get(doctor_id, 0)
    dept_count = hist["department_counts"].get(department_id, 0)
    overall_count = hist["total_valid_records"]

    if doc_count >= 3 and doctor_id in hist["doctor_means"]:
        avg = hist["doctor_means"][doctor_id]
        result = _build_statistical_result(
            avg,
            source="historical_average",
            label=f"Doctor historical average ({doc_count} completed consultations)",
            version=f"doctor-hist-n{doc_count}",
        )
    elif dept_count >= 3 and department_id in hist["department_means"]:
        avg = hist["department_means"][department_id]
        result = _build_statistical_result(
            avg,
            source="historical_average",
            label=f"Department historical average ({dept_count} completed consultations)",
            version=f"dept-hist-n{dept_count}",
        )
    elif overall_count >= 5 and hist["overall_mean"] is not None:
        avg = hist["overall_mean"]
        result = _build_statistical_result(
            avg,
            source="historical_average",
            label=f"Overall clinic historical average ({overall_count} completed consultations)",
            version=f"clinic-hist-n{overall_count}",
        )
    else:
        # 3. Pre-trained HanguData research model
        try:
            result = predict_consultation_duration(features, artifact_path=str(Config.ML_ARTIFACT_PATH))
            result["prediction_source"] = "ml_model_research"
            result["prediction_label"] = "Pre-trained outpatient ML model (HanguData)"
            result["model_available"] = True
        except ModelUnavailableError as exc:
            if not allow_fallback:
                raise
            logger.error("Consultation ML model unavailable; using configurable fallback: %s", exc)
            default_min = Config.DEFAULT_CONSULTATION_DURATION_MIN
            result = _build_statistical_result(
                default_min,
                source="fallback_estimate",
                label="Default fallback estimate (ML model unavailable)",
                version="fallback-default",
                model_available=False,
            )

    if persist:
        _persist_prediction(appointment_id, patient_id, features, result)
    return result


def _build_statistical_result(
    estimate_min: float,
    source: str,
    label: str,
    version: str,
    model_available: bool = True,
) -> dict[str, Any]:
    val = round(max(2.0, float(estimate_min)), 2)
    return {
        "predicted_duration_min": val,
        "lower_bound_min": round(max(2.0, val - 4.0), 2),
        "upper_bound_min": round(min(120.0, val + 5.0), 2),
        "interval_coverage_target": None,
        "model_name": source,
        "model_version": version,
        "trained_at": utc_now().isoformat(),
        "prediction_source": source,
        "prediction_label": label,
        "model_available": model_available,
        "explanation": {"summary": label, "top_factors": []},
    }


def _persist_prediction(
    appointment_id: str | None,
    patient_id: str | None,
    features: dict[str, Any],
    result: dict[str, Any],
) -> None:
    # Strip sensitive free-text symptom notes before storing generic prediction audit rows
    safe_features = {
        k: v
        for k, v in features.items()
        if k not in {"problem_description", "confirmed_symptom_text"}
    }
    safe_features["has_symptom_text"] = bool(
        features.get("confirmed_symptom_text") or features.get("problem_description")
    )
    db = get_db()
    db.model_predictions.insert_one(
        {
            "appointment_id": appointment_id,
            "patient_id": patient_id,
            "input_features": safe_features,
            "predicted_duration_min": result["predicted_duration_min"],
            "lower_bound_min": result["lower_bound_min"],
            "upper_bound_min": result["upper_bound_min"],
            "model_name": result.get("model_name"),
            "model_version": result.get("model_version"),
            "prediction_source": result.get("prediction_source"),
            "prediction_label": result.get("prediction_label"),
            "explanation": result.get("explanation"),
            "created_at": utc_now(),
        }
    )
