"""Deployment settings and the first-start bootstrap (scripts/start.sh -> python -m app.bootstrap)."""

import pytest
from pydantic import ValidationError

from app import bootstrap
from app.config import DEV_JWT_SECRET, Settings
from app.repositories.sql import SqlStore
from app.security import verify_password


@pytest.mark.parametrize("url", ["postgres://u:p@db.host:5432/sdu", "postgresql://u:p@db.host:5432/sdu"])
def test_hosting_database_urls_use_psycopg3(url):
    """Render gives postgres(ql)://...; SQLAlchemy must be told to use the installed psycopg 3 driver."""
    assert Settings(database_url=url).database_url == "postgresql+psycopg://u:p@db.host:5432/sdu"


def test_explicit_driver_is_kept():
    url = "postgresql+psycopg://sdu:sdu@localhost:5432/sdu_score"
    assert Settings(database_url=url).database_url == url


@pytest.mark.parametrize("secret", [DEV_JWT_SECRET, "too-short"])
def test_production_refuses_weak_jwt_secret(secret):
    with pytest.raises(ValidationError, match="JWT_SECRET_KEY"):
        Settings(environment="production", jwt_secret_key=secret)


def test_production_accepts_strong_secret():
    settings = Settings(environment="production", jwt_secret_key="x" * 44)
    assert settings.is_production


def test_development_allows_the_dev_secret():
    assert not Settings(environment="development", jwt_secret_key=DEV_JWT_SECRET).is_production


@pytest.fixture
def admin_env(monkeypatch):
    monkeypatch.setattr(bootstrap.settings, "admin_username", "Organiser")
    monkeypatch.setattr(bootstrap.settings, "admin_email", "organiser@sdu.edu.kz")
    monkeypatch.setattr(bootstrap.settings, "admin_password", "Generated2026Secret")


def test_bootstrap_creates_the_admin_once(session_factory, admin_env):
    with session_factory() as session:
        bootstrap.ensure_admin(session)
        bootstrap.ensure_admin(session)  # a restart must not fail or create a second account
        users = SqlStore(session).users.where(username="organiser")
        assert len(users) == 1
        admin = users[0]
        assert admin.role == "admin" and admin.is_active
        assert verify_password("Generated2026Secret", admin.hashed_password)


def test_bootstrap_without_admin_env_creates_nobody(session_factory, monkeypatch):
    monkeypatch.setattr(bootstrap.settings, "admin_password", "")
    with session_factory() as session:
        before = len(SqlStore(session).users.all())
        bootstrap.ensure_admin(session)
        assert len(SqlStore(session).users.all()) == before


def test_website_answers_head_requests(client):
    """Render (and uptime monitors) probe the site with HEAD /; it used to get 405 Method Not Allowed."""
    assert client.head("/").status_code == 200
    assert client.get("/").headers["cache-control"] == "no-cache"


def test_privacy_policy_page_is_public_and_linked(client):
    """Google needs a public privacy policy URL before Google sign-in can be published for everyone."""
    page = client.get("/static/privacy.html")
    assert page.status_code == 200
    assert "Политика конфиденциальности" in page.text
    assert 'href="/static/privacy.html"' in client.get("/").text  # footer link


def test_bootstrap_skips_import_when_matches_exist(session_factory, capsys):
    with session_factory() as session:  # the seed already created matches
        bootstrap.import_history(session)
    assert "already present" in capsys.readouterr().out
