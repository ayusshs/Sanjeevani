"""Read-only REST endpoint for Sanjeevani Live AI & Queue Telemetry Slide."""

from __future__ import annotations

from flask import Blueprint, jsonify, request
from flask_jwt_extended import jwt_required

from app.services.live_slide_service import get_live_slide_state

live_slide_bp = Blueprint("live_slide", __name__, url_prefix="/api/live-slide")


@live_slide_bp.get("/state")
@jwt_required(optional=True)
def live_slide_state():
    doctor_id = request.args.get("doctor_id")
    return jsonify(get_live_slide_state(doctor_id=doctor_id)), 200
