"""Create an administrator account, or promote an existing account to administrator.

    python -m app.create_admin --username admin --email admin@sdu.edu.kz

The password is asked for interactively (not stored in your shell history).
Use this once after `alembic upgrade head` on a real database; after that, admins can
promote other users with PATCH /users/{id}.
"""

import argparse
import getpass

from pydantic import ValidationError

from app.db.session import SessionLocal
from app.enums import UserRole
from app.errors import AppError
from app.repositories.sql import SqlStore
from app.schemas.user import RegisterRequest
from app.services import auth


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--username", required=True)
    parser.add_argument("--email", required=True)
    parser.add_argument("--full-name", default=None)
    args = parser.parse_args()

    with SessionLocal() as session:
        store = SqlStore(session)
        existing = store.users.where(username=args.username.strip().lower())
        if existing:
            user = existing[0]
            store.users.update(user, role=UserRole.ADMIN, is_active=True)
            store.commit()
            print(f"User '{user.username}' (id {user.id}) is now an administrator.")
            return

        password = getpass.getpass("Password for the new admin: ")
        if password != getpass.getpass("Repeat the password: "):
            raise SystemExit("Passwords do not match.")
        try:
            data = RegisterRequest(username=args.username, email=args.email, password=password, full_name=args.full_name)
            user = auth.create_user(store, data, role=UserRole.ADMIN)
        except ValidationError as exc:
            raise SystemExit("; ".join(e["msg"] for e in exc.errors())) from None
        except AppError as exc:
            raise SystemExit(exc.message) from None
        print(f"Administrator '{user.username}' created (id {user.id}).")


if __name__ == "__main__":
    main()
