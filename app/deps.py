"""Shared dependencies: one storage session per request, and JWT authentication."""

from collections.abc import Iterator
from typing import Annotated

from fastapi import Depends
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.orm import Session

from app.db.models import User
from app.db.session import get_db
from app.errors import UnauthorizedError
from app.repositories.sql import SqlStore
from app.services import auth as auth_service
from app.services.permissions import ensure_admin

# Reads "Authorization: Bearer <token>". tokenUrl makes Swagger's Authorize button log in through /auth/login.
# auto_error=False: we raise our own 401 so every error has the same JSON shape.
oauth2_scheme = OAuth2PasswordBearer(
    tokenUrl="/auth/login",
    auto_error=False,
    description="Log in with your username (or email) and password to get a JWT access token.",
)


def get_store(db: Session = Depends(get_db)) -> Iterator[SqlStore]:
    yield SqlStore(db)


def get_current_user(token: str | None = Depends(oauth2_scheme), store: SqlStore = Depends(get_store)) -> User:
    """The logged-in user. 401 without a valid token, 403 if the account was deactivated."""
    if not token:
        raise UnauthorizedError("Not authenticated: log in and send 'Authorization: Bearer <token>'")
    return auth_service.user_from_token(store, token)


def require_admin(user: User = Depends(get_current_user)) -> User:
    """Like get_current_user, but only for administrators (403 for everyone else)."""
    ensure_admin(user, "do this")
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]
AdminUser = Annotated[User, Depends(require_admin)]
