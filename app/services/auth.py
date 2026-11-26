"""Registration, login and resolving the user behind a JWT."""

import jwt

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


def create_user(store, data: RegisterRequest, role: UserRole = UserRole.USER):
    """Hash the password and store the account. Self-registration always uses the regular role."""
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
    return create_user(store, data, role=UserRole.USER)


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
    if not user.is_active:
        raise ForbiddenError("This account has been deactivated by an administrator")
    return user


def login(store, login: str, password: str) -> dict:
    user = authenticate(store, login, password)
    return {
        "access_token": create_access_token(user.id, user.role),
        "token_type": "bearer",
        "expires_in": settings.access_token_expire_minutes * 60,
        "user": user,
    }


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
