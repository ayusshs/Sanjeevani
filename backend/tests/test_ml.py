"""ML pipeline tests: dataset loading, schema, inference, missing features, and missing artifact."""

from __future__ import annotations

import pytest

from ml.data_loader import load_hangu_dataset
from ml.feature_schema import ConsultationFeatureInput
from ml.predict import ModelUnavailableError, load_model_bundle, predict_consultation_duration


def test_hangu_dataset_loads_with_expected_schema():
    df, report = load_hangu_dataset()
    assert report["total_records"] == 6637
    assert report["total_sessions"] == 381
    assert "duration_min" in df.columns
    assert df["duration_min"].min() > 0


def test_feature_schema_handles_missing_and_invalid_values():
    parsed = ConsultationFeatureInput.from_dict(
        {"visit_no": None, "gender": "unknown", "address_tier": None, "am_pm": "INVALID"}
    )
    assert parsed.visit_no == 1
    assert parsed.gender == "F"
    assert parsed.address_tier == "Unknown"
    assert parsed.am_pm == "morning"


def test_trained_model_loads_and_predicts_valid_interval():
    bundle = load_model_bundle()
    assert bundle["model_name"]
    res = predict_consultation_duration(
        {
            "visit_no": 1,
            "gender": "F",
            "is_primary_cancer": True,
            "address_tier": "Out of province",
            "am_pm": "afternoon",
        }
    )
    assert 2.0 <= res["predicted_duration_min"] <= 60.0
    assert res["lower_bound_min"] <= res["predicted_duration_min"] <= res["upper_bound_min"]
    assert res["model_version"]
    assert "summary" in res["explanation"]


def test_missing_features_fallback_cleanly():
    res = predict_consultation_duration({})
    assert res["predicted_duration_min"] > 0
    assert res["lower_bound_min"] <= res["upper_bound_min"]


def test_missing_artifact_raises_model_unavailable():
    with pytest.raises(ModelUnavailableError):
        load_model_bundle("ml/models/nonexistent_artifact.joblib")
