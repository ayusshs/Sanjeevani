"""Comprehensive tests for OPD Chaos Lab isolated sandbox stress-testing engine."""

from __future__ import annotations

import pytest


@pytest.fixture()
def chaos_client():
    from app.config import Config
    from app.factory import create_app

    class ChaosTestConfig(Config):
        DEMO_MODE = True
        AUTO_BOOTSTRAP_CLINIC = True

    app = create_app(config_class=ChaosTestConfig, force_mock_db=True, seed_on_start=True)
    app.config["TESTING"] = True
    with app.test_client() as test_client:
        yield test_client


def _login(client, email: str, password: str = "Demo@123") -> dict[str, str]:
    res = client.post("/api/auth/login", json={"email": email, "password": password})
    assert res.status_code == 200
    return {"Authorization": f"Bearer {res.get_json()['access_token']}"}


def test_chaos_lab_role_authorization_and_state_catalog(chaos_client):
    # Unauthenticated & patient blocked
    assert chaos_client.get("/api/chaos/state").status_code == 401
    p_hdrs = _login(chaos_client, "patient@sanjeevani.demo")
    assert chaos_client.get("/api/chaos/state", headers=p_hdrs).status_code == 403
    assert (
        chaos_client.post(
            "/api/chaos/trigger",
            json={"scenario_id": "doctor_suddenly_unavailable"},
            headers=p_hdrs,
        ).status_code
        == 403
    )

    # Admin accesses full catalog & sandbox state
    a_hdrs = _login(chaos_client, "admin@sanjeevani.demo")
    state_res = chaos_client.get("/api/chaos/state", headers=a_hdrs)
    assert state_res.status_code == 200
    data = state_res.get_json()
    assert len(data["scenarios"]) == 10
    assert {s["category"] for s in data["scenarios"]} == {
        "Doctor Availability",
        "Patient Arrival",
        "Hospital Capacity",
        "Technical Resilience",
    }
    assert len(data["perfect_storm_sequence"]) == 5
    assert data["metrics"]["active_patients"] > 0


def test_all_ten_scenarios_sync_live_and_reset_restores_real_baseline(chaos_client):
    from app.db import get_base_db

    base_db = get_base_db()
    real_appt_count_before = base_db.appointments.count_documents({})
    real_notif_count_before = base_db.notifications.count_documents({})
    real_doc_statuses_before = {str(d["_id"]): d["status"] for d in base_db.doctors.find({})}

    a_hdrs = _login(chaos_client, "admin@sanjeevani.demo")
    p_hdrs = _login(chaos_client, "patient@sanjeevani.demo")
    before_ananya = chaos_client.get("/api/appointments?mine=1", headers=p_hdrs).get_json()["appointments"][0]
    before_wait = before_ananya["queue_entry"]["estimated_wait_minutes"]

    state = chaos_client.get("/api/chaos/state", headers=a_hdrs).get_json()
    scenario_ids = [s["id"] for s in state["scenarios"]]

    for sid in scenario_ids:
        res = chaos_client.post(
            "/api/chaos/trigger",
            json={"scenario_id": sid, "request_id": f"req-{sid}"},
            headers=a_hdrs,
        )
        assert res.status_code == 200, f"Scenario {sid} failed: {res.get_json()}"
        payload = res.get_json()
        assert payload["duplicate_ignored"] is False
        comp = payload["comparison"]
        assert comp["event_id"].startswith("SIM-")
        assert comp["pipeline_breakdown"]["ml_prediction"]
        assert comp["pipeline_breakdown"]["rule_based_queue_recalculation"]
        assert comp["pipeline_breakdown"]["operational_event_processing"]
        assert comp["pipeline_breakdown"]["notification_delivery"]
        if sid in {
            "doctor_suddenly_unavailable",
            "unexpected_doctor_break",
            "consultation_duration_overrun",
            "unexpected_traffic_congestion",
            "patient_no_show_late",
            "patient_missing_reports",
            "unexpected_patient_surge",
            "diagnostic_report_delay",
            "server_network_failure",
            "staff_coordination_conflict",
        }:
            assert comp["affected_patients_count"] > 0, f"Expected affected_patients > 0 for {sid}"
            assert len(comp["affected_patients"]) == min(comp["affected_patients_count"], len(comp["affected_patients"]))
            assert comp["affected_patients"][0].get("change_summary")

    # Duplicate request_id safely deduplicated
    dup_res = chaos_client.post(
        "/api/chaos/trigger",
        json={"scenario_id": "doctor_suddenly_unavailable", "request_id": "req-doctor_suddenly_unavailable"},
        headers=a_hdrs,
    )
    assert dup_res.status_code == 200
    assert dup_res.get_json()["duplicate_ignored"] is True

    # Chaos triggers actually propagated live to Patient Dashboard (wait changed & live notifications created)
    during_ananya = chaos_client.get("/api/appointments?mine=1", headers=p_hdrs).get_json()["appointments"][0]
    assert during_ananya["queue_entry"]["estimated_wait_minutes"] != before_wait
    assert base_db.notifications.count_documents({}) > real_notif_count_before

    # Reset cleanly removes surge/chaos mutations & notifications and restores original real appointments + doctor statuses
    reset_res = chaos_client.post("/api/chaos/reset", headers=a_hdrs)
    assert reset_res.status_code == 200
    assert base_db.appointments.count_documents({}) == real_appt_count_before
    assert base_db.notifications.count_documents({}) == real_notif_count_before
    real_doc_statuses_after = {str(d["_id"]): d["status"] for d in base_db.doctors.find({})}
    assert real_doc_statuses_after == real_doc_statuses_before


def test_multiple_failures_perfect_storm_pause_resume_recover_and_reset(chaos_client):
    a_hdrs = _login(chaos_client, "admin@sanjeevani.demo")

    # Multiple failures
    multi_res = chaos_client.post(
        "/api/chaos/run-multiple",
        json={
            "scenarios": [
                {"scenario_id": "unexpected_doctor_break", "params": {"duration_min": 20}},
                {"scenario_id": "unexpected_traffic_congestion", "params": {"extra_travel_minutes": 30}},
            ]
        },
        headers=a_hdrs,
    )
    assert multi_res.status_code == 200
    multi_comp = multi_res.get_json()["comparison"]
    assert multi_comp["affected_patients_count"] > 0
    assert multi_comp["after"]["estimated_waiting_time_min"] > multi_comp["before"]["estimated_waiting_time_min"]

    # Pause blocks triggers cleanly -> Resume unlocks
    pause_res = chaos_client.post("/api/chaos/pause", headers=a_hdrs)
    assert pause_res.status_code == 200
    assert pause_res.get_json()["state"]["session"]["status"] == "PAUSED"
    blocked = chaos_client.post(
        "/api/chaos/trigger",
        json={"scenario_id": "unexpected_patient_surge"},
        headers=a_hdrs,
    )
    assert blocked.status_code == 409

    resume_res = chaos_client.post("/api/chaos/resume", headers=a_hdrs)
    assert resume_res.status_code == 200
    assert resume_res.get_json()["state"]["session"]["status"] == "ACTIVE"

    # Perfect Storm 5-stage sequence
    storm_res = chaos_client.post("/api/chaos/perfect-storm", json={}, headers=a_hdrs)
    assert storm_res.status_code == 200
    storm_comp = storm_res.get_json()["comparison"]
    assert len(storm_comp["steps"]) == 5
    assert storm_comp["after"]["active_patients"] > storm_comp["before"]["active_patients"]

    # Recovery heals paused doctors and generates doctor_resumed notifications
    rec_res = chaos_client.post("/api/chaos/recover", headers=a_hdrs)
    assert rec_res.status_code == 200
    rec_data = rec_res.get_json()
    assert rec_data["comparison"]["after"]["doctors_paused"] == 0
    assert any("Resumed" in n["title"] for n in rec_data["comparison"]["generated_notifications"])

    # Full reset returns clean baseline
    reset_res = chaos_client.post("/api/chaos/reset", headers=a_hdrs)
    assert reset_res.status_code == 200
    reset_state = reset_res.get_json()["state"]
    assert reset_state["session"]["active_disruption_count"] == 0
    assert reset_state["session"]["outage_mode"] is False


def test_chaos_lab_syncs_new_live_bookings_without_token_collisions(chaos_client):
    a_hdrs = _login(chaos_client, "admin@sanjeevani.demo")
    init_state = chaos_client.get("/api/chaos/state", headers=a_hdrs).get_json()
    doc_id = init_state["doctors"][0]["id"]

    # Register & book a brand-new real patient AFTER Chaos Lab has already initialized
    reg = chaos_client.post(
        "/api/auth/register",
        json={"name": "Live Sync Patient", "email": "livesync@sanjeevani.demo", "password": "Password@123"},
    )
    assert reg.status_code == 201
    p_hdrs = {"Authorization": f"Bearer {reg.get_json()['access_token']}"}
    booked = chaos_client.post(
        "/api/appointments",
        json={"doctor_id": doc_id, "slot_label": "11:00 AM", "confirmed_symptom_text": "High fever"},
        headers=p_hdrs,
    )
    assert booked.status_code == 201
    real_token = booked.get_json()["queue_entry"]["token_number"]

    # Chaos Lab state immediately syncs the new live patient with zero duplicate token numbers
    synced = chaos_client.get("/api/chaos/state", headers=a_hdrs).get_json()
    doc_entries = [q for q in synced["queue"] if q["doctor_id"] == doc_id]
    assert any(q["patient_name"] == "Live Sync Patient" and q["token_number"] == real_token for q in doc_entries)
    tokens = [q["token_number"] for q in doc_entries]
    assert len(tokens) == len(set(tokens))


def test_real_mode_has_no_fake_sim_data_and_syncs_tokens_everywhere():
    from app.config import Config
    from app.factory import create_app

    class RealModeConfig(Config):
        DEMO_MODE = False
        AUTO_BOOTSTRAP_CLINIC = True

    app = create_app(config_class=RealModeConfig, force_mock_db=True, seed_on_start=True)
    app.config["TESTING"] = True
    with app.test_client() as client:
        a_hdrs = _login(client, "admin@sanjeevani.demo")
        empty_chaos = client.get("/api/chaos/state", headers=a_hdrs).get_json()
        assert empty_chaos["queue"] == []
        assert empty_chaos["metrics"]["active_patients"] == 0

        doc_id = empty_chaos["doctors"][0]["id"]
        reg_1 = client.post(
            "/api/auth/register",
            json={"name": "Patient One", "email": "p1@sanjeevani.demo", "password": "Password@123"},
        )
        reg_2 = client.post(
            "/api/auth/register",
            json={"name": "Patient Two", "email": "p2@sanjeevani.demo", "password": "Password@123"},
        )
        h1 = {"Authorization": f"Bearer {reg_1.get_json()['access_token']}"}
        h2 = {"Authorization": f"Bearer {reg_2.get_json()['access_token']}"}

        b1 = client.post("/api/appointments", json={"doctor_id": doc_id, "slot_label": "10:00 AM"}, headers=h1).get_json()
        b2 = client.post("/api/appointments", json={"doctor_id": doc_id, "slot_label": "10:30 AM"}, headers=h2).get_json()
        assert b1["queue_entry"]["token_number"] == 1
        assert b2["queue_entry"]["token_number"] == 2

        # All views reflect the exact same token numbers (1 & 2) with zero fake entries
        public_q = client.get(f"/api/queue?doctor_id={doc_id}").get_json()["queue"]
        live_slide = client.get(f"/api/live-slide/state?doctor_id={doc_id}").get_json()
        chaos_state = client.get("/api/chaos/state", headers=a_hdrs).get_json()

        assert [(q["token_number"], q["patient_name"]) for q in public_q] == [(1, "Patient One"), (2, "Patient Two")]
        assert [q["token_number"] for q in live_slide["queue_timeline"]] == [1, 2]
        assert [(q["token_number"], q["patient_name"]) for q in chaos_state["queue"]] == [(1, "Patient One"), (2, "Patient Two")]

        # Triggering Chaos Lab disruption immediately updates Patient One's dashboard wait time & notifications
        p1_before = client.get("/api/appointments?mine=1", headers=h1).get_json()["appointments"][0]
        chaos_res = client.post(
            "/api/chaos/trigger",
            json={"scenario_id": "doctor_suddenly_unavailable", "params": {"doctor_id": doc_id, "duration_min": 25}},
            headers=a_hdrs,
        )
        assert chaos_res.status_code == 200
        p1_after = client.get("/api/appointments?mine=1", headers=h1).get_json()["appointments"][0]
        p1_notifs = client.get("/api/notifications", headers=h1).get_json()["notifications"]
        assert p1_after["queue_entry"]["estimated_wait_minutes"] > p1_before["queue_entry"]["estimated_wait_minutes"]
        assert any("Doctor Temporarily Unavailable" in n["title"] for n in p1_notifs)

        # Reset restores Patient One back cleanly without deleting their booking
        assert client.post("/api/chaos/reset", headers=a_hdrs).status_code == 200
        p1_reset = client.get("/api/appointments?mine=1", headers=h1).get_json()["appointments"]
        assert len(p1_reset) == 1
        assert p1_reset[0]["queue_entry"]["token_number"] == 1
        assert p1_reset[0]["queue_entry"]["estimated_wait_minutes"] <= p1_before["queue_entry"]["estimated_wait_minutes"] + 0.5
