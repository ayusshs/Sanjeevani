"""Deterministic, real-time OPD queue calculation engine (separate from ML model)."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from bson import ObjectId

from app.config import Config
from app.db import get_db
from app.notifications.service import create_notification
from app.services.travel_service import calculate_departure_recommendation
from app.socket_events.events import emit_event
from app.utils.time_utils import (
    IST,
    effective_opd_now,
    ensure_utc,
    format_ist_time,
    ist_today_str,
    serialize_doc,
)

ACTIVE_WAITING_STATUSES = {"EMERGENCY", "CHECKED_IN", "WAITING", "DELAYED"}
TERMINAL_STATUSES = {"COMPLETED", "NO_SHOW", "CANCELLED"}


def _priority_sort_key(entry: dict[str, Any]) -> tuple[int, int, int, str]:
    """Order queue entries fairly: EMERGENCY > active token order (CHECKED_IN/WAITING) > DELAYED.

    Checking in confirms arrival at the hospital without jumping ahead of earlier tokens.
    """
    status = entry.get("status", "WAITING")
    if status == "EMERGENCY" or entry.get("is_emergency"):
        tier = 0
    elif status in {"CHECKED_IN", "WAITING"}:
        tier = 1
    else:
        tier = 2
    token = int(entry.get("token_number") or 9999)
    created = str(entry.get("created_at") or "")
    return (tier, 0 if entry.get("is_emergency") else 1, token, created)


def compute_pause_overhead_minutes(doctor: dict[str, Any], now: datetime) -> float:
    """Compute remaining expected interruption overhead when a doctor is paused or in emergency."""
    status = doctor.get("status", "AVAILABLE")
    if status not in {"PAUSED", "EMERGENCY"}:
        return 0.0

    pause_started = ensure_utc(doctor.get("pause_started_at")) or now
    expected_dur = float(doctor.get("expected_pause_duration_min") or 15.0)
    elapsed = max(0.0, (now - pause_started).total_seconds() / 60.0)
    remaining = expected_dur - elapsed
    return round(max(remaining, 5.0), 2) if elapsed >= expected_dur else round(max(remaining, 2.0), 2)


def recalculate_doctor_queue(
    doctor_id: str,
    appointment_date: str | None = None,
    notify_eta_changes: bool = True,
    reason: str = "queue_update",
) -> list[dict[str, Any]]:
    """Recalculate patient-wise ETAs, patients_ahead, and departure times for a doctor."""
    db = get_db()
    target_date = appointment_date or ist_today_str()
    doc_oid = ObjectId(doctor_id) if ObjectId.is_valid(str(doctor_id)) else doctor_id
    doctor = db.doctors.find_one({"_id": doc_oid})
    if not doctor:
        return []

    today_ist = ist_today_str()
    if target_date > today_ist:
        # Future-date bookings start from 09:30 AM IST on that appointment date
        year, month, day = map(int, target_date.split("-"))
        now = datetime(year, month, day, 9, 30, tzinfo=IST).astimezone(ensure_utc(doctor.get("created_at")).tzinfo)
    else:
        now = effective_opd_now(doctor)
    entries = list(
        db.queue_entries.find(
            {"doctor_id": str(doctor["_id"]), "appointment_date": target_date}
        )
    )

    in_consult = [e for e in entries if e.get("status") == "IN_CONSULTATION"]
    waiting = [e for e in entries if e.get("status") in ACTIVE_WAITING_STATUSES]
    waiting.sort(key=_priority_sort_key)

    cursor_time = now
    lower_cursor = now
    upper_cursor = now

    for active in in_consult:
        started_at = ensure_utc(active.get("consultation_started_at")) or now
        elapsed_min = max(0.0, (now - started_at).total_seconds() / 60.0)
        pred_min = float(active.get("predicted_duration_min") or 12.0)
        low_min = float(active.get("lower_bound_min") or max(3.0, pred_min - 4.0))
        high_min = float(active.get("upper_bound_min") or pred_min + 5.0)

        rem_point = max(1.0, pred_min - elapsed_min)
        rem_low = max(1.0, low_min - elapsed_min)
        rem_high = max(2.0, high_min - elapsed_min)

        cursor_time += timedelta(minutes=rem_point)
        lower_cursor += timedelta(minutes=rem_low)
        upper_cursor += timedelta(minutes=rem_high)

        db.queue_entries.update_one(
            {"_id": active["_id"]},
            {
                "$set": {
                    "queue_position": 0,
                    "patients_ahead": 0,
                    "estimated_wait_minutes": 0.0,
                    "remaining_duration_min": round(rem_point, 1),
                    "estimated_consultation_start": started_at,
                    "estimated_consultation_start_ist": format_ist_time(started_at),
                    "recommended_departure_time": None,
                    "recommended_departure_ist": None,
                    "minutes_until_departure": None,
                    "should_leave_now": False,
                    "is_late": False,
                    "updated_at": now,
                }
            },
        )

    pause_overhead = compute_pause_overhead_minutes(doctor, now)
    if pause_overhead > 0:
        cursor_time += timedelta(minutes=pause_overhead)
        lower_cursor += timedelta(minutes=max(1.0, pause_overhead * 0.8))
        upper_cursor += timedelta(minutes=pause_overhead * 1.25)

    updated_entries: list[dict[str, Any]] = []
    threshold = Config.ETA_NOTIFICATION_THRESHOLD_MIN
    active_in_room = len(in_consult)

    for idx, entry in enumerate(waiting, start=1):
        prev_start = ensure_utc(entry.get("estimated_consultation_start"))
        prev_leave_now = bool(entry.get("should_leave_now", False))
        est_start = cursor_time
        est_lower_start = lower_cursor
        est_upper_start = upper_cursor
        wait_minutes = round(max(0.0, (est_start - now).total_seconds() / 60.0), 1)
        patients_ahead = active_in_room + (idx - 1)

        pred_dur = float(entry.get("predicted_duration_min") or 12.0)
        low_dur = float(entry.get("lower_bound_min") or max(3.0, pred_dur - 4.0))
        high_dur = float(entry.get("upper_bound_min") or pred_dur + 5.0)

        travel_min = float(entry.get("travel_duration_min") or 30.0)
        buffer_min = int(entry.get("arrival_buffer_min") or Config.DEFAULT_ARRIVAL_BUFFER_MIN)
        travel_source = entry.get("travel_source") or "patient_provided"
        is_checked_in = entry.get("status") == "CHECKED_IN"

        dep = calculate_departure_recommendation(
            predicted_consultation_start=est_start,
            travel_duration_min=travel_min,
            arrival_buffer_min=buffer_min,
            travel_source=travel_source,
            reference_now=now,
        )

        update_fields = {
            "queue_position": idx,
            "patients_ahead": patients_ahead,
            "estimated_wait_minutes": wait_minutes,
            "estimated_consultation_start": est_start,
            "estimated_consultation_start_ist": format_ist_time(est_start),
            "eta_lower_start": est_lower_start,
            "eta_lower_start_ist": format_ist_time(est_lower_start),
            "eta_upper_start": est_upper_start,
            "eta_upper_start_ist": format_ist_time(est_upper_start),
            "recommended_departure_time": None if is_checked_in else ensure_utc(dep["recommended_departure_time"]),
            "recommended_departure_ist": None if is_checked_in else dep["recommended_departure_ist"],
            "minutes_until_departure": None if is_checked_in else dep["minutes_until_departure"],
            "should_leave_now": False if is_checked_in else dep["should_leave_now"],
            "is_late": False if is_checked_in else dep["is_late"],
            "pause_overhead_min": pause_overhead,
            "updated_at": now,
        }
        db.queue_entries.update_one({"_id": entry["_id"]}, {"$set": update_fields})
        entry.update(update_fields)
        updated_entries.append(serialize_doc(entry))

        cursor_time += timedelta(minutes=pred_dur)
        lower_cursor += timedelta(minutes=low_dur)
        upper_cursor += timedelta(minutes=high_dur)

        if notify_eta_changes and prev_start is not None:
            est_ist = update_fields["estimated_consultation_start_ist"]
            dep_ist = update_fields["recommended_departure_ist"]
            shift_min = (est_start - prev_start).total_seconds() / 60.0

            if not is_checked_in and dep["should_leave_now"] and not prev_leave_now:
                create_notification(
                    user_id=str(entry["patient_id"]),
                    notif_type="arrival_reminder",
                    title="Time to Leave for Hospital",
                    message=(
                        f"Token #{entry['token_number']}: Please leave now. "
                        f"Your consultation is expected around {est_ist} ({patients_ahead} patients ahead)."
                    ),
                    metadata={
                        "token_number": entry["token_number"],
                        "doctor_id": str(doctor["_id"]),
                        "estimated_consultation_start_ist": est_ist,
                        "recommended_departure_ist": dep_ist,
                    },
                    dedup_key=f"leave_now:{entry['_id']}:{est_ist}",
                    dedup_window_minutes=10,
                )
            elif abs(shift_min) >= threshold:
                direction_word = "delayed" if shift_min > 0 else "moved earlier"
                leave_note = "" if is_checked_in else f" Recommended time to leave: {dep_ist}."
                notif_payload = create_notification(
                    user_id=str(entry["patient_id"]),
                    notif_type="eta_changed",
                    title="Waiting Time Updated" if is_checked_in else "Waiting Time & Departure Updated",
                    message=(
                        f"Token #{entry['token_number']}: Estimated consultation is now {est_ist} "
                        f"({direction_word} by {abs(round(shift_min))} min, ~{round(wait_minutes)} min wait)."
                        f"{leave_note}"
                    ),
                    metadata={
                        "token_number": entry["token_number"],
                        "doctor_id": str(doctor["_id"]),
                        "shift_minutes": round(shift_min, 1),
                        "estimated_consultation_start_ist": est_ist,
                        "recommended_departure_ist": dep_ist,
                    },
                    dedup_key=f"eta:{entry['_id']}:{est_ist}",
                    dedup_window_minutes=5,
                )
                if notif_payload:
                    db.queue_entries.update_one(
                        {"_id": entry["_id"]},
                        {"$set": {"last_notification_status": "eta_changed_sent"}},
                    )

    for done_entry in entries:
        if done_entry.get("status") in TERMINAL_STATUSES:
            db.queue_entries.update_one(
                {"_id": done_entry["_id"]},
                {
                    "$set": {
                        "queue_position": None,
                        "patients_ahead": None,
                        "estimated_wait_minutes": None,
                        "estimated_consultation_start": None,
                        "estimated_consultation_start_ist": None,
                        "eta_lower_start": None,
                        "eta_lower_start_ist": None,
                        "eta_upper_start": None,
                        "eta_upper_start_ist": None,
                        "recommended_departure_time": None,
                        "recommended_departure_ist": None,
                        "minutes_until_departure": None,
                        "should_leave_now": False,
                        "is_late": False,
                        "updated_at": now,
                    }
                },
            )

    full_queue = get_doctor_queue(str(doctor["_id"]), target_date)
    emit_event(
        "queue_updated",
        {
            "doctor_id": str(doctor["_id"]),
            "appointment_date": target_date,
            "reason": reason,
            "pause_overhead_min": pause_overhead,
            "queue": full_queue,
        },
    )
    emit_event(
        "eta_updated",
        {
            "doctor_id": str(doctor["_id"]),
            "appointment_date": target_date,
            "updated_count": len(updated_entries),
        },
    )
    return full_queue


def apply_live_timing_projection(
    entries: list[dict[str, Any]],
    doctors_by_id: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Project real-time wait minutes, remaining consult time, and departure countdowns against current OPD clock."""
    if not entries:
        return entries

    db = get_db()
    if doctors_by_id is None:
        doctors_by_id = {str(d["_id"]): d for d in db.doctors.find({})}

    for item in entries:
        status = item.get("status")
        doc = doctors_by_id.get(str(item.get("doctor_id") or ""))
        now = effective_opd_now(doc)

        if status == "IN_CONSULTATION":
            started_at = ensure_utc(item.get("consultation_started_at"))
            if started_at:
                elapsed = max(0.0, (now - started_at).total_seconds() / 60.0)
                pred_min = float(item.get("predicted_duration_min") or 12.0)
                item["remaining_duration_min"] = round(max(1.0, pred_min - elapsed), 1)
            continue

        if status in ACTIVE_WAITING_STATUSES:
            est_start = ensure_utc(item.get("estimated_consultation_start"))
            if not est_start:
                continue
            item["estimated_wait_minutes"] = round(max(0.0, (est_start - now).total_seconds() / 60.0), 1)
            if status != "CHECKED_IN":
                travel_min = float(item.get("travel_duration_min") or 30.0)
                buffer_min = int(item.get("arrival_buffer_min") or Config.DEFAULT_ARRIVAL_BUFFER_MIN)
                travel_source = item.get("travel_source") or "patient_provided"
                dep = calculate_departure_recommendation(
                    predicted_consultation_start=est_start,
                    travel_duration_min=travel_min,
                    arrival_buffer_min=buffer_min,
                    travel_source=travel_source,
                    reference_now=now,
                )
                item["minutes_until_departure"] = dep["minutes_until_departure"]
                item["should_leave_now"] = dep["should_leave_now"]
                item["is_late"] = dep["is_late"]
    return entries


def get_doctor_queue(doctor_id: str | None = None, appointment_date: str | None = None) -> list[dict[str, Any]]:
    """Return sorted queue entries for a doctor (or all doctors) on the given IST date."""
    db = get_db()
    query: dict[str, Any] = {"appointment_date": appointment_date or ist_today_str()}
    if doctor_id:
        query["doctor_id"] = str(doctor_id)

    entries = list(db.queue_entries.find(query))
    status_order = {
        "IN_CONSULTATION": 0,
        "EMERGENCY": 1,
        "CHECKED_IN": 2,
        "WAITING": 3,
        "DELAYED": 4,
        "COMPLETED": 5,
        "NO_SHOW": 6,
        "CANCELLED": 7,
    }
    entries.sort(
        key=lambda e: (
            status_order.get(e.get("status", "WAITING"), 9),
            int(e.get("queue_position") or 9999),
            int(e.get("token_number") or 9999),
        )
    )
    doctors_by_id = {str(d["_id"]): d for d in db.doctors.find({})}
    return apply_live_timing_projection(serialize_doc(entries), doctors_by_id)
