"""Evaluation metrics and prediction interval diagnostics."""

from __future__ import annotations

from typing import Any

import numpy as np
from sklearn.metrics import mean_absolute_error, median_absolute_error, r2_score, root_mean_squared_error


def regression_metrics(y_true: np.ndarray, y_pred: np.ndarray) -> dict[str, float]:
    """Compute core regression metrics in minutes."""
    return {
        "mae": round(float(mean_absolute_error(y_true, y_pred)), 4),
        "rmse": round(float(root_mean_squared_error(y_true, y_pred)), 4),
        "r2": round(float(r2_score(y_true, y_pred)), 4),
        "medae": round(float(median_absolute_error(y_true, y_pred)), 4),
    }


def error_distribution(y_true: np.ndarray, y_pred: np.ndarray) -> dict[str, Any]:
    """Summarize residual error distribution and tolerance bands."""
    abs_err = np.abs(y_true - y_pred)
    residuals = y_true - y_pred
    return {
        "within_3_min_pct": round(float(np.mean(abs_err <= 3.0) * 100.0), 2),
        "within_5_min_pct": round(float(np.mean(abs_err <= 5.0) * 100.0), 2),
        "within_10_min_pct": round(float(np.mean(abs_err <= 10.0) * 100.0), 2),
        "p50_abs_error": round(float(np.percentile(abs_err, 50)), 4),
        "p75_abs_error": round(float(np.percentile(abs_err, 75)), 4),
        "p90_abs_error": round(float(np.percentile(abs_err, 90)), 4),
        "mean_residual_bias": round(float(np.mean(residuals)), 4),
    }


def interval_metrics(
    y_true: np.ndarray,
    lower: np.ndarray,
    upper: np.ndarray,
) -> dict[str, float]:
    """Measure empirical coverage and average width of prediction intervals."""
    covered = (y_true >= lower) & (y_true <= upper)
    widths = upper - lower
    return {
        "empirical_coverage_pct": round(float(np.mean(covered) * 100.0), 2),
        "mean_interval_width_min": round(float(np.mean(widths)), 4),
        "median_interval_width_min": round(float(np.median(widths)), 4),
    }
