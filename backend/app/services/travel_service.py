"""Travel-aware patient arrival, optional location distance check, and commute service."""

from __future__ import annotations

import math
import os
from datetime import datetime, timedelta
from typing import Any

import requests
from bson import ObjectId

from app.config import Config
from app.db import get_db
from app.utils.time_utils import ensure_utc, format_ist_time, ist_time_bucket, serialize_doc, utc_now


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Compute great-circle distance in kilometers between two coordinates."""
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a)), 2)


def estimate_travel_from_coordinates(
    origin_lat: float,
    origin_lng: float,
    hospital: dict[str, Any] | None,
) -> dict[str, Any]:
    """Estimate travel time using configured routing service; never invent fake live traffic."""
    dest_lat = float((hospital or {}).get("latitude") or 12.9716)
    dest_lng = float((hospital or {}).get("longitude") or 77.5946)
    distance_km = _haversine_km(origin_lat, origin_lng, dest_lat, dest_lng)

    ors_key = os.getenv("ORS_API_KEY", "").strip()
    if ors_key:
        try:
            resp = requests.post(
                "https://api.openrouteservice.org/v2/directions/driving-car",
                headers={"Authorization": ors_key, "Content-Type": "application/json"},
                json={"coordinates": [[origin_lng, origin_lat], [dest_lng, dest_lat]]},
                timeout=6,
            )
            if resp.ok:
                summary = resp.json()["routes"][0]["summary"]
                dur_min = max(1.0, round(float(summary["duration"]) / 60.0, 1))
                dist_km = round(float(summary["distance"]) / 1000.0, 2)
                return {
                    "routing_available": True,
                    "uses_live_traffic": False,
                    "travel_duration_min": dur_min,
                    "distance_km": dist_km,
                    "travel_source": "routing_service",
                    "condition_label": "Normal travel conditions (routing service, no live traffic)",
                }
        except Exception:
            pass

    return {
        "routing_available": False,
        "uses_live_traffic": False,
        "travel_duration_min": None,
        "distance_km": distance_km,
        "travel_source": "patient_provided",
        "condition_label": (
            f"Approximate straight-line distance is {distance_km} km. "
            "No live routing service is configured—please enter your travel time manually."
        ),
    }


def resolve_travel_estimate(
    patient_id: str | None,
    patient_provided_minutes: float | None,
    reference_time: datetime | None = None,
) -> dict[str, Any]:
    """Determine travel duration from consented history or patient input, clearly labelled."""
    bucket = ist_time_bucket(reference_time)
    if patient_id and patient_provided_minutes is None:
        db = get_db()
        oid = ObjectId(patient_id) if ObjectId.is_valid(str(patient_id)) else patient_id
        user = db.users.find_one({"_id": oid})
        consent = bool(user.get("travel_history_consent", False)) if user else False
        if consent:
            records = list(
                db.travel_history.find({"patient_id": str(patient_id), "time_bucket": bucket}).limit(20)
            )
            if records:
                avg_min = sum(float(r["duration_minutes"]) for r in records) / len(records)
                return {
                    "travel_duration_min": round(avg_min, 1),
                    "travel_source": "consented_history",
                    "time_bucket": bucket,
                    "sample_count": len(records),
                }

    if patient_provided_minutes is not None:
        return {
            "travel_duration_min": max(1.0, round(float(patient_provided_minutes), 1)),
            "travel_source": "patient_provided",
            "time_bucket": bucket,
            "sample_count": 0,
        }

    return {
        "travel_duration_min": 30.0,
        "travel_source": "demo_estimated",
        "time_bucket": bucket,
        "sample_count": 0,
    }


def calculate_departure_recommendation(
    predicted_consultation_start: datetime,
    travel_duration_min: float,
    arrival_buffer_min: int | None = None,
    travel_source: str = "patient_provided",
    reference_now: datetime | None = None,
) -> dict[str, Any]:
    """Compute recommended departure = predicted consultation start - travel - buffer."""
    start_utc = ensure_utc(predicted_consultation_start)
    now = ensure_utc(reference_now) if reference_now else utc_now()
    buffer_min = Config.DEFAULT_ARRIVAL_BUFFER_MIN if arrival_buffer_min is None else max(0, int(arrival_buffer_min))
    travel_min = max(1.0, float(travel_duration_min))

    departure_utc = start_utc - timedelta(minutes=(travel_min + buffer_min))
    minutes_until_departure = round((departure_utc - now).total_seconds() / 60.0, 1)

    return {
        "predicted_consultation_start": start_utc.isoformat(),
        "predicted_consultation_start_ist": format_ist_time(start_utc),
        "travel_duration_min": round(travel_min, 1),
        "travel_source": travel_source,
        "arrival_buffer_min": buffer_min,
        "recommended_departure_time": departure_utc.isoformat(),
        "recommended_departure_ist": format_ist_time(departure_utc),
        "minutes_until_departure": minutes_until_departure,
        "is_late": minutes_until_departure <= 0.0,
        "should_leave_now": minutes_until_departure <= 5.0,
    }


def record_consented_travel(
    patient_id: str,
    route_label: str,
    duration_minutes: float,
    time_bucket: str | None = None,
) -> dict[str, Any]:
    """Store an optional consented commute duration record (never raw GPS coordinates)."""
    db = get_db()
    bucket = time_bucket or ist_time_bucket()
    doc = {
        "patient_id": str(patient_id),
        "route_label": route_label.strip() or "Home to Hospital",
        "duration_minutes": round(max(1.0, float(duration_minutes)), 1),
        "time_bucket": bucket,
        "created_at": utc_now(),
    }
    res = db.travel_history.insert_one(doc)
    doc["_id"] = res.inserted_id
    return serialize_doc(doc)
