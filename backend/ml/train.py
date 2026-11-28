"""Training, model selection, conformal calibration, and evaluation pipeline for Sanjeevani."""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
import shap
from lightgbm import LGBMRegressor
from sklearn.dummy import DummyRegressor
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.pipeline import Pipeline

from ml.data_loader import load_hangu_dataset
from ml.evaluate import error_distribution, interval_metrics, regression_metrics
from ml.feature_schema import ALL_MODEL_FEATURES, FEATURE_HUMAN_LABELS
from ml.preprocessing import (
    build_preprocessor,
    engineer_causal_features,
    impute_history_priors,
)

MODEL_VERSION = "1.0.0-hangu-cqr"


def _aggregate_feature_importance(
    feature_names: list[str],
    importances: np.ndarray,
) -> list[dict[str, Any]]:
    """Aggregate one-hot encoded importances back to raw logical feature names."""
    totals: dict[str, float] = {feat: 0.0 for feat in ALL_MODEL_FEATURES}
    for name, val in zip(feature_names, importances):
        clean = name.split("__", 1)[-1]
        matched = None
        for raw_feat in sorted(ALL_MODEL_FEATURES, key=len, reverse=True):
            if clean == raw_feat or clean.startswith(f"{raw_feat}_"):
                matched = raw_feat
                break
        if matched:
            totals[matched] += float(abs(val))

    grand_total = sum(totals.values()) or 1.0
    ranked = sorted(totals.items(), key=lambda kv: kv[1], reverse=True)
    return [
        {
            "feature": feat,
            "label": FEATURE_HUMAN_LABELS.get(feat, feat),
            "importance": round(score / grand_total, 4),
        }
        for feat, score in ranked
    ]


def train_and_evaluate(
    dataset_path: str | Path | None = None,
    output_dir: str | Path | None = None,
) -> dict[str, Any]:
    """Run full chronological training, model comparison, conformal calibration, and export."""
    ml_dir = Path(output_dir) if output_dir else Path(__file__).resolve().parent
    models_dir = ml_dir / "models"
    reports_dir = ml_dir / "reports"
    models_dir.mkdir(parents=True, exist_ok=True)
    reports_dir.mkdir(parents=True, exist_ok=True)

    df_raw, quality_report = load_hangu_dataset(dataset_path)
    df_feat, _ = engineer_causal_features(df_raw)

    # Strict chronological session-grouped split (60% / 20% / 20% by session index)
    sessions = sorted(df_feat["Session"].unique())
    n_sess = len(sessions)
    train_cutoff = sessions[int(n_sess * 0.60) - 1]
    val_cutoff = sessions[int(n_sess * 0.80) - 1]

    train_mask = df_feat["Session"] <= train_cutoff
    val_mask = (df_feat["Session"] > train_cutoff) & (df_feat["Session"] <= val_cutoff)
    test_mask = df_feat["Session"] > val_cutoff

    train_df = df_feat.loc[train_mask].copy()
    val_df = df_feat.loc[val_mask].copy()
    test_df = df_feat.loc[test_mask].copy()

    # Derive priors strictly from training split to prevent leakage
    new_prior = float(train_df.loc[train_df["is_return_visit"] == 0, "duration_min"].mean())
    ret_prior = float(train_df.loc[train_df["is_return_visit"] == 1, "duration_min"].mean())

    X_train = impute_history_priors(train_df[ALL_MODEL_FEATURES], new_prior, ret_prior)
    y_train = train_df["duration_min"].to_numpy()

    X_val = impute_history_priors(val_df[ALL_MODEL_FEATURES], new_prior, ret_prior)
    y_val = val_df["duration_min"].to_numpy()

    X_test = impute_history_priors(test_df[ALL_MODEL_FEATURES], new_prior, ret_prior)
    y_test = test_df["duration_min"].to_numpy()

    candidates: dict[str, Pipeline] = {
        "Baseline_Mean": Pipeline(
            [("prep", build_preprocessor()), ("reg", DummyRegressor(strategy="mean"))]
        ),
        "Baseline_Median": Pipeline(
            [("prep", build_preprocessor()), ("reg", DummyRegressor(strategy="median"))]
        ),
        "Ridge_Regression": Pipeline(
            [("prep", build_preprocessor()), ("reg", Ridge(alpha=10.0, random_state=42))]
        ),
        "Random_Forest": Pipeline(
            [
                ("prep", build_preprocessor()),
                (
                    "reg",
                    RandomForestRegressor(
                        n_estimators=300,
                        max_depth=10,
                        min_samples_leaf=12,
                        random_state=42,
                        n_jobs=-1,
                    ),
                ),
            ]
        ),
        "LightGBM_Regressor": Pipeline(
            [
                ("prep", build_preprocessor()),
                (
                    "reg",
                    LGBMRegressor(
                        n_estimators=220,
                        learning_rate=0.03,
                        num_leaves=20,
                        max_depth=5,
                        min_child_samples=35,
                        subsample=0.85,
                        colsample_bytree=0.85,
                        reg_alpha=1.0,
                        reg_lambda=2.0,
                        random_state=42,
                        verbose=-1,
                    ),
                ),
            ]
        ),
    }

    comparison_results: list[dict[str, Any]] = []
    fitted_models: dict[str, Pipeline] = {}

    for name, pipe in candidates.items():
        pipe.fit(X_train, y_train)
        fitted_models[name] = pipe

        val_pred = np.clip(pipe.predict(X_val), 2.0, 60.0)
        test_pred = np.clip(pipe.predict(X_test), 2.0, 60.0)

        comparison_results.append(
            {
                "model_name": name,
                "validation": regression_metrics(y_val, val_pred),
                "test": regression_metrics(y_test, test_pred),
                "test_error_distribution": error_distribution(y_test, test_pred),
            }
        )

    # Select best non-dummy model by Validation MAE (tie-break RMSE)
    ml_candidates = [r for r in comparison_results if not r["model_name"].startswith("Baseline_")]
    best_entry = min(
        ml_candidates,
        key=lambda r: (r["validation"]["mae"], r["validation"]["rmse"]),
    )
    best_name = best_entry["model_name"]
    best_pipeline = fitted_models[best_name]

    # Train Quantile Regressors (10th / 90th percentile) + Conformalized Quantile Regression (CQR)
    alpha_target = 0.20  # 80% target coverage interval
    q_low_pipe = Pipeline(
        [
            ("prep", build_preprocessor()),
            (
                "reg",
                LGBMRegressor(
                    objective="quantile",
                    alpha=0.10,
                    n_estimators=200,
                    learning_rate=0.03,
                    num_leaves=18,
                    max_depth=5,
                    min_child_samples=35,
                    random_state=42,
                    verbose=-1,
                ),
            ),
        ]
    )
    q_high_pipe = Pipeline(
        [
            ("prep", build_preprocessor()),
            (
                "reg",
                LGBMRegressor(
                    objective="quantile",
                    alpha=0.90,
                    n_estimators=200,
                    learning_rate=0.03,
                    num_leaves=18,
                    max_depth=5,
                    min_child_samples=35,
                    random_state=42,
                    verbose=-1,
                ),
            ),
        ]
    )
    q_low_pipe.fit(X_train, y_train)
    q_high_pipe.fit(X_train, y_train)

    val_q_low = np.clip(q_low_pipe.predict(X_val), 2.0, 60.0)
    val_q_high = np.clip(q_high_pipe.predict(X_val), 2.0, 60.0)
    # CQR nonconformity score on calibration (validation) set
    cqr_scores = np.maximum(val_q_low - y_val, y_val - val_q_high)
    n_cal = len(cqr_scores)
    q_level = min(1.0, float(np.ceil((n_cal + 1) * (1.0 - alpha_target)) / n_cal))
    cqr_adjustment = float(np.quantile(cqr_scores, q_level, method="higher"))

    test_pred_best = np.clip(best_pipeline.predict(X_test), 2.0, 60.0)
    test_lower = np.clip(q_low_pipe.predict(X_test) - cqr_adjustment, 2.0, 60.0)
    test_upper = np.clip(q_high_pipe.predict(X_test) + cqr_adjustment, 2.0, 60.0)
    # Ensure bounds bracket point prediction gracefully
    test_lower = np.minimum(test_lower, test_pred_best)
    test_upper = np.maximum(test_upper, test_pred_best)

    cqr_test_metrics = interval_metrics(y_test, test_lower, test_upper)

    # Feature importance + SHAP global summary
    prep = best_pipeline.named_steps["prep"]
    reg = best_pipeline.named_steps["reg"]
    transformed_names = list(prep.get_feature_names_out())

    if hasattr(reg, "feature_importances_"):
        raw_importances = np.asarray(reg.feature_importances_, dtype=float)
    elif hasattr(reg, "coef_"):
        raw_importances = np.abs(np.asarray(reg.coef_, dtype=float))
    else:
        raw_importances = np.ones(len(transformed_names), dtype=float)

    feature_importance_ranked = _aggregate_feature_importance(transformed_names, raw_importances)

    shap_importance_ranked: list[dict[str, Any]] = []
    if best_name in {"LightGBM_Regressor", "Random_Forest"}:
        X_sample_trans = prep.transform(X_test.iloc[: min(300, len(X_test))])
        explainer = shap.TreeExplainer(reg)
        shap_vals = explainer.shap_values(X_sample_trans)
        mean_abs_shap = np.mean(np.abs(shap_vals), axis=0)
        shap_importance_ranked = _aggregate_feature_importance(transformed_names, mean_abs_shap)

    trained_at = datetime.now(timezone.utc).isoformat()
    artifact = {
        "model_name": best_name,
        "model_version": MODEL_VERSION,
        "trained_at": trained_at,
        "point_pipeline": best_pipeline,
        "quantile_low_pipeline": q_low_pipe,
        "quantile_high_pipeline": q_high_pipe,
        "cqr_adjustment_min": cqr_adjustment,
        "target_coverage": 1.0 - alpha_target,
        "priors": {
            "new_patient_prior_min": round(new_prior, 4),
            "return_patient_prior_min": round(ret_prior, 4),
        },
        "feature_columns": ALL_MODEL_FEATURES,
        "feature_importance": feature_importance_ranked,
        "shap_importance": shap_importance_ranked,
    }

    artifact_path = models_dir / "consultation_duration_model.joblib"
    joblib.dump(artifact, artifact_path)

    metadata = {
        "model_name": best_name,
        "model_version": MODEL_VERSION,
        "trained_at": trained_at,
        "artifact_path": "ml/models/consultation_duration_model.joblib",
        "dataset": {
            "name": "Hangu Open Data (Data.csv)",
            "source_url": "https://github.com/fenghaolin/HanguData",
            "doi": "https://doi.org/10.3390/data8030047",
            "license": "CC BY-NC-SA 4.0",
            "total_records": quality_report["total_records"],
            "total_sessions": quality_report["total_sessions"],
            "unique_patients": quality_report["unique_patients"],
        },
        "split_strategy": {
            "type": "chronological_session_grouped",
            "train_sessions": f"1-{int(train_cutoff)}",
            "validation_sessions": f"{int(train_cutoff) + 1}-{int(val_cutoff)}",
            "test_sessions": f"{int(val_cutoff) + 1}-{int(sessions[-1])}",
            "train_rows": int(len(train_df)),
            "validation_rows": int(len(val_df)),
            "test_rows": int(len(test_df)),
        },
        "target_unit": "minutes",
        "priors": artifact["priors"],
        "selected_model_metrics": {
            "validation": best_entry["validation"],
            "test": best_entry["test"],
            "test_error_distribution": best_entry["test_error_distribution"],
        },
        "uncertainty": {
            "method": "Conformalized Quantile Regression (CQR)",
            "target_coverage_pct": 80.0,
            "cqr_adjustment_min": round(cqr_adjustment, 4),
            "test_interval_metrics": cqr_test_metrics,
        },
        "model_comparison": comparison_results,
        "feature_importance": feature_importance_ranked,
        "shap_importance": shap_importance_ranked,
        "limitations": [
            "Trained on single-clinic outpatient data (Hangu Clinic, China); local hospital calibration is recommended before clinical deployment.",
            "Does not directly observe unplanned clinical emergencies or doctor pauses; live queue interruptions are handled deterministically by the Queue Engine.",
            "Returning-patient historical features rely on prior-session records; first-time visitors fall back to visit-type training priors.",
        ],
    }

    metadata_path = ml_dir / "model_metadata.json"
    report_path = reports_dir / "evaluation_report.json"
    with open(metadata_path, "w", encoding="utf-8") as f:
        json.dump(metadata, f, indent=2)
    with open(report_path, "w", encoding="utf-8") as f:
        json.dump({"quality_report": quality_report, **metadata}, f, indent=2)

    return metadata


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Train Sanjeevani consultation duration ML model.")
    parser.add_argument("--dataset", type=str, default=None, help="Path to HanguData Data.csv")
    parser.add_argument("--output-dir", type=str, default=None, help="ML output root directory")
    args = parser.parse_args()
    result = train_and_evaluate(dataset_path=args.dataset, output_dir=args.output_dir)
    print(json.dumps(result["selected_model_metrics"], indent=2))
    print("Uncertainty:", json.dumps(result["uncertainty"], indent=2))
