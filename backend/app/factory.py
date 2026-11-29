"""Flask application factory assembling extensions, blueprints, DB, ML, and optional SPA serving."""

from __future__ import annotations

from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory
from flask_cors import CORS
from flask_jwt_extended import JWTManager

from app.auth.routes import auth_bp
from app.config import Config
from app.db import init_db
from app.routes.analytics import analytics_bp
from app.routes.appointments import appointments_bp
from app.routes.chaos import chaos_bp
from app.routes.demo import demo_bp
from app.routes.doctors import doctors_bp
from app.routes.live_slide import live_slide_bp
from app.routes.notifications import notifications_bp
from app.routes.predictions import predictions_bp
from app.routes.queue import queue_bp
from app.services.seed_service import bootstrap_clinic_structure, seed_demo_data
from app.socket_events.events import socketio


def create_app(
    config_class: type[Config] = Config,
    force_mock_db: bool = False,
    seed_on_start: bool = True,
) -> Flask:
    app = Flask(__name__, static_folder=None)
    app.config.from_object(config_class)

    CORS(app, resources={r"/api/*": {"origins": config_class.CORS_ORIGINS}}, supports_credentials=True)
    JWTManager(app)
    socketio.init_app(
        app,
        cors_allowed_origins="*" if config_class.FLASK_ENV != "production" else config_class.CORS_ORIGINS,
    )

    init_db(config_class, force_mock=force_mock_db)

    app.register_blueprint(auth_bp)
    app.register_blueprint(appointments_bp)
    app.register_blueprint(queue_bp)
    app.register_blueprint(doctors_bp)
    app.register_blueprint(predictions_bp)
    app.register_blueprint(notifications_bp)
    app.register_blueprint(analytics_bp)
    app.register_blueprint(demo_bp)
    app.register_blueprint(chaos_bp)
    app.register_blueprint(live_slide_bp)

    # Serve built Vite SPA when SERVE_FRONTEND=true (or in production when frontend/dist exists)
    dist_dir = Path(config_class.FRONTEND_DIST_DIR)
    should_serve_spa = (config_class.SERVE_FRONTEND or config_class.IS_PRODUCTION) and (
        dist_dir / "index.html"
    ).exists()

    if should_serve_spa:

        @app.get("/")
        def spa_index():
            return send_from_directory(dist_dir, "index.html")

        @app.get("/<path:path>")
        def spa_fallback(path: str):
            if path.startswith("api/") or path.startswith("socket.io"):
                return jsonify({"error": "Endpoint not found"}), 404
            candidate = dist_dir / path
            if candidate.is_file():
                return send_from_directory(dist_dir, path)
            return send_from_directory(dist_dir, "index.html")

    @app.errorhandler(404)
    def not_found(_err):
        if request.path.startswith("/api/"):
            return jsonify({"error": "Endpoint not found"}), 404
        if should_serve_spa:
            return send_from_directory(dist_dir, "index.html")
        return jsonify({"error": "Endpoint not found"}), 404

    @app.errorhandler(500)
    def server_error(err):
        return jsonify({"error": "Internal server error", "details": str(err)}), 500

    if seed_on_start:
        if config_class.DEMO_MODE:
            seed_demo_data(reset=False)
        elif config_class.AUTO_BOOTSTRAP_CLINIC:
            bootstrap_clinic_structure()

    return app
