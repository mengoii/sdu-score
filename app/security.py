"""Password hashing and JWT access tokens.

* Passwords are hashed with Argon2id (pwdlib); the plain password is never stored or logged.
* Access tokens are JWTs signed with HS256 and JWT_SECRET_KEY. They carry the user id in `sub`
  and expire after ACCESS_TOKEN_EXPIRE_MINUTES.
"""

from datetime import UTC, datetime, timedelta
from functools import lru_cache

import jwt
from pwdlib import PasswordHash

from app.config import settings

_hasher = PasswordHash.recommended()  # Argon2id with a random salt per password


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password: str, hashed: str) -> bool:
    return _hasher.verify(password, hashed)


@lru_cache
def _dummy_hash() -> str:
    return _hasher.hash("not-a-real-password")


def burn_password_check(password: str) -> None:
    """Spend the same time as a real check, so a login for an unknown user isn't noticeably faster."""
    _hasher.verify(password, _dummy_hash())


def create_access_token(user_id: int, role: str, expires_minutes: int | None = None) -> str:
    minutes = settings.access_token_expire_minutes if expires_minutes is None else expires_minutes
    now = datetime.now(UTC)
    payload = {
        "sub": str(user_id),
        "role": str(role),  # informational; permissions are always checked against the database
        "type": "access",
        "iat": now,
        "exp": now + timedelta(minutes=minutes),
    }
    return jwt.encode(payload, settings.jwt_secret_key, algorithm=settings.jwt_algorithm)


def decode_access_token(token: str) -> dict:
    """Return the token payload. Raises jwt.ExpiredSignatureError / jwt.InvalidTokenError."""
    return jwt.decode(
        token,
        settings.jwt_secret_key,
        algorithms=[settings.jwt_algorithm],
        options={"require": ["sub", "exp", "iat"]},
    )
