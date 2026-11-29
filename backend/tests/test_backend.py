"""Comprehensive backend tests covering ML, queue engine, location travel, duplicate booking guard, pause/resume, and notifications."""

from __future__ import annotations

import pytest

from app.factory import create_app
from app.services.travel_service import calculate_departure_recommendation
from app.utils.time_utils import daytime_anchor_utc


@pytest.fixture()
def client():
    from app.config import Config

    class DemoTestConfig(Config):
        DEMO_MODE = True
        AUTO_BOOTSTRAP_CLINIC = True

    app = create_app(config_class=DemoTestConfig, force_mock_db=True, seed_on_start=True)
    app.config["TESTING"] = True
    with app.test_client() as test_client:
        yield test_client


def _login(client, email: str, password: str = "Demo@123") -> dict:
    res = client.post("/api/auth/login", json={"email": email, "password": password})
    assert res.status_code == 200
    return res.get_json()


def test_departure_formula_and_late_flag():
    start = daytime_anchor_utc(11, 45)
    now = daytime_anchor_utc(10, 30)
    dep = calculate_departure_recommendation(
        predicted_consultation_start=start,
        travel_duration_min=40,
        arrival_buffer_min=5,
        reference_now=now,
    )
    assert dep["predicted_consultation_start_ist"] == "11:45 AM"
    assert dep["recommended_departure_ist"] == "11:00 AM"
    assert dep["minutes_until_departure"] == 30.0
    assert dep["is_late"] is False

    late_now = daytime_anchor_utc(11, 5)
    late_dep = calculate_departure_recommendation(
        predicted_consultation_start=start,
        travel_duration_min=40,
        arrival_buffer_min=5,
        reference_now=late_now,
    )
    assert late_dep["is_late"] is True


def test_demo_story_ananya_token_10_patients_ahead_and_deterministic(client):
    p_login = _login(client, "patient@sanjeevani.demo")
    hdrs = {"Authorization": f"Bearer {p_login['access_token']}"}
    appts = client.get("/api/appointments", headers=hdrs).get_json()["appointments"]
    assert len(appts) == 1
    ananya = appts[0]
    assert ananya["token_number"] == 10
    q = ananya["queue_entry"]
    assert q["status"] == "WAITING"
    assert q["patients_ahead"] == 8
    assert q["travel_duration_min"] == 40.0
    assert q["arrival_buffer_min"] == 5

    est_ist = q["estimated_consultation_start_ist"]
    assert est_ist.endswith("AM") or est_ist.startswith("12:") or est_ist.startswith("1:")

    q1 = client.get(f"/api/queue?doctor_id={ananya['doctor_id']}").get_json()["queue"]
    q2 = client.get(f"/api/queue?doctor_id={ananya['doctor_id']}").get_json()["queue"]
    assert [x["token_number"] for x in q1] == [x["token_number"] for x in q2]


def test_location_estimate_does_not_fabricate_live_traffic(client):
    res = client.post(
        "/api/travel/estimate",
        json={"origin_lat": 12.9698, "origin_lng": 77.7500},
    )
    assert res.status_code == 200
    data = res.get_json()
    assert data["uses_live_traffic"] is False
    assert data["distance_km"] > 0
    assert data["routing_available"] is False
    assert data["travel_duration_min"] is None


def test_duplicate_booking_prevention_and_cancellation_cleanup(client):
    p_login = _login(client, "patient@sanjeevani.demo")
    hdrs = {"Authorization": f"Bearer {p_login['access_token']}"}
    appts = client.get("/api/appointments", headers=hdrs).get_json()["appointments"]
    ananya_appt = appts[0]
    doc_id = ananya_appt["doctor_id"]

    # Booking a second active appointment with the same doctor today is prevented
    dup = client.post(
        "/api/appointments",
        json={"doctor_id": doc_id, "slot_label": "12:15 PM"},
        headers=hdrs,
    )
    assert dup.status_code == 409

    # Cancel Ananya's appointment -> departure recommendation cleared
    del_res = client.delete(f"/api/appointments/{ananya_appt['id']}", headers=hdrs)
    assert del_res.status_code == 200

    cancelled = client.get(f"/api/appointments/{ananya_appt['id']}", headers=hdrs).get_json()["appointment"]
    assert cancelled["status"] == "CANCELLED"
    assert cancelled["queue_entry"]["queue_position"] is None
    assert cancelled["queue_entry"]["patients_ahead"] is None
    assert cancelled["queue_entry"]["recommended_departure_ist"] is None


def test_pause_resume_emergency_and_no_duplicate_notifications(client):
    p_login = _login(client, "patient@sanjeevani.demo")
    p_hdrs = {"Authorization": f"Bearer {p_login['access_token']}"}
    appts = client.get("/api/appointments", headers=p_hdrs).get_json()["appointments"]
    doc_id = appts[0]["doctor_id"]
    ananya_q_id = appts[0]["queue_entry"]["id"]
    wait_before = appts[0]["queue_entry"]["estimated_wait_minutes"]

    doc_login = _login(client, "doctor.kavita@sanjeevani.demo")
    d_hdrs = {"Authorization": f"Bearer {doc_login['access_token']}"}

    pause1 = client.post(
        f"/api/doctors/{doc_id}/pause",
        json={"reason": "Meeting", "expected_duration_min": 20},
        headers=d_hdrs,
    )
    assert pause1.status_code == 200
    paused_q = pause1.get_json()["queue"]
    ananya_paused = next(e for e in paused_q if e["token_number"] == 10)
    assert ananya_paused["estimated_wait_minutes"] > wait_before + 15.0

    notifs_after_1 = client.get("/api/notifications", headers=p_hdrs).get_json()["notifications"]
    pause_notifs = [n for n in notifs_after_1 if n["type"] == "doctor_paused"]
    assert len(pause_notifs) == 1
    assert ananya_paused["estimated_consultation_start_ist"] in pause_notifs[0]["message"]

    # Repeated identical pause must not create duplicate notification
    client.post(
        f"/api/doctors/{doc_id}/pause",
        json={"reason": "Meeting", "expected_duration_min": 20},
        headers=d_hdrs,
    )
    notifs_after_2 = client.get("/api/notifications", headers=p_hdrs).get_json()["notifications"]
    assert len([n for n in notifs_after_2 if n["type"] == "doctor_paused"]) == 1

    # Resume -> recalculated and notified
    resume_res = client.post(f"/api/doctors/{doc_id}/resume", headers=d_hdrs)
    assert resume_res.status_code == 200
    notifs_after_res = client.get("/api/notifications", headers=p_hdrs).get_json()["notifications"]
    assert len([n for n in notifs_after_res if n["type"] == "doctor_resumed"]) == 1

    # Emergency priority moves Token #10 to front of waiting queue
    em_res = client.patch(
        f"/api/queue/{ananya_q_id}/status",
        json={"status": "EMERGENCY"},
        headers=d_hdrs,
    )
    assert em_res.status_code == 200
    em_q = em_res.get_json()["queue"]
    ananya_em = next(e for e in em_q if e["token_number"] == 10)
    assert ananya_em["queue_position"] == 1
    assert ananya_em["patients_ahead"] == 1


def test_checkin_preserves_fair_token_order_and_hides_departure(client):
    p_login = _login(client, "patient@sanjeevani.demo")
    p_hdrs = {"Authorization": f"Bearer {p_login['access_token']}"}
    appts = client.get("/api/appointments", headers=p_hdrs).get_json()["appointments"]
    ananya_q_id = appts[0]["queue_entry"]["id"]

    chk = client.post(f"/api/queue/{ananya_q_id}/check-in", headers=p_hdrs)
    assert chk.status_code == 200
    updated_q = chk.get_json()["queue_entry"]
    # Checking in early must NOT jump ahead of Tokens #3..#9
    assert updated_q["status"] == "CHECKED_IN"
    assert updated_q["patients_ahead"] == 8
    assert updated_q["recommended_departure_ist"] is None


def test_real_operational_mode_bootstraps_clinic_without_synthetic_patients():
    from app.config import Config
    from app.db import get_db

    class RealModeConfig(Config):
        DEMO_MODE = False
        AUTO_BOOTSTRAP_CLINIC = True
        SERVE_FRONTEND = True

    app = create_app(config_class=RealModeConfig, force_mock_db=True, seed_on_start=True)
    app.config["TESTING"] = True
    with app.test_client() as real_client:
        db = get_db()
        assert db.hospitals.count_documents({}) == 1
        assert db.doctors.count_documents({}) == 2
        # Zero synthetic patients seeded in real operational mode
        assert db.appointments.count_documents({}) == 0
        assert db.users.count_documents({"role": "patient"}) == 0

        health = real_client.get("/api/health").get_json()
        assert health["demo_mode"] is False
        assert health["ml"]["model_available"] is True
        assert health["ml"]["active_strategy"] in {"hangu_research_ml_model", "historical_average", "adaptive_ml_model"}

        analytics = real_client.get("/api/analytics/overview").get_json()
        assert analytics["data_label"] == "Live hospital operational metrics"

        # Built frontend SPA is served when frontend/dist exists
        spa = real_client.get("/")
        assert spa.status_code == 200
        assert b"Sanjeevani" in spa.data


def test_symptom_privacy_and_consultation_actual_timestamps(client):
    from datetime import timedelta
    from bson import ObjectId
    from app.db import get_db
    from app.utils.time_utils import ensure_utc, utc_now

    # Register fresh patient in demo mode and book with confirmed symptom text
    reg = client.post(
        "/api/auth/register",
        json={"name": "Riya Verma", "email": "riya.test@sanjeevani.demo", "password": "Password@123"},
    )
    assert reg.status_code == 201
    p_hdrs = {"Authorization": f"Bearer {reg.get_json()['access_token']}"}
    doctors = client.get("/api/doctors").get_json()["doctors"]
    doc_id = doctors[1]["id"]

    created = client.post(
        "/api/appointments",
        json={
            "doctor_id": doc_id,
            "slot_label": "11:30 AM",
            "visit_type": "appointment",
            "visit_no": 1,
            "problem_description": "Persistent fever and cough since 3 days",
            "confirmed_symptom_text": "Persistent fever and cough since 3 days",
        },
        headers=p_hdrs,
    )
    assert created.status_code == 201
    appt = created.get_json()["appointment"]
    assert appt["confirmed_symptom_text"] == "Persistent fever and cough since 3 days"
    assert appt["actual_consultation_start_time"] is None
    assert appt["actual_consultation_end_time"] is None
    assert appt["prediction_source"] in {
        "ml_model",
        "ml_model_research",
        "doctor_historical_average",
        "department_historical_average",
        "clinic_historical_average",
        "fallback_estimate",
    }

    # Public/another-patient queue view must redact private symptom text
    pub_q = client.get(f"/api/queue?doctor_id={doc_id}").get_json()["queue"]
    assert any(item["appointment_id"] == appt["id"] for item in pub_q)
    for item in pub_q:
        assert "confirmed_symptom_text" not in item
        assert "problem_description" not in item

    # Authorized doctor DOES see patient's confirmed symptom text
    doc_login = _login(client, "doctor.kavita@sanjeevani.demo")
    d_hdrs = {"Authorization": f"Bearer {doc_login['access_token']}"}
    doc_q = client.get(f"/api/queue?doctor_id={doc_id}", headers=d_hdrs).get_json()["queue"]
    riya_entry = next(item for item in doc_q if item["appointment_id"] == appt["id"])
    assert riya_entry["confirmed_symptom_text"] == "Persistent fever and cough since 3 days"

    # Check Riya in first, complete any existing active consultation if needed, then start Riya's consultation
    client.post(f"/api/queue/{riya_entry['id']}/check-in", headers=p_hdrs)
    client.post(f"/api/doctors/{doc_id}/complete-consultation", headers=d_hdrs)
    start_res = client.post(
        f"/api/doctors/{doc_id}/start-consultation",
        json={"queue_entry_id": riya_entry["id"]},
        headers=d_hdrs,
    )
    assert start_res.status_code == 200
    db = get_db()
    started_doc = db.appointments.find_one({"_id": ObjectId(appt["id"])})
    assert started_doc["actual_consultation_start_time"] is not None

    # Simulate 14 minutes elapsed before completing consultation using the active entry's anchor
    started_q = db.queue_entries.find_one({"_id": ObjectId(riya_entry["id"])})
    simulated_start = ensure_utc(started_q["consultation_started_at"]) - timedelta(minutes=14)
    db.appointments.update_one(
        {"_id": ObjectId(appt["id"])},
        {"$set": {"actual_consultation_start_time": simulated_start}},
    )
    db.queue_entries.update_one(
        {"_id": ObjectId(riya_entry["id"])},
        {"$set": {"consultation_started_at": simulated_start}},
    )

    comp_res = client.post(f"/api/doctors/{doc_id}/complete-consultation", headers=d_hdrs)
    assert comp_res.status_code == 200
    completed_doc = db.appointments.find_one({"_id": ObjectId(appt["id"])})
    assert completed_doc["status"] == "COMPLETED"
    assert completed_doc["actual_consultation_end_time"] is not None
    assert 13.5 <= completed_doc["actual_duration_min"] <= 15.0
    assert ensure_utc(completed_doc["actual_consultation_end_time"]) > ensure_utc(
        completed_doc["actual_consultation_start_time"]
    )


def test_audio_transcription_endpoint_handles_missing_key_and_validation(client):
    import io

    p_login = _login(client, "patient@sanjeevani.demo")
    p_hdrs = {"Authorization": f"Bearer {p_login['access_token']}"}

    # Missing file -> 400
    res_missing = client.post("/api/appointments/transcribe-audio", headers=p_hdrs)
    assert res_missing.status_code == 400

    # Valid audio without OPENAI_API_KEY configured -> honest unavailable message (no fake transcript)
    res_no_key = client.post(
        "/api/appointments/transcribe-audio",
        data={"audio": (io.BytesIO(b"RIFFfakewebmdata"), "voice.webm")},
        content_type="multipart/form-data",
        headers=p_hdrs,
    )
    assert res_no_key.status_code == 200
    payload = res_no_key.get_json()
    assert payload["transcription_available"] is False
    assert payload["transcript"] == ""


def test_cold_start_hierarchy_and_adaptive_retrain_endpoint(client, tmp_path):
    from datetime import datetime, timedelta, timezone
    from bson import ObjectId
    from app.db import get_db
    from app.services.ml_service import predict_appointment_duration_smart

    db = get_db()
    doctors = list(db.doctors.find())
    doc_id = str(doctors[0]["_id"])
    dept_id = str(doctors[0]["department_id"])

    # Point adaptive paths into isolated tmp_path so workspace isn't mutated
    client.application.config["ADAPTIVE_MODEL_PATH"] = str(tmp_path / "adaptive.joblib")
    client.application.config["ADAPTIVE_METADATA_PATH"] = str(tmp_path / "adaptive_meta.json")

    # 1. Insert 4 valid completed consultations for doctor -> uses doctor_historical_average
    t0 = datetime(2026, 11, 20, 10, 0, tzinfo=timezone.utc)
    for idx in range(4):
        db.appointments.insert_one(
            {
                "_id": ObjectId(),
                "patient_id": ObjectId(),
                "doctor_id": doc_id,
                "department_id": dept_id,
                "visit_type": "appointment",
                "visit_no": 1,
                "status": "COMPLETED",
                "confirmed_symptom_text": "Routine migraine follow up",
                "actual_consultation_start_time": t0 + timedelta(hours=idx),
                "actual_consultation_end_time": t0 + timedelta(hours=idx, minutes=16),
                "is_synthetic_demo": False,
            }
        )

    with client.application.app_context():
        hist_pred = predict_appointment_duration_smart(
            features={
                "doctor_id": doc_id,
                "department_id": dept_id,
                "confirmed_symptom_text": "Headache since morning",
            },
            persist=False,
        )
        assert hist_pred["prediction_source"] == "historical_average"
        assert hist_pred["predicted_duration_min"] == 16.0

    # 2. Insert 20 more valid records -> patient forbidden from triggering retrain, doctor allowed -> switches to ml_model
    for idx in range(4, 26):
        is_long = idx % 2 == 0
        db.appointments.insert_one(
            {
                "_id": ObjectId(),
                "patient_id": ObjectId(),
                "doctor_id": doc_id,
                "department_id": dept_id,
                "visit_type": "appointment",
                "visit_no": 1 if is_long else 2,
                "status": "COMPLETED",
                "confirmed_symptom_text": (
                    "Severe chest pain breathless cardiac check" if is_long else "Quick skin rash check"
                ),
                "actual_consultation_start_time": t0 + timedelta(hours=idx),
                "actual_consultation_end_time": t0 + timedelta(hours=idx, minutes=20 if is_long else 8),
                "is_synthetic_demo": False,
            }
        )

    p_login = _login(client, "patient@sanjeevani.demo")
    p_hdrs = {"Authorization": f"Bearer {p_login['access_token']}"}
    assert client.post("/api/predictions/retrain", json={"force": True, "sync": True}, headers=p_hdrs).status_code == 403

    doc_login = _login(client, "doctor.kavita@sanjeevani.demo")
    d_hdrs = {"Authorization": f"Bearer {doc_login['access_token']}"}
    rt = client.post("/api/predictions/retrain", json={"force": True, "sync": True}, headers=d_hdrs)
    assert rt.status_code == 200
    rt_data = rt.get_json()
    assert rt_data["result"]["trained"] is True

    # Smart prediction now serves ml_model
    pred_res = client.post(
        "/api/predictions/wait-time",
        json={
            "doctor_id": doc_id,
            "confirmed_symptom_text": "Severe chest pain breathless",
        },
    )
    assert pred_res.status_code == 200
    assert pred_res.get_json()["prediction_source"] == "ml_model"


def test_invalid_numeric_inputs_return_400_instead_of_500(client):
    p_login = _login(client, "patient@sanjeevani.demo")
    p_hdrs = {"Authorization": f"Bearer {p_login['access_token']}"}
    d_login = _login(client, "doctor.kavita@sanjeevani.demo")
    d_hdrs = {"Authorization": f"Bearer {d_login['access_token']}"}

    doctors = client.get("/api/doctors").get_json()["doctors"]
    doc_id = doctors[1]["id"]

    # Create valid appointment to test PATCH numeric validation
    created = client.post(
        "/api/appointments",
        json={"doctor_id": doc_id, "slot_label": "10:00 AM", "visit_no": 1},
        headers=p_hdrs,
    )
    assert created.status_code == 201
    appt_id = created.get_json()["appointment"]["id"]

    bad_patch = client.patch(
        f"/api/appointments/{appt_id}",
        json={"travel_duration_min": "abc"},
        headers=p_hdrs,
    )
    assert bad_patch.status_code == 400

    bad_pause = client.post(
        f"/api/doctors/{doc_id}/pause",
        json={"reason": "Meeting", "expected_duration_min": "invalid"},
        headers=d_hdrs,
    )
    assert bad_pause.status_code == 400

    bad_wait = client.post(
        "/api/predictions/wait-time",
        json={"doctor_id": doc_id, "visit_no": "NaN-bad"},
    )
    assert bad_wait.status_code == 400

    bad_dep = client.post(
        "/api/predictions/departure-time",
        json={
            "predicted_consultation_start": "2026-11-29T10:30:00Z",
            "arrival_buffer_min": "not-an-int",
        },
    )
    assert bad_dep.status_code == 400


def test_different_patient_accounts_get_unique_incrementing_tokens_and_mine_filter(client):
    doctors = client.get("/api/doctors").get_json()["doctors"]
    doc_id = doctors[1]["id"]

    reg_a = client.post(
        "/api/auth/register",
        json={"name": "Account Alpha", "email": "alpha@sanjeevani.demo", "password": "Password@123"},
    )
    reg_b = client.post(
        "/api/auth/register",
        json={"name": "Account Beta", "email": "beta@sanjeevani.demo", "password": "Password@123"},
    )
    assert reg_a.status_code == 201 and reg_b.status_code == 201
    hdr_a = {"Authorization": f"Bearer {reg_a.get_json()['access_token']}"}
    hdr_b = {"Authorization": f"Bearer {reg_b.get_json()['access_token']}"}

    book_a = client.post("/api/appointments", json={"doctor_id": doc_id, "slot_label": "10:00 AM"}, headers=hdr_a)
    book_b = client.post("/api/appointments", json={"doctor_id": doc_id, "slot_label": "10:30 AM"}, headers=hdr_b)
    assert book_a.status_code == 201 and book_b.status_code == 201
    tok_a = book_a.get_json()["queue_entry"]["token_number"]
    tok_b = book_b.get_json()["queue_entry"]["token_number"]
    assert tok_b == tok_a + 1

    # Each patient sees only their own booking via ?mine=1
    mine_a = client.get("/api/appointments?mine=1", headers=hdr_a).get_json()["appointments"]
    mine_b = client.get("/api/appointments?mine=1", headers=hdr_b).get_json()["appointments"]
    assert len(mine_a) == 1 and mine_a[0]["token_number"] == tok_a
    assert len(mine_b) == 1 and mine_b[0]["token_number"] == tok_b

    # Doctor requesting ?mine=1 does NOT receive other patients' bookings on Patient Dashboard
    d_hdr = {"Authorization": f"Bearer {_login(client, 'doctor.kavita@sanjeevani.demo')['access_token']}"}
    doc_mine = client.get("/api/appointments?mine=1", headers=d_hdr).get_json()["appointments"]
    assert doc_mine == []
