"""UTC and IST (Asia/Kolkata) datetime helpers, OPD session clock, and JSON serialization."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from bson import ObjectId

IST = ZoneInfo("Asia/Kolkata")


def utc_now() -> datetime:
    """Return current timezone-aware UTC datetime."""
    return datetime.now(timezone.utc)


def ensure_utc(dt: datetime | str | None) -> datetime | None:
    """Normalize naive or ISO-string datetimes into timezone-aware UTC."""
    if dt is None:
        return None
    if isinstance(dt, str):
        parsed = datetime.fromisoformat(dt.replace("Z", "+00:00"))
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def effective_opd_now(doctor: dict[str, Any] | None = None) -> datetime:
    """Return the active OPD clock in UTC.

    For demo sessions anchored to daytime OPD hours (e.g., 10:00 AM IST), the clock
    advances at 1x real time relative to when the demo was seeded so daytime demo
    estimates stay realistic regardless of the presenter's wall-clock hour.
    """
    real_now = utc_now()
    if not doctor:
        return real_now
    anchor = ensure_utc(doctor.get("session_anchor_utc"))
    seeded_at = ensure_utc(doctor.get("seeded_at_utc"))
    if anchor and seeded_at:
        elapsed = max(timedelta(0), real_now - seeded_at)
        return anchor + elapsed
    return real_now


def daytime_anchor_utc(hour_ist: int = 10, minute_ist: int = 0) -> datetime:
    """Build a UTC timestamp corresponding to today's given IST hour/minute."""
    now_ist = utc_now().astimezone(IST)
    anchored_ist = now_ist.replace(hour=hour_ist, minute=minute_ist, second=0, microsecond=0)
    return anchored_ist.astimezone(timezone.utc)


def to_iso_utc(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return ensure_utc(dt).isoformat()


def format_ist_time(dt: datetime | None) -> str | None:
    """Format a UTC datetime as local Indian Standard Time (e.g., '11:45 AM')."""
    if dt is None:
        return None
    ist_dt = ensure_utc(dt).astimezone(IST)
    return ist_dt.strftime("%I:%M %p").lstrip("0")


def ist_today_str(dt: datetime | None = None) -> str:
    """Return YYYY-MM-DD date string in IST."""
    ref = ensure_utc(dt) if dt else utc_now()
    return ref.astimezone(IST).strftime("%Y-%m-%d")


def ist_time_bucket(dt: datetime | None = None) -> str:
    """Classify local IST hour into morning/afternoon/evening for travel history."""
    ref = ensure_utc(dt) if dt else utc_now()
    hour = ref.astimezone(IST).hour
    if hour < 12:
        return "morning"
    if hour < 17:
        return "afternoon"
    return "evening"


def serialize_doc(doc: Any) -> Any:
    """Recursively convert ObjectIds and datetimes in MongoDB documents to JSON-safe values."""
    if isinstance(doc, list):
        return [serialize_doc(item) for item in doc]
    if isinstance(doc, dict):
        out: dict[str, Any] = {}
        for k, v in doc.items():
            key = "id" if k == "_id" else k
            out[key] = serialize_doc(v)
        return out
    if isinstance(doc, ObjectId):
        return str(doc)
    if isinstance(doc, datetime):
        return ensure_utc(doc).isoformat()
    return doc
