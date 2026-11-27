#!/usr/bin/env bash
# Production start (used by render.yaml): update the schema, prepare data, serve the website + API.
set -euo pipefail
cd "$(dirname "$0")/.."

python -m alembic upgrade head   # create/upgrade the PostgreSQL tables
python -m app.bootstrap          # first run: import match history, create the admin from ADMIN_* env vars
exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-8000}" --proxy-headers --forwarded-allow-ips="*"
