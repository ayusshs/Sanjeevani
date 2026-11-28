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

        # Built frontend SPA is served when frontend/dist exists
        spa = real_client.get("/")
        assert spa.status_code == 200
        assert b"Sanjeevani" in spa.data
