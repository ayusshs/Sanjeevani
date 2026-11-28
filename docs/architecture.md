# Sanjeevani System Architecture

## Core Product Statement
> "Sanjeevani predicts when the doctor is likely to be ready, calculates the patient's waiting time and tells the patient when to leave home."

## High-Level Component Diagram

```
+-------------------------------------------------------------------+
|                   React + TypeScript + Tailwind                   |
|  Landing | Patient | Appointments | Queue | Doctor | Admin | AI   |
|               Socket.IO Client + Axios + Recharts                 |
+----------------------------------+--------------------------------+
                                   | REST (/api/*) + WebSocket
+----------------------------------v--------------------------------+
|                    Flask + Flask-SocketIO Backend                 |
|                                                                   |
|  +------------------+   +--------------------+   +-------------+  |
|  | Auth & RBAC      |   | Live Queue Engine  |   | Notification|  |
|  | (JWT: patient,   |   | (ETA, Pause/Resume|   | Engine      |  |
|  |  doctor, admin)  |   |  Emergency, Walk-in|   | (Dedup +    |  |
|  +------------------+   +---------+----------+   |  Socket.IO) |  |
|                                   |              +-------------+  |
|  +------------------+   +---------v----------+                    |
|  | Travel Arrival   |   | ML Inference Mod   |                    |
|  | Service          |   | (backend/ml/)      |                    |
|  | (Departure Calc) |   | LightGBM + CQR     |                    |
|  +------------------+   +--------------------+                    |
+----------------------------------+--------------------------------+
                                   | PyMongo
+----------------------------------v--------------------------------+
|                      MongoDB Atlas (12 Collections)               |
|  users, hospitals, departments, doctors, appointments,            |
|  queue_entries, consultation_events, doctor_status_events,        |
|  notifications, travel_history, model_predictions, model_metadata |
+-------------------------------------------------------------------+
```

## Separation of Concerns

1. **ML Consultation Duration Predictor (`backend/ml/`)**
   - Strictly predicts individual consultation duration (minutes) and 80% conformal prediction bounds `[lower, upper]` before consultation begins.
   - Trained offline on `HanguData/Data.csv` using chronological session-grouped splits (no session leakage, no `PayTime` leakage).
   - Provides per-prediction feature explanations via TreeSHAP / feature contributions.
   - Never makes clinical triage or priority decisions.

2. **Live Queue Engine (`backend/app/queue_engine/engine.py`)**
   - Deterministic, stateful queue calculator separate from the ML model.
   - Computes patient-wise `estimated_consultation_start` and `estimated_wait_minutes` by summing:
     - Remaining consultation duration of the currently active patient (`max(1.0, predicted - elapsed)`).
     - Predicted consultation durations of all active patients ahead in the queue (respecting hospital-approved emergency priority).
     - Active doctor pause/interruption overhead (`max(estimated_pause_remaining, 0)` when `PAUSED` or `EMERGENCY`).

3. **Travel-Aware Departure Service (`backend/app/services/travel_service.py`)**
   - Computes `recommended_departure_time = estimated_consultation_start - travel_duration - arrival_buffer`.
   - Supports patient-provided travel duration and optional consented `travel_history` averages by time-of-day.

4. **Notification & Real-Time Event Layer**
   - Persists notifications in MongoDB and broadcasts live events (`queue_updated`, `doctor_status_changed`, `doctor_paused`, `doctor_resumed`, `eta_updated`, `notification_created`) over Flask-SocketIO.
   - Prevents duplicate spam with ETA-shift threshold filtering (>= 5 minutes).
