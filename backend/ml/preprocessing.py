"""Leakage-free feature engineering and scikit-learn preprocessing for HanguData."""

from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.impute import SimpleImputer
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

from ml.feature_schema import (
    ALL_MODEL_FEATURES,
    CATEGORICAL_FEATURES,
    ConsultationFeatureInput,
    NUMERIC_FEATURES,
)


def engineer_causal_features(df: pd.DataFrame) -> tuple[pd.DataFrame, dict[str, float]]:
    """Build strictly pre-consultation features with zero future session leakage.

    For each patient record in session S, historical consultation duration features
    are computed exclusively from records of that same patient in sessions < S.
    """
    ordered = df.sort_values(["Session", "orig_row_order"]).reset_index(drop=True)

    # Track per-patient prior consultation durations strictly across earlier sessions
    patient_history: dict[str, list[float]] = {}
    pending_updates: list[tuple[str, float]] = []
    current_session = None

    hist_counts: list[int] = []
    hist_means: list[float] = []
    hist_lasts: list[float] = []
    has_history: list[int] = []

    for row in ordered.itertuples(index=False):
        sess = int(row.Session)
        if current_session is None or sess != current_session:
            for pid, dur in pending_updates:
                patient_history.setdefault(pid, []).append(dur)
            pending_updates.clear()
            current_session = sess

        pid = str(row.ID)
        prior = patient_history.get(pid)
        if prior:
            hist_counts.append(len(prior))
            hist_means.append(float(np.mean(prior)))
            hist_lasts.append(float(prior[-1]))
            has_history.append(1)
        else:
            hist_counts.append(0)
            hist_means.append(np.nan)
            hist_lasts.append(np.nan)
            has_history.append(0)

        pending_updates.append((pid, float(row.duration_min)))

    features = pd.DataFrame(index=ordered.index)
    visit_no = ordered["Visit.No"].astype(int).clip(lower=1)
    features["visit_no"] = visit_no
    features["log_visit_no"] = np.log1p(visit_no)
    features["is_return_visit"] = (visit_no > 1).astype(int)
    features["is_primary_cancer"] = ordered["M.Cancer"].astype(bool).astype(int)
    features["is_secondary_cancer"] = ordered["S.Cancer"].astype(bool).astype(int)
    features["working_day"] = ordered["WorkingDay"].astype(bool).astype(int)
    features["has_prior_history"] = has_history
    features["hist_visit_count"] = hist_counts
    features["hist_avg_duration_min"] = hist_means
    features["hist_last_duration_min"] = hist_lasts

    features["gender"] = ordered["Gender"].fillna("F").astype(str).str.strip().str.upper()
    features["address_tier"] = ordered["Address"].fillna("Unknown").astype(str).str.strip()
    features["am_pm"] = ordered["AM_PM"].fillna("morning").astype(str).str.strip().str.lower()
    features["day_of_week"] = ordered["DayOfWeek"].fillna("Wednesday").astype(str).str.strip()
    features["month"] = ordered["Month"].fillna("January").astype(str).str.strip()

    # Keep split metadata alongside features for grouping, stripped before model fit
    features["Session"] = ordered["Session"].astype(int)
    features["duration_min"] = ordered["duration_min"].astype(float)

    defaults = {
        "new_patient_default_min": float(ordered.loc[visit_no == 1, "duration_min"].mean()),
        "return_patient_default_min": float(ordered.loc[visit_no > 1, "duration_min"].mean()),
        "overall_mean_min": float(ordered["duration_min"].mean()),
        "overall_median_min": float(ordered["duration_min"].median()),
    }
    return features, defaults


def impute_history_priors(
    X: pd.DataFrame,
    new_patient_prior_min: float,
    return_patient_prior_min: float,
) -> pd.DataFrame:
    """Impute missing prior-session patient history using training-derived visit priors."""
    out = X.copy()
    is_ret = out["is_return_visit"] == 1
    fallback = np.where(is_ret, return_patient_prior_min, new_patient_prior_min)
    out["hist_avg_duration_min"] = out["hist_avg_duration_min"].fillna(pd.Series(fallback, index=out.index))
    out["hist_last_duration_min"] = out["hist_last_duration_min"].fillna(pd.Series(fallback, index=out.index))
    return out


def build_preprocessor() -> ColumnTransformer:
    """Build deterministic ColumnTransformer for numeric and categorical features."""
    numeric_transformer = Pipeline(
        steps=[
            ("imputer", SimpleImputer(strategy="median")),
            ("scaler", StandardScaler()),
        ]
    )
    categorical_transformer = Pipeline(
        steps=[
            ("imputer", SimpleImputer(strategy="constant", fill_value="Unknown")),
            ("onehot", OneHotEncoder(handle_unknown="ignore", sparse_output=False)),
        ]
    )
    return ColumnTransformer(
        transformers=[
            ("num", numeric_transformer, NUMERIC_FEATURES),
            ("cat", categorical_transformer, CATEGORICAL_FEATURES),
        ],
        remainder="drop",
    )


def payload_to_dataframe(
    payload: dict[str, Any] | ConsultationFeatureInput,
    new_patient_prior_min: float,
    return_patient_prior_min: float,
) -> pd.DataFrame:
    """Convert a live inference request dict into a single-row model-ready DataFrame."""
    item = payload if isinstance(payload, ConsultationFeatureInput) else ConsultationFeatureInput.from_dict(payload)
    is_ret = 1 if item.visit_no > 1 else 0
    prior_default = return_patient_prior_min if is_ret else new_patient_prior_min
    has_hist = 1 if (item.hist_visit_count > 0 and item.hist_avg_duration_min is not None) else 0
    hist_avg = item.hist_avg_duration_min if item.hist_avg_duration_min is not None else prior_default
    hist_last = item.hist_last_duration_min if item.hist_last_duration_min is not None else hist_avg

    row = {
        "visit_no": item.visit_no,
        "log_visit_no": float(np.log1p(item.visit_no)),
        "is_return_visit": is_ret,
        "is_primary_cancer": int(item.is_primary_cancer),
        "is_secondary_cancer": int(item.is_secondary_cancer),
        "working_day": int(item.working_day),
        "has_prior_history": has_hist,
        "hist_visit_count": item.hist_visit_count,
        "hist_avg_duration_min": float(hist_avg),
        "hist_last_duration_min": float(hist_last),
        "gender": item.gender,
        "address_tier": item.address_tier,
        "am_pm": item.am_pm,
        "day_of_week": item.day_of_week,
        "month": item.month,
    }
    return pd.DataFrame([row], columns=ALL_MODEL_FEATURES)
