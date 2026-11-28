# Sanjeevani Production & Real-Data Deployment Guide

## 1. Prerequisites for Real Deployment

1. **MongoDB Atlas Cluster (Free M0 or higher):**
   - Create a cluster at https://cloud.mongodb.com.
   - Create a database user and allow network access (`0.0.0.0/0` for Render/Railway dynamic IPs).
   - Copy your connection string:
     ```
     mongodb+srv://<username>:<password>@cluster0.xxxxx.mongodb.net/sanjeevani?retryWrites=true&w=majority
     ```
2. **Trained ML Model Artifact (Included):**
   - [`backend/ml/models/consultation_duration_model.joblib`](../backend/ml/models/consultation_duration_model.joblib) (5.75 MB) is pre-trained on Hangu Open Data (`Data.csv`, 6,637 consultations) and tracked via `.gitignore` exception so it deploys automatically.
   - To retrain from scratch:
     ```bash
     git clone --depth 1 https://github.com/fenghaolin/HanguData.git data/raw/HanguData
     cd backend && python -m ml.train
     ```
3. **Optional Live Distance / Routing Key (OpenRouteService):**
   - Sign up for a free API key at https://openrouteservice.org and set `ORS_API_KEY`.
   - If `ORS_API_KEY` is omitted, Sanjeevani reports straight-line distance honestly and uses patient-entered travel time without inventing fake live traffic.

---

## 2. Verify Real DB + Real ML Locally Before Pushing

Create `.env` in the project root from `.env.example`:
```env
FLASK_ENV=production
DEMO_MODE=false
USE_MONGOMOCK=false
AUTO_BOOTSTRAP_CLINIC=true
SERVE_FRONTEND=true
MONGODB_URI=mongodb+srv://<user>:<pass>@cluster0.xxxxx.mongodb.net/sanjeevani?retryWrites=true&w=majority
MONGODB_DB_NAME=sanjeevani
SECRET_KEY=<generate-strong-random-hex>
JWT_SECRET_KEY=<generate-strong-random-hex>
ORS_API_KEY=<optional-ors-key>
```

Run the built-in production health check:
```bash
cd backend
python -m app.cli check-health
```
This pings MongoDB Atlas, loads `consultation_duration_model.joblib`, and executes a real duration inference check.

---

## 3. Deploy Option A — Single-Service Docker / Render (Recommended)

`Dockerfile` and `render.yaml` build the React frontend (`frontend/dist`) and serve both the SPA and Flask+SocketIO+ML backend from one origin (zero CORS/WebSocket issues):

1. Push the repository to GitHub:
   ```bash
   git init
   git add .
   git commit -m "Initial Sanjeevani production release"
   git branch -M main
   git remote add origin <your-github-repo-url>
   git push -u origin main
   ```
2. In Render Dashboard → **New → Blueprint**, select your repository (`render.yaml` is detected automatically).
3. Enter `MONGODB_URI` (and optional `ORS_API_KEY`).
4. Click **Apply**. Render builds the Docker image, verifies `/api/health`, bootstraps clinic departments/doctors (`DEMO_MODE=false` means zero fake patients), and serves the live app.

---

## 4. Deploy Option B — Split Deployment (Vercel Frontend + Render/Railway Backend)

- **Backend (Render / Railway):**
  - Root directory: `backend`
  - Start command: `gunicorn -k gthread -w 1 --threads 16 --timeout 120 -b 0.0.0.0:$PORT "app.factory:create_app()"`
  - Env vars: `MONGODB_URI`, `DEMO_MODE=false`, `USE_MONGOMOCK=false`, `CORS_ORIGINS=https://your-app.vercel.app`, `SECRET_KEY`, `JWT_SECRET_KEY`.
- **Frontend (Vercel):**
  - Root directory: `frontend`
  - Env var: `VITE_API_URL=https://your-backend.onrender.com`
  - `frontend/vercel.json` handles SPA route rewrites automatically.
