"""OPD Chaos Lab API routes (authorized hospital admin/doctor resilience simulator)."""

from __future__ import annotations

from flask import Blueprint, jsonify, request

from app.auth.decorators import role_required
from app.services.chaos_service import (
    PERFECT_STORM_SEQUENCE,
    ensure_chaos_session,
    execute_chaos_scenario,
    execute_multiple_scenarios,
    pause_simulation,
    recover_simulation,
    reset_chaos_session,
    resume_simulation,
)

chaos_bp = Blueprint("chaos", __name__, url_prefix="/api/chaos")


@chaos_bp.get("/state")
@role_required("admin", "doctor")
def get_state():
    return jsonify(ensure_chaos_session()), 200


@chaos_bp.post("/trigger")
@role_required("admin", "doctor")
def trigger_scenario():
    data = request.get_json(silent=True) or {}
    scenario_id = str(data.get("scenario_id") or "").strip()
    if not scenario_id:
        return jsonify({"error": "scenario_id is required"}), 400
    try:
        res = execute_chaos_scenario(
            scenario_id=scenario_id,
            params=data.get("params") or {},
            request_id=data.get("request_id"),
        )
        return jsonify(res), 200
    except RuntimeError as exc:
        return jsonify({"error": str(exc)}), 409
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400


@chaos_bp.post("/run-multiple")
@role_required("admin", "doctor")
def run_multiple():
    data = request.get_json(silent=True) or {}
    scenarios = data.get("scenarios") or []
    try:
        res = execute_multiple_scenarios(
            scenarios=scenarios,
            mode="multiple",
            request_id=data.get("request_id"),
        )
        return jsonify(res), 200
    except RuntimeError as exc:
        return jsonify({"error": str(exc)}), 409
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400


@chaos_bp.post("/perfect-storm")
@role_required("admin", "doctor")
def run_perfect_storm():
    data = request.get_json(silent=True) or {}
    try:
        res = execute_multiple_scenarios(
            scenarios=PERFECT_STORM_SEQUENCE,
            mode="perfect_storm",
            request_id=data.get("request_id"),
        )
        return jsonify(res), 200
    except RuntimeError as exc:
        return jsonify({"error": str(exc)}), 409
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400


@chaos_bp.post("/pause")
@role_required("admin", "doctor")
def pause_chaos():
    return jsonify({"state": pause_simulation()}), 200


@chaos_bp.post("/resume")
@role_required("admin", "doctor")
def resume_chaos():
    return jsonify({"state": resume_simulation()}), 200


@chaos_bp.post("/recover")
@role_required("admin", "doctor")
def recover_chaos():
    return jsonify(recover_simulation()), 200


@chaos_bp.post("/reset")
@role_required("admin", "doctor")
def reset_chaos():
    return jsonify({"state": reset_chaos_session()}), 200
