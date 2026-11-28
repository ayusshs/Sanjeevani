"""Hospital directory, location travel check, consented travel history, health, and demo reset."""

from __future__ import annotations

from bson import ObjectId
from flask import Blueprint, current_app, jsonify, request
from flask_jwt_extended import get_jwt, get_jwt_identity, jwt_required

from app.config import Config
from app.db import get_db, is_using_mock_db
from app.services.ml_service import get_model_status
from app.services.seed_service import seed_demo_data
from app.services.travel_service import estimate_travel_from_coordinates, record_consented_travel
from app.utils.time_utils import serialize_doc

demo_bp = Blueprint("demo", __name__, url_prefix="/api")


@demo_bp.get("/health")
def health():
    return jsonify(
        {
            "status": "ok",
            "service": "sanjeevani-backend",
            "demo_mode": bool(current_app.config.get("DEMO_MODE", Config.DEMO_MODE)),
            "database_mode": "mongomock_demo" if is_using_mock_db() else "mongodb",
            "ml": get_model_status(),
        }
    ), 200


@demo_bp.get("/hospitals")
def list_hospitals():
    db = get_db()
    hospitals = list(db.hospitals.find({}))
    return jsonify({"hospitals": serialize_doc(hospitals)}), 200


@demo_bp.get("/departments")
def list_departments():
    db = get_db()
    query = {}
    if request.args.get("hospital_id"):
        query["hospital_id"] = request.args["hospital_id"]
    depts = list(db.departments.find(query))
    return jsonify({"departments": serialize_doc(depts)}), 200


@demo_bp.post("/travel/estimate")
@jwt_required(optional=True)
def estimate_travel_location():
    """Estimate travel time from one-time browser coordinates without storing raw coordinates."""
    data = request.get_json(silent=True) or {}
    lat = data.get("origin_lat")
    lng = data.get("origin_lng")
    if lat is None or lng is None:
        return jsonify({"error": "origin_lat and origin_lng are required"}), 400

    try:
        origin_lat = float(lat)
        origin_lng = float(lng)
    except (TypeError, ValueError):
        return jsonify({"error": "Invalid latitude or longitude"}), 400

    db = get_db()
    hospital_id = data.get("hospital_id")
    hospital = (
        db.hospitals.find_one({"_id": ObjectId(hospital_id)})
        if hospital_id and ObjectId.is_valid(str(hospital_id))
        else db.hospitals.find_one({})
    )
    result = estimate_travel_from_coordinates(origin_lat, origin_lng, hospital)
    return jsonify(result), 200


@demo_bp.get("/travel-history")
@jwt_required()
def get_travel_history():
    user_id = str(get_jwt_identity())
    db = get_db()
    oid = ObjectId(user_id) if ObjectId.is_valid(user_id) else user_id
    user = db.users.find_one({"_id": oid})
    consent = bool(user.get("travel_history_consent", False)) if user else False
    items = list(db.travel_history.find({"patient_id": user_id}).sort("created_at", -1).limit(20))
    return jsonify({"consent_enabled": consent, "history": serialize_doc(items)}), 200


@demo_bp.post("/travel-history")
@jwt_required()
def add_travel_history():
    user_id = str(get_jwt_identity())
    db = get_db()
    oid = ObjectId(user_id) if ObjectId.is_valid(user_id) else user_id
    data = request.get_json(silent=True) or {}

    if "consent_enabled" in data:
        db.users.update_one(
            {"_id": oid},
            {"$set": {"travel_history_consent": bool(data["consent_enabled"])}},
        )

    user = db.users.find_one({"_id": oid})
    if not user or not user.get("travel_history_consent", False):
        return jsonify({"error": "Travel history consent must be enabled before saving commute times"}), 400

    duration = data.get("duration_minutes")
    if duration is None:
        return jsonify({"error": "duration_minutes is required"}), 400
    try:
        duration_val = float(duration)
    except (TypeError, ValueError):
        return jsonify({"error": "duration_minutes must be a valid number"}), 400
    if duration_val < 1.0 or duration_val > 300.0:
        return jsonify({"error": "duration_minutes must be between 1 and 300"}), 400

    record = record_consented_travel(
        patient_id=user_id,
        route_label=str(data.get("route_label") or "Home to Hospital"),
        duration_minutes=duration_val,
        time_bucket=data.get("time_bucket"),
    )
    return jsonify({"record": record}), 201


@demo_bp.post("/demo/reset")
@jwt_required(optional=True)
def reset_demo():
    """Reset synthetic hackathon demonstration dataset (restricted to demo mode or admin)."""
    claims = get_jwt() or {}
    is_demo = bool(current_app.config.get("DEMO_MODE", Config.DEMO_MODE))
    if not is_demo and claims.get("role") != "admin":
        return jsonify({"error": "Demo reset is only allowed in demo mode or by an admin"}), 403
    result = seed_demo_data(reset=True)
    return jsonify({"message": "Demo scenario reset successfully", **result}), 200
