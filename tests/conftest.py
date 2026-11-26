"""Every test gets a fresh in-memory store with the demo data."""

import pytest
from fastapi.testclient import TestClient

from app.deps import get_store
from app.main import app
from app.repositories.memory import MemoryStore
from app.seed import seed

ADMIN = {"X-API-Key": "sdu-admin-key"}


@pytest.fixture
def store():
    store = MemoryStore()
    seed(store)
    return store


@pytest.fixture
def client(store):
    app.dependency_overrides[get_store] = lambda: store
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()
