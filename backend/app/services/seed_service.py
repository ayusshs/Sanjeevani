"""Idempotent synthetic hackathon demo seeder anchored to daytime OPD hours."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import bcrypt

from app.db import get_db
from app.queue_engine.engine import recalculate_doctor_queue
from app.services.appointment_service import create_appointment_and_enqueue
from app.services.ml_service import get_model_metrics
from app.utils.time_utils import daytime_anchor_utc, ist_today_str, utc_now

DEMO_PASSWORD_HASH = bcrypt.hashpw(b"Demo@123", bcrypt.gensalt()).decode("utf-8")

# Deterministic 9 patients ahead of Ananya Sharma (Token #10) in Dr. Kavita's morning OPD
SYNTHETIC_PATIENTS_DR_KAVITA = [
    {"name": "Ramesh Kulkarni", "gender": "M", "visit_no": 4, "m_cancer": False, "addr": "In the city", "travel": 20, "status": "COMPLETED", "actual": 11.5},
    {"name": "Meenakshi Iyer", "gender": "F", "visit_no": 1, "m_cancer": True, "addr": "Out of city", "travel": 45, "status": "IN_CONSULTATION"},
    {"name": "Suresh Nair", "gender": "M", "visit_no": 3, "m_cancer": False, "addr": "In the city", "travel": 25, "status": "CHECKED_IN"},
    {"name": "Priya Verma", "gender": "F", "visit_no": 1, "m_cancer": False, "addr": "Out of province", "travel": 50, "status": "CHECKED_IN"},
    {"name": "Arjun Deshpande", "gender": "M", "visit_no": 6, "m_cancer": True, "addr": "In the city", "travel": 30, "status": "WAITING"},
    {"name": "Lakshmi Menon", "gender": "F", "visit_no": 2, "m_cancer": False, "addr": "In the city", "travel": 25, "status": "WAITING"},
    {"name": "Vikramaditya Rao", "gender": "M", "visit_no": 1, "m_cancer": True, "addr": "Out of city", "travel": 40, "status": "WAITING"},
    {"name": "Sunita Joshi", "gender": "F", "visit_no": 5, "m_cancer": False, "addr": "In the city", "travel": 35, "status": "WAITING"},
    {"name": "Karan Malhotra", "gender": "M", "visit_no": 2, "m_cancer": False, "addr": "Out of city", "travel": 45, "status": "WAITING"},
]

SYNTHETIC_PATIENTS_DR_ROHAN = [
    {"name": "Deepak Chawla", "gender": "M", "visit_no": 2, "m_cancer": False, "addr": "In the city", "travel": 15, "status": "COMPLETED", "actual": 9.8},
    {"name": "Neha Kapoor", "gender": "F", "visit_no": 1, "m_cancer": False, "addr": "In the city", "travel": 25, "status": "IN_CONSULTATION"},
    {"name": "Harish Bhatia", "gender": "M", "visit_no": 3, "m_cancer": False, "addr": "Out of city", "travel": 35, "status": "CHECKED_IN"},
    {"name": "Pooja Agarwal", "gender": "F", "visit_no": 1, "m_cancer": False, "addr": "In the city", "travel": 20, "status": "WAITING"},
    {"name": "Nitin Saxena", "gender": "M", "visit_no": 4, "m_cancer": False, "addr": "In the city", "travel": 30, "status": "WAITING"},
    {"name": "Swati Tiwari", "gender": "F", "visit_no": 2, "m_cancer": False, "addr": "Out of city", "travel": 40, "status": "WAITING"},
    {"name": "Rahul Bansal", "gender": "M", "visit_no": 1, "m_cancer": False, "addr": "In the city", "travel": 25, "status": "WAITING"},
    {"name": "Sneha Patil", "gender": "F", "visit_no": 3, "m_cancer": False, "addr": "In the city", "travel": 30, "status": "WAITING"},
    {"name": "Amitabh Sengupta", "gender": "M", "visit_no": 5, "m_cancer": False, "addr": "Out of province", "travel": 55, "status": "WAITING"},
]


def bootstrap_clinic_structure() -> dict[str, Any]:
    """Create hospital, departments, admin, and doctor accounts for real operational mode (no synthetic patients)."""
    db = get_db()
    if db.hospitals.count_documents({}) > 0 and db.doctors.count_documents({}) > 0:
        return {"bootstrapped": False, "message": "Clinic structure already exists."}

    now = utc_now()
    try:
        get_model_metrics()
    except Exception:
        pass

    hospital_id = db.hospitals.insert_one(
        {
            "name": "Sanjeevani Outpatient Clinic",
            "code": "SANJ-OPD-01",
            "city": "Bengaluru",
            "address": "100 Feet Road, Indiranagar, Bengaluru",
            "latitude": 12.9716,
            "longitude": 77.5946,
            "is_synthetic_demo": False,
            "created_at": now,
        }
    ).inserted_id

    dept_onc_id = db.departments.insert_one(
        {
            "hospital_id": str(hospital_id),
            "name": "Oncology & Internal Medicine",
            "code": "ONC",
            "floor": "2nd Floor, Wing A",
            "created_at": now,
        }
    ).inserted_id
    dept_gen_id = db.departments.insert_one(
        {
            "hospital_id": str(hospital_id),
            "name": "General Medicine OPD",
            "code": "GEN",
            "floor": "1st Floor, Wing B",
            "created_at": now,
        }
    ).inserted_id

    db.users.insert_one(
        {
            "name": "Dr. Arvind Kulkarni (Admin)",
            "email": "admin@sanjeevani.demo",
            "password_hash": DEMO_PASSWORD_HASH,
            "role": "admin",
            "hospital_id": str(hospital_id),
            "is_synthetic_demo": False,
            "created_at": now,
        }
    )

    doc1_user_id = db.users.insert_one(
        {
            "name": "Dr. Kavita Deshmukh",
            "email": "doctor.kavita@sanjeevani.demo",
            "password_hash": DEMO_PASSWORD_HASH,
            "role": "doctor",
            "hospital_id": str(hospital_id),
            "is_synthetic_demo": False,
            "created_at": now,
        }
    ).inserted_id

    doc2_user_id = db.users.insert_one(
        {
            "name": "Dr. Rohan Mehta",
            "email": "doctor.rohan@sanjeevani.demo",
            "password_hash": DEMO_PASSWORD_HASH,
            "role": "doctor",
            "hospital_id": str(hospital_id),
            "is_synthetic_demo": False,
            "created_at": now,
        }
    ).inserted_id

    db.doctors.insert_one(
        {
            "user_id": str(doc1_user_id),
            "hospital_id": str(hospital_id),
            "department_id": str(dept_onc_id),
            "department_name": "Oncology & Internal Medicine",
            "name": "Dr. Kavita Deshmukh",
            "specialization": "Medical Oncology & Complex OPD",
            "room": "OPD Room 204",
            "status": "AVAILABLE",
            "pause_reason": None,
            "pause_started_at": None,
            "expected_pause_duration_min": 0,
            "is_synthetic_demo": False,
            "created_at": now,
            "updated_at": now,
        }
    )

    db.doctors.insert_one(
        {
            "user_id": str(doc2_user_id),
            "hospital_id": str(hospital_id),
            "department_id": str(dept_gen_id),
            "department_name": "General Medicine OPD",
            "name": "Dr. Rohan Mehta",
            "specialization": "Internal & General Medicine",
            "room": "OPD Room 108",
            "status": "AVAILABLE",
            "pause_reason": None,
            "pause_started_at": None,
            "expected_pause_duration_min": 0,
            "is_synthetic_demo": False,
            "created_at": now,
            "updated_at": now,
        }
    )

    return {"bootstrapped": True, "hospital_id": str(hospital_id), "doctors_count": 2}


def seed_demo_data(reset: bool = False) -> dict[str, Any]:
    """Seed Sanjeevani demo hospital, doctors, and synthetic patients with realistic daytime OPD times."""
    db = get_db()
    if not reset and db.hospitals.count_documents({}) > 0 and db.doctors.count_documents({}) > 0:
        return {"seeded": False, "message": "Database already contains operational data."}

    if reset:
        for coll in [
            "users",
            "hospitals",
            "departments",
            "doctors",
            "appointments",
            "queue_entries",
            "consultation_events",
            "doctor_status_events",
            "notifications",
            "travel_history",
            "model_predictions",
        ]:
            db[coll].delete_many({})

    seeded_at = utc_now()
    # Anchor the demo clinic session at 09:45 AM IST so queued patients land in 9:45 AM - 12:30 PM
    opd_anchor = daytime_anchor_utc(hour_ist=9, minute_ist=45)
    today = ist_today_str(seeded_at)

    try:
        get_model_metrics()
    except Exception:
        pass

    hospital_id = db.hospitals.insert_one(
        {
            "name": "Sanjeevani Apex Multispeciality Hospital (Demo)",
            "code": "SANJ-DEMO-01",
            "city": "Bengaluru",
            "address": "100 Feet Road, Indiranagar, Bengaluru",
            "latitude": 12.9716,
            "longitude": 77.5946,
            "is_synthetic_demo": True,
            "created_at": seeded_at,
        }
    ).inserted_id

    dept_onc_id = db.departments.insert_one(
        {
            "hospital_id": str(hospital_id),
            "name": "Oncology & Internal Medicine",
            "code": "ONC",
            "floor": "2nd Floor, Wing A",
            "created_at": seeded_at,
        }
    ).inserted_id
    dept_gen_id = db.departments.insert_one(
        {
            "hospital_id": str(hospital_id),
            "name": "General Medicine OPD",
            "code": "GEN",
            "floor": "1st Floor, Wing B",
            "created_at": seeded_at,
        }
    ).inserted_id

    db.users.insert_one(
        {
            "name": "Dr. Arvind Kulkarni (Admin)",
            "email": "admin@sanjeevani.demo",
            "password_hash": DEMO_PASSWORD_HASH,
            "role": "admin",
            "hospital_id": str(hospital_id),
            "is_synthetic_demo": True,
            "created_at": seeded_at,
        }
    )

    doc1_user_id = db.users.insert_one(
        {
            "name": "Dr. Kavita Deshmukh",
            "email": "doctor.kavita@sanjeevani.demo",
            "password_hash": DEMO_PASSWORD_HASH,
            "role": "doctor",
            "hospital_id": str(hospital_id),
            "is_synthetic_demo": True,
            "created_at": seeded_at,
        }
    ).inserted_id

    doc2_user_id = db.users.insert_one(
        {
            "name": "Dr. Rohan Mehta",
            "email": "doctor.rohan@sanjeevani.demo",
            "password_hash": DEMO_PASSWORD_HASH,
            "role": "doctor",
            "hospital_id": str(hospital_id),
            "is_synthetic_demo": True,
            "created_at": seeded_at,
        }
    ).inserted_id

    doctor1_id = db.doctors.insert_one(
        {
            "user_id": str(doc1_user_id),
            "hospital_id": str(hospital_id),
            "department_id": str(dept_onc_id),
            "department_name": "Oncology & Internal Medicine",
            "name": "Dr. Kavita Deshmukh",
            "specialization": "Medical Oncology & Complex OPD",
            "room": "OPD Room 204",
            "status": "BUSY",
            "pause_reason": None,
            "pause_started_at": None,
            "expected_pause_duration_min": 0,
            "session_anchor_utc": opd_anchor,
            "seeded_at_utc": seeded_at,
            "is_synthetic_demo": True,
            "created_at": seeded_at,
            "updated_at": seeded_at,
        }
    ).inserted_id

    doctor2_id = db.doctors.insert_one(
        {
            "user_id": str(doc2_user_id),
            "hospital_id": str(hospital_id),
            "department_id": str(dept_gen_id),
            "department_name": "General Medicine OPD",
            "name": "Dr. Rohan Mehta",
            "specialization": "Internal & General Medicine",
            "room": "OPD Room 108",
            "status": "BUSY",
            "pause_reason": None,
            "pause_started_at": None,
            "expected_pause_duration_min": 0,
            "session_anchor_utc": opd_anchor,
            "seeded_at_utc": seeded_at,
            "is_synthetic_demo": True,
            "created_at": seeded_at,
            "updated_at": seeded_at,
        }
    ).inserted_id

    def _seed_patient_batch(items: list[dict], doctor_obj_id: str, email_prefix: str) -> None:
        for idx, p in enumerate(items, start=1):
            u_doc = {
                "name": p["name"],
                "email": f"{email_prefix}.p{idx}@sanjeevani.demo",
                "password_hash": DEMO_PASSWORD_HASH,
                "role": "patient",
                "gender": p["gender"],
                "address_tier": p["addr"],
                "is_primary_cancer": p["m_cancer"],
                "is_secondary_cancer": False,
                "travel_history_consent": True,
                "default_travel_minutes": float(p["travel"]),
                "is_synthetic_demo": True,
                "created_at": seeded_at,
            }
            u_id = db.users.insert_one(u_doc).inserted_id
            u_doc["_id"] = u_id

            result = create_appointment_and_enqueue(
                patient_user=u_doc,
                doctor_id=str(doctor_obj_id),
                visit_type="walk_in" if idx % 4 == 0 else "appointment",
                slot_label="10:00 AM" if idx <= 5 else "11:00 AM",
                appointment_date=today,
                travel_duration_min=float(p["travel"]),
                visit_no=p["visit_no"],
                is_primary_cancer=p["m_cancer"],
                initial_status=p["status"],
                notify=False,
            )

            q_id = result["queue_entry"]["id"]
            if p["status"] == "IN_CONSULTATION":
                db.queue_entries.update_one(
                    {"_id": _to_oid(q_id)},
                    {"$set": {"consultation_started_at": opd_anchor - timedelta(minutes=3)}},
                )
            elif p["status"] == "COMPLETED":
                actual = float(p.get("actual", 11.0))
                db.queue_entries.update_one(
                    {"_id": _to_oid(q_id)},
                    {
                        "$set": {
                            "consultation_started_at": opd_anchor - timedelta(minutes=actual + 15),
                            "consultation_completed_at": opd_anchor - timedelta(minutes=15),
                            "actual_duration_min": actual,
                        }
                    },
                )
                db.consultation_events.insert_one(
                    {
                        "doctor_id": str(doctor_obj_id),
                        "department_id": str(dept_onc_id if doctor_obj_id == doctor1_id else dept_gen_id),
                        "patient_id": str(u_id),
                        "appointment_id": result["appointment"]["id"],
                        "event_type": "completed",
                        "predicted_duration_min": result["prediction"]["predicted_duration_min"],
                        "actual_duration_min": actual,
                        "actual_wait_min": 8.0,
                        "timestamp": opd_anchor - timedelta(minutes=15),
                    }
                )

    _seed_patient_batch(SYNTHETIC_PATIENTS_DR_KAVITA, doctor1_id, "kavita")
    _seed_patient_batch(SYNTHETIC_PATIENTS_DR_ROHAN, doctor2_id, "rohan")

    # Primary Demo Patient: Ananya Sharma — Token #10 with Dr. Kavita Deshmukh
    ananya_doc = {
        "name": "Ananya Sharma",
        "email": "patient@sanjeevani.demo",
        "password_hash": DEMO_PASSWORD_HASH,
        "role": "patient",
        "phone": "+91-98000-00010",
        "gender": "F",
        "address_tier": "Out of city",
        "is_primary_cancer": False,
        "is_secondary_cancer": False,
        "travel_history_consent": True,
        "default_travel_minutes": 40.0,
        "is_synthetic_demo": True,
        "created_at": seeded_at,
    }
    ananya_id = db.users.insert_one(ananya_doc).inserted_id
    ananya_doc["_id"] = ananya_id

    for bucket, mins in [("morning", 39.0), ("morning", 41.0)]:
        db.travel_history.insert_one(
            {
                "patient_id": str(ananya_id),
                "route_label": "Home to Sanjeevani Apex (Demo)",
                "duration_minutes": mins,
                "time_bucket": bucket,
                "created_at": seeded_at - timedelta(days=3),
            }
        )

    create_appointment_and_enqueue(
        patient_user=ananya_doc,
        doctor_id=str(doctor1_id),
        visit_type="appointment",
        slot_label="11:45 AM",
        appointment_date=today,
        travel_duration_min=40.0,
        arrival_buffer_min=5,
        visit_no=2,
        initial_status="WAITING",
        notify=True,
    )

    recalculate_doctor_queue(str(doctor1_id), today, notify_eta_changes=False, reason="demo_seed")
    recalculate_doctor_queue(str(doctor2_id), today, notify_eta_changes=False, reason="demo_seed")

    return {
        "seeded": True,
        "hospital_id": str(hospital_id),
        "doctors_count": 2,
        "patients_seeded": len(SYNTHETIC_PATIENTS_DR_KAVITA) + len(SYNTHETIC_PATIENTS_DR_ROHAN) + 1,
    }


def _to_oid(val: str):
    from bson import ObjectId

    return ObjectId(val) if ObjectId.is_valid(str(val)) else val
