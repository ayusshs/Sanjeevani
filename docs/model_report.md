# Sanjeevani Consultation Duration ML Report

## 1. Objective & Leakage Prevention

The ML pipeline predicts **individual outpatient consultation duration (in minutes)** before the consultation begins.

- **Dataset:** Hangu Open Data (`Data.csv`, 6,637 records across 381 chronological half-day clinic sessions, 2,429 unique patients).
- **Target:** `duration_min = ServTime / 60.0` (range: 3.00–57.62 min, mean: 13.37 min, median: 12.08 min).
- **Leakage Guard:** `PayTime` (post-consultation payment), `StartTime`, and future session observations are strictly excluded. Patient historical features (`hist_avg_duration_min`, `hist_last_duration_min`, `hist_visit_count`) are computed strictly from earlier sessions (`Session < current_session`).
- **Validation Strategy:** Chronological session-grouped split:
  - **Train:** Sessions 1–228 (3,882 records)
  - **Validation / Conformal Calibration:** Sessions 229–304 (1,343 records)
  - **Held-Out Test:** Sessions 305–381 (1,412 records)

## 2. Model Comparison (Chronological Split)

| Model | Val MAE (min) | Val RMSE (min) | Val R² | Test MAE (min) | Test RMSE (min) | Test R² | Test MedAE (min) |
|---|---:|---:|---:|---:|---:|---:|---:|
| Baseline Mean | 4.8145 | 6.3341 | -0.0021 | 4.8423 | 6.3399 | -0.0057 | 4.2083 |
| Baseline Median | 4.6513 | 6.3990 | -0.0227 | 4.6436 | 6.3680 | -0.0146 | 3.7500 |
| Ridge Regression | 4.5348 | 6.0121 | 0.0972 | 4.6442 | 6.0609 | 0.0809 | 3.8887 |
| **Random Forest** *(Selected)* | **4.4562** | **5.9491** | **0.1160** | **4.5853** | **6.1128** | **0.0651** | **3.7001** |
| LightGBM Regressor | 4.4926 | 5.9794 | 0.1070 | 4.6199 | 6.1083 | 0.0664 | 3.7540 |

## 3. Held-Out Test Error Distribution (Selected Model)

- Within ±3 minutes: **39.52%**
- Within ±5 minutes: **65.30%**
- Within ±10 minutes: **92.49%**
- 75th percentile absolute error: **6.16 min**
- 90th percentile absolute error: **9.00 min**

## 4. Calibrated Prediction Intervals (CQR)

- **Method:** Conformalized Quantile Regression (10th and 90th percentile LightGBM quantile regressors calibrated on Sessions 229–304).
- **CQR Calibration Adjustment:** `+0.9486` minutes
- **Target Coverage:** `80.0%`
- **Empirical Held-Out Test Coverage:** **`80.24%`**
- **Mean Interval Width:** `13.80 min` (Median: `13.54 min`)

## 5. Top Global Drivers (TreeSHAP)

1. Patient's historical average consultation duration (`31.05%`)
2. Standard working day schedule (`13.86%`)
3. Residential proximity tier (`9.33%`)
4. Patient's most recent consultation duration (`6.50%`)
5. Seasonal month pattern (`6.37%`)
6. Primary oncology complexity flag (`6.12%`)
