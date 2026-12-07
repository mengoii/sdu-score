"""Registration, login and resolving the user behind a JWT."""

import re
import secrets

import jwt
from fastapi import HTTPException
from google.auth import exceptions as google_errors
from google.auth.transport.requests import Request
from google.oauth2 import id_token
from sqlalchemy.exc import IntegrityError

from app.config import settings
from app.enums import UserRole
from app.errors import ConflictError, ForbiddenError, UnauthorizedError
from app.schemas.user import RegisterRequest
from app.security import burn_password_check, create_access_token, decode_access_token, hash_password, verify_password

BAD_CREDENTIALS = "Incorrect username/email or password"


def _check_unique(store, email: str, username: str) -> None:
    if store.users.where(email=email):
        raise ConflictError(f"An account with email '{email}' already exists")
    if store.users.where(username=username):
        raise ConflictError(f"Username '{username}' is already taken")


def create_user(store, data: RegisterRequest, role: UserRole = UserRole.VIEWER):
    """Hash the password and store the account. Self-registration always creates a viewer."""
    _check_unique(store, data.email, data.username)
    user = store.users.add(
        email=data.email,
        username=data.username,
        full_name=data.full_name,
        hashed_password=hash_password(data.password),
        role=role,
        is_active=True,
    )
    store.commit()
    return user


def register(store, data: RegisterRequest):
    return create_user(store, data, role=UserRole.VIEWER)


def authenticate(store, login: str, password: str):
    """Find the account by username or email and check the password."""
    login = login.strip().lower()
    matches = store.users.where(**{"email" if "@" in login else "username": login})
    user = matches[0] if matches else None
    if user is None:
        burn_password_check(password)
        raise UnauthorizedError(BAD_CREDENTIALS)
    if not verify_password(password, user.hashed_password):
        raise UnauthorizedError(BAD_CREDENTIALS)
    return user


def login(store, login: str, password: str) -> dict:
    return _session(authenticate(store, login, password))


def _session(user) -> dict:
    if not user.is_active:
        raise ForbiddenError("This account has been deactivated by an administrator")
    return {
        "access_token": create_access_token(user.id, user.role),
        "token_type": "bearer",
        "expires_in": settings.access_token_expire_minutes * 60,
        "user": user,
    }


def google_login(store, credential: str) -> dict:
    if not settings.google_client_id:
        raise HTTPException(503, "Google sign-in is not configured.")
    try:
        claims = id_token.verify_oauth2_token(credential, Request(), audience=settings.google_client_id)
    except google_errors.TransportError:
        raise HTTPException(503, "Google sign-in is temporarily unavailable.") from None
    except (ValueError, google_errors.GoogleAuthError):
        raise UnauthorizedError("Invalid or expired Google credential") from None

    subject = claims.get("sub")
    email = claims.get("email")
    if not isinstance(subject, str) or not 0 < len(subject) <= 255:
        raise UnauthorizedError("Google account identifier is missing or invalid")
    if claims.get("email_verified") is not True or not isinstance(email, str) or not 0 < len(email) <= 254:
        raise UnauthorizedError("A verified Google account email is required")
    existing = store.users.where(google_subject=subject)
    if existing:
        return _session(existing[0])
    email = email.lower()
    if store.users.where(email=email):
        raise ConflictError("Этот email уже зарегистрирован. Войдите с паролем.")
    prefix = re.sub(r"[^a-z0-9_.]", "", email.split("@")[0])[:17] or "user"
    try:
        user = store.users.add(
            email=email, google_subject=subject, username=f"{prefix}_{secrets.token_hex(6)}",
            full_name=(claims.get("name") or "")[:100] or None,
            hashed_password=hash_password(secrets.token_urlsafe(48)), role=UserRole.VIEWER, is_active=True,
        )
        store.commit()
    except IntegrityError:
        store.rollback()
        concurrent = store.users.where(google_subject=subject)
        if not concurrent:
            raise ConflictError("Не удалось создать аккаунт. Проверьте email и попробуйте снова.") from None
        user = concurrent[0]
    return _session(user)


def user_from_token(store, token: str):
    """The current user for a Bearer token. Role and status come from the database, not the token,
    so promoting, demoting or deactivating someone takes effect immediately."""
    try:
        payload = decode_access_token(token)
    except jwt.ExpiredSignatureError:
        raise UnauthorizedError("Access token has expired; log in again") from None
    except jwt.InvalidTokenError:
        raise UnauthorizedError("Invalid access token") from None

    if payload.get("type") != "access":
        raise UnauthorizedError("Invalid access token")
    try:
        user_id = int(payload["sub"])
    except (KeyError, TypeError, ValueError):
        raise UnauthorizedError("Invalid access token") from None

    user = store.users.get(user_id)
    if user is None:
        raise UnauthorizedError("The account for this token no longer exists")
    if not user.is_active:
        raise ForbiddenError("This account has been deactivated by an administrator")
    return user
