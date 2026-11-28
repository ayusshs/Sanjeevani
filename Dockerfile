# Stage 1: Build React + Vite Frontend
FROM node:22-alpine AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Stage 2: Python Flask + SocketIO + ML Inference Backend
FROM python:3.12-slim AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    FLASK_ENV=production \
    SERVE_FRONTEND=true \
    PORT=5050

WORKDIR /app/backend

# libgomp1 is required by LightGBM/scikit-learn OpenMP threads on Linux
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*

COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/ ./
COPY --from=frontend-builder /app/frontend/dist /app/frontend/dist

EXPOSE 5050

CMD ["sh", "-c", "gunicorn -k gthread -w 1 --threads 16 --timeout 120 -b 0.0.0.0:${PORT:-5050} 'app.factory:create_app()'"]
