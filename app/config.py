from functools import lru_cache

from pydantic import SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEV_JWT_SECRET = "dev-only-secret-change-me-in-the-env-file"


class Settings(BaseSettings):
    """Application settings, read from environment variables or a .env file."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_name: str = "SDU Score API"
    environment: str = "development"  # "production" on the hosting platform (see render.yaml)
    database_url: str = "postgresql+psycopg://sdu:sdu@localhost:5432/sdu_score"
    test_database_url: str | None = None  # used only by pytest

    # Authentication (JWT access tokens). Set JWT_SECRET_KEY in .env for anything but local development.
    jwt_secret_key: str = DEV_JWT_SECRET
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 60
    google_client_id: str = ""
    gemini_api_key: SecretStr = SecretStr("")
    gemini_model: str = "gemini-3.1-flash-lite"
    # AI assistant limits (every question can cost Gemini calls): per visitor IP, and for the whole site.
    assistant_per_minute: int = 5
    assistant_per_day: int = 30
    assistant_site_per_day: int = 300

    # First administrator, created on startup if missing (python -m app.bootstrap). Empty: skip.
    admin_username: str = ""
    admin_email: str = ""
    admin_password: str = ""

    # Business rule constants
    roster_max_players: int = 25
    min_hours_between_team_matches: int = 2

    @field_validator("database_url", "test_database_url")
    @classmethod
    def use_psycopg3(cls, url: str | None) -> str | None:
        """Hosting platforms hand out postgres://... URLs; SQLAlchemy needs the psycopg (v3) driver named."""
        if not url:
            return url
        for prefix in ("postgres://", "postgresql://"):
            if url.startswith(prefix):
                return "postgresql+psycopg://" + url[len(prefix):]
        return url

    @model_validator(mode="after")
    def strong_secret_in_production(self) -> "Settings":
        if self.is_production and (self.jwt_secret_key == DEV_JWT_SECRET or len(self.jwt_secret_key) < 32):
            raise ValueError("Set JWT_SECRET_KEY to a random value of at least 32 characters in production")
        return self

    @property
    def is_production(self) -> bool:
        return self.environment.lower() == "production"


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
