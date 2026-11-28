# Sanjeevani 90-Second Judge Demonstration Script

## Setup Before Pitch
1. Ensure backend (`python run.py` on port `5050`) and frontend (`npm run dev` on port `5173`) are running.
2. Click **Reset Demo Data** on the landing page (or `POST /api/demo/reset`) so both doctors have clean synthetic queues.

## 90-Second Walkthrough

1. **0:00 – 0:15 | The Problem & Core Statement (Landing Page `/`)**
   - *"Patients sit in OPD halls for 3–4 hours because a static token number cannot predict when a doctor will actually be free. Sanjeevani predicts when the doctor is likely to be ready, calculates waiting time, and tells the patient when to leave home."*
   - Click **Ananya Sharma — Patient (Token #10)** to enter the Patient Dashboard (`/patient`).

2. **0:15 – 0:35 | ML Prediction + Travel-Aware Departure (`/patient`)**
   - Point out **Token #10**, her **ML-predicted consultation duration** + **80% CQR interval**, and the prominent **Recommended Departure Time** card (`Predicted consultation start − 40 min travel − 5 min arrival buffer`).
   - Show the **AI explanation** citing real TreeSHAP drivers (no hardcoded averages).

3. **0:35 – 1:05 | Live Doctor Pause & Instant Recalculation (Split Screen: `/doctor` + `/patient` or `/queue`)**
   - Open `/doctor` in a second tab as **Dr. Kavita Deshmukh**.
   - Click **Pause OPD & Notify Patients** (Reason: `Emergency`, Expected: `20 min`).
   - Switch back to `/patient` (without refreshing!): the **amber PAUSED banner** appears instantly via Socket.IO, Ananya's **Recommended Departure Time** shifts forward dynamically, and the **Notification Inbox** shows the live delay alert.

4. **1:05 – 1:20 | Doctor Resume & Queue Recovery**
   - In `/doctor`, click **Resume OPD & Recalculate Queue**.
   - `/patient` and `/queue` immediately reflect `BUSY` / `AVAILABLE` status and send the updated consultation estimate notification.

5. **1:20 – 1:30 | Genuine ML Transparency (`/ai-metrics`)**
   - Show `/ai-metrics`: Hangu Open Data (6,637 consultations, CC BY-NC-SA 4.0), chronological session-grouped split, Random Forest vs Baselines (**4.59 min Test MAE**, **80.24% CQR empirical coverage**), and real TreeSHAP feature drivers.
