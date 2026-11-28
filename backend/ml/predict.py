"""Real-time ML inference and SHAP explanation loader for Sanjeevani."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import shap

from ml.feature_schema import ALL_MODEL_FEATURES, FEATURE_HUMAN_LABELS
from ml.preprocessing import payload_to_dataframe


class ModelUnavailableError(RuntimeError):
    """Raised when the trained model artifact is missing or cannot be loaded."""


def default_artifact_path() -> Path:
    return Path(__file__).resolve().parent / "models" / "consultation_duration_model.joblib"


def default_metadata_path() -> Path:
    return Path(__file__).resolve().parent / "model_metadata.json"


@lru_cache(maxsize=4)
def load_model_bundle(artifact_path: str | None = None) -> dict[str, Any]:
    """Load the serialized joblib model bundle, or raise ModelUnavailableError."""
    path = Path(artifact_path) if artifact_path else default_artifact_path()
    if not path.exists():
        raise ModelUnavailableError(
            f"Trained ML artifact not found at {path}. Run `python -m ml.train` from backend/ first."
        )
    bundle = joblib.load(path)
    # Build TreeExplainer once per cached bundle load when supported
    reg = bundle["point_pipeline"].named_steps["reg"]
    if bundle.get("model_name") in {"LightGBM_Regressor", "Random_Forest"}:
        bundle["_shap_explainer"] = shap.TreeExplainer(reg)
    return bundle


def load_model_metadata(metadata_path: str | None = None) -> dict[str, Any]:
    """Read saved training metadata and evaluation metrics."""
    path = Path(metadata_path) if metadata_path else default_metadata_path()
    if not path.exists():
        raise ModelUnavailableError(f"Model metadata file not found at {path}.")
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def _explain_single_prediction(
    bundle: dict[str, Any],
    X_row,
) -> list[dict[str, Any]]:
    """Compute per-prediction feature contributions using TreeSHAP or global importances."""
    explainer = bundle.get("_shap_explainer")
    prep = bundle["point_pipeline"].named_steps["prep"]
    if explainer is not None:
        X_trans = prep.transform(X_row)
        shap_vals = np.asarray(explainer.shap_values(X_trans))[0]
        feat_names = list(prep.get_feature_names_out())

        grouped: dict[str, float] = {feat: 0.0 for feat in ALL_MODEL_FEATURES}
        for name, val in zip(feat_names, shap_vals):
            clean = name.split("__", 1)[-1]
            for raw_feat in sorted(ALL_MODEL_FEATURES, key=len, reverse=True):
                if clean == raw_feat or clean.startswith(f"{raw_feat}_"):
                    grouped[raw_feat] += float(val)
                    break

        ranked = sorted(grouped.items(), key=lambda kv: abs(kv[1]), reverse=True)[:4]
        return [
            {
                "feature": feat,
                "label": FEATURE_HUMAN_LABELS.get(feat, feat),
                "impact_minutes": round(val, 2),
                "direction": "increases" if val >= 0 else "decreases",
            }
            for feat, val in ranked
            if abs(val) >= 0.05
        ]

    # Fallback for non-tree models: global ranked features
    return [
        {
            "feature": item["feature"],
            "label": item["label"],
            "impact_minutes": None,
            "direction": "influences",
        }
        for item in bundle.get("feature_importance", [])[:3]
    ]


def predict_consultation_duration(
    payload: dict[str, Any],
    artifact_path: str | None = None,
) -> dict[str, Any]:
    """Predict consultation duration (minutes), conformal bounds, and explanation."""
    bundle = load_model_bundle(artifact_path)
    priors = bundle["priors"]
    X_row = payload_to_dataframe(
        payload,
        new_patient_prior_min=priors["new_patient_prior_min"],
        return_patient_prior_min=priors["return_patient_prior_min"],
    )

    point = float(np.clip(bundle["point_pipeline"].predict(X_row)[0], 2.0, 60.0))
    q_low = float(np.clip(bundle["quantile_low_pipeline"].predict(X_row)[0], 2.0, 60.0))
    q_high = float(np.clip(bundle["quantile_high_pipeline"].predict(X_row)[0], 2.0, 60.0))
    cqr_adj = float(bundle["cqr_adjustment_min"])

    lower = max(2.0, min(point, q_low - cqr_adj))
    upper = min(60.0, max(point, q_high + cqr_adj))

    factors = _explain_single_prediction(bundle, X_row)
    top_labels = ", ".join(f["label"].lower() for f in factors[:2])
    summary = (
        f"Estimated duration is based on historical consultation patterns and visit characteristics"
        + (f" (key drivers: {top_labels})." if top_labels else ".")
    )

    return {
        "predicted_duration_min": round(point, 2),
        "lower_bound_min": round(lower, 2),
        "upper_bound_min": round(upper, 2),
        "interval_coverage_target": bundle.get("target_coverage", 0.8),
        "model_name": bundle["model_name"],
        "model_version": bundle["model_version"],
        "trained_at": bundle["trained_at"],
        "explanation": {
            "summary": summary,
            "top_factors": factors,
        },
    }
