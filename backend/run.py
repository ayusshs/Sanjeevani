"""Entrypoint for running the Sanjeevani Flask + SocketIO backend server."""

from __future__ import annotations

import os

from app.factory import create_app
from app.socket_events.events import socketio

app = create_app()

if __name__ == "__main__":
    port = int(os.getenv("PORT", "5050"))
    socketio.run(app, host="0.0.0.0", port=port, debug=False, allow_unsafe_werkzeug=True)
