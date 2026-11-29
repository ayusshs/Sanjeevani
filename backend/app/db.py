"""MongoDB Atlas connection manager, collection accessors, and index setup."""

from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
import logging
from typing import Any, Iterator

import certifi
import mongomock
from pymongo import ASCENDING, DESCENDING, MongoClient
from pymongo.database import Database

from app.config import Config

logger = logging.getLogger(__name__)

_client: Any = None
_db: Database | None = None
_using_mock: bool = False
_sim_db_ctx: ContextVar[Any] = ContextVar("sanjeevani_sim_db", default=None)
_sim_outage_ctx: ContextVar[bool] = ContextVar("sanjeevani_sim_outage", default=False)


REQUIRED_COLLECTIONS = [
    "users",
    "hospitals",
    "departments",
    "doctors",
    "appointments",
    "queue_entries",
    "consultation_events",
    "doctor_status_events",
    "notifications",
    "travel_history",
    "model_predictions",
    "model_metadata",
]


def init_db(config: type[Config] | None = None, force_mock: bool = False) -> Database:
    """Initialize MongoDB Atlas (via MONGODB_URI) or mongomock for local/testing."""
    global _client, _db, _using_mock

    cfg = config or Config
    uri = cfg.MONGODB_URI

    if force_mock:
        _client = mongomock.MongoClient(tz_aware=True)
        _db = _client[cfg.MONGODB_DB_NAME]
        _using_mock = True
    elif uri:
        client_kwargs: dict[str, Any] = {
            "tz_aware": True,
            "serverSelectionTimeoutMS": 8000,
        }
        if uri.startswith("mongodb+srv://") or "tls=true" in uri.lower() or "ssl=true" in uri.lower():
            client_kwargs["tlsCAFile"] = certifi.where()

        _client = MongoClient(uri, **client_kwargs)
        _client.admin.command("ping")
        _db = _client[cfg.MONGODB_DB_NAME]
        _using_mock = False
        logger.info("Connected to MongoDB database '%s'.", cfg.MONGODB_DB_NAME)
    elif cfg.USE_MONGOMOCK and not cfg.IS_PRODUCTION:
        _client = mongomock.MongoClient(tz_aware=True)
        _db = _client[cfg.MONGODB_DB_NAME]
        _using_mock = True
        logger.warning(
            "MONGODB_URI is not set; using in-memory mongomock database (%s). "
            "Configure MONGODB_URI for MongoDB Atlas persistence.",
            cfg.MONGODB_DB_NAME,
        )
    else:
        raise RuntimeError(
            "MONGODB_URI is required in production or when USE_MONGOMOCK is false."
        )

    ensure_indexes(_db)
    return _db


def get_db() -> Database:
    """Return active database handle (or scoped Chaos Lab sandbox DB when inside simulation context)."""
    override = _sim_db_ctx.get()
    if override is not None:
        return override
    global _db
    if _db is None:
        return init_db()
    return _db


def get_base_db() -> Database:
    """Always return the underlying real operational MongoDB handle."""
    global _db
    if _db is None:
        return init_db()
    return _db


def is_simulation_active() -> bool:
    """Return True when executing inside an isolated Chaos Lab simulation context."""
    return _sim_db_ctx.get() is not None


def is_simulated_outage_active() -> bool:
    """Return True when the simulated server/ML outage flag is enabled for the active execution."""
    return bool(_sim_outage_ctx.get())


@contextmanager
def simulation_db_context(sim_db: Any, outage_active: bool = False) -> Iterator[None]:
    """Temporarily route get_db() to the isolated Chaos Lab sandbox proxy."""
    db_token = _sim_db_ctx.set(sim_db)
    outage_token = _sim_outage_ctx.set(bool(outage_active))
    try:
        yield
    finally:
        _sim_outage_ctx.reset(outage_token)
        _sim_db_ctx.reset(db_token)


@contextmanager
def outage_context(outage_active: bool = False) -> Iterator[None]:
    """Temporarily toggle simulated ML/network outage flag on the live clinic DB."""
    outage_token = _sim_outage_ctx.set(bool(outage_active))
    try:
        yield
    finally:
        _sim_outage_ctx.reset(outage_token)


def is_using_mock_db() -> bool:
    return _using_mock


def ensure_indexes(db: Database) -> None:
    """Create indexes required for patient, doctor, hospital, and queue queries."""
    db.users.create_index([("email", ASCENDING)], unique=True)
    db.users.create_index([("role", ASCENDING)])

    db.hospitals.create_index([("code", ASCENDING)], unique=True)
    db.departments.create_index([("hospital_id", ASCENDING), ("code", ASCENDING)])
    db.doctors.create_index([("hospital_id", ASCENDING), ("department_id", ASCENDING)])
    db.doctors.create_index([("user_id", ASCENDING)])

    db.appointments.create_index([("patient_id", ASCENDING), ("appointment_date", DESCENDING)])
    db.appointments.create_index([("doctor_id", ASCENDING), ("appointment_date", ASCENDING)])
    db.appointments.create_index([("hospital_id", ASCENDING)])
    db.appointments.create_index([("status", ASCENDING)])

    db.queue_entries.create_index([("doctor_id", ASCENDING), ("appointment_date", ASCENDING), ("status", ASCENDING)])
    db.queue_entries.create_index([("patient_id", ASCENDING), ("appointment_date", ASCENDING)])
    db.queue_entries.create_index([("hospital_id", ASCENDING)])
    db.queue_entries.create_index([("token_number", ASCENDING)])

    db.consultation_events.create_index([("doctor_id", ASCENDING), ("timestamp", DESCENDING)])
    db.consultation_events.create_index([("patient_id", ASCENDING)])
    db.doctor_status_events.create_index([("doctor_id", ASCENDING), ("created_at", DESCENDING)])
    db.notifications.create_index([("user_id", ASCENDING), ("is_read", ASCENDING), ("created_at", DESCENDING)])
    db.travel_history.create_index([("patient_id", ASCENDING), ("time_bucket", ASCENDING)])
    db.model_predictions.create_index([("appointment_id", ASCENDING), ("created_at", DESCENDING)])
    db.model_metadata.create_index([("model_version", ASCENDING)], unique=True)
