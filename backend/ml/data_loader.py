"""Dataset loader and data quality validator for HanguData."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pandas as pd

from ml.feature_schema import RAW_REQUIRED_COLUMNS


def default_dataset_path() -> Path:
    """Resolve the default path to HanguData/Data.csv relative to project root."""
    repo_root = Path(__file__).resolve().parents[2]
    return repo_root / "data" / "raw" / "HanguData" / "Data.csv"


def load_hangu_dataset(csv_path: str | Path | None = None) -> tuple[pd.DataFrame, dict[str, Any]]:
    """Load and validate HanguData/Data.csv, returning the DataFrame and quality report."""
    path = Path(csv_path) if csv_path else default_dataset_path()
    if not path.exists():
        raise FileNotFoundError(
            f"Hangu dataset not found at {path}. "
            "Clone https://github.com/fenghaolin/HanguData into data/raw/HanguData first."
        )

    df = pd.read_csv(path)
    missing_cols = [col for col in RAW_REQUIRED_COLUMNS if col not in df.columns]
    if missing_cols:
        raise ValueError(f"Dataset is missing required columns: {missing_cols}")

    null_counts = {col: int(df[col].isna().sum()) for col in df.columns}
    df = df.copy()
    df["ServTime"] = pd.to_numeric(df["ServTime"], errors="coerce")
    df = df.dropna(subset=["ServTime", "Session", "Visit.No"]).reset_index(drop=True)
    df = df[df["ServTime"] > 0].reset_index(drop=True)

    # Target in minutes; HanguData records ServTime in seconds
    df["duration_min"] = df["ServTime"] / 60.0

    # Preserve chronological order across clinic sessions
    df["orig_row_order"] = range(len(df))
    df = df.sort_values(["Session", "orig_row_order"]).reset_index(drop=True)

    quality_report = {
        "dataset_path": str(path),
        "total_records": int(len(df)),
        "unique_patients": int(df["ID"].nunique()),
        "total_sessions": int(df["Session"].nunique()),
        "session_min": int(df["Session"].min()),
        "session_max": int(df["Session"].max()),
        "null_counts": null_counts,
        "duration_min_summary": {
            "mean": round(float(df["duration_min"].mean()), 4),
            "median": round(float(df["duration_min"].median()), 4),
            "std": round(float(df["duration_min"].std()), 4),
            "min": round(float(df["duration_min"].min()), 4),
            "max": round(float(df["duration_min"].max()), 4),
        },
    }
    return df, quality_report
