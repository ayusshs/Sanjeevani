"""Flask-SocketIO instance and real-time event emission helpers."""

from __future__ import annotations

from typing import Any

from flask_socketio import SocketIO, join_room, leave_room

from app.db import is_simulation_active

socketio = SocketIO(cors_allowed_origins="*", async_mode="threading")


@socketio.on("connect")
def handle_connect():
    return True


@socketio.on("join_user")
def handle_join_user(data: dict[str, Any] | None):
    if data and data.get("user_id"):
        join_room(f"user:{data['user_id']}")


@socketio.on("leave_user")
def handle_leave_user(data: dict[str, Any] | None):
    if data and data.get("user_id"):
        leave_room(f"user:{data['user_id']}")


@socketio.on("join_doctor")
def handle_join_doctor(data: dict[str, Any] | None):
    if data and data.get("doctor_id"):
        join_room(f"doctor:{data['doctor_id']}")


@socketio.on("leave_doctor")
def handle_leave_doctor(data: dict[str, Any] | None):
    if data and data.get("doctor_id"):
        leave_room(f"doctor:{data['doctor_id']}")


def emit_event(event_name: str, payload: dict[str, Any], room: str | None = None) -> None:
    """Safely emit a Socket.IO event globally or to a specific room.

    Inside Chaos Lab simulations, operational event names are isolated under a `chaos_` prefix
    so real patient views and rooms never receive simulated disruption broadcasts.
    """
    try:
        if is_simulation_active() and not event_name.startswith("chaos_"):
            socketio.emit(f"chaos_{event_name}", payload)
            return
        if room:
            socketio.emit(event_name, payload, to=room)
        else:
            socketio.emit(event_name, payload)
    except Exception:
        # Never allow WebSocket transport issues to abort DB transactions
        pass
