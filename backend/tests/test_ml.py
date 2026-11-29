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


def test_adaptive_record_extraction_filters_invalid_demo_and_outliers():
    from datetime import datetime, timedelta, timezone
    from ml.adaptive_model import extract_valid_completed_records

    t0 = datetime(2026, 11, 20, 9, 0, tzinfo=timezone.utc)
    docs = [
        # Valid completed consultation (18 min)
        {
            "_id": "1",
            "doctor_id": "d1",
            "department_id": "dep1",
            "status": "COMPLETED",
            "confirmed_symptom_text": "High fever and headache for two days",
            "actual_consultation_start_time": t0,
            "actual_consultation_end_time": t0 + timedelta(minutes=18),
            "is_synthetic_demo": False,
        },
        # Synthetic demo row -> excluded
        {
            "_id": "2",
            "doctor_id": "d1",
            "status": "COMPLETED",
            "confirmed_symptom_text": "Demo row",
            "actual_consultation_start_time": t0,
            "actual_consultation_end_time": t0 + timedelta(minutes=12),
            "is_synthetic_demo": True,
        },
        # Cancelled -> excluded
        {
            "_id": "3",
            "doctor_id": "d1",
            "status": "CANCELLED",
            "actual_consultation_start_time": t0,
            "actual_consultation_end_time": t0 + timedelta(minutes=10),
        },
        # Negative duration -> excluded
        {
            "_id": "4",
            "doctor_id": "d1",
            "status": "COMPLETED",
            "actual_consultation_start_time": t0 + timedelta(minutes=10),
            "actual_consultation_end_time": t0,
        },
        # Extreme outlier (> 180 min) -> excluded
        {
            "_id": "5",
            "doctor_id": "d1",
            "status": "COMPLETED",
            "actual_consultation_start_time": t0,
            "actual_consultation_end_time": t0 + timedelta(minutes=240),
        },
    ]

    valid = extract_valid_completed_records(docs)
    assert len(valid) == 1
    assert valid.iloc[0]["duration_min"] == 18.0
    assert valid.iloc[0]["symptom_text"] == "high fever and headache for two days"


def test_adaptive_training_and_prediction_with_symptom_signal(tmp_path):
    from datetime import datetime, timedelta, timezone
    from ml.adaptive_model import predict_with_adaptive_model, train_adaptive_model

    model_path = tmp_path / "adaptive.joblib"
    meta_path = tmp_path / "adaptive_meta.json"

    # Under threshold -> does not train
    res_small = train_adaptive_model([], model_path=str(model_path), metadata_path=str(meta_path), min_records=20)
    assert res_small["trained"] is False

    base_time = datetime(2026, 11, 1, 9, 0, tzinfo=timezone.utc)
    records = []
    for idx in range(30):
        is_complex = idx % 2 == 0
        dur = 22.0 if is_complex else 7.0
        symptom = (
            "Severe chest pain dizziness breathless ECG evaluation required"
            if is_complex
            else "Quick prescription refill normal checkup"
        )
        start = base_time + timedelta(hours=idx)
        records.append(
            {
                "_id": f"rec-{idx}",
                "doctor_id": "doc-1" if is_complex else "doc-2",
                "department_id": "dep-cardio" if is_complex else "dep-gen",
                "visit_type": "appointment",
                "visit_no": 1 if is_complex else 3,
                "status": "COMPLETED",
                "confirmed_symptom_text": symptom,
                "actual_consultation_start_time": start,
                "actual_consultation_end_time": start + timedelta(minutes=dur),
                "is_synthetic_demo": False,
            }
        )

    trained = train_adaptive_model(
        records,
        model_path=str(model_path),
        metadata_path=str(meta_path),
        min_records=20,
    )
    assert trained["trained"] is True
    assert trained["record_count"] == 30
    assert trained["validation_mae"] < 4.0
    assert model_path.exists()

    complex_pred = predict_with_adaptive_model(
        model_path,
        {
            "doctor_id": "doc-1",
            "department_id": "dep-cardio",
            "confirmed_symptom_text": "Severe chest pain dizziness ECG evaluation",
            "visit_no": 1,
        },
        {},
    )
    simple_pred = predict_with_adaptive_model(
        model_path,
        {
            "doctor_id": "doc-2",
            "department_id": "dep-gen",
            "confirmed_symptom_text": "Quick prescription refill normal checkup",
            "visit_no": 3,
        },
        {},
    )
    assert complex_pred is not None and simple_pred is not None
    assert complex_pred["predicted_duration_min"] > simple_pred["predicted_duration_min"] + 5.0

    # Retraining again creates rollback backup
    retrained = train_adaptive_model(
        records,
        model_path=str(model_path),
        metadata_path=str(meta_path),
        min_records=20,
    )
    assert retrained["trained"] is True
    assert (tmp_path / "adaptive.prev.joblib").exists()


def test_adaptive_training_succeeds_without_symptom_text(tmp_path):
    from datetime import datetime, timedelta, timezone
    from ml.adaptive_model import predict_with_adaptive_model, train_adaptive_model

    model_path = tmp_path / "adaptive_notext.joblib"
    meta_path = tmp_path / "adaptive_notext_meta.json"
    base_time = datetime(2026, 11, 2, 9, 0, tzinfo=timezone.utc)
    records = [
        {
            "_id": f"notext-{idx}",
            "doctor_id": "doc-1" if idx % 2 == 0 else "doc-2",
            "department_id": "dep-1",
            "visit_type": "appointment",
            "visit_no": "invalid" if idx == 0 else 1,
            "status": "COMPLETED",
            "confirmed_symptom_text": "",
            "actual_consultation_start_time": base_time + timedelta(hours=idx),
            "actual_consultation_end_time": base_time + timedelta(hours=idx, minutes=14 if idx % 2 == 0 else 9),
            "is_synthetic_demo": False,
        }
        for idx in range(24)
    ]

    trained = train_adaptive_model(
        records,
        model_path=str(model_path),
        metadata_path=str(meta_path),
        min_records=20,
    )
    assert trained["trained"] is True
    pred = predict_with_adaptive_model(
        model_path,
        {"doctor_id": "doc-1", "department_id": "dep-1", "confirmed_symptom_text": ""},
        {},
    )
    assert pred is not None
    assert pred["predicted_duration_min"] >= 1.0
