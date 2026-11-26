# SDU Score API

**SDU Score** — a SofaScore-style API for SDU student football: faculties, teams and rosters, tournaments
and fixtures, live goals and cards, league tables and top scorers.

Assignment 5: FastAPI + Pydantic REST API with **in-memory storage** (no database yet).

## Run

Needs Python 3.11+.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload
```

API docs: http://127.0.0.1:8000/docs. Read endpoints are public. For write endpoints click **Authorize**
and enter the admin key (`sdu-admin-key` by default, `ADMIN_API_KEY` in `.env`).

Data is kept in memory. Every start loads demo data (`app/seed.py`): 4 faculties, 4 teams with 8 players each,
and the "SDU Autumn Cup" tournament (ongoing, 4 matches played, 2 scheduled for 2026-11-26).
Changes are lost when the server restarts.

Run the automated checks with `pytest`.

## Project structure

```
app/
  main.py           app setup, routers, error handlers, demo data on startup
  config.py         settings from environment / .env
  deps.py           admin API-key check, the shared in-memory store
  errors.py         domain errors -> JSON {"error": {code, message, details}}
  enums.py          positions, tournament/match statuses, event types
  schemas/          Pydantic request/response models (validation)
  services/         business logic (all rules live here)
  repositories/     Store/Table interface (base.py) and its in-memory implementation (memory.py)
  routers/          thin HTTP handlers grouped by resource
  seed.py           demo data, created through the services
tests/              end-to-end API tests (fresh in-memory data for every test)
```

Routers only parse the request and call a service. Services hold every business rule and talk to
storage through a small `Store`/`Table` interface, so the storage can be swapped without touching them.

## Data model

```
Faculty 1──* Team 1──* Player
Tournament *──* Team        (Enrollment)
Tournament 1──* Match       (home team, away team)
Match 1──* MatchEvent       (goal, own goal, yellow card, red card; scorer, optional assist)
```

Each resource is a dictionary of records keyed by an auto-increment id (`app/repositories/memory.py`).
Relationships are kept by ids, and the services check them on every change (a player must belong to an
existing team, both teams of a match must be enrolled, and so on).

## Workflows and business rules

**1. Teams & rosters** — `/faculties`, `/teams`, `/teams/{id}/players`, `/players/{id}`
- Unique faculty name and code; unique team name; a team must belong to an existing faculty.
- Jersey numbers 1–99, unique within a team; a student (9-digit ID) can be registered only once.
- Roster limit of 25 players.
- Transfers (`PATCH /players/{id}` with `team_id`) are blocked while either team plays a live match.
- A faculty with teams, a team with matches, or a player with match events cannot be deleted (409).

**2. Tournaments & scheduling** — `/tournaments`, `/tournaments/{id}/teams`, `/tournaments/{id}/matches`, `/matches/{id}`
- Status flow: `upcoming` → `ongoing` (`POST /start`, needs ≥ 2 teams) → `finished` (`POST /finish`, no pending matches).
- Teams enroll only while `upcoming`, up to `max_teams`, and need at least 7 players.
- Dates, season and `max_teams` can only change while `upcoming`; `max_teams` can't drop below the enrolled count.
- Matches: a team can't play itself, both teams must be enrolled, kickoff must be within the tournament dates,
  and a team can't have two matches less than 2 hours apart.
- Only scheduled matches can be rescheduled (`PATCH`) or cancelled; live or finished matches can't be deleted.

**3. Live results & match events** — `/matches/{id}/start|finish|cancel`, `/matches/{id}/events`
- Events are recorded only while the match is `live`, and only for players of the two teams.
- The score is calculated from goal events (an own goal counts for the opponent).
- An assist must come from a teammate and is only allowed on goals.
- A second yellow card automatically adds a red card; a sent-off player can't take part any more.
- Wrong events can be deleted during the match (deleting the second yellow also removes its red card).
  Finished matches are locked.

**4. Standings & statistics**
- `GET /tournaments/{id}/standings` — 3 points for a win, 1 for a draw; ties broken by goal difference, then goals scored.
- `GET /tournaments/{id}/top-scorers?limit=10`
- `GET /teams/{id}/stats?tournament_id=` and `GET /players/{id}/stats?tournament_id=`
- Filters: `GET /matches?tournament_id=&team_id=&status=&date_from=&date_to=`, `GET /players?team_id=&position=&search=`, …

## Status codes

| Code | When |
|------|------|
| 200 / 201 / 204 | success (read or update / created / deleted) |
| 401 | missing or wrong `X-API-Key` on a write endpoint |
| 404 | resource does not exist |
| 409 | conflicting operation (duplicate, wrong status, has dependent data, DB constraint) |
| 422 | invalid input or a broken business rule |

## Try it in Swagger

1. `GET /tournaments/1/standings` — league table from seed data.
2. `POST /matches/5/start`, then `POST /matches/5/events` with `{"type": "goal", "minute": 10, "player_id": 7}` — score updates.
3. Same endpoint with `player_id: 10` → 422 (player isn't in this match).
4. `POST /matches/5/finish`, then try another event → 409 (match is locked).
5. `POST /teams/1/players` with jersey 10 → 409 (number taken).
