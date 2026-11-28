"""ML inference service bridging Flask routes/queue engine with backend/ml."""

from __future__ import annotations

from typing import Any

from app.config import Config
from app.db import get_db
from app.utils.time_utils import utc_now
from ml.predict import (
    ModelUnavailableError,
    load_model_bundle,
    load_model_metadata,
    predict_consultation_duration,
)


def get_model_status() -> dict[str, Any]:
    """Check whether the trained model artifact is present and loadable."""
    artifact_path = str(Config.ML_ARTIFACT_PATH)
    metadata_path = str(Config.ML_METADATA_PATH)
    try:
        bundle = load_model_bundle(artifact_path)
        return {
            "model_available": True,
            "model_name": bundle["model_name"],
            "model_version": bundle["model_version"],
            "trained_at": bundle["trained_at"],
            "artifact_path": artifact_path,
            "metadata_available": Config.ML_METADATA_PATH.exists(),
            "metadata_path": metadata_path,
        }
    except ModelUnavailableError as exc:
        return {
            "model_available": False,
            "error": str(exc),
            "artifact_path": artifact_path,
            "metadata_path": metadata_path,
        }


def get_model_metrics() -> dict[str, Any]:
    """Return actual saved evaluation metrics and sync metadata into MongoDB."""
    metadata = load_model_metadata(str(Config.ML_METADATA_PATH))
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
    """Execute genuine ML inference and optionally log the prediction in MongoDB."""
    result = predict_consultation_duration(features, artifact_path=str(Config.ML_ARTIFACT_PATH))
    if persist:
        db = get_db()
        db.model_predictions.insert_one(
            {
                "appointment_id": appointment_id,
                "patient_id": patient_id,
                "input_features": features,
                "predicted_duration_min": result["predicted_duration_min"],
                "lower_bound_min": result["lower_bound_min"],
                "upper_bound_min": result["upper_bound_min"],
                "model_name": result["model_name"],
                "model_version": result["model_version"],
                "explanation": result["explanation"],
                "created_at": utc_now(),
            }
        )
    return result
