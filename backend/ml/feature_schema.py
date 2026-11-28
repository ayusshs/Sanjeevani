"""Feature schema and validation rules for HanguData consultation duration prediction."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

RAW_REQUIRED_COLUMNS = [
    "ID",
    "Session",
    "Month",
    "DayOfWeek",
    "WorkingDay",
    "AM_PM",
    "Visit.No",
    "Gender",
    "M.Cancer",
    "S.Cancer",
    "Address",
    "ServTime",
]

# Post-consultation or target-leaking columns that must NEVER enter model inputs
FORBIDDEN_LEAKAGE_COLUMNS = ["PayTime", "StartTime", "ServTime", "duration_min"]

VALID_MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]

VALID_DAYS_OF_WEEK = [
    "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
]

VALID_AM_PM = ["morning", "afternoon"]
VALID_GENDERS = ["F", "M"]
VALID_ADDRESS_TIERS = ["In the city", "Out of city", "Out of province", "Unknown"]

NUMERIC_FEATURES = [
    "visit_no",
    "log_visit_no",
    "is_return_visit",
    "is_primary_cancer",
    "is_secondary_cancer",
    "working_day",
    "has_prior_history",
    "hist_visit_count",
    "hist_avg_duration_min",
    "hist_last_duration_min",
]

CATEGORICAL_FEATURES = [
    "gender",
    "address_tier",
    "am_pm",
    "day_of_week",
    "month",
]

ALL_MODEL_FEATURES = NUMERIC_FEATURES + CATEGORICAL_FEATURES

FEATURE_HUMAN_LABELS = {
    "visit_no": "Visit sequence number",
    "log_visit_no": "Visit frequency pattern",
    "is_return_visit": "New vs. follow-up visit type",
    "is_primary_cancer": "Primary oncology complexity flag",
    "is_secondary_cancer": "Secondary oncology complexity flag",
    "working_day": "Standard working day schedule",
    "has_prior_history": "Availability of prior consultation history",
    "hist_visit_count": "Number of prior recorded visits",
    "hist_avg_duration_min": "Patient's historical average consultation duration",
    "hist_last_duration_min": "Patient's most recent consultation duration",
    "gender": "Patient gender",
    "address_tier": "Residential proximity tier",
    "am_pm": "Morning vs. afternoon OPD shift",
    "day_of_week": "Day of week OPD pattern",
    "month": "Seasonal month pattern",
}


@dataclass(frozen=True)
class ConsultationFeatureInput:
    """Validated pre-consultation feature payload for live inference."""

    visit_no: int = 1
    gender: str = "F"
    is_primary_cancer: bool = False
    is_secondary_cancer: bool = False
    address_tier: str = "In the city"
    am_pm: str = "morning"
    day_of_week: str = "Wednesday"
    month: str = "November"
    working_day: bool = True
    hist_avg_duration_min: float | None = None
    hist_last_duration_min: float | None = None
    hist_visit_count: int = 0

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> "ConsultationFeatureInput":
        visit_no = max(1, int(payload.get("visit_no") or 1))
        gender_raw = str(payload.get("gender") or "F").strip().upper()
        gender = gender_raw if gender_raw in VALID_GENDERS else "F"

        addr_raw = str(payload.get("address_tier") or "Unknown").strip()
        address_tier = addr_raw if addr_raw in VALID_ADDRESS_TIERS else "Unknown"

        am_pm_raw = str(payload.get("am_pm") or "morning").strip().lower()
        am_pm = am_pm_raw if am_pm_raw in VALID_AM_PM else "morning"

        dow_raw = str(payload.get("day_of_week") or "Wednesday").strip().title()
        day_of_week = dow_raw if dow_raw in VALID_DAYS_OF_WEEK else "Wednesday"

        month_raw = str(payload.get("month") or "November").strip().title()
        month = month_raw if month_raw in VALID_MONTHS else "November"

        hist_count = max(0, int(payload.get("hist_visit_count") or 0))
        hist_avg = payload.get("hist_avg_duration_min")
        hist_last = payload.get("hist_last_duration_min")

        return cls(
            visit_no=visit_no,
            gender=gender,
            is_primary_cancer=bool(payload.get("is_primary_cancer", False)),
            is_secondary_cancer=bool(payload.get("is_secondary_cancer", False)),
            address_tier=address_tier,
            am_pm=am_pm,
            day_of_week=day_of_week,
            month=month,
            working_day=bool(payload.get("working_day", True)),
            hist_avg_duration_min=float(hist_avg) if hist_avg is not None else None,
            hist_last_duration_min=float(hist_last) if hist_last is not None else None,
            hist_visit_count=hist_count,
        )
