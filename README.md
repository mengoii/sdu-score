# SDU Score API

**SDU Score** — a SofaScore-style site for SDU student football: the SDU Football Cup (SFC) and
SDU Football League (SFL) from 2021 to today, with results, match timelines, league and group tables,
top scorers, team and player pages. It is a FastAPI REST API plus a plain HTML/CSS/JS website.

The match history (≈800 matches, 4 000+ goals and cards) is imported from the
SDU Football Association Telegram channel export in `data/sfa_channel.json`.

Built with FastAPI, Pydantic, SQLAlchemy 2, Alembic, PostgreSQL and JWT.

**Live site: https://sdu-score.onrender.com** · API docs: https://sdu-score.onrender.com/docs
(free hosting sleeps after 15 minutes without visitors, so the first page load can take about a minute).

> Each assignment is a tagged commit, so you can open any stage (`git checkout assignment-5`):
> - `assignment-5` — REST API with in-memory storage
> - `assignment-6` — PostgreSQL with SQLAlchemy and Alembic, so data survives restarts
> - `assignment-7` — accounts, JWT login and role/ownership-based access control
> - `assignment-8` (current) — full-stack website (accounts, team management, tournament admin, live matches)
>   deployed online with PostgreSQL; see [Deployment](#deployment-assignment-8) and [Debugging](#debugging-and-ai-assisted-development)

## Run

Needs Python 3.11+ and Docker (for PostgreSQL).

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env

docker compose up -d          # PostgreSQL 16 on localhost:5432
alembic upgrade head          # create the tables
python -m app.importers.sfa_import data/sfa_channel.json --reset   # real match history
python -m app.create_admin --username admin --email admin@sdu.edu.kz   # first admin (asks for a password)
uvicorn app.main:app --reload
```

Website: http://127.0.0.1:8000/ · API docs: http://127.0.0.1:8000/docs

No Docker on macOS? `scripts/dev_db.sh` starts a local PostgreSQL 16 on the same port with the same
user and databases (`scripts/dev_db.sh stop` to stop it). Or point `DATABASE_URL` in `.env` at any PostgreSQL you have.

Open http://127.0.0.1:8000/docs. Match data is public. Reading and changing favorites requires a signed-in account. For write endpoints register
(`POST /auth/register`), then click **Authorize** and log in with your username (or email) and password.

Instead of the real history you can load small demo data with `python -m app.seed` (only into an empty database):
3 demo accounts (`admin`, and the team managers `aidar` and `dana`; their passwords are in `DEMO_USERS` in
`app/seed.py`), 4 faculties, 4 teams with 8 players each, and the "SDU Autumn Cup" tournament
(ongoing, 4 matches played, 2 scheduled for 2026-11-26).

Run the automated checks with `pytest` (105 tests). They use `TEST_DATABASE_URL` (a separate database that
docker compose creates for you) and are skipped if it isn't set.

## SDU football assistant (Gemini)

Ask about SDU players, teams and tournaments from the homepage, a match, tournament, team or player page,
or the player comparison. The endpoint `POST /assistant/ask` takes `question` and, optionally, the page it was
asked on: `match_id`, `team_id` or `tournament_id` (an unknown id → 404), and `previous_player_id` (the player
"he" refers to). Gemini picks one or more database lookups (tools), the server runs them and Gemini writes a
plain-text answer; the server adds links to the SDU Score pages the facts came from.

| Tool | What it returns |
|------|-----------------|
| `player_records` | a player found by name: profile, goals / assists / cards by calendar year and for the career |
| `top_scorers` | the top ten scorers: all-time, one season or one tournament |
| `team_records` | a team found by name (or the open team page): results, win rate, last results, results per tournament, leading players |
| `tournament_summary` | a tournament (or the open one): status, table, group tables, bracket, top scorers, champion or leader |
| `compare_players` | two players found by name, side by side (the numbers of the comparison page) |
| `fixture_history`, `match_report`, `tournament_scorers` | on a match page: form and head-to-head before kickoff, the timeline, the tournament's scorers |

The tools use the same services as the website pages, so the assistant's numbers are the site's numbers.
A name that matches nobody or several people, or a wrong tournament id, comes back as "no record" or a list of
candidates, never as invented data; the instructions also ask Gemini to call any prediction an estimate.

Create a [Gemini API key in Google AI Studio](https://aistudio.google.com/apikey).
Set `GEMINI_API_KEY` in your local `.env` and restart FastAPI. On Render, set the
same variable in the service environment when deploying this version. Set
`GEMINI_MODEL` to override the default `gemini-3.1-flash-lite`. The backend
sends the question and selected public football records to Google.

Every question can cost Gemini calls, so both assistant endpoints are rate-limited
(`app/rate_limit.py`, answer `429` with a `Retry-After` header): 5 questions per minute
and 30 per day for each visitor IP, and 300 per day for the whole site. A visitor can fake
their IP behind the proxy, so the site-wide cap is the real protection of the quota.
Change the numbers with `ASSISTANT_PER_MINUTE`, `ASSISTANT_PER_DAY` and
`ASSISTANT_SITE_PER_DAY`. The counters live in memory and reset when the server restarts.

## Google sign-in

To enable the Google button on the login and registration pages, create a **Web application** OAuth client for SDU Score. Add `http://localhost`, `http://localhost:8000`, and your production URL (currently `https://sdu-score.onrender.com`) to its authorized JavaScript origins. Use `http://localhost:8000` for local Google sign-in. [Google setup guide](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid)

Set `GOOGLE_CLIENT_ID` to the public web client ID in the local `.env` and in the Render web service environment. Install the updated requirements, run `python -m alembic upgrade head`, and restart the service. The browser uses Google's popup and the backend verifies the returned ID token before issuing an SDU Score session. Accounts that already use a password continue to sign in with that password.

## Authentication and authorization (Assignment 7)

| Endpoint | Who | What |
|----------|-----|------|
| `POST /auth/register` | anyone | create an account (JSON: `email`, `username`, `password`, optional `full_name`) → 201 |
| `POST /auth/login` | anyone | form data `username` (or email) + `password` → `{"access_token", "token_type": "bearer", "expires_in", "user"}` |
| `GET /auth/me` | logged in | my account and the teams I manage |
| `PATCH /auth/me` | logged in | edit my profile: `username`, `full_name` (not email, role or status) |
| `POST /auth/me/password` | logged in | change my password: `current_password`, `new_password` → 204 (Google accounts: 409) |
| `PUT /auth/me/avatar` | logged in | upload my profile photo (multipart `file`: JPEG/PNG/WebP up to 200 KB) |
| `DELETE /auth/me/avatar` | logged in | remove my profile photo |
| `GET /users/{id}` | yourself or admin | an account with its teams |
| `GET /users/{id}/avatar` | yourself or admin | the profile photo (image bytes) |
| `GET /users?role=&search=` | admin | list accounts |
| `PATCH /users/{id}` | admin | change `role` (`viewer`, `manager`, `admin`), block/unblock (`is_active`), `full_name` |
| `DELETE /users/{id}` | admin | delete an account (its teams stay, without a manager) |

Send the token as `Authorization: Bearer <access_token>`. In Swagger, **Authorize** does it for you
(it logs in through `/auth/login`). Tokens are HS256 JWTs signed with `JWT_SECRET_KEY` and expire after
`ACCESS_TOKEN_EXPIRE_MINUTES` (60). The token holds only the user id; role and status are read from the
database on every request, so promoting, demoting or blocking someone takes effect immediately.

**Passwords** are hashed with Argon2id (`pwdlib`) before they are stored; the plain password is never saved or
returned. Registration rules: valid email, username of 3–30 letters/digits/`_`/`.`, password of 8–128 characters
with at least one letter and one digit; email and username are unique (case-insensitive) → otherwise 409.
Extra fields are rejected, so you can't register with `"role": "admin"` (422). Login with a wrong password or an
unknown user gives the same 401 message, so the API doesn't reveal which accounts exist.

**Roles and ownership** — three roles: `viewer` (зритель), `manager` (менеджер команды), `admin` (организатор).

| Action | anyone | `viewer` | `manager` | `admin` (organiser) |
|--------|:------:|:--------:|:---------:|:-------------------:|
| Read tournaments, matches, teams, players, stats | ✅ | ✅ | ✅ | ✅ |
| Favourite matches, edit own profile, photo, password | | ✅ | ✅ | ✅ |
| Create a team | | | one, for themselves | any number |
| Delete a team | | | | ✅ |
| Edit a team, add / edit / remove its players | | | own team only | any team |
| Transfer a player | | | between own teams only | any teams |
| Enroll / withdraw a team in a tournament | | | own team only | any team |
| Assign a team's manager (`owner_id`), change roles | | | | ✅ |
| Faculties, tournaments, fixtures, live results and events | | | | ✅ |

- Every new account (registration or Google sign-in) is a **viewer**. Only an administrator makes someone a
  **manager** (`PATCH /users/{id}` `{"role": "manager"}`; on the website: Аккаунт → users table → role).
- A manager creates one team with `POST /teams` `{"name": ...}` and becomes its manager (`teams.owner_id → users.id`);
  a second team → 409, a team for someone else → 403. An admin creates any number of teams and gives them
  to managers (`owner_id`); giving a team to a viewer → 409. Teams imported from Telegram start with no manager.
- If an admin turns a manager back into a viewer, the team stays theirs but they can't change it until they
  are a manager again.
- An admin can't remove their own admin role, block or delete their own account (409), so the system always keeps an admin.
- Blocked (`is_active: false`) users can't log in and their existing tokens stop working (403).
- The checks run in the service layer (`app/services/permissions.py`); every business rule from Assignments 5–6
  still applies to managers and admins.

The first admin is created with `python -m app.create_admin --username admin --email admin@sdu.edu.kz`
(it asks for the password; for an existing username it just promotes that account). After that, admins can
promote other users with `PATCH /users/{id}` `{"role": "admin"}`. The Telegram import with `--reset` keeps accounts.

## Database

```
users        id PK, email UNIQUE, username UNIQUE (both lower-case, CHECK), full_name, hashed_password,
             google_subject UNIQUE, role enum (viewer/manager/admin), is_active, created_at, avatar_updated_at
user_avatars user_id PK/FK → users (ON DELETE CASCADE), content_type, data (the photo, 256×256 JPEG from the site)
faculties    id PK, name UNIQUE, code UNIQUE
teams        id PK, name UNIQUE, faculty_id FK→faculties (RESTRICT), coach_name,
             owner_id FK→users (SET NULL)
players      id PK, team_id FK→teams (CASCADE), student_id UNIQUE, jersey_number CHECK 1–99,
             position enum, UNIQUE(team_id, jersey_number)
tournaments  id PK, name, season, start_date, end_date CHECK ≥ start_date, max_teams CHECK 2–32,
             status enum, UNIQUE(name, season)
enrollments  id PK, tournament_id FK (CASCADE), team_id FK (CASCADE), UNIQUE(tournament_id, team_id)
matches      id PK, tournament_id FK (CASCADE), home_team_id / away_team_id FK→teams (RESTRICT),
             CHECK home ≠ away, kickoff, venue, status enum, home_score, away_score
match_events id PK, match_id FK (CASCADE), player_id / assist_player_id FK→players (RESTRICT),
             team_id FK→teams, type enum, minute CHECK 1–130, is_auto
```

One-to-many: user → teams (managed teams), faculty → teams, team → players, tournament → matches, match → events.
Many-to-many: tournaments ↔ teams through `enrollments`.

The services check every rule first and return a clear error; the database constraints are a second
line of defence (a constraint violation is returned as 409 instead of a crash).

Migrations live in `alembic/versions/`. Useful commands:

```bash
alembic upgrade head                       # apply
alembic downgrade base                     # drop everything
alembic revision --autogenerate -m "..."   # after changing app/db/models.py
```

## Project structure

```
app/
  main.py           app setup, routers, error handlers, demo seed on startup
  config.py         settings from environment / .env (database, JWT secret and expiry)
  security.py       password hashing (Argon2id) and JWT create/decode
  deps.py           storage dependency (one DB session per request), get_current_user, require_admin
  errors.py         domain errors -> JSON {"error": {code, message, details}} (401, 403, 404, 409, 422)
  create_admin.py   create or promote an administrator (python -m app.create_admin)
  bootstrap.py      first start of a deployment: import the history into an empty DB, create the admin from env
  enums.py          positions, tournament/match statuses, event types
  schemas/          Pydantic request/response models (validation)
  services/         business logic (all rules live here; auth.py, users.py, permissions.py for accounts;
                    stats.py for every statistic, bracket.py for the knockout bracket, assistant.py for Gemini)
  db/               SQLAlchemy base, models (tables + relationships), engine and session
  repositories/     Store/Table interface and its SQLAlchemy implementation
  routers/          thin HTTP handlers grouped by resource (auth.py, users.py, faculties.py, teams.py, ...)
  importers/        Telegram channel parser (sfa_parser.py) and database import (sfa_import.py)
  static/           the website (served at /): index.html, app.css, app.js (pages, router, helpers) and one file
                    per feature: bracket.js, compare.js, charts.js (team analytics), calendar.js, result-card.js
  seed.py           demo data, created through the services (python -m app.seed)
alembic/            migration environment and versions
data/               Telegram channel export used for the import
scripts/dev_db.sh   PostgreSQL without Docker (macOS)
scripts/start.sh    production start: alembic upgrade head -> bootstrap -> uvicorn on $PORT
render.yaml         Render Blueprint: web service + PostgreSQL + environment variables
docker-compose.yml  PostgreSQL for development and tests
tests/              end-to-end API tests against PostgreSQL (test_auth.py: registration, login, roles, ownership;
                    test_deploy.py: production settings and the first-start bootstrap; test_stats.py,
                    test_bracket.py, test_team_analytics.py, test_calendar.py, test_assistant*.py: the features below)
```

Routers only parse the request and call a service. Services hold every business rule and talk to
storage through a small `Store`/`Table` interface, so the storage can be swapped without touching them.

## Importing the Telegram channel

```bash
python -m app.importers.sfa_import data/sfa_channel.json --reset
```

`--reset` deletes all existing data first. To refresh with a newer export, export the channel from
Telegram Desktop as JSON and import the new `result.json` the same way.

The parser (`app/importers/sfa_parser.py`) reads the free-text match posts, which changed format over the years:
competition and season from the first line (`SFC 2024`, `SFL 2025 Qualification`), stage, group, tour and leg,
the score line, and each event line (⚽ goal with assist in brackets, OG/автогол, 🟨/🔶 yellow, 🟥/🛑 red, ❌ missed
penalty is ignored, penalty shoot-outs). It decides which team an event belongs to from the team name in the
line, from the running score (`1-2`), or from the same player's other matches in that season.
About 4% of events (mostly 2021–22 posts that name no team) can't be assigned and are skipped; the match score
always comes from the result line. Different spellings of a team (`Snow kids` / `FC Snow Kids`) are merged.

Imported matches are written straight to the database as finished; the live-match rules apply to matches
recorded through the API.

## Website

`app/static/` — no build step, served by FastAPI at `/`, uses the same REST API:
home (latest results, all-time top scorers, champions), tournament (matches by stage, league/group tables with
form, top scorers), match (score, timeline, head-to-head), team and player pages, search.

| Page | Address | What it shows |
|------|---------|---------------|
| Tournament | `#/tournament/{id}/overview`, `…/matches`, `…/bracket`, `…/table`, `…/scorers` | key numbers, champion or leader, the knockout bracket ("Сетка", only for tournaments with knockout rounds), tables, scorers |
| Matches | `#/matches`, `#/matches/upcoming`, `#/matches/calendar` | all matches (status, tournament, team and date filters), upcoming matches, a month calendar (a list on phones) |
| Teams / players | `#/teams`, `#/players`, `#/players/compare?a=&b=` | all teams with results; every player with goals, assists, matches and cards (search, team, season, sort); two players side by side |
| Team | `#/team/{id}`, `…/players`, `…/matches`, `…/analytics` | overview, what each player did for the team, matches, analytics (win rate, last ten results, results per tournament, leaders) |

The bracket, comparison, analytics charts and calendar live in their own files (`bracket.js`, `compare.js`,
`charts.js`, `calendar.js`); the charts are plain HTML/CSS bars, and win/draw/loss colours always carry their
letter and number, so they are readable without colour.

Accounts on the website (Assignment 7): **Войти / Регистрация** in the top bar (`#/login`, `#/register`) use
`POST /auth/login` and `POST /auth/register`; the JWT is kept in the browser's localStorage and sent as
`Authorization: Bearer`. `#/account` shows your profile — you can change your login, name, photo (cropped to
256×256 in the browser, then uploaded) and password — and your team. A viewer sees how to become a manager;
a manager without a team gets a "Создать свою команду" form; on a team you manage there is a
"Управление командой" card (add / remove players). Administrators also create teams (choosing the manager),
reassign or delete any team, and get a users table (role: зритель / менеджер / администратор, block / unblock).
The API still checks every permission, so the UI only hides what you can't do.

Everything the API offers is now usable from the website (Assignment 8):

| Who | Where | What |
|-----|-------|------|
| anyone | all pages | results, tables, top scorers, team/player pages, search; a live match refreshes itself every 20 s |
| team manager | team page → "Управление командой" | roster (add / remove players), team name and coach, enter / withdraw the team from tournaments that are open for registration |
| admin | Турниры | create a tournament |
| admin | tournament → "Управление" tab | start / finish / delete the tournament, enter / withdraw teams, schedule matches |
| admin | match page → "Управление матчем" | start, cancel, reschedule, delete a match; record goals (with assist), own goals, yellow/red cards; remove a wrong event; final whistle |
| manager | Аккаунт | create one team of their own |
| everyone logged in | Аккаунт | profile: login, name, photo, password |
| admin | Аккаунт | create teams and assign managers, users (change role, block), faculties |

API errors are shown next to the form that caused them, with the status and the server's message
(e.g. `409 · Конфликт — Tournament is full (8 teams)`, `422 · Ошибка в данных — … has been sent off`).
An expired token logs you out; if the server can't be reached (e.g. the free host is waking up) the page says so.

## Deployment (Assignment 8)

```
browser ──HTTPS──▶ Render web service "sdu-score" (FastAPI + uvicorn)
                     ├─ /            website (app/static: HTML/CSS/JS)
                     ├─ /auth, /teams, /tournaments, /matches, ...   REST API (JWT)
                     └─ /docs        Swagger UI
                          │ DATABASE_URL (internal network)
                          ▼
                   Render PostgreSQL "sdu-score-db"
```

The website and the API are one service on one domain, so the browser calls the API with relative URLs
(`fetch("/teams")`): no CORS setup, and the JWT goes in the `Authorization: Bearer` header.

**How to deploy** (everything is described in [`render.yaml`](render.yaml)):

1. Render dashboard → **New → Blueprint** → connect GitHub → choose this repository → **Apply**.
2. Render creates the PostgreSQL database and the web service, builds it (`pip install -r requirements.txt`)
   and starts it with `bash scripts/start.sh`, which on every start:
   - `alembic upgrade head` — creates/updates the tables;
   - `python -m app.bootstrap` — on an empty database imports the real match history and creates the admin;
   - `uvicorn app.main:app --host 0.0.0.0 --port $PORT`.
3. To publish new code: `git push` to `main`, then in the Render dashboard open **sdu-score →
   Manual Deploy → Deploy latest commit**. (Our Render account isn't linked to GitHub, so pushes don't
   trigger a deploy by themselves; linking GitHub in Render's account settings would turn on auto-deploy.)
4. Check it: `GET /health` must return `{"status": "ok", "database": "ok"}`; the deploy log shows the
   migrations, the bootstrap lines and `Your service is live`.

| Environment variable | Value on Render | Purpose |
|----------------------|-----------------|---------|
| `ENVIRONMENT` | `production` | the app refuses to start with a weak or default `JWT_SECRET_KEY` |
| `DATABASE_URL` | from the database (`fromDatabase`) | `postgresql://…` is rewritten to `postgresql+psycopg://…` in `app/config.py` |
| `JWT_SECRET_KEY` | generated by Render | signs the access tokens |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `60` | token lifetime |
| `ADMIN_USERNAME`, `ADMIN_EMAIL` | `admin`, `admin@sdu.edu.kz` | first administrator |
| `ADMIN_PASSWORD` | generated by Render | read it in the dashboard: sdu-score → Environment |

No secret is stored in the repository. Free plan limits: the service sleeps after 15 minutes idle,
and the free database expires 30 days after creation (a new empty database is filled again automatically).

Production-like run on your machine (empty database, same script as Render):

```bash
ENVIRONMENT=production DATABASE_URL=postgresql://sdu@localhost:5432/sdu_score_deploytest \
JWT_SECRET_KEY=$(openssl rand -hex 32) ADMIN_USERNAME=admin ADMIN_EMAIL=admin@sdu.edu.kz \
ADMIN_PASSWORD='choose-one-1' PORT=8001 bash scripts/start.sh
```

## Debugging and AI-assisted development

Tools we used: the uvicorn and PostgreSQL logs, `GET /health`, Swagger UI (`/docs`) to call endpoints by hand,
browser DevTools (Network tab for status codes and JSON error bodies, Console, Application → Local Storage
for the JWT, computed styles), `pytest` (end-to-end API tests on a real PostgreSQL) and the Render logs.

Problems found while integrating and how they were fixed:

| Symptom | Cause (how we found it) | Fix |
|---------|-------------------------|-----|
| Every page showed `500 Internal Server Error` | the local PostgreSQL had crashed after the project folder was renamed (server log: `could not stat data directory`; `/health` said `database: unavailable`) | restart it with `scripts/dev_db.sh` |
| `python` / `uvicorn` stopped working after moving the folder | the virtualenv's scripts still pointed at the old path | recreate `.venv` |
| New pages didn't appear after an update | the browser kept the old `index.html` / `app.js` in its cache | `Cache-Control: no-cache` on `/` and versioned assets `app.js?v=N` |
| "Please match the requested format" on registration | an email typed into the *Логин* field (pattern `[A-Za-z0-9_.]+`) | the field's hint lists the allowed characters |
| A regular user creating a team got only "Only administrators can do this" | the generic `require_admin` dependency answered before the service | the router passes the user to the service, which explains: ask an administrator |
| The W/D/L form column in tables had broken spacing | CSS class clash: `.form` was used for both forms and the form guide (DevTools → computed styles) | form styles scoped to `form.form` |
| A permission test expected 403 but got 422 | Pydantic validates the body before the endpoint checks permissions (`coach_name` was 1 letter) | valid test data, so the test really checks authorization |
| Render's `DATABASE_URL` would fail with "No module named psycopg2" | hosting gives `postgresql://`, SQLAlchemy's default driver is psycopg2, we install psycopg 3 | URL rewritten in `app/config.py`, covered by `tests/test_deploy.py` |
| Render log after the first deploy: `"HEAD / HTTP/1.1" 405 Method Not Allowed` | Render probes the site with `HEAD /`, but `/` only accepted `GET` | `/` accepts `GET` and `HEAD`, covered by a test |
| After the next push the live site still answered `HEAD /` with 405 | Render's event list showed no new deploy: the account isn't linked to GitHub, so no push notification reaches Render | redeploy with **Manual Deploy → Deploy latest commit**; documented in the deploy steps |

**AI use.** We used an AI coding assistant (Claude Code) to review the code against each assignment, suggest an
implementation, write tests, and explain errors from logs and screenshots. Every change was read by us, run
locally, checked with `pytest` (55 tests then, 105 now) and by clicking through the website before it was committed.
Production secrets are generated by Render and were never shared with the AI tool or committed.

## Data model

```
User 1──* Team                          (the team's manager; optional)
Faculty 1──* Team 1──* Player          (faculty is optional)
Tournament *──* Team        (Enrollment)
Tournament 1──* Match       (home team, away team)
Match 1──* MatchEvent       (goal, own goal, yellow card, red card; scorer, optional assist)
```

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
- `GET /tournaments/{id}/top-scorers?limit=10`, `GET /stats/top-scorers?tournament_id=&team_id=&season=`
- `GET /teams/{id}/stats?tournament_id=` and `GET /players/{id}/stats?tournament_id=`
- Filters: `GET /matches?tournament_id=&team_id=&status=&date_from=&date_to=`, `GET /players?team_id=&position=&search=`, …

New read-only endpoints (public, no migrations were needed):

| Endpoint | What |
|----------|------|
| `GET /stats/players?tournament_id=&season=&team_id=&search=&sort=&limit=&offset=` | the players directory: goals, assists, goal + assist, matches, cards (one page) |
| `GET /stats/players/compare?ids=1&ids=2` | two different players side by side, plus goals per match |
| `GET /stats/teams` | every team with roster size and all-time results |
| `GET /teams/{id}/analytics?tournament_id=` | team stats plus win rate, goals per match, last ten results, results per tournament, leaders |
| `GET /tournaments/{id}/bracket` | the knockout bracket built from the recorded matches |

## How the numbers are counted

Every number on the site and in the assistant comes from one place, so pages never disagree:

- **Players** (`player_table()` in `app/services/stats.py`): only events of live and finished matches count.
  Goals are goal events (own goals are counted separately); an assist is a goal with that player as assistant.
  **Matches** are the matches where the player has any recorded event (goal, own goal, card) or an assist: the
  match reports have no line-ups, so a player who played without one of those isn't counted. Goals per match = goals / those matches.
- **Teams**: results use the official score of finished matches; a draw decided on penalties is a draw
  (win rate = wins / matches). Cancelled and scheduled matches don't count.
- **Bracket** (`app/services/bracket.py`): a tie is every match of one knockout round between the same two teams.
  The winner is the team that plays in a later round; otherwise, in a semi-final, the team that doesn't play
  the 3rd-place match; otherwise the recorded score (aggregate, then penalties). If the score disagrees with
  who went through, the tie is marked "счёт неполный"; with no evidence the winner stays "?". Nothing is filled in
  except an unrecorded final whose two finalists are known.
- **Champion**: the winner of the recorded final. A tournament with knockout rounds but no recorded final has no
  champion. A league's table leader is shown as "Лидер", and as "Чемпион" once the tournament is finished.

**Match times.** Kick-offs are stored as Almaty wall-clock time without a time zone. Imported matches only have
the time the result was posted to Telegram, not the real kick-off, so for them (`kickoff_time_known: false`)
the site shows the date only. Matches created through the API show their time.

## Status codes

| Code | When |
|------|------|
| 200 / 201 / 204 | success (read or update / created / deleted) |
| 401 | not logged in: missing, invalid or expired token, or wrong username/password (`WWW-Authenticate: Bearer`) |
| 403 | logged in but not allowed: not an admin, not the team's manager, or the account is blocked |
| 404 | resource does not exist |
| 409 | conflicting operation (duplicate, wrong status, has dependent data, DB constraint) |
| 422 | invalid input or a broken business rule |

## Try it in Swagger

With the demo data (`python -m app.seed`):

1. `GET /tournaments/1/standings` — public, no login needed.
2. `POST /teams/1/players` without logging in → 401.
3. `POST /auth/register` with `{"email": "aibek@sdu.edu.kz", "username": "aibek", "password": "Football2026"}` → 201;
   again → 409.
4. **Authorize** as `aibek` (a viewer). `GET /auth/me` → your account. `POST /teams` `{"name": "Aibek United"}` → 403
   (viewers don't create teams). `POST /teams/1/players` → 403 (not your team). `POST /faculties` → 403.
5. **Logout**, **Authorize** as `admin`. `PATCH /users/{aibek's id}` `{"role": "manager"}` → 200.
   **Authorize** as `aibek` again: `POST /teams` `{"name": "Aibek United"}` → 201 (aibek is its manager), a second
   team → 409, and `POST /teams/{new id}/players` → 201.
6. As `admin`: `POST /matches/5/start`, then `POST /matches/5/events` with
   `{"type": "goal", "minute": 10, "player_id": 7}` — score updates.
7. Same endpoint with `player_id: 10` → 422 (player isn't in this match).
8. `POST /matches/5/finish`, then try another event → 409 (match is locked).
9. `PATCH /users/{aibek's id}` `{"is_active": false}` → aibek's token now gets 403 and login is refused.
