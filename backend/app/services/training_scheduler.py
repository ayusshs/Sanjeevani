"""Non-blocking background scheduler for adaptive consultation model retraining."""

from __future__ import annotations

import json
import logging
from pathlib import Path
import threading
from typing import Any

from flask import current_app, has_app_context

from app.config import Config
from app.db import get_db
from ml.adaptive_model import extract_valid_completed_records, train_adaptive_model

logger = logging.getLogger(__name__)
_train_lock = threading.Lock()
_training_in_progress = False


def _cfg_path(key: str, default: Path) -> Path:
    if has_app_context() and key in current_app.config:
        return Path(current_app.config[key])
    return Path(default)


def _read_adaptive_metadata(meta_path: Path | None = None) -> dict[str, Any] | None:
    path = meta_path or _cfg_path("ADAPTIVE_METADATA_PATH", Config.ADAPTIVE_METADATA_PATH)
    if not path.exists():
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def trigger_retrain_if_needed(force: bool = False, sync: bool = False) -> dict[str, Any]:
    """Check whether enough new valid completed consultations exist and train safely."""
    global _training_in_progress

    model_path = _cfg_path("ADAPTIVE_MODEL_PATH", Config.ADAPTIVE_MODEL_PATH)
    meta_path = _cfg_path("ADAPTIVE_METADATA_PATH", Config.ADAPTIVE_METADATA_PATH)
    min_records = int(
        current_app.config.get("MIN_ADAPTIVE_TRAINING_RECORDS", Config.MIN_ADAPTIVE_TRAINING_RECORDS)
        if has_app_context()
        else Config.MIN_ADAPTIVE_TRAINING_RECORDS
    )

    db = get_db()
    valid_count = len(extract_valid_completed_records(db))
    if valid_count < min_records and not force:
        return {
            "scheduled": False,
            "reason": "insufficient_valid_records",
            "valid_completed_records": valid_count,
            "min_required": min_records,
        }

    meta = _read_adaptive_metadata(meta_path)
    last_count = int(meta.get("record_count", 0)) if meta else 0
    if not force and meta and (valid_count - last_count) < Config.ADAPTIVE_RETRAIN_DELTA:
        return {
            "scheduled": False,
            "reason": "delta_threshold_not_reached",
            "valid_completed_records": valid_count,
            "last_trained_count": last_count,
        }

    def _run_job() -> dict[str, Any]:
        global _training_in_progress
        with _train_lock:
            _training_in_progress = True
            try:
                result = train_adaptive_model(
                    db=get_db(),
                    model_path=model_path,
                    metadata_path=meta_path,
                    min_records=min_records,
                )
                logger.info("Adaptive consultation model training status: %s", result.get("status"))
                return result
            finally:
                _training_in_progress = False

    if sync:
        res = _run_job()
        return {"scheduled": True, "sync": True, "result": res}

    if _training_in_progress:
        return {"scheduled": False, "reason": "training_already_in_progress"}

    thread = threading.Thread(target=_run_job, daemon=True, name="sanjeevani-adaptive-trainer")
    thread.start()
    return {"scheduled": True, "sync": False, "valid_completed_records": valid_count}
