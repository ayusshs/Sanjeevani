"""JWT role authorization decorators and current user helpers."""

from __future__ import annotations

from functools import wraps
from typing import Callable

from bson import ObjectId
from flask import jsonify
from flask_jwt_extended import get_jwt, get_jwt_identity, verify_jwt_in_request

from app.db import get_db


def get_current_user_doc() -> dict | None:
    """Fetch the authenticated user document from MongoDB."""
    identity = get_jwt_identity()
    if not identity:
        return None
    db = get_db()
    oid = ObjectId(identity) if ObjectId.is_valid(str(identity)) else identity
    return db.users.find_one({"_id": oid})


def role_required(*allowed_roles: str) -> Callable:
    """Enforce JWT authentication and verify caller role is within allowed_roles."""

    def decorator(fn: Callable) -> Callable:
        @wraps(fn)
        def wrapper(*args, **kwargs):
            verify_jwt_in_request()
            claims = get_jwt()
            role = claims.get("role")
            if allowed_roles and role not in allowed_roles:
                return jsonify({"error": "Insufficient permissions for this action"}), 403
            return fn(*args, **kwargs)

        return wrapper

    return decorator
