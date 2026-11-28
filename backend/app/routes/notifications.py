"""Notification inbox and read-status endpoints."""

from __future__ import annotations

from bson import ObjectId
from flask import Blueprint, jsonify
from flask_jwt_extended import get_jwt, get_jwt_identity, jwt_required

from app.db import get_db
from app.utils.time_utils import serialize_doc, utc_now

notifications_bp = Blueprint("notifications", __name__, url_prefix="/api/notifications")


@notifications_bp.get("")
@jwt_required()
def list_notifications():
    user_id = str(get_jwt_identity())
    claims = get_jwt()
    db = get_db()

    query = {} if claims.get("role") == "admin" else {"user_id": user_id}
    items = list(db.notifications.find(query).sort("created_at", -1).limit(50))
    unread_count = db.notifications.count_documents({**query, "is_read": False})
    return jsonify({"notifications": serialize_doc(items), "unread_count": unread_count}), 200


@notifications_bp.patch("/<notification_id>/read")
@jwt_required()
def mark_read(notification_id: str):
    if not ObjectId.is_valid(notification_id):
        return jsonify({"error": "Invalid notification ID"}), 400
    db = get_db()
    notif = db.notifications.find_one({"_id": ObjectId(notification_id)})
    if not notif:
        return jsonify({"error": "Notification not found"}), 404

    claims = get_jwt()
    if claims.get("role") != "admin" and notif["user_id"] != str(get_jwt_identity()):
        return jsonify({"error": "Access denied"}), 403

    db.notifications.update_one(
        {"_id": ObjectId(notification_id)},
        {"$set": {"is_read": True, "read_at": utc_now()}},
    )
    updated = db.notifications.find_one({"_id": ObjectId(notification_id)})
    return jsonify({"notification": serialize_doc(updated)}), 200


@notifications_bp.post("/read-all")
@jwt_required()
def mark_all_read():
    user_id = str(get_jwt_identity())
    db = get_db()
    res = db.notifications.update_many(
        {"user_id": user_id, "is_read": False},
        {"$set": {"is_read": True, "read_at": utc_now()}},
    )
    return jsonify({"marked_read": res.modified_count}), 200
