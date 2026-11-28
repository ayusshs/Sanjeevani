# Sanjeevani — AI-Powered Predictive OPD Queue & Patient Arrival Intelligence

> **"Sanjeevani predicts when the doctor is likely to be ready, calculates the patient's waiting time and tells the patient when to leave home."**

## Overview
Sanjeevani replaces static hospital token guesswork with three connected layers:
1. **Real ML Consultation Duration Prediction (`backend/ml/`)**: Trained on the published Hangu Open Data outpatient consultation dataset (6,637 records across 381 sessions, CC BY-NC-SA 4.0) using chronological session-grouped validation and Conformalized Quantile Regression (80% target coverage).
2. **Deterministic Live Queue Engine (`backend/app/queue_engine/`)**: Computes patient-wise consultation start times by summing remaining active consultation time, ML-predicted durations ahead in the queue, emergency priority overrides, and live doctor pause/resume events.
3. **Travel-Aware Arrival & Real-Time Notifications (`backend/app/services/travel_service.py`, `notifications/`)**: Calculates `Recommended Departure = Predicted Consultation Start − Travel Duration − Arrival Buffer` and broadcasts live updates over Flask-SocketIO.

## Project Structure
```
sanjeevani/
├── frontend/              # React + Vite + TypeScript + Tailwind CSS + Recharts + Socket.IO
├── backend/
│   ├── app/               # Flask API, RBAC auth, queue engine, notifications, Socket.IO
│   ├── ml/                # Data loader, causal preprocessing, training, evaluation, inference
│   ├── tests/             # ML and backend pytest suite
│   └── run.py
├── data/raw/HanguData/    # Public training dataset (cloned from fenghaolin/HanguData)
├── docs/                  # Architecture, ML report, dataset attribution, 90s demo script
├── .env.example
└── README.md
```

## Quick Start

### 1. Train the ML Model (Optional — artifact is pre-trained)
```bash
cd backend
python -m ml.train
```

### 2. Configure Environment
Copy `.env.example` to `.env` and set `MONGODB_URI` for MongoDB Atlas (or keep `USE_MONGOMOCK=true` for offline/local hackathon demonstration).

### 3. Start Backend (Port 5050)
```bash
cd backend
python run.py
```

### 4. Start Frontend
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173`.

## Demo Credentials (Password: `Demo@123`)
- **Patient (Token #10):** `patient@sanjeevani.demo`
- **Doctor (Oncology):** `doctor.kavita@sanjeevani.demo`
- **Doctor (General OPD):** `doctor.rohan@sanjeevani.demo`
- **Hospital Admin:** `admin@sanjeevani.demo`

## Dataset Attribution
Feng, Haolin, Yiwu Jia, Siyi Zhou, Hongyi Chen, and Teng Huang. "A Dataset of Service Time and Related Patient Characteristics from an Outpatient Clinic." *Data* 8, no. 3 (2023): 47. https://doi.org/10.3390/data8030047 (CC BY-NC-SA 4.0).
