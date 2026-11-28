"""Shared appointment creation, symptom text storage, duration prediction, and queue insertion."""

from __future__ import annotations

from typing import Any

from bson import ObjectId

from app.config import Config
from app.db import get_db
from app.notifications.service import create_notification
from app.queue_engine.engine import ACTIVE_WAITING_STATUSES, recalculate_doctor_queue
from app.services.ml_service import predict_appointment_duration_smart
from app.services.travel_service import resolve_travel_estimate
from app.utils.time_utils import IST, ist_today_str, serialize_doc, utc_now


class DuplicateAppointmentError(ValueError):
    """Raised when a patient attempts to book a duplicate active appointment with the same doctor."""


def _sanitize_problem_text(text: Any) -> str:
    if not text:
        return ""
    return " ".join(str(text).strip().split())[:1000]


def _patient_prior_stats(patient_id: str) -> dict[str, Any]:
    """Compute patient's historical consultation averages from completed events in MongoDB."""
    db = get_db()
    events = list(
        db.consultation_events.find(
            {"patient_id": str(patient_id), "event_type": "completed"}
        ).sort("timestamp", -1)
    )
    if not events:
        return {"hist_visit_count": 0, "hist_avg_duration_min": None, "hist_last_duration_min": None}

    durations = [float(e["actual_duration_min"]) for e in events if e.get("actual_duration_min")]
    if not durations:
        return {"hist_visit_count": len(events), "hist_avg_duration_min": None, "hist_last_duration_min": None}

    return {
        "hist_visit_count": len(durations),
        "hist_avg_duration_min": round(sum(durations) / len(durations), 2),
        "hist_last_duration_min": round(durations[0], 2),
    }


def _next_token_number(doctor_id: str, appointment_date: str) -> int:
    db = get_db()
    existing = list(
        db.queue_entries.find(
            {"doctor_id": str(doctor_id), "appointment_date": appointment_date},
            {"token_number": 1},
        )
    )
    if not existing:
        return 1
    return max(int(item.get("token_number") or 0) for item in existing) + 1


def create_appointment_and_enqueue(
    patient_user: dict[str, Any],
    doctor_id: str,
    visit_type: str = "appointment",
    slot_label: str = "11:00 AM",
    appointment_date: str | None = None,
    travel_duration_min: float | None = None,
    arrival_buffer_min: int | None = None,
    visit_no: int | None = None,
    is_primary_cancer: bool | None = None,
    is_secondary_cancer: bool | None = None,
    problem_description: str | None = None,
    confirmed_symptom_text: str | None = None,
    initial_status: str = "WAITING",
    notify: bool = True,
) -> dict[str, Any]:
    """Create an appointment, predict duration via ML/cold-start hierarchy, enqueue, and recalculate."""
    db = get_db()
    target_date = appointment_date or ist_today_str()

    doc_oid = ObjectId(doctor_id) if ObjectId.is_valid(str(doctor_id)) else doctor_id
    doctor = db.doctors.find_one({"_id": doc_oid})
    if not doctor:
        raise ValueError("Selected doctor does not exist")

    patient_id = str(patient_user["_id"])

    if initial_status not in {"COMPLETED", "CANCELLED"}:
        active_statuses = list(ACTIVE_WAITING_STATUSES | {"IN_CONSULTATION"})
        duplicate = db.queue_entries.find_one(
            {
                "patient_id": patient_id,
                "doctor_id": str(doctor["_id"]),
                "appointment_date": target_date,
                "status": {"$in": active_statuses},
            }
        )
        if duplicate:
            raise DuplicateAppointmentError(
                f"You already have an active appointment (Token #{duplicate['token_number']}) with {doctor['name']} on {target_date}."
            )

    hospital = (
        db.hospitals.find_one({"_id": ObjectId(doctor["hospital_id"])})
        if ObjectId.is_valid(str(doctor["hospital_id"]))
        else None
    )

    now_ist = utc_now().astimezone(IST)
    am_pm = "morning" if ("AM" in slot_label.upper() or now_ist.hour < 12) else "afternoon"

    prior = _patient_prior_stats(patient_id)
    effective_visit_no = int(visit_no) if visit_no else (prior["hist_visit_count"] + 1)

    clean_problem = _sanitize_problem_text(problem_description or confirmed_symptom_text)
    clean_confirmed = _sanitize_problem_text(confirmed_symptom_text or problem_description)

    ml_features = {
        "doctor_id": str(doctor["_id"]),
        "department_id": str(doctor["department_id"]),
        "visit_type": visit_type,
        "visit_no": effective_visit_no,
        "gender": patient_user.get("gender", "F"),
        "is_primary_cancer": (
            bool(is_primary_cancer)
            if is_primary_cancer is not None
            else bool(patient_user.get("is_primary_cancer", False))
        ),
        "is_secondary_cancer": (
            bool(is_secondary_cancer)
            if is_secondary_cancer is not None
            else bool(patient_user.get("is_secondary_cancer", False))
        ),
        "address_tier": patient_user.get("address_tier", "In the city"),
        "am_pm": am_pm,
        "day_of_week": now_ist.strftime("%A"),
        "month": now_ist.strftime("%B"),
        "working_day": True,
        "hist_visit_count": prior["hist_visit_count"],
        "hist_avg_duration_min": prior["hist_avg_duration_min"],
        "hist_last_duration_min": prior["hist_last_duration_min"],
        "problem_description": clean_problem,
        "confirmed_symptom_text": clean_confirmed,
    }

    prediction = predict_appointment_duration_smart(
        ml_features,
        patient_id=patient_id,
        persist=False,
        allow_fallback=True,
    )

    travel_info = resolve_travel_estimate(
        patient_id=patient_id,
        patient_provided_minutes=(
            travel_duration_min
            if travel_duration_min is not None
            else patient_user.get("default_travel_minutes")
        ),
    )
    buffer_val = Config.DEFAULT_ARRIVAL_BUFFER_MIN if arrival_buffer_min is None else int(arrival_buffer_min)
    token_num = _next_token_number(str(doctor["_id"]), target_date)

    now = utc_now()
    appt_doc = {
        "patient_id": patient_id,
        "patient_name": patient_user["name"],
        "hospital_id": str(doctor["hospital_id"]),
        "hospital_name": hospital["name"] if hospital else "Sanjeevani Outpatient Clinic",
        "hospital_address": hospital["address"] if hospital else "100 Feet Road, Indiranagar, Bengaluru",
        "department_id": str(doctor["department_id"]),
        "department_name": doctor.get("department_name", "Outpatient Department"),
        "doctor_id": str(doctor["_id"]),
        "doctor_name": doctor["name"],
        "appointment_date": target_date,
        "slot_label": slot_label,
        "visit_type": visit_type,
        "visit_no": effective_visit_no,
        "token_number": token_num,
        "status": "CONFIRMED" if initial_status != "COMPLETED" else "COMPLETED",
        "problem_description": clean_problem,
        "confirmed_symptom_text": clean_confirmed,
        "actual_consultation_start_time": None,
        "actual_consultation_end_time": None,
        "actual_duration_min": None,
        "predicted_duration_min": prediction["predicted_duration_min"],
        "lower_bound_min": prediction["lower_bound_min"],
        "upper_bound_min": prediction["upper_bound_min"],
        "model_version": prediction["model_version"],
        "prediction_source": prediction.get("prediction_source", "ml_model_research"),
        "prediction_label": prediction.get("prediction_label", "Pre-trained outpatient ML model"),
        "prediction_explanation": prediction["explanation"],
        "travel_duration_min": travel_info["travel_duration_min"],
        "travel_source": travel_info["travel_source"],
        "arrival_buffer_min": buffer_val,
        "is_synthetic_demo": bool(patient_user.get("is_synthetic_demo", False)),
        "created_at": now,
        "updated_at": now,
    }
    appt_res = db.appointments.insert_one(appt_doc)
    appt_doc["_id"] = appt_res.inserted_id
    appt_id = str(appt_res.inserted_id)

    db.model_predictions.insert_one(
        {
            "appointment_id": appt_id,
            "patient_id": patient_id,
            "input_features": {
                k: v
                for k, v in ml_features.items()
                if k not in {"problem_description", "confirmed_symptom_text"}
            },
            "predicted_duration_min": prediction["predicted_duration_min"],
            "lower_bound_min": prediction["lower_bound_min"],
            "upper_bound_min": prediction["upper_bound_min"],
            "model_name": prediction["model_name"],
            "model_version": prediction["model_version"],
            "prediction_source": prediction.get("prediction_source"),
            "prediction_label": prediction.get("prediction_label"),
            "explanation": prediction["explanation"],
            "created_at": now,
        }
    )

    queue_doc = {
        "appointment_id": appt_id,
        "patient_id": patient_id,
        "patient_name": patient_user["name"],
        "hospital_id": str(doctor["hospital_id"]),
        "department_id": str(doctor["department_id"]),
        "doctor_id": str(doctor["_id"]),
        "doctor_name": doctor["name"],
        "appointment_date": target_date,
        "slot_label": slot_label,
        "token_number": token_num,
        "visit_type": visit_type,
        "visit_no": effective_visit_no,
        "status": initial_status,
        "is_emergency": initial_status == "EMERGENCY",
        "confirmed_symptom_text": clean_confirmed,
        "predicted_duration_min": prediction["predicted_duration_min"],
        "lower_bound_min": prediction["lower_bound_min"],
        "upper_bound_min": prediction["upper_bound_min"],
        "model_version": prediction["model_version"],
        "prediction_source": prediction.get("prediction_source", "ml_model_research"),
        "prediction_label": prediction.get("prediction_label", "Pre-trained outpatient ML model"),
        "prediction_explanation": prediction["explanation"],
        "travel_duration_min": travel_info["travel_duration_min"],
        "travel_source": travel_info["travel_source"],
        "arrival_buffer_min": buffer_val,
        "last_notification_status": "none",
        "is_synthetic_demo": bool(patient_user.get("is_synthetic_demo", False)),
        "created_at": now,
        "updated_at": now,
    }
    q_res = db.queue_entries.insert_one(queue_doc)
    queue_doc["_id"] = q_res.inserted_id

    updated_queue = recalculate_doctor_queue(
        str(doctor["_id"]),
        target_date,
        notify_eta_changes=False,
        reason="new_patient_enqueued",
    )
    refreshed_entry = next((q for q in updated_queue if q["id"] == str(q_res.inserted_id)), serialize_doc(queue_doc))

    if notify and initial_status not in {"COMPLETED", "CANCELLED"}:
        est_ist = refreshed_entry.get("estimated_consultation_start_ist", slot_label)
        dep_ist = refreshed_entry.get("recommended_departure_ist", "")
        travel_m = refreshed_entry.get("travel_duration_min", travel_info["travel_duration_min"])
        create_notification(
            user_id=patient_id,
            notif_type="appointment_confirmed",
            title=f"Appointment Confirmed — Token #{token_num}",
            message=(
                f"Your appointment with {doctor['name']} is confirmed (Token #{token_num}). "
                f"Consultation may begin around {est_ist}."
            ),
            metadata={"token_number": token_num, "appointment_id": appt_id, "doctor_id": str(doctor["_id"])},
            dedup_key=f"appt_confirm:{appt_id}",
        )
        create_notification(
            user_id=patient_id,
            notif_type="departure_recommended",
            title="Recommended Time to Leave",
            message=(
                f"Estimated consultation is around {est_ist}. "
                f"With {travel_m} min travel time, leave around {dep_ist}."
            ),
            metadata={
                "token_number": token_num,
                "appointment_id": appt_id,
                "doctor_id": str(doctor["_id"]),
                "estimated_consultation_start_ist": est_ist,
                "recommended_departure_ist": dep_ist,
            },
            dedup_key=f"dep_init:{appt_id}",
        )
        db.queue_entries.update_one(
            {"_id": q_res.inserted_id},
            {"$set": {"last_notification_status": "departure_recommended_sent"}},
        )

    return {
        "appointment": serialize_doc(appt_doc),
        "queue_entry": refreshed_entry,
        "prediction": prediction,
    }
