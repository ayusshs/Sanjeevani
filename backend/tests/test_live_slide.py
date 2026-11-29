"""Tests for read-only /api/live-slide/state and real inference audit recording."""

from __future__ import annotations

import json
import pytest


@pytest.fixture()
def slide_client():
    from app.config import Config
    from app.factory import create_app

    class SlideTestConfig(Config):
        DEMO_MODE = True
        AUTO_BOOTSTRAP_CLINIC = True

    app = create_app(config_class=SlideTestConfig, force_mock_db=True, seed_on_start=True)
    app.config["TESTING"] = True
    with app.test_client() as test_client:
        yield test_client


def test_live_slide_is_read_only_and_reflects_real_actions(slide_client):
    from app.config import Config
    from app.db import get_db

    db = get_db()
    preds_before = db.model_predictions.count_documents({})
    appts_before = db.appointments.count_documents({})
    meta_before = db.model_metadata.count_documents({})

    # Calling /api/live-slide/state repeatedly must NEVER insert or mutate records
    r1 = slide_client.get("/api/live-slide/state")
    assert r1.status_code == 200
    r2 = slide_client.get("/api/live-slide/state")
    assert r2.status_code == 200
    assert db.model_predictions.count_documents({}) == preds_before
    assert db.appointments.count_documents({}) == appts_before
    assert db.model_metadata.count_documents({}) == meta_before

    data = r2.get_json()
    assert data["system_status"]["model_status"] == "Loaded"
    assert len(data["queue_timeline"]) > 0

    # Pending visits must not invent actual_duration_min
    pending = [p for p in data["accuracy_series"] if p["status"] != "COMPLETED"]
    assert len(pending) > 0
    for pt in pending:
        assert pt["actual_duration_min"] is None
        assert pt["abs_error_min"] is None

    # Offline evaluation matches saved model_metadata.json
    with open(Config.ML_METADATA_PATH, "r", encoding="utf-8") as f:
        saved_meta = json.load(f)
    assert data["offline_evaluation"]["mae"] == saved_meta["selected_model_metrics"]["test"]["mae"]
    assert len(data["offline_evaluation"]["baseline_comparison"]) == len(saved_meta["model_comparison"])

    # Real booking in the main app creates a PRED-* record & updates /api/live-slide/state immediately
    reg = slide_client.post(
        "/api/auth/register",
        json={"name": "Live Judge Demo", "email": "live.judge@sanjeevani.demo", "password": "Password@123"},
    )
    assert reg.status_code == 201
    p_hdrs = {"Authorization": f"Bearer {reg.get_json()['access_token']}"}
    doc_id = data["selected_doctor"]["id"]

    book = slide_client.post(
        "/api/appointments",
        json={
            "doctor_id": doc_id,
            "slot_label": "11:45 AM",
            "visit_type": "appointment",
            "visit_no": 1,
            "problem_description": "Fever and fatigue",
            "confirmed_symptom_text": "Fever and fatigue",
        },
        headers=p_hdrs,
    )
    assert book.status_code == 201
    assert db.model_predictions.count_documents({}) == preds_before + 1

    # No sensitive symptom text leaks into live-slide state
    after = slide_client.get(f"/api/live-slide/state?doctor_id={doc_id}").get_json()
    latest_pred = after["latest_pipeline_action"]["prediction"]
    assert latest_pred["prediction_id"].startswith("PRED-")
    assert latest_pred["inference_latency_ms"] >= 0.0
    assert "confirmed_symptom_text" not in (latest_pred.get("input_features") or {})

    # Doctor completing consultation records actual duration & updates observed MAE cleanly
    doc_login = slide_client.post(
        "/api/auth/login", json={"email": "doctor.kavita@sanjeevani.demo", "password": "Demo@123"}
    ).get_json()
    d_hdrs = {"Authorization": f"Bearer {doc_login['access_token']}"}
    comp = slide_client.post(f"/api/doctors/{doc_id}/complete-consultation", headers=d_hdrs)
    assert comp.status_code == 200

    after_comp = slide_client.get(f"/api/live-slide/state?doctor_id={doc_id}").get_json()
    completed_pts = [p for p in after_comp["accuracy_series"] if p["status"] == "COMPLETED" and p["actual_duration_min"] is not None]
    assert len(completed_pts) >= 1
    assert after_comp["observed_metrics"]["completed_count"] >= 1
    assert after_comp["observed_metrics"]["observed_mae"] is not None
