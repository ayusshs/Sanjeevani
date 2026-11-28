"""Notification engine with MongoDB persistence, deduplication, Socket.IO, and FCM adapter."""

from __future__ import annotations

import logging
from datetime import timedelta
from typing import Any

from app.config import Config
from app.db import get_db, is_simulation_active
from app.socket_events.events import emit_event
from app.utils.time_utils import serialize_doc, utc_now

logger = logging.getLogger(__name__)

NOTIFICATION_TYPES = {
    "appointment_confirmed",
    "token_assigned",
    "prediction_ready",
    "departure_recommended",
    "doctor_paused",
    "doctor_resumed",
    "eta_changed",
    "arrival_reminder",
    "consultation_started",
    "consultation_completed",
    "traffic_alert",
    "arrival_risk",
    "diagnostic_delay",
    "chaos_recovery",
}


class FCMTransport:
    """Extensible Firebase Cloud Messaging transport adapter (no-op unless configured)."""

    def __init__(self, server_key: str = "") -> None:
        self.server_key = server_key

    @property
    def enabled(self) -> bool:
        return bool(self.server_key)

    def send(self, user_id: str, title: str, message: str, data: dict[str, Any]) -> bool:
        if not self.enabled:
            return False
        logger.info("FCM dispatch queued for user %s: %s", user_id, title)
        return True


_fcm_transport = FCMTransport(Config.FCM_SERVER_KEY)


def create_notification(
    user_id: str,
    notif_type: str,
    title: str,
    message: str,
    metadata: dict[str, Any] | None = None,
    dedup_key: str | None = None,
    dedup_window_minutes: int = 2,
) -> dict[str, Any] | None:
    """Persist a notification, prevent recent duplicates, and emit over Socket.IO."""
    if notif_type not in NOTIFICATION_TYPES:
        notif_type = "eta_changed"

    db = get_db()
    now = utc_now()
    if dedup_key:
        cutoff = now - timedelta(minutes=dedup_window_minutes)
        existing = db.notifications.find_one(
            {
                "user_id": str(user_id),
                "type": notif_type,
                "dedup_key": dedup_key,
                "created_at": {"$gte": cutoff},
            }
        )
        if existing:
            return None

    sim_mode = is_simulation_active()
    doc = {
        "user_id": str(user_id),
        "type": notif_type,
        "title": title,
        "message": message,
        "metadata": metadata or {},
        "dedup_key": dedup_key,
        "is_read": False,
        "is_simulated": sim_mode,
        "delivery_mode": "simulated_sandbox_delivery" if sim_mode else "live_delivery",
        "channels": (
            ["simulated_sandbox", "chaos_socket_io"]
            if sim_mode
            else (["in_app", "socket_io"] + (["fcm"] if _fcm_transport.enabled else []))
        ),
        "created_at": now,
    }
    res = db.notifications.insert_one(doc)
    doc["_id"] = res.inserted_id
    serialized = serialize_doc(doc)

    if sim_mode:
        # Never send simulated notifications to real patient user rooms or FCM
        emit_event("chaos_notification_generated", serialized)
        return serialized

    emit_event("notification_created", serialized, room=f"user:{user_id}")
    _fcm_transport.send(str(user_id), title, message, serialized)
    return serialized
