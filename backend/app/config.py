"""Application configuration loaded from environment variables."""

from __future__ import annotations

import os
from datetime import timedelta
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parents[1]
ROOT_DIR = BASE_DIR.parent

load_dotenv(ROOT_DIR / ".env")
load_dotenv(BASE_DIR / ".env")


class Config:
    FLASK_ENV = os.getenv("FLASK_ENV", "development").strip().lower()
    IS_PRODUCTION = FLASK_ENV == "production"

    SECRET_KEY = os.getenv("SECRET_KEY", "sanjeevani-dev-secret-change-in-production")
    JWT_SECRET_KEY = os.getenv("JWT_SECRET_KEY", "sanjeevani-jwt-secret-change-in-production")
    JWT_ACCESS_TOKEN_EXPIRES = timedelta(hours=12)

    MONGODB_URI = os.getenv("MONGODB_URI", "").strip()
    MONGODB_DB_NAME = os.getenv("MONGODB_DB_NAME", "sanjeevani").strip()
    USE_MONGOMOCK = os.getenv("USE_MONGOMOCK", "true").lower() in {"1", "true", "yes"}

    CORS_ORIGINS = [
        origin.strip()
        for origin in os.getenv(
            "CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"
        ).split(",")
        if origin.strip()
    ]

    SERVE_FRONTEND = os.getenv("SERVE_FRONTEND", "false").lower() in {"1", "true", "yes"}
    FRONTEND_DIST_DIR = Path(
        os.getenv("FRONTEND_DIST_DIR", str(ROOT_DIR / "frontend" / "dist"))
    )

    ML_MODELS_DIR = Path(os.getenv("ML_MODELS_DIR", str(BASE_DIR / "ml" / "models")))
    ML_ARTIFACT_PATH = Path(
        os.getenv("ML_ARTIFACT_PATH", str(BASE_DIR / "ml" / "models" / "consultation_duration_model.joblib"))
    )
    ML_METADATA_PATH = Path(
        os.getenv("ML_METADATA_PATH", str(BASE_DIR / "ml" / "model_metadata.json"))
    )
    ADAPTIVE_MODEL_PATH = Path(
        os.getenv("ADAPTIVE_MODEL_PATH", str(BASE_DIR / "ml" / "models" / "adaptive_consultation_model.joblib"))
    )
    ADAPTIVE_METADATA_PATH = Path(
        os.getenv("ADAPTIVE_METADATA_PATH", str(BASE_DIR / "ml" / "adaptive_model_metadata.json"))
    )
    MIN_ADAPTIVE_TRAINING_RECORDS = int(os.getenv("MIN_ADAPTIVE_TRAINING_RECORDS", "20"))
    ADAPTIVE_RETRAIN_DELTA = int(os.getenv("ADAPTIVE_RETRAIN_DELTA", "5"))
    DEFAULT_CONSULTATION_DURATION_MIN = float(os.getenv("DEFAULT_CONSULTATION_DURATION_MIN", "12.0"))

    OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "").strip()
    ORS_API_KEY = os.getenv("ORS_API_KEY", "").strip()
    FCM_SERVER_KEY = os.getenv("FCM_SERVER_KEY", "").strip()
    DEFAULT_ARRIVAL_BUFFER_MIN = int(os.getenv("DEFAULT_ARRIVAL_BUFFER_MIN", "5"))
    ETA_NOTIFICATION_THRESHOLD_MIN = float(os.getenv("ETA_NOTIFICATION_THRESHOLD_MIN", "5.0"))
    DEMO_MODE = os.getenv("DEMO_MODE", "true").lower() in {"1", "true", "yes"}
    AUTO_BOOTSTRAP_CLINIC = os.getenv("AUTO_BOOTSTRAP_CLINIC", "true").lower() in {"1", "true", "yes"}
