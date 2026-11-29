"""Adaptive symptom-aware consultation duration model trained on valid completed appointments."""

from __future__ import annotations

import json
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.dummy import DummyRegressor
from sklearn.ensemble import RandomForestRegressor
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.impute import SimpleImputer
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, root_mean_squared_error
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

from app.utils.time_utils import ensure_utc


def _clean_symptom_text(text: str | None) -> str:
    if not text:
        return ""
    cleaned = re.sub(r"\s+", " ", str(text).strip().lower())
    return cleaned[:1000]


def extract_valid_completed_records(db) -> pd.DataFrame:
    """Extract clean, non-leaking completed consultations from MongoDB appointments/events.

    Excludes cancelled, no-show, incomplete, negative/corrupted durations, and duplicates.
    """
    appts = list(db) if isinstance(db, list) else list(db.appointments.find({"status": "COMPLETED"}))
    seen_ids: set[str] = set()
    rows: list[dict[str, Any]] = []

    for appt in appts:
        if str(appt.get("status") or "").upper() != "COMPLETED":
            continue
        appt_id = str(appt["_id"])
        if appt_id in seen_ids:
            continue
        seen_ids.add(appt_id)

        if appt.get("is_synthetic_demo"):
            continue

        start_dt = ensure_utc(appt.get("actual_consultation_start_time"))
        end_dt = ensure_utc(appt.get("actual_consultation_end_time"))
        if not start_dt or not end_dt or end_dt <= start_dt:
            continue

        duration_min = (end_dt - start_dt).total_seconds() / 60.0
        # Exclude corrupted/extreme outliers (<1 min or >180 min)
        if duration_min < 1.0 or duration_min > 180.0:
            continue

        symptom_text = _clean_symptom_text(
            appt.get("confirmed_symptom_text") or appt.get("problem_description") or ""
        )
        try:
            visit_no_val = max(1, int(float(appt.get("visit_no") or 1)))
        except (TypeError, ValueError):
            visit_no_val = 1
        rows.append(
            {
                "appointment_id": appt_id,
                "doctor_id": str(appt.get("doctor_id") or "unknown"),
                "department_id": str(appt.get("department_id") or "unknown"),
                "visit_type": str(appt.get("visit_type") or "appointment"),
                "visit_no": visit_no_val,
                "symptom_text": symptom_text,
                "actual_start": start_dt,
                "duration_min": round(float(duration_min), 2),
            }
        )

    if not rows:
        return pd.DataFrame(
            columns=[
                "appointment_id",
                "doctor_id",
                "department_id",
                "visit_type",
                "visit_no",
                "symptom_text",
                "actual_start",
                "duration_min",
            ]
        )

    df = pd.DataFrame(rows).sort_values("actual_start").reset_index(drop=True)
    return df


def add_causal_historical_features(df: pd.DataFrame) -> tuple[pd.DataFrame, dict[str, Any]]:
    """Compute strictly past-only doctor and department historical averages (zero leakage)."""
    out = df.copy()
    doc_hist: dict[str, list[float]] = {}
    dept_hist: dict[str, list[float]] = {}
    all_hist: list[float] = []

    doc_avgs: list[float] = []
    dept_avgs: list[float] = []

    for row in out.itertuples(index=False):
        overall = float(np.mean(all_hist)) if all_hist else 12.0
        d_vals = doc_hist.get(row.doctor_id)
        dp_vals = dept_hist.get(row.department_id)

        doc_avgs.append(float(np.mean(d_vals)) if d_vals else overall)
        dept_avgs.append(float(np.mean(dp_vals)) if dp_vals else overall)

        doc_hist.setdefault(row.doctor_id, []).append(float(row.duration_min))
        dept_hist.setdefault(row.department_id, []).append(float(row.duration_min))
        all_hist.append(float(row.duration_min))

    out["doctor_hist_avg_min"] = doc_avgs
    out["dept_hist_avg_min"] = dept_avgs

    summary = {
        "doctor_means": {k: round(float(np.mean(v)), 2) for k, v in doc_hist.items()},
        "doctor_counts": {k: len(v) for k, v in doc_hist.items()},
        "department_means": {k: round(float(np.mean(v)), 2) for k, v in dept_hist.items()},
        "department_counts": {k: len(v) for k, v in dept_hist.items()},
        "overall_mean": round(float(np.mean(all_hist)), 2) if all_hist else None,
        "total_valid_records": len(all_hist),
    }
    return out, summary


def compute_historical_statistics(db) -> dict[str, Any]:
    """Summarize valid completed clinic consultations for cold-start fallback hierarchy."""
    df = extract_valid_completed_records(db)
    if df.empty:
        return {
            "doctor_means": {},
            "doctor_counts": {},
            "department_means": {},
            "department_counts": {},
            "overall_mean": None,
            "total_valid_records": 0,
        }
    _, summary = add_causal_historical_features(df)
    return summary


def _build_adaptive_preprocessor(include_text: bool = True) -> ColumnTransformer:
    transformers: list[tuple[str, Any, Any]] = []
    if include_text:
        transformers.append(
            (
                "text",
                TfidfVectorizer(max_features=120, ngram_range=(1, 2), min_df=1),
                "symptom_text",
            )
        )
    transformers.extend(
        [
            (
                "cat",
                OneHotEncoder(handle_unknown="ignore"),
                ["doctor_id", "department_id", "visit_type"],
            ),
            (
                "num",
                Pipeline([("imp", SimpleImputer(strategy="median")), ("sc", StandardScaler())]),
                ["visit_no", "doctor_hist_avg_min", "dept_hist_avg_min"],
            ),
        ]
    )
    return ColumnTransformer(transformers=transformers, remainder="drop")


def train_adaptive_model(
    db,
    model_path: Path | str,
    metadata_path: Path | str,
    min_records: int = 20,
) -> dict[str, Any]:
    """Train and time-validate an adaptive symptom + doctor consultation duration model."""
    model_path = Path(model_path)
    metadata_path = Path(metadata_path)
    df_raw = extract_valid_completed_records(db)
    total = len(df_raw)
    if total < min_records:
        return {
            "trained": False,
            "status": "insufficient_data",
            "record_count": total,
            "min_required": min_records,
            "message": f"Need at least {min_records} valid completed consultations (found {total}).",
        }

    df, hist_summary = add_causal_historical_features(df_raw)
    split_idx = max(int(total * 0.75), 1)
    if split_idx >= total:
        split_idx = total - 1

    train_df = df.iloc[:split_idx].copy()
    val_df = df.iloc[split_idx:].copy()

    feature_cols = [
        "symptom_text",
        "doctor_id",
        "department_id",
        "visit_type",
        "visit_no",
        "doctor_hist_avg_min",
        "dept_hist_avg_min",
    ]
    X_train, y_train = train_df[feature_cols], train_df["duration_min"].to_numpy()
    X_val, y_val = val_df[feature_cols], val_df["duration_min"].to_numpy()

    include_text = bool(
        re.search(r"(?u)\b\w\w+\b", " ".join(train_df["symptom_text"].astype(str).tolist()))
    )

    candidates = {
        "Baseline_Median": Pipeline(
            [("prep", _build_adaptive_preprocessor(include_text)), ("reg", DummyRegressor(strategy="median"))]
        ),
        "Ridge_Text": Pipeline(
            [("prep", _build_adaptive_preprocessor(include_text)), ("reg", Ridge(alpha=5.0, random_state=42))]
        ),
        "RandomForest_Text": Pipeline(
            [
                ("prep", _build_adaptive_preprocessor(include_text)),
                (
                    "reg",
                    RandomForestRegressor(
                        n_estimators=120, max_depth=8, min_samples_leaf=3, random_state=42
                    ),
                ),
            ]
        ),
    }

    results: list[dict[str, Any]] = []
    fitted: dict[str, Pipeline] = {}
    for name, pipe in candidates.items():
        pipe.fit(X_train, y_train)
        pred = np.clip(pipe.predict(X_val), 1.0, 180.0)
        mae = float(mean_absolute_error(y_val, pred))
        rmse = float(root_mean_squared_error(y_val, pred))
        abs_err = np.abs(y_val - pred)
        results.append(
            {
                "model_name": name,
                "val_mae": round(mae, 4),
                "val_rmse": round(rmse, 4),
                "within_5_min_pct": round(float(np.mean(abs_err <= 5.0) * 100.0), 2),
            }
        )
        fitted[name] = pipe

    baseline_mae = next(r["val_mae"] for r in results if r["model_name"] == "Baseline_Median")
    ml_results = [r for r in results if r["model_name"] != "Baseline_Median"]
    best = min(ml_results, key=lambda r: (r["val_mae"], r["val_rmse"]))

    # Safety gate: never replace a working model if candidate fails sanity or is far worse than baseline
    if not np.isfinite(best["val_mae"]) or best["val_mae"] > baseline_mae * 1.15:
        return {
            "trained": False,
            "status": "validation_rejected",
            "record_count": total,
            "baseline_mae": baseline_mae,
            "candidate_best": best,
            "message": "New candidate did not pass validation threshold; keeping previous model.",
        }

    # Refit winning pipeline on all valid completed rows for deployment inference
    winning_pipe = candidates[best["model_name"]]
    winning_pipe.fit(df[feature_cols], df["duration_min"].to_numpy())

    model_path.parent.mkdir(parents=True, exist_ok=True)
    if model_path.exists():
        prev_backup = model_path.with_suffix(".prev.joblib")
        shutil.copy2(model_path, prev_backup)

    version_num = 1
    if metadata_path.exists():
        try:
            with open(metadata_path, "r", encoding="utf-8") as f:
                old_meta = json.load(f)
                version_num = int(old_meta.get("version_number", 0)) + 1
        except Exception:
            pass

    trained_at = datetime.now(timezone.utc).isoformat()
    version_tag = f"adaptive-v{version_num}"
    bundle = {
        "model_name": best["model_name"],
        "model_version": version_tag,
        "trained_at": trained_at,
        "pipeline": winning_pipe,
        "feature_cols": feature_cols,
        "residual_std_min": round(best["val_rmse"], 2),
        "hist_summary": hist_summary,
    }
    joblib.dump(bundle, model_path)

    metadata = {
        "trained": True,
        "status": "active",
        "model_name": best["model_name"],
        "model_version": version_tag,
        "version_number": version_num,
        "trained_at": trained_at,
        "record_count": total,
        "train_rows": len(train_df),
        "validation_rows": len(val_df),
        "val_mae": best["val_mae"],
        "validation_mae": best["val_mae"],
        "validation_rmse": best["val_rmse"],
        "baseline_mae": baseline_mae,
        "within_5_min_pct": best["within_5_min_pct"],
        "comparison": results,
    }
    metadata_path.parent.mkdir(parents=True, exist_ok=True)
    with open(metadata_path, "w", encoding="utf-8") as f:
        json.dump(metadata, f, indent=2)

    return metadata


def predict_with_adaptive_model(
    model_path: Path | str,
    payload: dict[str, Any],
    hist_summary: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Run inference using the trained clinic adaptive model if present and loadable."""
    model_path = Path(model_path)
    hist_summary = hist_summary or {}
    if not model_path.exists():
        return None
    bundle = joblib.load(model_path)
    pipe = bundle["pipeline"]
    overall = hist_summary.get("overall_mean") or bundle["hist_summary"].get("overall_mean") or 12.0
    doc_id = str(payload.get("doctor_id") or "unknown")
    dept_id = str(payload.get("department_id") or "unknown")
    doc_avg = hist_summary.get("doctor_means", {}).get(doc_id) or overall
    dept_avg = hist_summary.get("department_means", {}).get(dept_id) or overall

    row = pd.DataFrame(
        [
            {
                "symptom_text": _clean_symptom_text(
                    payload.get("confirmed_symptom_text") or payload.get("problem_description") or ""
                ),
                "doctor_id": doc_id,
                "department_id": dept_id,
                "visit_type": str(payload.get("visit_type") or "appointment"),
                "visit_no": max(1, int(payload.get("visit_no") or 1)),
                "doctor_hist_avg_min": float(doc_avg),
                "dept_hist_avg_min": float(dept_avg),
            }
        ]
    )
    pred = float(np.clip(pipe.predict(row)[0], 2.0, 120.0))
    spread = max(2.0, float(bundle.get("residual_std_min") or 4.0))
    return {
        "predicted_duration_min": round(pred, 2),
        "lower_bound_min": round(max(2.0, pred - spread), 2),
        "upper_bound_min": round(min(120.0, pred + spread), 2),
        "model_name": bundle["model_name"],
        "model_version": bundle["model_version"],
        "trained_at": bundle["trained_at"],
    }
