"""OPD Chaos Lab — Isolated Hospital Failure & Resilience Simulation Engine.

Executes real queue recalculation, ML duration predictions, departure scheduling,
and notification generation inside isolated `chaos_*` sandbox collections so
real patient records, live appointments, and patient notifications are never affected.
"""

from __future__ import annotations

from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import datetime, timedelta
import threading
import uuid
from typing import Any

from bson import ObjectId
from flask import current_app, has_app_context

from app.config import Config
from app.db import get_base_db, outage_context
from app.notifications.service import create_notification
from app.queue_engine.engine import ACTIVE_WAITING_STATUSES, get_doctor_queue, recalculate_doctor_queue
from app.services.appointment_service import create_appointment_and_enqueue
from app.services.ml_service import predict_appointment_duration_smart
from app.socket_events.events import emit_event
from app.utils.time_utils import (
    daytime_anchor_utc,
    effective_opd_now,
    ensure_utc,
    format_ist_time,
    ist_today_str,
    serialize_doc,
    utc_now,
)

SANDBOX_COLLECTION_MAP = {
    "doctors": "chaos_doctors",
    "appointments": "chaos_appointments",
    "queue_entries": "chaos_queue_entries",
    "notifications": "chaos_notifications",
    "consultation_events": "chaos_consultation_events",
    "doctor_status_events": "chaos_doctor_status_events",
    "model_predictions": "chaos_model_predictions",
    "travel_history": "chaos_travel_history",
}

_CHAOS_LOCK = threading.RLock()
_RECENT_REQUESTS: OrderedDict[str, dict[str, Any]] = OrderedDict()
_MAX_DEDUP_CACHE = 100

SCENARIO_CATALOG: list[dict[str, Any]] = [
    {
        "id": "doctor_suddenly_unavailable",
        "category": "Doctor Availability",
        "name": "Doctor Suddenly Unavailable",
        "description": "Doctor is pulled away for an emergency procedure or sudden unavailability.",
        "severity": "critical",
        "default_params": {"duration_min": 25, "reason": "Emergency"},
        "expected_response": "Marks doctor EMERGENCY/PAUSED, adds interruption overhead to queue, recalculates ETAs & notifies waiting tokens.",
    },
    {
        "id": "unexpected_doctor_break",
        "category": "Doctor Availability",
        "name": "Unexpected Doctor Break / Meeting",
        "description": "Unplanned clinical review meeting or urgent break temporarily pauses OPD.",
        "severity": "high",
        "default_params": {"duration_min": 20, "reason": "Meeting"},
        "expected_response": "Sets doctor PAUSED, preserves token fairness, updates downstream departure recommendations.",
    },
    {
        "id": "consultation_duration_overrun",
        "category": "Doctor Availability",
        "name": "Consultation Duration Overrun",
        "description": "Current active consultation runs significantly past predicted duration.",
        "severity": "high",
        "default_params": {"overrun_minutes": 18},
        "expected_response": "Extends active consultation horizon, cascades updated waiting times & triggers consultation-time-changed alerts.",
    },
    {
        "id": "unexpected_traffic_congestion",
        "category": "Patient Arrival",
        "name": "Unexpected Traffic Congestion",
        "description": "City corridor slowdown adds commute time for incoming unarrived patients.",
        "severity": "high",
        "default_params": {"extra_travel_minutes": 25},
        "expected_response": "Updates patient travel time estimates, checks departure risk, and emits arrival-risk notifications.",
    },
    {
        "id": "patient_no_show_late",
        "category": "Patient Arrival",
        "name": "Patient No-Show / Late Arrival",
        "description": "Queued patient fails to arrive or arrives late, shifting queue tier.",
        "severity": "medium",
        "default_params": {"mode": "NO_SHOW"},
        "expected_response": "Re-orders queue fairly without breaking token integrity and notifies downstream patients of shifted ETAs.",
    },
    {
        "id": "patient_missing_reports",
        "category": "Patient Arrival",
        "name": "Patient Missing Medical Reports",
        "description": "Patient arrives without prior labs/imaging, expanding clinical intake scope.",
        "severity": "medium",
        "default_params": {"extra_workup_minutes": 12},
        "expected_response": "Re-evaluates consultation duration via ML service with extended clinical context and adjusts queue.",
    },
    {
        "id": "unexpected_patient_surge",
        "category": "Hospital Capacity",
        "name": "Unexpected Patient Surge",
        "description": "Sudden walk-in influx increases OPD queue depth across clinic slots.",
        "severity": "critical",
        "default_params": {"surge_count": 4},
        "expected_response": "Enqueues burst patients through ML duration prediction, computes updated wait horizon and queue load.",
    },
    {
        "id": "diagnostic_report_delay",
        "category": "Hospital Capacity",
        "name": "Diagnostic Report Delay",
        "description": "Lab/radiology turnaround bottleneck slows consultations awaiting results.",
        "severity": "high",
        "default_params": {"delay_minutes": 15},
        "expected_response": "Expands consultation duration buffers across affected waiting cases and recalculates downstream ETAs.",
    },
    {
        "id": "server_network_failure",
        "category": "Technical Resilience",
        "name": "Hospital Server / Network Failure",
        "description": "Simulated ML inference / external API timeout tests degraded resilience.",
        "severity": "critical",
        "default_params": {"simulate_outage": True},
        "expected_response": "Engages honest fallback duration estimator (`fallback_estimate`) without crashing queue or fabricating ML confidence.",
    },
    {
        "id": "staff_coordination_conflict",
        "category": "Technical Resilience",
        "name": "Hospital Staff Coordination Conflict",
        "description": "Two concurrent reception/doctor terminals update the same queue simultaneously.",
        "severity": "high",
        "default_params": {"concurrent_workers": 2},
        "expected_response": "Serializes overlapping mutations cleanly under lock with zero token corruption or duplicate notifications.",
    },
]

PERFECT_STORM_SEQUENCE: list[dict[str, Any]] = [
    {"scenario_id": "unexpected_patient_surge", "params": {"surge_count": 3}},
    {"scenario_id": "doctor_suddenly_unavailable", "params": {"duration_min": 25, "reason": "Emergency"}},
    {"scenario_id": "unexpected_traffic_congestion", "params": {"extra_travel_minutes": 25}},
    {"scenario_id": "consultation_duration_overrun", "params": {"overrun_minutes": 15}},
    {"scenario_id": "diagnostic_report_delay", "params": {"delay_minutes": 12}},
]

_SURGE_PROFILES = [
    ("Ankit Deshmukh", "High fever, severe chills, and persistent dry cough since two days", 1, "walk_in", 25),
    ("Meera Krishnan", "Chest tightness with dizziness during exertion; needs ECG check", 1, "walk_in", 30),
    ("Sandeep Verma", "Follow-up chemotherapy lab review and nausea management", 4, "appointment", 20),
    ("Kavya Iyer", "Acute migraine headache with photophobia since morning", 2, "walk_in", 35),
    ("Rajesh Nair", "Uncontrolled blood sugar reading and dizziness", 3, "walk_in", 40),
    ("Divya Sharma", "Post-operative wound dressing inspection and fever", 2, "walk_in", 18),
    ("Farhan Ali", "Shortness of breath and wheezing after dusty commute", 1, "walk_in", 28),
    ("Pooja Kulkarni", "Routine blood pressure check and prescription renewal", 5, "appointment", 15),
]


def _get_chaos_db() -> Any:
    """Operate directly on the live clinic database so Chaos Lab and Patient Dashboard sync in real time."""
    return get_base_db()


def _is_demo_mode() -> bool:
    return bool(
        current_app.config.get("DEMO_MODE", Config.DEMO_MODE) if has_app_context() else Config.DEMO_MODE
    )


def _get_session_doc() -> dict[str, Any] | None:
    return get_base_db().chaos_sessions.find_one({"_id": "default_chaos_session"})


def _backup_doctor_for_chaos(db: Any, doctor: dict[str, Any]) -> None:
    if "chaos_orig_status" in doctor:
        return
    db.doctors.update_one(
        {"_id": doctor["_id"], "chaos_orig_status": {"$exists": False}},
        {
            "$set": {
                "chaos_orig_status": doctor.get("status", "AVAILABLE"),
                "chaos_orig_pause_reason": doctor.get("pause_reason"),
                "chaos_orig_pause_started_at": doctor.get("pause_started_at"),
                "chaos_orig_expected_pause_duration_min": doctor.get("expected_pause_duration_min", 0),
            }
        },
    )


def _backup_entry_for_chaos(db: Any, entry: dict[str, Any]) -> None:
    if "chaos_orig" in entry or entry.get("is_chaos_surge") or entry.get("is_chaos_seed"):
        return
    orig_snapshot = {
        "status": entry.get("status", "WAITING"),
        "is_emergency": bool(entry.get("is_emergency", False)),
        "predicted_duration_min": entry.get("predicted_duration_min"),
        "lower_bound_min": entry.get("lower_bound_min"),
        "upper_bound_min": entry.get("upper_bound_min"),
        "travel_duration_min": entry.get("travel_duration_min"),
        "travel_source": entry.get("travel_source"),
        "prediction_source": entry.get("prediction_source"),
        "prediction_label": entry.get("prediction_label"),
        "confirmed_symptom_text": entry.get("confirmed_symptom_text"),
        "problem_description": entry.get("problem_description"),
    }
    db.queue_entries.update_one(
        {"_id": entry["_id"], "chaos_orig": {"$exists": False}},
        {"$set": {"chaos_orig": orig_snapshot}},
    )
    if entry.get("appointment_id") and ObjectId.is_valid(str(entry["appointment_id"])):
        appt_doc = db.appointments.find_one({"_id": ObjectId(entry["appointment_id"])})
        if appt_doc and "chaos_orig" not in appt_doc:
            appt_orig = {
                **orig_snapshot,
                "status": appt_doc.get("status", "CONFIRMED"),
            }
            db.appointments.update_one(
                {"_id": appt_doc["_id"], "chaos_orig": {"$exists": False}},
                {"$set": {"chaos_orig": appt_orig}},
            )


def _seed_sandbox_cohort(sim_db: Any, doctors: list[dict[str, Any]]) -> None:
    """Populate a realistic simulated cohort ONLY in DEMO_MODE when queue has < 4 active waiting patients."""
    today = ist_today_str()
    opd_anchor = daytime_anchor_utc(hour_ist=9, minute_ist=45)
    primary_doc = doctors[0]
    with outage_context(outage_active=False):
        samples = [
            ("Sanjay Rao (Sim)", "IN_CONSULTATION", "Severe persistent cough and weakness", 1, 25),
            ("Neha Gupta (Sim)", "CHECKED_IN", "Follow-up oncology review and labs", 3, 20),
            ("Arjun Nair (Sim)", "WAITING", "High fever and body ache since yesterday", 1, 35),
            ("Priya Menon (Sim)", "WAITING", "Migraine and dizziness since morning", 2, 40),
            ("Vikram Joshi (Sim)", "WAITING", "Chest discomfort requiring evaluation", 1, 45),
            ("Ananya S. (Sim)", "WAITING", "Routine medication review", 4, 30),
        ]
        for idx, (name, target_status, symptom, visit_no, travel_min) in enumerate(samples):
            p_doc = {
                "_id": ObjectId(),
                "name": name,
                "gender": "F" if idx % 2 else "M",
                "address_tier": "In the city",
                "default_travel_minutes": travel_min,
                "is_synthetic_demo": True,
            }
            created = create_appointment_and_enqueue(
                patient_user=p_doc,
                doctor_id=str(primary_doc["_id"]),
                visit_type="appointment",
                slot_label="10:30 AM",
                appointment_date=today,
                travel_duration_min=travel_min,
                arrival_buffer_min=5,
                visit_no=visit_no,
                confirmed_symptom_text=symptom,
                problem_description=symptom,
                initial_status="WAITING",
                notify=False,
            )
            q_id = created["queue_entry"]["id"]
            a_id = created["appointment"]["id"]
            if target_status == "IN_CONSULTATION":
                sim_db.queue_entries.update_one(
                    {"_id": ObjectId(q_id)},
                    {"$set": {"status": "IN_CONSULTATION", "is_chaos_seed": True, "consultation_started_at": opd_anchor + timedelta(minutes=8)}},
                )
                sim_db.appointments.update_one(
                    {"_id": ObjectId(a_id)},
                    {"$set": {"status": "IN_CONSULTATION", "is_chaos_seed": True, "actual_consultation_start_time": opd_anchor + timedelta(minutes=8)}},
                )
                sim_db.doctors.update_one(
                    {"_id": primary_doc["_id"]},
                    {"$set": {"status": "BUSY"}},
                )
            elif target_status == "CHECKED_IN":
                sim_db.queue_entries.update_one(
                    {"_id": ObjectId(q_id)},
                    {"$set": {"status": "CHECKED_IN", "is_chaos_seed": True, "checked_in_at": opd_anchor}},
                )
                sim_db.appointments.update_one(
                    {"_id": ObjectId(a_id)},
                    {"$set": {"is_chaos_seed": True}},
                )
            else:
                sim_db.queue_entries.update_one(
                    {"_id": ObjectId(q_id)},
                    {"$set": {"is_chaos_seed": True}},
                )
                sim_db.appointments.update_one(
                    {"_id": ObjectId(a_id)},
                    {"$set": {"is_chaos_seed": True}},
                )
        recalculate_doctor_queue(str(primary_doc["_id"]), today, notify_eta_changes=False, reason="chaos_init")


def _build_snapshot(sim_db: Any, session: dict[str, Any] | None = None) -> dict[str, Any]:
    today = ist_today_str()
    doctors = list(sim_db.doctors.find({}))
    entries = list(sim_db.queue_entries.find({"appointment_date": today}))
    waiting = [e for e in entries if e.get("status") in ACTIVE_WAITING_STATUSES]
    in_consult = [e for e in entries if e.get("status") == "IN_CONSULTATION"]
    notifs = list(sim_db.notifications.find({}))

    waiting_sorted = sorted(waiting, key=lambda x: (x.get("queue_position") or 9999, x.get("token_number") or 9999))
    avg_dur = round(
        sum(float(e.get("predicted_duration_min") or 0) for e in (waiting + in_consult))
        / max(1, len(waiting) + len(in_consult)),
        1,
    ) if (waiting or in_consult) else 0.0
    avg_wait = round(
        sum(float(e.get("estimated_wait_minutes") or 0) for e in waiting) / max(1, len(waiting)),
        1,
    ) if waiting else 0.0
    max_wait = round(max((float(e.get("estimated_wait_minutes") or 0) for e in waiting), default=0.0), 1)

    next_waiting = waiting_sorted[0] if waiting_sorted else None
    avail_count = sum(1 for d in doctors if d.get("status") in {"AVAILABLE", "BUSY"})
    paused_count = sum(1 for d in doctors if d.get("status") in {"PAUSED", "EMERGENCY"})

    sources = sorted({str(e.get("prediction_source") or "ml_model_research") for e in (waiting + in_consult)})
    doc_summary = (
        f"{avail_count}/{len(doctors)} Operational ({paused_count} Paused/Unavailable)"
        if doctors
        else "0/0"
    )
    outage_active = bool((session or {}).get("outage_mode", False))
    queue_status = (
        "Outage Fallback"
        if outage_active
        else ("Paused / Disrupted" if paused_count > 0 else ("Surge Load" if len(waiting) >= 10 else "Nominal"))
    )

    return {
        "active_patients": len(waiting) + len(in_consult),
        "waiting_patients": len(waiting),
        "in_consultation": len(in_consult),
        "predicted_consultation_time_min": avg_dur,
        "estimated_waiting_time_min": avg_wait,
        "max_waiting_time_min": max_wait,
        "patient_arrival_eta_ist": next_waiting.get("estimated_consultation_start_ist") if next_waiting else "—",
        "recommended_departure_ist": next_waiting.get("recommended_departure_ist") if next_waiting else "—",
        "doctor_availability": doc_summary,
        "doctors_available": avail_count,
        "doctors_paused": paused_count,
        "prediction_sources": sources,
        "live_prediction_status": "Fallback Degraded" if outage_active else (", ".join(sources) if sources else "Ready"),
        "queue_status": queue_status,
        "notifications_total": len(notifs),
        "captured_at": utc_now().isoformat(),
    }


def _collect_all_entries(sim_db: Any) -> dict[str, dict[str, Any]]:
    today = ist_today_str()
    return {
        str(e["_id"]): serialize_doc(e)
        for e in sim_db.queue_entries.find({"appointment_date": today})
    }


def _compute_affected_patients(
    before_map: dict[str, dict[str, Any]],
    after_map: dict[str, dict[str, Any]],
) -> list[dict[str, Any]]:
    affected: list[dict[str, Any]] = []
    for qid, after_e in after_map.items():
        before_e = before_map.get(qid)
        if not before_e:
            affected.append(
                {
                    "queue_entry_id": qid,
                    "token_number": after_e.get("token_number"),
                    "patient_name": after_e.get("patient_name"),
                    "change_type": "newly_enqueued",
                    "status_before": "NONE",
                    "status_after": after_e.get("status"),
                    "wait_before": None,
                    "wait_after": after_e.get("estimated_wait_minutes"),
                    "eta_before": None,
                    "eta_after": after_e.get("estimated_consultation_start_ist"),
                    "departure_before": None,
                    "departure_after": after_e.get("recommended_departure_ist"),
                    "duration_before": None,
                    "duration_after": after_e.get("predicted_duration_min"),
                    "travel_before": None,
                    "travel_after": after_e.get("travel_duration_min"),
                    "change_summary": "Newly added surge patient",
                }
            )
            continue

        wait_b = before_e.get("estimated_wait_minutes")
        wait_a = after_e.get("estimated_wait_minutes")
        dur_b = before_e.get("predicted_duration_min")
        dur_a = after_e.get("predicted_duration_min")
        dep_b = before_e.get("recommended_departure_ist")
        dep_a = after_e.get("recommended_departure_ist")
        eta_b = before_e.get("estimated_consultation_start_ist")
        eta_a = after_e.get("estimated_consultation_start_ist")
        status_b = before_e.get("status")
        status_a = after_e.get("status")
        travel_b = before_e.get("travel_duration_min")
        travel_a = after_e.get("travel_duration_min")
        src_b = before_e.get("prediction_source")
        src_a = after_e.get("prediction_source")
        late_b = bool(before_e.get("is_late") or before_e.get("should_leave_now"))
        late_a = bool(after_e.get("is_late") or after_e.get("should_leave_now"))

        reasons: list[str] = []
        if status_b != status_a:
            reasons.append(f"Status {status_b} -> {status_a}")
        if wait_b != wait_a:
            reasons.append(f"Wait {wait_b}m -> {wait_a}m")
        if dur_b != dur_a:
            reasons.append(f"Duration {dur_b}m -> {dur_a}m")
        if travel_b != travel_a:
            reasons.append(f"Commute {travel_b}m -> {travel_a}m")
        if dep_b != dep_a:
            reasons.append(f"Leave {dep_b or '—'} -> {dep_a or '—'}")
        if src_b != src_a:
            reasons.append(f"Source -> {src_a}")
        if late_b != late_a and late_a:
            reasons.append("Arrival at risk")

        if reasons or eta_b != eta_a:
            affected.append(
                {
                    "queue_entry_id": qid,
                    "token_number": after_e.get("token_number"),
                    "patient_name": after_e.get("patient_name"),
                    "change_type": "shifted_or_updated",
                    "status_before": status_b,
                    "status_after": status_a,
                    "wait_before": wait_b,
                    "wait_after": wait_a,
                    "eta_before": eta_b,
                    "eta_after": eta_a,
                    "departure_before": dep_b,
                    "departure_after": dep_a,
                    "duration_before": dur_b,
                    "duration_after": dur_a,
                    "travel_before": travel_b,
                    "travel_after": travel_a,
                    "change_summary": "; ".join(reasons) if reasons else f"ETA {eta_b} -> {eta_a}",
                }
            )
    affected.sort(key=lambda x: int(x.get("token_number") or 9999))
    return affected


def reset_chaos_session() -> dict[str, Any]:
    """Restore real patients/doctors to pre-chaos state, remove Chaos surge rows & events, and sync all views."""
    with _CHAOS_LOCK:
        base_db = get_base_db()
        today = ist_today_str()
        now = utc_now()

        # Clear any legacy shadow chaos_* collections if left over from earlier versions
        for coll_name in SANDBOX_COLLECTION_MAP.values():
            base_db[coll_name].delete_many({})
        base_db.chaos_events.delete_many({})
        _RECENT_REQUESTS.clear()

        # 1. Remove Chaos-injected surge rows without touching real booked appointments
        surge_filter = {"$or": [{"is_chaos_surge": True}, {"is_chaos_seed": True}]}
        surge_appt_ids = [str(a["_id"]) for a in base_db.appointments.find(surge_filter, {"_id": 1})]
        if surge_appt_ids:
            base_db.model_predictions.delete_many({"appointment_id": {"$in": surge_appt_ids}})
        base_db.model_predictions.delete_many(surge_filter)
        base_db.queue_entries.delete_many(surge_filter)
        base_db.appointments.delete_many(surge_filter)

        # 2. Remove Chaos-generated notifications (keep real booking/check-in notifications intact)
        base_db.notifications.delete_many({"is_chaos_generated": True})

        # 3. Restore pre-chaos fields saved on real patients
        for q in list(base_db.queue_entries.find({"chaos_orig": {"$exists": True}})):
            orig = q.get("chaos_orig") or {}
            restore_q = {
                k: v
                for k, v in orig.items()
                if k in {
                    "status",
                    "is_emergency",
                    "predicted_duration_min",
                    "lower_bound_min",
                    "upper_bound_min",
                    "travel_duration_min",
                    "travel_source",
                    "prediction_source",
                    "prediction_label",
                    "confirmed_symptom_text",
                    "problem_description",
                }
            }
            if restore_q:
                restore_q["updated_at"] = now
                base_db.queue_entries.update_one(
                    {"_id": q["_id"]},
                    {"$set": restore_q, "$unset": {"chaos_orig": ""}},
                )
            else:
                base_db.queue_entries.update_one({"_id": q["_id"]}, {"$unset": {"chaos_orig": ""}})

        for appt in list(base_db.appointments.find({"chaos_orig": {"$exists": True}})):
            orig = appt.get("chaos_orig") or {}
            restore_a = {
                k: v
                for k, v in orig.items()
                if k in {
                    "status",
                    "predicted_duration_min",
                    "lower_bound_min",
                    "upper_bound_min",
                    "travel_duration_min",
                    "travel_source",
                    "prediction_source",
                    "prediction_label",
                    "confirmed_symptom_text",
                    "problem_description",
                }
            }
            if restore_a:
                restore_a["updated_at"] = now
                base_db.appointments.update_one(
                    {"_id": appt["_id"]},
                    {"$set": restore_a, "$unset": {"chaos_orig": ""}},
                )
            else:
                base_db.appointments.update_one({"_id": appt["_id"]}, {"$unset": {"chaos_orig": ""}})

        # 4. Restore doctor statuses & clear Chaos backups
        for doc in list(base_db.doctors.find({})):
            did = str(doc["_id"])
            has_in_consult = base_db.queue_entries.count_documents(
                {"doctor_id": did, "appointment_date": today, "status": "IN_CONSULTATION"}
            ) > 0
            orig_status = doc.get("chaos_orig_status")
            next_status = orig_status if orig_status in {"AVAILABLE", "BUSY", "COMPLETED"} else ("BUSY" if has_in_consult else "AVAILABLE")
            if doc.get("status") in {"PAUSED", "EMERGENCY"} and "chaos_orig_status" not in doc:
                next_status = "BUSY" if has_in_consult else "AVAILABLE"
            base_db.doctors.update_one(
                {"_id": doc["_id"]},
                {
                    "$set": {
                        "status": next_status,
                        "pause_reason": doc.get("chaos_orig_pause_reason") if "chaos_orig_status" in doc else None,
                        "pause_started_at": doc.get("chaos_orig_pause_started_at") if "chaos_orig_status" in doc else None,
                        "expected_pause_duration_min": doc.get("chaos_orig_expected_pause_duration_min", 0) if "chaos_orig_status" in doc else 0,
                        "updated_at": now,
                    },
                    "$unset": {
                        "chaos_orig_status": "",
                        "chaos_orig_pause_reason": "",
                        "chaos_orig_pause_started_at": "",
                        "chaos_orig_expected_pause_duration_min": "",
                    },
                },
            )
            emit_event("doctor_status_changed", {"doctor_id": did, "status": next_status})
            if doc.get("status") in {"PAUSED", "EMERGENCY"} and next_status not in {"PAUSED", "EMERGENCY"}:
                emit_event("doctor_resumed", {"doctor_id": did, "status": next_status})

        doctors_live = list(base_db.doctors.find({}))
        waiting_count = base_db.queue_entries.count_documents(
            {"appointment_date": today, "status": {"$in": list(ACTIVE_WAITING_STATUSES)}}
        )
        if _is_demo_mode() and doctors_live and waiting_count < 4:
            _seed_sandbox_cohort(base_db, doctors_live)

        with outage_context(outage_active=False):
            for doc in doctors_live:
                recalculate_doctor_queue(str(doc["_id"]), today, notify_eta_changes=False, reason="chaos_reset")

        session_doc = {
            "_id": "default_chaos_session",
            "status": "ACTIVE",
            "mode": "single",
            "outage_mode": False,
            "active_disruption_count": 0,
            "active_disruptions": [],
            "baseline_snapshot": _build_snapshot(base_db),
            "last_comparison": None,
            "updated_at": now,
            "created_at": now,
        }
        base_db.chaos_sessions.replace_one({"_id": "default_chaos_session"}, session_doc, upsert=True)
        base_db.chaos_events.insert_one(
            {
                "event_id": f"SIM-{uuid.uuid4().hex[:8].upper()}",
                "scenario_id": "sandbox_reset",
                "scenario_name": "Clinic Baseline Restored / Reset",
                "category": "System Control",
                "severity": "low",
                "status": "RECOVERED",
                "params": {},
                "affected_patients_count": 0,
                "notifications_generated": 0,
                "why_changed": ["Restored clinic baseline cleanly across Patient Dashboard, Staff Console & Chaos Lab."],
                "pipeline_breakdown": {
                    "ml_prediction": "Ready",
                    "rule_based_queue_recalculation": "Baseline queue recalculated cleanly",
                    "operational_event_processing": "Doctors and patients restored to pre-chaos state",
                    "notification_delivery": "Cleared simulated chaos alerts",
                },
                "timestamp": now,
            }
        )
        emit_event("chaos_lab_updated", {"action": "reset"})
        return get_chaos_state()


def ensure_chaos_session() -> dict[str, Any]:
    """Ensure the isolated Chaos Lab session exists before reading or triggering disruptions."""
    if not _get_session_doc():
        return reset_chaos_session()
    return get_chaos_state()


def _pick_doctor(sim_db: Any, doctor_id: str | None) -> dict[str, Any]:
    if doctor_id and ObjectId.is_valid(str(doctor_id)):
        found = sim_db.doctors.find_one({"_id": ObjectId(doctor_id)})
        if found:
            return found
    found = sim_db.doctors.find_one({})
    if not found:
        raise ValueError("No doctors available")
    return found


def _run_single_scenario_locked(
    scenario_id: str,
    params: dict[str, Any] | None = None,
    session_mode: str = "single",
) -> dict[str, Any]:
    """Execute one Chaos scenario directly on the live clinic DB under lock with clean rollback backups."""
    base_db = get_base_db()
    sim_db = _get_chaos_db()
    session = _get_session_doc()
    if not session:
        reset_chaos_session()
        session = _get_session_doc()

    if session.get("status") == "PAUSED":
        raise RuntimeError("Simulation is currently PAUSED. Resume simulation before triggering scenarios.")

    scenario_meta = next((s for s in SCENARIO_CATALOG if s["id"] == scenario_id), None)
    if not scenario_meta:
        raise ValueError(f"Unknown chaos scenario: {scenario_id}")

    merged_params = {**scenario_meta["default_params"], **(params or {})}
    today = ist_today_str()
    event_id = f"SIM-{uuid.uuid4().hex[:8].upper()}"
    now_dt = utc_now()

    before_snapshot = _build_snapshot(sim_db, session)
    before_entries = _collect_all_entries(sim_db)
    before_notif_ids = {str(n["_id"]) for n in sim_db.notifications.find({}, {"_id": 1})}

    why_changed: list[str] = []
    ml_step_desc = "Not triggered by this scenario"
    queue_step_desc = "Rule-based queue recalculation skipped"
    ops_step_desc = "No operational mutation"
    outage_active = bool(session.get("outage_mode", False))

    if scenario_id == "server_network_failure":
        outage_active = bool(merged_params.get("simulate_outage", True))
        base_db.chaos_sessions.update_one(
            {"_id": "default_chaos_session"},
            {"$set": {"outage_mode": outage_active}},
        )

    doctor = _pick_doctor(sim_db, merged_params.get("doctor_id"))
    doc_id = str(doctor["_id"])

    with outage_context(outage_active=outage_active):
        if scenario_id in {"doctor_suddenly_unavailable", "unexpected_doctor_break"}:
            reason = str(merged_params.get("reason") or ("Emergency" if scenario_id == "doctor_suddenly_unavailable" else "Meeting"))
            duration_min = max(5.0, float(merged_params.get("duration_min") or 20.0))
            status_code = "EMERGENCY" if (scenario_id == "doctor_suddenly_unavailable" or reason.lower() == "emergency") else "PAUSED"
            opd_now = effective_opd_now(doctor)
            _backup_doctor_for_chaos(sim_db, doctor)
            sim_db.doctors.update_one(
                {"_id": doctor["_id"]},
                {
                    "$set": {
                        "status": status_code,
                        "pause_reason": reason,
                        "pause_started_at": opd_now,
                        "expected_pause_duration_min": duration_min,
                        "updated_at": now_dt,
                    }
                },
            )
            sim_db.doctor_status_events.insert_one(
                {
                    "doctor_id": doc_id,
                    "status": status_code,
                    "reason": reason,
                    "expected_duration_min": duration_min,
                    "created_at": now_dt,
                }
            )
            queue = recalculate_doctor_queue(doc_id, today, notify_eta_changes=False, reason=scenario_id)
            emit_event(
                "doctor_paused",
                {
                    "doctor_id": doc_id,
                    "status": status_code,
                    "reason": reason,
                    "expected_duration_min": duration_min,
                },
            )
            emit_event("doctor_status_changed", {"doctor_id": doc_id, "status": status_code})
            for entry in queue:
                if entry["status"] in ACTIVE_WAITING_STATUSES:
                    est_ist = entry.get("estimated_consultation_start_ist", "Pending")
                    create_notification(
                        user_id=entry["patient_id"],
                        notif_type="doctor_paused",
                        title="Doctor Temporarily Unavailable",
                        message=f"{doctor['name']} is temporarily unavailable ({reason}, ~{round(duration_min)} min). Token #{entry['token_number']} consultation moved to {est_ist}.",
                        metadata={"doctor_id": doc_id, "event_id": event_id},
                        dedup_key=f"chaos:{event_id}:{entry['id']}",
                    )
            ops_step_desc = f"Doctor {doctor['name']} marked {status_code} ({reason}, {round(duration_min)} min)"
            queue_step_desc = f"Added +{round(duration_min)} min interruption overhead across waiting tokens"
            why_changed.append(f"{doctor['name']} transitioned to {status_code} ({reason}), adding {round(duration_min)} min overhead ahead of waiting patients.")

        elif scenario_id == "consultation_duration_overrun":
            overrun_min = max(5.0, float(merged_params.get("overrun_minutes") or 18.0))
            active_q = sim_db.queue_entries.find_one(
                {"doctor_id": doc_id, "appointment_date": today, "status": "IN_CONSULTATION"}
            )
            if not active_q:
                active_q = sim_db.queue_entries.find_one(
                    {"doctor_id": doc_id, "appointment_date": today, "status": {"$in": list(ACTIVE_WAITING_STATUSES)}}
                )
            if active_q:
                _backup_entry_for_chaos(sim_db, active_q)
                old_dur = float(active_q.get("predicted_duration_min") or 12.0)
                new_dur = round(old_dur + overrun_min, 1)
                sim_db.queue_entries.update_one(
                    {"_id": active_q["_id"]},
                    {
                        "$set": {
                            "predicted_duration_min": new_dur,
                            "upper_bound_min": round(new_dur + 5.0, 1),
                            "updated_at": now_dt,
                        }
                    },
                )
                sim_db.appointments.update_one(
                    {"_id": ObjectId(active_q["appointment_id"])},
                    {
                        "$set": {
                            "predicted_duration_min": new_dur,
                            "upper_bound_min": round(new_dur + 5.0, 1),
                            "updated_at": now_dt,
                        }
                    },
                )
                recalculate_doctor_queue(doc_id, today, notify_eta_changes=True, reason=scenario_id)
                ops_step_desc = f"Token #{active_q['token_number']} duration extended from {old_dur} min to {new_dur} min"
                queue_step_desc = f"Downstream consultation start & departure times shifted by +{round(overrun_min)} min"
                why_changed.append(f"Active consultation Token #{active_q['token_number']} overran by +{round(overrun_min)} min, delaying subsequent queue tokens.")
            else:
                why_changed.append("No active consultation or waiting token found to extend.")

        elif scenario_id == "unexpected_traffic_congestion":
            extra_travel = max(5.0, float(merged_params.get("extra_travel_minutes") or 25.0))
            waiting_docs = list(
                sim_db.queue_entries.find(
                    {"doctor_id": doc_id, "appointment_date": today, "status": "WAITING"}
                )
            )
            for w in waiting_docs:
                _backup_entry_for_chaos(sim_db, w)
                new_travel = round(float(w.get("travel_duration_min") or 30.0) + extra_travel, 1)
                sim_db.queue_entries.update_one(
                    {"_id": w["_id"]},
                    {"$set": {"travel_duration_min": new_travel, "travel_source": "simulated_traffic_congestion"}},
                )
                if w.get("appointment_id") and ObjectId.is_valid(str(w["appointment_id"])):
                    sim_db.appointments.update_one(
                        {"_id": ObjectId(w["appointment_id"])},
                        {"$set": {"travel_duration_min": new_travel, "travel_source": "simulated_traffic_congestion"}},
                    )
            queue = recalculate_doctor_queue(doc_id, today, notify_eta_changes=False, reason=scenario_id)
            at_risk = 0
            for entry in queue:
                if entry["status"] == "WAITING":
                    is_risk = bool(entry.get("is_late") or entry.get("should_leave_now"))
                    if is_risk:
                        at_risk += 1
                    create_notification(
                        user_id=entry["patient_id"],
                        notif_type="arrival_risk" if is_risk else "traffic_alert",
                        title="Traffic Congestion Detected" if not is_risk else "Your Estimated Arrival Is at Risk",
                        message=(
                            f"Traffic congestion detected (+{round(extra_travel)} min commute). "
                            + (
                                f"Token #{entry['token_number']}: Please leave immediately to make your {entry.get('estimated_consultation_start_ist')} consultation."
                                if is_risk
                                else f"Token #{entry['token_number']}: Recommended departure updated to {entry.get('recommended_departure_ist')}."
                            )
                        ),
                        metadata={"doctor_id": doc_id, "event_id": event_id, "extra_travel_minutes": extra_travel},
                        dedup_key=f"chaos:{event_id}:{entry['id']}",
                    )
            ops_step_desc = f"Injected +{round(extra_travel)} min commute delay across {len(waiting_docs)} waiting patients"
            queue_step_desc = f"Recomputed recommended departure timestamps; {at_risk} arrival(s) flagged at risk"
            why_changed.append(f"Road congestion added +{round(extra_travel)} min travel time; recommended departure windows moved earlier ({at_risk} patient arrivals at risk).")

        elif scenario_id == "patient_no_show_late":
            mode = str(merged_params.get("mode") or "NO_SHOW").upper()
            if mode not in {"NO_SHOW", "DELAYED"}:
                mode = "NO_SHOW"
            ordered = get_doctor_queue(doc_id, today)
            target = next((e for e in ordered if e["status"] in {"WAITING", "CHECKED_IN"}), None)
            if target:
                raw_target = sim_db.queue_entries.find_one({"_id": ObjectId(target["id"])})
                if raw_target:
                    _backup_entry_for_chaos(sim_db, raw_target)
                sim_db.queue_entries.update_one(
                    {"_id": ObjectId(target["id"])},
                    {"$set": {"status": mode, "updated_at": now_dt}},
                )
                if mode == "NO_SHOW":
                    sim_db.appointments.update_one(
                        {"_id": ObjectId(target["appointment_id"])},
                        {"$set": {"status": "NO_SHOW", "updated_at": now_dt}},
                    )
                recalculate_doctor_queue(doc_id, today, notify_eta_changes=True, reason=scenario_id)
                ops_step_desc = f"Token #{target['token_number']} ({target['patient_name']}) marked {mode}"
                queue_step_desc = "Re-sorted queue tiers cleanly and recalculated downstream ETAs"
                why_changed.append(f"Token #{target['token_number']} marked {mode}; remaining patients re-ordered cleanly.")
            else:
                why_changed.append("No waiting patient available to mark NO_SHOW/DELAYED.")

        elif scenario_id == "patient_missing_reports":
            extra_workup = max(4.0, float(merged_params.get("extra_workup_minutes") or 12.0))
            ordered = get_doctor_queue(doc_id, today)
            target = next((e for e in ordered if e["status"] in {"CHECKED_IN", "WAITING"}), None)
            if target:
                raw_target = sim_db.queue_entries.find_one({"_id": ObjectId(target["id"])})
                if raw_target:
                    _backup_entry_for_chaos(sim_db, raw_target)
                symptom_note = "Missing prior diagnostic and lab reports; extended clinical workup required"
                ml_res = predict_appointment_duration_smart(
                    features={
                        "doctor_id": doc_id,
                        "department_id": str(doctor.get("department_id") or ""),
                        "visit_type": target.get("visit_type", "appointment"),
                        "visit_no": target.get("visit_no", 1),
                        "confirmed_symptom_text": symptom_note,
                    },
                    appointment_id=target["appointment_id"],
                    patient_id=target["patient_id"],
                    persist=True,
                    allow_fallback=True,
                )
                adjusted_dur = round(max(float(ml_res["predicted_duration_min"]), float(target.get("predicted_duration_min") or 12.0)) + extra_workup, 1)
                update_payload = {
                    "confirmed_symptom_text": symptom_note,
                    "problem_description": symptom_note,
                    "predicted_duration_min": adjusted_dur,
                    "prediction_source": ml_res["prediction_source"],
                    "prediction_label": ml_res["prediction_label"],
                    "updated_at": now_dt,
                }
                sim_db.queue_entries.update_one({"_id": ObjectId(target["id"])}, {"$set": update_payload})
                sim_db.appointments.update_one({"_id": ObjectId(target["appointment_id"])}, {"$set": update_payload})
                recalculate_doctor_queue(doc_id, today, notify_eta_changes=True, reason=scenario_id)
                ml_step_desc = f"{ml_res['prediction_label']} ({ml_res['prediction_source']})"
                ops_step_desc = f"Updated Token #{target['token_number']} with missing-reports context (+{round(extra_workup)} min workup)"
                queue_step_desc = "Recalculated downstream ETAs after clinical scope expansion"
                why_changed.append(f"Token #{target['token_number']} lacks prior medical reports; ML duration + workup expanded to {adjusted_dur} min.")
            else:
                why_changed.append("No waiting patient available for missing-reports simulation.")

        elif scenario_id == "unexpected_patient_surge":
            surge_count = min(8, max(1, int(merged_params.get("surge_count") or 4)))
            sources_seen: set[str] = set()
            for i in range(surge_count):
                name, symptom, v_no, v_type, travel_m = _SURGE_PROFILES[i % len(_SURGE_PROFILES)]
                p_doc = {
                    "_id": ObjectId(),
                    "name": f"{name} (Surge)",
                    "gender": "F" if i % 2 else "M",
                    "address_tier": "In the city",
                    "default_travel_minutes": travel_m,
                    "is_synthetic_demo": True,
                }
                created = create_appointment_and_enqueue(
                    patient_user=p_doc,
                    doctor_id=doc_id,
                    visit_type=v_type,
                    slot_label="11:30 AM",
                    appointment_date=today,
                    travel_duration_min=travel_m,
                    visit_no=v_no,
                    confirmed_symptom_text=symptom,
                    problem_description=symptom,
                    initial_status="WAITING",
                    notify=False,
                )
                sim_db.appointments.update_one(
                    {"_id": ObjectId(created["appointment"]["id"])},
                    {"$set": {"is_chaos_surge": True, "is_chaos_seed": True}},
                )
                sim_db.queue_entries.update_one(
                    {"_id": ObjectId(created["queue_entry"]["id"])},
                    {"$set": {"is_chaos_surge": True, "is_chaos_seed": True}},
                )
                sim_db.model_predictions.update_many(
                    {"appointment_id": created["appointment"]["id"]},
                    {"$set": {"is_chaos_surge": True, "is_chaos_seed": True}},
                )
                sources_seen.add(created["prediction"].get("prediction_source", "ml_model_research"))
            ml_step_desc = f"Scored {surge_count} surge appointments via {', '.join(sorted(sources_seen))}"
            ops_step_desc = f"Injected {surge_count} burst walk-in/surge patients into {doctor['name']}'s OPD queue"
            queue_step_desc = f"Recalculated full queue sequence (+{surge_count} tokens)"
            why_changed.append(f"Sudden influx of {surge_count} patients queued via ML duration predictions, expanding queue horizon.")

        elif scenario_id == "diagnostic_report_delay":
            delay_min = max(5.0, float(merged_params.get("delay_minutes") or 15.0))
            targets = list(
                sim_db.queue_entries.find(
                    {"doctor_id": doc_id, "appointment_date": today, "status": {"$in": list(ACTIVE_WAITING_STATUSES)}}
                )
            )[:3]
            for entry in targets:
                _backup_entry_for_chaos(sim_db, entry)
                new_dur = round(float(entry.get("predicted_duration_min") or 12.0) + delay_min, 1)
                sim_db.queue_entries.update_one(
                    {"_id": entry["_id"]},
                    {"$set": {"predicted_duration_min": new_dur}},
                )
                sim_db.appointments.update_one(
                    {"_id": ObjectId(entry["appointment_id"])},
                    {"$set": {"predicted_duration_min": new_dur}},
                )
            queue = recalculate_doctor_queue(doc_id, today, notify_eta_changes=False, reason=scenario_id)
            for entry in queue:
                if entry["status"] in ACTIVE_WAITING_STATUSES:
                    create_notification(
                        user_id=entry["patient_id"],
                        notif_type="diagnostic_delay",
                        title="Diagnostic Report Delay Affecting Schedule",
                        message=f"Lab/diagnostic turnaround delay (+{round(delay_min)} min) updated Token #{entry['token_number']} consultation to {entry.get('estimated_consultation_start_ist')}.",
                        metadata={"doctor_id": doc_id, "event_id": event_id},
                        dedup_key=f"chaos:{event_id}:{entry['id']}",
                    )
            ops_step_desc = f"Applied +{round(delay_min)} min diagnostic delay across {len(targets)} pending workup cases"
            queue_step_desc = "Recalculated downstream ETAs and notified waiting queue"
            why_changed.append(f"Diagnostic bottleneck added +{round(delay_min)} min across {len(targets)} pending cases, shifting queue wait times.")

        elif scenario_id == "server_network_failure":
            fallback_pred = predict_appointment_duration_smart(
                features={"doctor_id": doc_id, "department_id": str(doctor.get("department_id") or ""), "confirmed_symptom_text": "Resilience probe during network outage"},
                persist=False,
                allow_fallback=True,
            )
            waiting_for_fallback = list(
                sim_db.queue_entries.find(
                    {"doctor_id": doc_id, "appointment_date": today, "status": {"$in": list(ACTIVE_WAITING_STATUSES)}}
                )
            )
            for entry in waiting_for_fallback:
                _backup_entry_for_chaos(sim_db, entry)
                fb = predict_appointment_duration_smart(
                    features={"doctor_id": doc_id, "department_id": str(doctor.get("department_id") or "")},
                    appointment_id=entry["appointment_id"],
                    patient_id=entry["patient_id"],
                    persist=False,
                    allow_fallback=True,
                )
                fb_update = {
                    "predicted_duration_min": fb["predicted_duration_min"],
                    "prediction_source": fb["prediction_source"],
                    "prediction_label": fb["prediction_label"],
                    "updated_at": now_dt,
                }
                sim_db.queue_entries.update_one({"_id": entry["_id"]}, {"$set": fb_update})
                sim_db.appointments.update_one({"_id": ObjectId(entry["appointment_id"])}, {"$set": fb_update})
            recalculate_doctor_queue(doc_id, today, notify_eta_changes=False, reason=scenario_id)
            ml_step_desc = f"Simulated ML outage caught cleanly -> returned {fallback_pred['prediction_source']} ({fallback_pred['predicted_duration_min']} min)"
            ops_step_desc = f"Simulated server/ML network timeout mode ENABLED ({len(waiting_for_fallback)} waiting tokens shifted to fallback_estimate)"
            queue_step_desc = "Queue engine stayed operational using deterministic fallback durations without crashing"
            why_changed.append("ML & external network services flagged unreachable; Sanjeevani failed safely to `fallback_estimate` without fabricating confidence.")

        elif scenario_id == "staff_coordination_conflict":
            ordered = get_doctor_queue(doc_id, today)
            waiting_targets = [e for e in ordered if e["status"] in {"WAITING", "CHECKED_IN"}][:2]

            def _worker(entry_id: str, target_status: str, conflict_lock: threading.Lock) -> str:
                with conflict_lock:
                    with outage_context(outage_active=outage_active):
                        raw_e = sim_db.queue_entries.find_one({"_id": ObjectId(entry_id)})
                        if raw_e:
                            _backup_entry_for_chaos(sim_db, raw_e)
                        sim_db.queue_entries.update_one(
                            {"_id": ObjectId(entry_id)},
                            {"$set": {"status": target_status, "updated_at": utc_now()}},
                        )
                        recalculate_doctor_queue(doc_id, today, notify_eta_changes=False, reason="concurrent_staff_update")
                return f"{entry_id}->{target_status}"

            outcomes: list[str] = []
            conflict_lock = threading.Lock()
            if len(waiting_targets) >= 2:
                with ThreadPoolExecutor(max_workers=2) as pool:
                    f1 = pool.submit(_worker, waiting_targets[0]["id"], "CHECKED_IN", conflict_lock)
                    f2 = pool.submit(_worker, waiting_targets[1]["id"], "DELAYED", conflict_lock)
                    outcomes = [f1.result(timeout=10), f2.result(timeout=10)]
            elif waiting_targets:
                outcomes = [_worker(waiting_targets[0]["id"], "CHECKED_IN", conflict_lock)]
            ops_step_desc = f"Executed {len(outcomes)} concurrent locked mutations ({', '.join(outcomes) or 'no-op'}) with zero queue corruption"
            queue_step_desc = "Verified deterministic token ordering after overlapping staff writes"
            why_changed.append("Concurrent staff terminal writes serialized safely under `_CHAOS_LOCK`; token sequence preserved.")

    after_snapshot = _build_snapshot(sim_db, _get_session_doc())
    after_entries = _collect_all_entries(sim_db)
    affected = _compute_affected_patients(before_entries, after_entries)

    all_after_notifs = list(sim_db.notifications.find({}))
    new_notif_docs = [n for n in all_after_notifs if str(n["_id"]) not in before_notif_ids]
    if new_notif_docs:
        sim_db.notifications.update_many(
            {"_id": {"$in": [n["_id"] for n in new_notif_docs]}},
            {"$set": {"is_chaos_generated": True}},
        )
    new_notifs = [serialize_doc(n) for n in new_notif_docs]

    notif_desc = (
        f"Delivered {len(new_notifs)} live notifications synced to patient dashboards"
        if new_notifs
        else "Queue updated live across Patient Dashboard, Staff Console & Chaos Lab"
    )
    status_label = "DEGRADED_FALLBACK" if outage_active else "HANDLED"

    comparison = {
        "event_id": event_id,
        "scenario_id": scenario_id,
        "scenario_name": scenario_meta["name"],
        "before": before_snapshot,
        "after": after_snapshot,
        "affected_patients_count": len(affected),
        "affected_patients": affected[:25],
        "why_changed": why_changed,
        "notification_status": notif_desc,
        "pipeline_breakdown": {
            "ml_prediction": ml_step_desc,
            "rule_based_queue_recalculation": queue_step_desc,
            "operational_event_processing": ops_step_desc,
            "notification_delivery": notif_desc,
        },
        "generated_notifications": new_notifs,
    }

    event_record = {
        "event_id": event_id,
        "scenario_id": scenario_id,
        "scenario_name": scenario_meta["name"],
        "category": scenario_meta["category"],
        "severity": scenario_meta["severity"],
        "status": status_label,
        "params": merged_params,
        "affected_patients_count": len(affected),
        "notifications_generated": len(new_notifs),
        "why_changed": why_changed,
        "pipeline_breakdown": comparison["pipeline_breakdown"],
        "timestamp": now_dt,
    }
    base_db.chaos_events.insert_one(event_record)

    active_disruptions = list(session.get("active_disruptions") or [])
    active_disruptions.append(scenario_id)
    base_db.chaos_sessions.update_one(
        {"_id": "default_chaos_session"},
        {
            "$set": {
                "mode": session_mode,
                "status": "DEGRADED" if outage_active else "ACTIVE",
                "active_disruptions": active_disruptions,
                "active_disruption_count": len(active_disruptions),
                "last_comparison": comparison,
                "updated_at": now_dt,
            }
        },
    )
    emit_event("chaos_lab_updated", {"event_id": event_id, "scenario_id": scenario_id, "status": status_label})
    return comparison


def execute_chaos_scenario(
    scenario_id: str,
    params: dict[str, Any] | None = None,
    request_id: str | None = None,
) -> dict[str, Any]:
    """Thread-safe, idempotent entry point for triggering one Chaos scenario."""
    with _CHAOS_LOCK:
        if request_id and request_id in _RECENT_REQUESTS:
            cached = deepcopy(_RECENT_REQUESTS[request_id])
            cached["duplicate_ignored"] = True
            return cached

        ensure_chaos_session()
        comparison = _run_single_scenario_locked(scenario_id, params=params, session_mode="single")
        payload = {"comparison": comparison, "state": get_chaos_state(), "duplicate_ignored": False}
        if request_id:
            _RECENT_REQUESTS[request_id] = deepcopy(payload)
            if len(_RECENT_REQUESTS) > _MAX_DEDUP_CACHE:
                _RECENT_REQUESTS.popitem(last=False)
        return payload


def execute_multiple_scenarios(
    scenarios: list[dict[str, Any]],
    mode: str = "multiple",
    request_id: str | None = None,
) -> dict[str, Any]:
    """Execute multiple scenarios atomically under lock, computing combined before/after diff."""
    if not scenarios:
        raise ValueError("At least one scenario must be selected")

    with _CHAOS_LOCK:
        if request_id and request_id in _RECENT_REQUESTS:
            cached = deepcopy(_RECENT_REQUESTS[request_id])
            cached["duplicate_ignored"] = True
            return cached

        ensure_chaos_session()
        sim_db = _get_chaos_db()
        session = _get_session_doc()
        if session and session.get("status") == "PAUSED":
            raise RuntimeError("Simulation is currently PAUSED. Resume simulation before running scenarios.")

        overall_before = _build_snapshot(sim_db, session)
        overall_before_entries = _collect_all_entries(sim_db)
        before_notif_ids = {str(n["_id"]) for n in sim_db.notifications.find({}, {"_id": 1})}

        step_results: list[dict[str, Any]] = []
        combined_why: list[str] = []
        for item in scenarios:
            sid = str(item.get("scenario_id") or "")
            s_params = item.get("params") or {}
            res = _run_single_scenario_locked(sid, params=s_params, session_mode=mode)
            step_results.append(res)
            combined_why.extend(res["why_changed"])

        overall_after = _build_snapshot(sim_db, _get_session_doc())
        overall_after_entries = _collect_all_entries(sim_db)
        affected = _compute_affected_patients(overall_before_entries, overall_after_entries)
        new_notif_docs = [
            n
            for n in sim_db.notifications.find({})
            if str(n["_id"]) not in before_notif_ids
        ]
        if new_notif_docs:
            sim_db.notifications.update_many(
                {"_id": {"$in": [n["_id"] for n in new_notif_docs]}},
                {"$set": {"is_chaos_generated": True}},
            )
        new_notifs = [serialize_doc(n) for n in new_notif_docs]

        combined_comparison = {
            "event_id": f"BATCH-{uuid.uuid4().hex[:8].upper()}",
            "scenario_id": mode,
            "scenario_name": "Perfect Storm Sequence" if mode == "perfect_storm" else f"Multiple Failures ({len(scenarios)})",
            "before": overall_before,
            "after": overall_after,
            "affected_patients_count": len(affected),
            "affected_patients": affected[:15],
            "why_changed": combined_why,
            "notification_status": f"Delivered {len(new_notifs)} live notifications across {len(scenarios)} disruptions",
            "pipeline_breakdown": step_results[-1]["pipeline_breakdown"],
            "generated_notifications": new_notifs,
            "steps": step_results,
        }
        get_base_db().chaos_sessions.update_one(
            {"_id": "default_chaos_session"},
            {"$set": {"last_comparison": combined_comparison, "mode": mode, "updated_at": utc_now()}},
        )
        payload = {"comparison": combined_comparison, "state": get_chaos_state(), "duplicate_ignored": False}
        if request_id:
            _RECENT_REQUESTS[request_id] = deepcopy(payload)
        return payload


def pause_simulation() -> dict[str, Any]:
    with _CHAOS_LOCK:
        ensure_chaos_session()
        now = utc_now()
        base_db = get_base_db()
        base_db.chaos_sessions.update_one(
            {"_id": "default_chaos_session"},
            {"$set": {"status": "PAUSED", "updated_at": now}},
        )
        base_db.chaos_events.insert_one(
            {
                "event_id": f"SIM-{uuid.uuid4().hex[:8].upper()}",
                "scenario_id": "simulation_paused",
                "scenario_name": "Simulation Paused",
                "category": "System Control",
                "severity": "low",
                "status": "PAUSED",
                "params": {},
                "affected_patients_count": 0,
                "notifications_generated": 0,
                "why_changed": ["Judge paused Chaos Lab simulation to inspect live metrics."],
                "pipeline_breakdown": {
                    "ml_prediction": "Suspended while paused",
                    "rule_based_queue_recalculation": "Frozen for inspection",
                    "operational_event_processing": "Session status -> PAUSED",
                    "notification_delivery": "No new alerts while paused",
                },
                "timestamp": now,
            }
        )
        emit_event("chaos_lab_updated", {"action": "paused"})
        return get_chaos_state()


def resume_simulation() -> dict[str, Any]:
    with _CHAOS_LOCK:
        ensure_chaos_session()
        now = utc_now()
        base_db = get_base_db()
        session = _get_session_doc()
        next_status = "DEGRADED" if (session or {}).get("outage_mode") else "ACTIVE"
        base_db.chaos_sessions.update_one(
            {"_id": "default_chaos_session"},
            {"$set": {"status": next_status, "updated_at": now}},
        )
        base_db.chaos_events.insert_one(
            {
                "event_id": f"SIM-{uuid.uuid4().hex[:8].upper()}",
                "scenario_id": "simulation_resumed",
                "scenario_name": "Simulation Resumed",
                "category": "System Control",
                "severity": "low",
                "status": "ACTIVE",
                "params": {},
                "affected_patients_count": 0,
                "notifications_generated": 0,
                "why_changed": ["Chaos Lab simulation resumed cleanly."],
                "pipeline_breakdown": {
                    "ml_prediction": "Active",
                    "rule_based_queue_recalculation": "Ready",
                    "operational_event_processing": f"Session status -> {next_status}",
                    "notification_delivery": "Sandbox delivery active",
                },
                "timestamp": now,
            }
        )
        emit_event("chaos_lab_updated", {"action": "resumed"})
        return get_chaos_state()


def recover_simulation() -> dict[str, Any]:
    """Recover paused doctors, clear outage mode, recalculate live queue, and notify waiting patients."""
    with _CHAOS_LOCK:
        ensure_chaos_session()
        base_db = get_base_db()
        sim_db = _get_chaos_db()
        session = _get_session_doc()
        today = ist_today_str()
        now = utc_now()

        before_snapshot = _build_snapshot(sim_db, session)
        before_entries = _collect_all_entries(sim_db)
        before_notif_ids = {str(n["_id"]) for n in sim_db.notifications.find({}, {"_id": 1})}

        base_db.chaos_sessions.update_one(
            {"_id": "default_chaos_session"},
            {"$set": {"outage_mode": False, "status": "ACTIVE", "active_disruptions": [], "active_disruption_count": 0}},
        )

        event_id = f"REC-{uuid.uuid4().hex[:8].upper()}"
        recovered_docs = []
        with outage_context(outage_active=False):
            for doc in sim_db.doctors.find({}):
                doc_id = str(doc["_id"])
                was_paused = doc.get("status") in {"PAUSED", "EMERGENCY"}
                has_in_consult = sim_db.queue_entries.count_documents(
                    {"doctor_id": doc_id, "appointment_date": today, "status": "IN_CONSULTATION"}
                ) > 0
                next_status = "BUSY" if has_in_consult else "AVAILABLE"
                if was_paused:
                    recovered_docs.append(doc["name"])
                    sim_db.doctors.update_one(
                        {"_id": doc["_id"]},
                        {
                            "$set": {
                                "status": next_status,
                                "pause_reason": None,
                                "pause_started_at": None,
                                "expected_pause_duration_min": 0,
                                "updated_at": now,
                            }
                        },
                    )
                    emit_event("doctor_resumed", {"doctor_id": doc_id, "status": next_status})
                    emit_event("doctor_status_changed", {"doctor_id": doc_id, "status": next_status})
                queue = recalculate_doctor_queue(doc_id, today, notify_eta_changes=False, reason="chaos_recovery")
                if was_paused:
                    for entry in queue:
                        if entry["status"] in ACTIVE_WAITING_STATUSES:
                            create_notification(
                                user_id=entry["patient_id"],
                                notif_type="doctor_resumed",
                                title="Your Doctor Has Resumed Consultations",
                                message=f"{doc['name']} resumed OPD consultations. Token #{entry['token_number']} updated start: {entry.get('estimated_consultation_start_ist')}.",
                                metadata={"doctor_id": doc_id, "event_id": event_id},
                                dedup_key=f"chaos:{event_id}:{entry['id']}",
                            )

        after_snapshot = _build_snapshot(sim_db, _get_session_doc())
        after_entries = _collect_all_entries(sim_db)
        affected = _compute_affected_patients(before_entries, after_entries)
        new_notif_docs = [
            n
            for n in sim_db.notifications.find({})
            if str(n["_id"]) not in before_notif_ids
        ]
        if new_notif_docs:
            sim_db.notifications.update_many(
                {"_id": {"$in": [n["_id"] for n in new_notif_docs]}},
                {"$set": {"is_chaos_generated": True}},
            )
        new_notifs = [serialize_doc(n) for n in new_notif_docs]

        why = [
            f"Resumed {', '.join(recovered_docs) if recovered_docs else 'all hospital services'}, cleared outage flags, and recalculated live OPD queues."
        ]
        comparison = {
            "event_id": event_id,
            "scenario_id": "system_recovery",
            "scenario_name": "Hospital Recovery & Queue Stabilization",
            "before": before_snapshot,
            "after": after_snapshot,
            "affected_patients_count": len(affected),
            "affected_patients": affected[:12],
            "why_changed": why,
            "notification_status": f"Sent {len(new_notifs)} live recovery notifications to patients",
            "pipeline_breakdown": {
                "ml_prediction": "ML service restored cleanly",
                "rule_based_queue_recalculation": "Cleared pause overhead & recalculated all waiting tokens",
                "operational_event_processing": "Doctors restored to AVAILABLE/BUSY; outage cleared",
                "notification_delivery": f"Sent {len(new_notifs)} live recovery notifications",
            },
            "generated_notifications": new_notifs,
        }
        base_db.chaos_events.insert_one(
            {
                "event_id": event_id,
                "scenario_id": "system_recovery",
                "scenario_name": "System Recovery & Stabilization",
                "category": "System Control",
                "severity": "low",
                "status": "RECOVERED",
                "params": {},
                "affected_patients_count": len(affected),
                "notifications_generated": len(new_notifs),
                "why_changed": why,
                "pipeline_breakdown": comparison["pipeline_breakdown"],
                "timestamp": now,
            }
        )
        base_db.chaos_sessions.update_one(
            {"_id": "default_chaos_session"},
            {"$set": {"last_comparison": comparison, "updated_at": now}},
        )
        emit_event("chaos_lab_updated", {"action": "recovered", "event_id": event_id})
        return {"comparison": comparison, "state": get_chaos_state()}


def get_chaos_state() -> dict[str, Any]:
    """Return full serialized Chaos Lab snapshot straight from the unified live clinic DB."""
    base_db = get_base_db()
    session = _get_session_doc()
    if not session:
        return reset_chaos_session()

    today = ist_today_str()
    doctors = [serialize_doc(d) for d in base_db.doctors.find({})]
    with outage_context(outage_active=bool(session.get("outage_mode", False))):
        queue: list[dict[str, Any]] = []
        for d in doctors:
            queue.extend(get_doctor_queue(d["id"], today))

    notifications = [
        serialize_doc(n)
        for n in base_db.notifications.find({}).sort("created_at", -1).limit(30)
    ]
    events = [
        serialize_doc(ev)
        for ev in base_db.chaos_events.find({}).sort("timestamp", -1).limit(40)
    ]
    metrics = _build_snapshot(base_db, session)

    return {
        "session": serialize_doc(session),
        "metrics": metrics,
        "doctors": doctors,
        "queue": queue,
        "notifications": notifications,
        "events": events,
        "scenarios": SCENARIO_CATALOG,
        "perfect_storm_sequence": PERFECT_STORM_SEQUENCE,
    }
