"""Assignment 7: registration, login, JWT-protected endpoints, roles and team ownership.

Seeded accounts: 1 admin (admin), 2 aidar (manages team 1), 3 dana (manages team 2).
Teams 3 and 4 have no manager.
"""

import jwt
from sqlalchemy import select

from app.config import settings
from app.db.models import User
from app.security import create_access_token, decode_access_token
from tests.conftest import ADMIN, AIDAR, DANA

NEW_USER = {"email": "Aibek@SDU.edu.kz", "username": "Aibek_10", "password": "Football2026", "full_name": "Aibek Serikov"}


def error(resp):
    return resp.json()["error"]


def register(client, **over):
    return client.post("/auth/register", json={**NEW_USER, **over})


def login(client, username, password):
    return client.post("/auth/login", data={"username": username, "password": password})


def auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def signup_and_login(client, **over) -> tuple[dict, dict]:
    user = register(client, **over).json()
    body = {**NEW_USER, **over}
    token = login(client, body["username"], body["password"]).json()["access_token"]
    return user, auth(token)


# ---------- registration ----------

def test_google_login_uses_verified_identity_and_local_permissions(client, monkeypatch):
    from app.services import auth as auth_service

    monkeypatch.setattr(settings, "google_client_id", "sdu-test-client")
    claims = {"sub": "google-student", "email": "student@example.org", "email_verified": True}

    def verify(credential, request, audience):
        assert audience == "sdu-test-client"
        if credential != "test-credential":
            raise ValueError("Invalid credential")
        return claims

    monkeypatch.setattr(auth_service.id_token, "verify_oauth2_token", verify)
    endpoint = "/auth/google"
    payload = {"credential": "test-credential"}
    assert client.get(endpoint + "/config").json() == {"client_id": "sdu-test-client"}
    assert client.post(endpoint, json={"credential": "invalid"}).status_code == 401
    claims["email_verified"] = False
    assert client.post(endpoint, json=payload).status_code == 401
    claims["email_verified"] = True
    first = client.post(endpoint, json=payload)
    assert first.status_code == 200
    user = first.json()["user"]
    assert user["role"] == "user"
    assert client.get("/auth/me", headers=auth(first.json()["access_token"])).json()["id"] == user["id"]
    claims["email"] = "renamed@example.org"
    assert client.post(endpoint, json=payload).json()["user"]["id"] == user["id"]
    client.patch(f"/users/{user['id']}", headers=ADMIN, json={"is_active": False})
    assert client.post(endpoint, json=payload).status_code == 403
    claims["sub"] = "different-subject"
    claims["email"] = register(client).json()["email"]
    assert client.post(endpoint, json=payload).status_code == 409
    monkeypatch.setattr(settings, "google_client_id", "")
    assert client.post(endpoint, json=payload).status_code == 503

def test_register_creates_regular_user_with_hashed_password(client, session_factory):
    r = register(client)
    assert r.status_code == 201
    user = r.json()
    assert user["email"] == "aibek@sdu.edu.kz" and user["username"] == "aibek_10"  # normalized
    assert user["role"] == "user" and user["is_active"] is True
    assert "password" not in user and "hashed_password" not in user

    with session_factory() as db:
        stored = db.scalar(select(User).where(User.id == user["id"]))
        assert stored.hashed_password != NEW_USER["password"]
        assert stored.hashed_password.startswith("$argon2id$")


def test_register_duplicates_are_rejected(client):
    assert register(client).status_code == 201
    r = register(client, username="someone_else")  # same email, different case
    assert r.status_code == 409 and "email" in error(r)["message"]
    r = register(client, email="other@sdu.edu.kz", username="AIBEK_10")  # same username, different case
    assert r.status_code == 409 and "Username" in error(r)["message"]
    assert register(client, email="x@sdu.edu.kz", username="admin").status_code == 409  # seeded user


def test_register_validation(client):
    cases = {
        "email": {"email": "not-an-email"},
        "username": {"username": "a b"},
        "password": {"password": "short1"},
    }
    for field, override in cases.items():
        r = register(client, **override)
        assert r.status_code == 422, field
        assert field in {d["field"] for d in error(r)["details"]}, field
    r = register(client, password="onlyletters")
    assert r.status_code == 422 and "letter and one digit" in error(r)["details"][0]["message"]
    r = client.post("/auth/register", json={"email": "a@sdu.edu.kz"})
    assert r.status_code == 422 and {"username", "password"} <= {d["field"] for d in error(r)["details"]}


def test_cannot_register_as_admin(client):
    r = register(client, role="admin")
    assert r.status_code == 422 and error(r)["details"][0]["field"] == "role"


# ---------- login ----------

def test_login_with_username_or_email_returns_jwt(client):
    user = register(client).json()
    for name in ("aibek_10", "AIBEK@sdu.edu.kz"):
        r = login(client, name, NEW_USER["password"])
        assert r.status_code == 200, name
        body = r.json()
        assert body["token_type"] == "bearer" and body["expires_in"] == settings.access_token_expire_minutes * 60
        assert body["user"]["id"] == user["id"]
        payload = decode_access_token(body["access_token"])
        assert payload["sub"] == str(user["id"]) and payload["role"] == "user" and payload["exp"] > payload["iat"]


def test_login_invalid_credentials(client):
    register(client)
    wrong_password = login(client, "aibek_10", "Football2027")
    unknown_user = login(client, "nobody", "Football2026")
    for r in (wrong_password, unknown_user):
        assert r.status_code == 401 and error(r)["code"] == "unauthorized"
        assert r.headers["www-authenticate"] == "Bearer"
    # same message, so the API doesn't reveal which accounts exist
    assert error(wrong_password)["message"] == error(unknown_user)["message"]
    assert client.post("/auth/login", data={"username": "aibek_10"}).status_code == 422  # no password


# ---------- protected endpoints ----------

def test_me_requires_a_valid_token(client):
    r = client.get("/auth/me")
    assert r.status_code == 401 and r.headers["www-authenticate"] == "Bearer"
    assert "Not authenticated" in error(r)["message"]

    assert client.get("/auth/me", headers=auth("not.a.jwt")).status_code == 401
    assert client.get("/auth/me", headers={"Authorization": "Basic YWRtaW46eA=="}).status_code == 401

    expired = create_access_token(1, "admin", expires_minutes=-1)
    r = client.get("/auth/me", headers=auth(expired))
    assert r.status_code == 401 and "expired" in error(r)["message"]

    forged = jwt.encode({"sub": "1", "role": "admin", "iat": 0, "exp": 9999999999}, "x" * 32, algorithm="HS256")
    assert client.get("/auth/me", headers=auth(forged)).status_code == 401  # wrong signature

    r = client.get("/auth/me", headers=AIDAR)
    assert r.status_code == 200
    me = r.json()
    assert me["username"] == "aidar" and [t["name"] for t in me["teams"]] == ["ENS Eagles"]


def test_token_of_deleted_user_is_rejected(client):
    user, headers = signup_and_login(client)
    assert client.delete(f"/users/{user['id']}", headers=ADMIN).status_code == 204
    r = client.get("/auth/me", headers=headers)
    assert r.status_code == 401 and "no longer exists" in error(r)["message"]


def test_public_reads_need_no_token(client):
    for url in ["/teams", "/teams/1", "/players/1", "/tournaments/1/standings", "/matches/1", "/stats/top-scorers"]:
        assert client.get(url).status_code == 200, url


def test_every_write_endpoint_needs_a_token(client):
    writes = [
        ("post", "/faculties"), ("patch", "/faculties/1"), ("delete", "/faculties/1"),
        ("post", "/teams"), ("patch", "/teams/1"), ("delete", "/teams/1"), ("post", "/teams/1/players"),
        ("patch", "/players/1"), ("delete", "/players/1"),
        ("post", "/tournaments"), ("patch", "/tournaments/1"), ("delete", "/tournaments/1"),
        ("post", "/tournaments/1/start"), ("post", "/tournaments/1/finish"),
        ("post", "/tournaments/1/teams"), ("delete", "/tournaments/1/teams/1"), ("post", "/tournaments/1/matches"),
        ("patch", "/matches/5"), ("delete", "/matches/5"), ("post", "/matches/5/start"),
        ("post", "/matches/5/finish"), ("post", "/matches/5/cancel"),
        ("post", "/matches/5/events"), ("delete", "/matches/1/events/1"),
        ("get", "/users"), ("get", "/users/1"), ("patch", "/users/1"), ("delete", "/users/1"),
    ]
    for method, url in writes:
        r = client.request(method, url, json={})
        assert r.status_code == 401, (method, url, r.status_code)


# ---------- roles: admin-only actions ----------

def test_regular_users_cannot_do_admin_actions(client):
    tour = {"name": "Spring League", "season": "2027", "start_date": "2027-03-01", "end_date": "2027-05-31"}
    forbidden = [
        client.post("/faculties", json={"name": "Medicine", "code": "MED"}, headers=AIDAR),
        client.post("/teams", json={"name": "New FC"}, headers=AIDAR),
        client.delete("/faculties/4", headers=AIDAR),
        client.post("/tournaments", json=tour, headers=AIDAR),
        client.post("/tournaments/1/finish", headers=AIDAR),
        client.post("/tournaments/1/matches",
                    json={"home_team_id": 1, "away_team_id": 2, "kickoff": "2026-12-01T15:00:00"}, headers=AIDAR),
        client.post("/matches/5/start", headers=AIDAR),  # even though team 1 plays in match 5
        client.post("/matches/5/cancel", headers=DANA),
        client.get("/users", headers=AIDAR),
    ]
    for r in forbidden:
        assert r.status_code == 403 and error(r)["code"] == "forbidden", r.request.url
    assert client.get("/matches/5").json()["status"] == "scheduled"  # nothing changed

    # the same requests work for the admin
    assert client.post("/faculties", json={"name": "Medicine", "code": "MED"}, headers=ADMIN).status_code == 201
    assert client.post("/tournaments", json=tour, headers=ADMIN).status_code == 201
    assert client.post("/matches/5/start", headers=ADMIN).status_code == 200
    assert len(client.get("/users", headers=ADMIN).json()) == 3


# ---------- ownership: managers and their teams ----------

def test_manager_manages_only_own_team(client):
    # aidar manages team 1
    assert client.patch("/teams/1", json={"coach_name": "New Coach"}, headers=AIDAR).status_code == 200
    r = client.post("/teams/1/players", json={"first_name": "New", "last_name": "Kid", "jersey_number": 77}, headers=AIDAR)
    assert r.status_code == 201
    new_player = r.json()["id"]
    assert client.patch(f"/players/{new_player}", json={"jersey_number": 78}, headers=AIDAR).status_code == 200

    # dana (team 2) cannot touch team 1 or its players
    r = client.patch("/teams/1", json={"coach_name": "Hacker"}, headers=DANA)
    assert r.status_code == 403 and "ENS Eagles" in error(r)["message"]
    assert client.post("/teams/1/players", json={"first_name": "A", "last_name": "B"}, headers=DANA).status_code == 403
    assert client.patch(f"/players/{new_player}", json={"jersey_number": 5}, headers=DANA).status_code == 403
    assert client.delete(f"/players/{new_player}", headers=DANA).status_code == 403
    assert client.delete("/teams/1", headers=DANA).status_code == 403
    assert client.get("/teams/1").json()["coach_name"] == "New Coach"

    # nobody but admins can edit an unmanaged team
    assert client.patch("/teams/3", json={"coach_name": "Not Allowed"}, headers=AIDAR).status_code == 403
    assert client.patch("/teams/3", json={"coach_name": "Admin Coach"}, headers=ADMIN).status_code == 200
    assert client.delete(f"/players/{new_player}", headers=AIDAR).status_code == 204


def test_transfers_need_both_teams(client):
    # player 8 plays for team 1 (aidar); team 2 belongs to dana
    r = client.patch("/players/8", json={"team_id": 2, "jersey_number": 33}, headers=AIDAR)
    assert r.status_code == 403 and "SBS Bulls" in error(r)["message"]
    assert client.patch("/players/8", json={"team_id": 2, "jersey_number": 33}, headers=DANA).status_code == 403
    r = client.patch("/players/8", json={"team_id": 2, "jersey_number": 33}, headers=ADMIN)
    assert r.status_code == 200 and r.json()["team_id"] == 2


def test_only_admins_create_and_delete_teams(client):
    user, headers = signup_and_login(client)
    r = client.post("/teams", json={"name": "Aibek United"}, headers=headers)
    assert r.status_code == 403 and "ask an administrator" in error(r)["message"]
    assert client.delete("/teams/1", headers=AIDAR).status_code == 403  # not even the team's own manager

    # the admin creates a team and assigns it to the user, who then manages it
    r = client.post("/teams", json={"name": "Aibek United", "faculty_id": 1, "owner_id": user["id"]}, headers=ADMIN)
    assert r.status_code == 201 and r.json()["owner_id"] == user["id"]
    tid = r.json()["id"]
    assert [t["id"] for t in client.get("/auth/me", headers=headers).json()["teams"]] == [tid]
    assert client.post(f"/teams/{tid}/players", json={"first_name": "A", "last_name": "B"}, headers=headers).status_code == 201
    assert client.patch(f"/teams/{tid}", json={"name": "Aibek City"}, headers=headers).status_code == 200
    assert client.patch(f"/teams/{tid}", json={"name": "Other Name"}, headers=AIDAR).status_code == 403
    assert client.delete(f"/teams/{tid}", headers=headers).status_code == 403

    # without owner_id the team has no manager; owner_id must be an existing user
    assert client.post("/teams", json={"name": "Free Agents"}, headers=ADMIN).json()["owner_id"] is None
    assert client.post("/teams", json={"name": "Ghost FC", "owner_id": 999}, headers=ADMIN).status_code == 404
    assert client.delete(f"/teams/{tid}", headers=ADMIN).status_code == 204


def test_only_admins_assign_team_managers(client):
    user, headers = signup_and_login(client)
    # a user can't create a team for someone else, or take over / give away a team
    assert client.post("/teams", json={"name": "Gift FC", "owner_id": 2}, headers=headers).status_code == 403
    assert client.patch("/teams/1", json={"owner_id": user["id"]}, headers=AIDAR).status_code == 403
    assert client.patch("/teams/1", json={"owner_id": 2}, headers=AIDAR).status_code == 200  # no change: allowed

    # the admin hands unmanaged team 3 to the new user, who can then edit it
    assert client.patch("/teams/3", json={"owner_id": 999}, headers=ADMIN).status_code == 404
    r = client.patch("/teams/3", json={"owner_id": user["id"]}, headers=ADMIN)
    assert r.status_code == 200 and r.json()["owner_id"] == user["id"]
    assert client.patch("/teams/3", json={"coach_name": "Aibek"}, headers=headers).status_code == 200


def test_managers_enroll_only_their_own_team(client):
    tour = {"name": "Winter Cup", "season": "2027", "start_date": "2027-01-10", "end_date": "2027-02-20"}
    tid = client.post("/tournaments", json=tour, headers=ADMIN).json()["id"]
    assert client.post(f"/tournaments/{tid}/teams", json={"team_id": 1}, headers=AIDAR).status_code == 201
    r = client.post(f"/tournaments/{tid}/teams", json={"team_id": 2}, headers=AIDAR)
    assert r.status_code == 403
    assert client.delete(f"/tournaments/{tid}/teams/1", headers=DANA).status_code == 403
    assert client.delete(f"/tournaments/{tid}/teams/1", headers=AIDAR).status_code == 204
    # tournament rules still apply: registration is closed for the ongoing tournament 1
    assert client.post("/tournaments/1/teams", json={"team_id": 1}, headers=AIDAR).status_code == 409


# ---------- user management ----------

def test_users_see_only_their_own_account(client):
    assert client.get("/users/2", headers=AIDAR).status_code == 200
    r = client.get("/users/3", headers=AIDAR)
    assert r.status_code == 403
    assert client.get("/users/999", headers=AIDAR).status_code == 403  # doesn't reveal which ids exist
    assert client.get("/users/3", headers=ADMIN).json()["teams"][0]["name"] == "SBS Bulls"
    assert client.get("/users/999", headers=ADMIN).status_code == 404
    assert [u["username"] for u in client.get("/users", params={"role": "admin"}, headers=ADMIN).json()] == ["admin"]


def test_promote_and_deactivate_take_effect_immediately(client):
    user, headers = signup_and_login(client)
    faculty = {"name": "Medicine", "code": "MED"}
    assert client.post("/faculties", json=faculty, headers=headers).status_code == 403

    assert client.patch(f"/users/{user['id']}", json={"role": "admin"}, headers=ADMIN).json()["role"] == "admin"
    assert client.post("/faculties", json=faculty, headers=headers).status_code == 201  # same token

    assert client.patch(f"/users/{user['id']}", json={"is_active": False}, headers=ADMIN).status_code == 200
    r = client.get("/auth/me", headers=headers)
    assert r.status_code == 403 and "deactivated" in error(r)["message"]
    assert login(client, NEW_USER["username"], NEW_USER["password"]).status_code == 403

    # a regular user can't change accounts, not even their own role
    assert client.patch("/users/2", json={"role": "admin"}, headers=AIDAR).status_code == 403
    assert client.patch("/users/2", json={"password": "x"}, headers=ADMIN).status_code == 422  # unknown field


def test_admin_cannot_lock_themselves_out(client):
    for body in ({"role": "user"}, {"is_active": False}):
        r = client.patch("/users/1", json=body, headers=ADMIN)
        assert r.status_code == 409 and error(r)["code"] == "conflict"
    assert client.delete("/users/1", headers=ADMIN).status_code == 409
    assert client.patch("/users/1", json={"full_name": "Chief Organiser"}, headers=ADMIN).status_code == 200


def test_deleting_a_manager_keeps_their_team(client):
    assert client.delete("/users/2", headers=AIDAR).status_code == 403
    assert client.delete("/users/2", headers=ADMIN).status_code == 204
    team = client.get("/teams/1").json()
    assert team["owner_id"] is None and len(team["players"]) == 8
    assert client.delete("/users/2", headers=ADMIN).status_code == 404
