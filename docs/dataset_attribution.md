# Dataset Attribution & License Compliance

## Dataset Used for ML Training

Sanjeevani's consultation duration prediction model is trained on the published **Hangu Open Data** outpatient consultation service-time dataset.

- **Repository:** https://github.com/fenghaolin/HanguData
- **DOI (Zenodo):** https://doi.org/10.5281/zenodo.7484205
- **License:** Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International (**CC BY-NC-SA 4.0**)
  - Full license text: https://creativecommons.org/licenses/by-nc-sa/4.0/

## Required Citations

1. **Data Descriptor Paper:**
   > Feng, Haolin, Yiwu Jia, Siyi Zhou, Hongyi Chen, and Teng Huang. "A Dataset of Service Time and Related Patient Characteristics from an Outpatient Clinic." *Data* 8, no. 3 (2023): 47. https://doi.org/10.3390/data8030047

2. **Methodology / Decision Support Paper:**
   > Feng, H., Jia, Y., Huang, T., Zhou, S., & Chen, H. (2024). "An adaptive decision support system for outpatient appointment scheduling with heterogeneous service times." *Scientific Reports*, 14(1), 27731. https://doi.org/10.1038/s41598-024-77873-x

## Verified Dataset Schema (`Data.csv` — 6,637 records, 381 sessions)

| Column | Type | Description | Used Before Consultation? |
|---|---|---|---|
| `ID` | string | Encrypted unique patient identifier (2,429 unique patients) | Yes (to aggregate strictly prior-session history `Session < current`) |
| `Session` | integer (1..381) | Chronological half-day clinic session index | Yes (grouping & chronological split key) |
| `Month` | string | Calendar month (`January`–`December`) | Yes |
| `DayOfWeek` | string | Clinic day (`Tuesday`, `Wednesday`, `Friday`, `Saturday`) | Yes |
| `WorkingDay` | boolean | Working day indicator | Yes |
| `AM_PM` | string | Half-day shift (`morning`, `afternoon`) | Yes |
| `Visit.No` | integer | Visit sequence number for the condition (`1` = new, `>1` = return) | Yes |
| `Gender` | string | Patient gender (`F`, `M`) | Yes |
| `M.Cancer` | boolean | Primary cancer-related consultation flag | Yes |
| `S.Cancer` | boolean | Secondary cancer comorbidity flag | Yes |
| `StartTime` | string (`HH:MM:SS`) | Timestamp when physician opened the record | Excluded as direct feature (actual start depends on prior queue delays) |
| `PayTime` | string (`HH:MM:SS`) | Post-consultation front-desk payment timestamp (279 nulls) | **Strictly excluded** (post-consultation target leakage) |
| `Address` | string | Proximity tier (`In the city`, `Out of city`, `Out of province`, 2,392 nulls) | Yes (missing imputed as `Unknown`) |
| `ServTime` | integer (seconds) | Observed consultation service duration in seconds (180s–3,457s) | **Target variable** (`ServTime / 60.0` minutes) |

## Scope & Limitations

- The Hangu dataset originates from a single specialist outpatient clinic in China; it does **not** contain multi-hospital IDs, Indian traffic data, doctor pause events, or emergency flags.
- Sanjeevani uses this dataset exclusively to learn pre-consultation patient & temporal service-time patterns (in minutes). Operational dynamics (doctor pauses, emergencies, multi-doctor queues, and patient travel time) are handled separately by the **Live Queue Engine** and **Travel-Aware Arrival Service**.
- All patient records in the live Sanjeevani demo are **synthetic** and clearly separated from the real public training dataset.
