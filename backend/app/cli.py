"""Production CLI utility for database health checks, clinic bootstrap, and demo seeding."""

from __future__ import annotations

import argparse
import json

from app.config import Config
from app.db import init_db, is_using_mock_db
from app.services.ml_service import get_model_status, run_duration_prediction
from app.services.seed_service import bootstrap_clinic_structure, seed_demo_data


def main() -> None:
    parser = argparse.ArgumentParser(description="Sanjeevani production management CLI")
    parser.add_argument(
        "command",
        choices=["check-health", "init-clinic", "seed-demo"],
        help="Action to execute",
    )
    args = parser.parse_args()

    init_db(Config)
    if args.command == "check-health":
        ml_status = get_model_status()
        sample_pred = run_duration_prediction(
            {"visit_no": 1, "gender": "F", "address_tier": "In the city", "am_pm": "morning"},
            persist=False,
        )
        print(
            json.dumps(
                {
                    "database_mode": "mongomock" if is_using_mock_db() else "mongodb_atlas",
                    "database_name": Config.MONGODB_DB_NAME,
                    "ml_status": ml_status,
                    "sample_inference": {
                        "predicted_duration_min": sample_pred["predicted_duration_min"],
                        "lower_bound_min": sample_pred["lower_bound_min"],
                        "upper_bound_min": sample_pred["upper_bound_min"],
                        "model_version": sample_pred["model_version"],
                    },
                },
                indent=2,
            )
        )
    elif args.command == "init-clinic":
        print(json.dumps(bootstrap_clinic_structure(), indent=2))
    elif args.command == "seed-demo":
        print(json.dumps(seed_demo_data(reset=True), indent=2))


if __name__ == "__main__":
    main()
