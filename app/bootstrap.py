"""Prepare a fresh deployment. Runs on every start (scripts/start.sh), after `alembic upgrade head`.

    python -m app.bootstrap

1. Empty database -> import the real SDU match history from data/sfa_channel.json.
2. ADMIN_USERNAME / ADMIN_EMAIL / ADMIN_PASSWORD set and that user missing -> create the administrator.

Both steps do nothing when there is nothing to do, so restarts are safe. The admin password
comes from the environment (on Render it is generated and shown only in the dashboard).
"""

from pathlib import Path

from pydantic import ValidationError

from app.config import settings
from app.db.models import Match
from app.db.session import SessionLocal
from app.enums import UserRole
from app.importers.sfa_import import import_matches
from app.importers.sfa_parser import parse_export
from app.repositories.sql import SqlStore
from app.schemas.user import RegisterRequest
from app.services import auth

DATA_FILE = Path(__file__).resolve().parent.parent / "data" / "sfa_channel.json"


def import_history(session) -> None:
    if session.query(Match).first() is not None:
        print("bootstrap: match data already present")
        return
    if not DATA_FILE.exists():
        print(f"bootstrap: {DATA_FILE} not found, starting with an empty database")
        return
    stats = import_matches(session, parse_export(DATA_FILE))
    session.commit()
    print(f"bootstrap: imported {stats.get('matches', 0)} matches, {stats.get('teams', 0)} teams, "
          f"{stats.get('players', 0)} players, {stats.get('tournaments', 0)} tournaments")


def ensure_admin(session) -> None:
    if not (settings.admin_username and settings.admin_email and settings.admin_password):
        print("bootstrap: ADMIN_* variables not set, no administrator created")
        return
    store = SqlStore(session)
    if store.users.where(username=settings.admin_username.strip().lower()):
        print(f"bootstrap: administrator '{settings.admin_username}' already exists")
        return
    try:
        data = RegisterRequest(
            username=settings.admin_username,
            email=settings.admin_email,
            password=settings.admin_password,
            full_name="League Organiser",
        )
    except ValidationError as exc:
        print("bootstrap: ADMIN_* values are invalid:", "; ".join(e["msg"] for e in exc.errors()))
        return
    user = auth.create_user(store, data, role=UserRole.ADMIN)
    print(f"bootstrap: administrator '{user.username}' created (id {user.id})")


def main() -> None:
    with SessionLocal() as session:
        import_history(session)
        ensure_admin(session)


if __name__ == "__main__":
    main()
