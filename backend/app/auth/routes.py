"""Authentication REST endpoints: register, login, and current profile."""

from __future__ import annotations

import bcrypt
from bson import ObjectId
from flask import Blueprint, jsonify, request
from flask_jwt_extended import create_access_token, get_jwt_identity, jwt_required

from app.db import get_db
from app.utils.time_utils import serialize_doc, utc_now

auth_bp = Blueprint("auth", __name__, url_prefix="/api/auth")


def _hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def _verify_password(password: str, hashed: str) -> bool:
    return bcrypt.checkpw(password.encode("utf-8"), hashed.encode("utf-8"))


def _public_user(doc: dict) -> dict:
    clean = serialize_doc(doc)
    clean.pop("password_hash", None)
    return clean


@auth_bp.post("/register")
def register():
    data = request.get_json(silent=True) or {}
    name = str(data.get("name") or "").strip()
    email = str(data.get("email") or "").strip().lower()
    password = str(data.get("password") or "")
    phone = str(data.get("phone") or "").strip()
    gender = str(data.get("gender") or "F").strip().upper()
    address_tier = str(data.get("address_tier") or "In the city").strip()
    travel_consent = bool(data.get("travel_history_consent", False))

    if not name or not email or len(password) < 6:
        return jsonify({"error": "Name, valid email, and password (min 6 chars) are required"}), 400

    db = get_db()
    if db.users.find_one({"email": email}):
        return jsonify({"error": "An account with this email already exists"}), 409

    # Public registration is restricted to patient accounts for safety
    user_doc = {
        "name": name,
        "email": email,
        "password_hash": _hash_password(password),
        "role": "patient",
        "phone": phone,
        "gender": gender if gender in {"F", "M"} else "F",
        "address_tier": address_tier,
        "is_primary_cancer": bool(data.get("is_primary_cancer", False)),
        "is_secondary_cancer": bool(data.get("is_secondary_cancer", False)),
        "travel_history_consent": travel_consent,
        "default_travel_minutes": float(data.get("default_travel_minutes") or 30.0),
        "created_at": utc_now(),
    }
    res = db.users.insert_one(user_doc)
    user_doc["_id"] = res.inserted_id

    token = create_access_token(
        identity=str(user_doc["_id"]),
        additional_claims={"role": "patient", "email": email, "name": name},
    )
    return jsonify({"access_token": token, "user": _public_user(user_doc)}), 201


@auth_bp.post("/login")
def login():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email") or "").strip().lower()
    password = str(data.get("password") or "")

    if not email or not password:
        return jsonify({"error": "Email and password are required"}), 400

    db = get_db()
    user = db.users.find_one({"email": email})
    if not user or not _verify_password(password, user["password_hash"]):
        return jsonify({"error": "Invalid email or password"}), 401

    user_id = str(user["_id"])
    doctor_profile = None
    if user.get("role") == "doctor":
        doc = db.doctors.find_one({"user_id": user_id})
        if doc:
            doctor_profile = serialize_doc(doc)

    token = create_access_token(
        identity=user_id,
        additional_claims={
            "role": user["role"],
            "email": user["email"],
            "name": user["name"],
            "doctor_id": doctor_profile["id"] if doctor_profile else None,
        },
    )
    return jsonify(
        {
            "access_token": token,
            "user": _public_user(user),
            "doctor": doctor_profile,
        }
    ), 200


@auth_bp.get("/me")
@jwt_required()
def me():
    identity = get_jwt_identity()
    db = get_db()
    oid = ObjectId(identity) if ObjectId.is_valid(str(identity)) else identity
    user = db.users.find_one({"_id": oid})
    if not user:
        return jsonify({"error": "User not found"}), 404

    doctor_profile = None
    if user.get("role") == "doctor":
        doc = db.doctors.find_one({"user_id": str(user["_id"])})
        if doc:
            doctor_profile = serialize_doc(doc)

    return jsonify({"user": _public_user(user), "doctor": doctor_profile}), 200
