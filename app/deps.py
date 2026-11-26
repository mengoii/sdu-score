import secrets

from fastapi import Security
from fastapi.security import APIKeyHeader

from app.config import settings
from app.errors import UnauthorizedError
from app.repositories.memory import MemoryStore

api_key_header = APIKeyHeader(name="X-API-Key", auto_error=False, description="Admin key for write operations")

# All data lives in this one in-memory store (filled with demo data on startup, see app/main.py).
store = MemoryStore()


def require_admin(api_key: str | None = Security(api_key_header)) -> None:
    if not api_key or not secrets.compare_digest(api_key, settings.admin_api_key):
        raise UnauthorizedError("Missing or invalid X-API-Key header")


def get_store() -> MemoryStore:
    return store
