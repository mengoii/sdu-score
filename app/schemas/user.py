from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, ConfigDict, EmailStr, Field, StringConstraints, field_validator

from app.enums import UserRole
from app.schemas.common import ORMModel
from app.schemas.team import TeamRead

Username = Annotated[
    str, StringConstraints(strip_whitespace=True, to_lower=True, min_length=3, max_length=30, pattern=r"^[A-Za-z0-9_.]+$")
]
FullName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=100)]
Password = Annotated[str, Field(min_length=8, max_length=128)]


def _strong_password(value: str) -> str:
    if not any(c.isalpha() for c in value) or not any(c.isdigit() for c in value):
        raise ValueError("Password must contain at least one letter and one digit")
    return value


class RegisterRequest(BaseModel):
    # Unknown fields are rejected, so nobody can sign up with {"role": "admin"}.
    model_config = ConfigDict(extra="forbid")

    email: EmailStr = Field(examples=["aibek@sdu.edu.kz"])
    username: Username = Field(examples=["aibek"], description="3-30 letters, digits, '_' or '.'; stored lower-case")
    password: Password = Field(examples=["Football2026"], description="8-128 characters with at least one letter and one digit")
    full_name: FullName | None = Field(default=None, examples=["Aibek Serikov"])

    @field_validator("email")
    @classmethod
    def lower_email(cls, value: str) -> str:
        return value.lower()

    @field_validator("password")
    @classmethod
    def strong_enough(cls, value: str) -> str:
        return _strong_password(value)


class LoginForm(BaseModel):
    """OAuth2 password form (application/x-www-form-urlencoded), so Swagger's Authorize button works."""

    username: str = Field(min_length=1, max_length=254, description="Username or email")
    password: str = Field(min_length=1, max_length=128)


class GoogleLogin(BaseModel):
    credential: str = Field(min_length=1, max_length=8192)


class UserRead(ORMModel):
    id: int
    email: str
    username: str
    full_name: str | None
    role: UserRole
    is_active: bool
    created_at: datetime
    google_account: bool = Field(description="Created with Google sign-in: logs in with Google, not a password")
    avatar_updated_at: datetime | None = Field(
        description="When the profile photo last changed (null: no photo). Photo: GET /users/{id}/avatar"
    )


class UserProfile(UserRead):
    teams: list[TeamRead] = Field(description="Teams this user manages")


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int = Field(description="Seconds until the token expires")
    user: UserRead


class UserAdminUpdate(BaseModel):
    """What an administrator can change on an account."""

    model_config = ConfigDict(extra="forbid")

    role: UserRole | None = None
    is_active: bool | None = Field(default=None, description="false blocks login and invalidates the user's tokens")
    full_name: FullName | None = None


class ProfileUpdate(BaseModel):
    """What users can change in their own profile. Email, role and status are not here on purpose."""

    model_config = ConfigDict(extra="forbid")

    username: Username | None = Field(default=None, examples=["aibek"])
    full_name: FullName | None = Field(default=None, examples=["Aibek Serikov"], description="null clears the name")


class PasswordChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    current_password: str = Field(min_length=1, max_length=128)
    new_password: Password = Field(description="8-128 characters with at least one letter and one digit")

    @field_validator("new_password")
    @classmethod
    def strong_enough(cls, value: str) -> str:
        return _strong_password(value)
