import logging
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text

from app.config import settings
from app.db.session import engine
from app.errors import register_exception_handlers
from app.routers import assistant, auth, faculties, favorites, matches, players, stats, teams, tournaments, users


DESCRIPTION = """
Backend for **SDU Score**, the site that follows SDU's inter-faculty football tournaments:
teams and rosters, fixtures, live goals and cards, league tables and top scorers.

* Data is stored in PostgreSQL (`DATABASE_URL`); the schema is managed with Alembic.
* **Match data is public. Personal favorites require a JWT.** Everything that changes data needs a JWT access token.
* Get a token: `POST /auth/register`, then `POST /auth/login` - or click **Authorize** and log in
  with your username (or email) and password.

| Role | Can do |
|------|--------|
| anyone | read all tournaments, matches, teams, players and statistics |
| `user` | manage **only the team an admin assigned to them**: edit it, its roster, enroll/withdraw it |
| `admin` (organiser) | everything: faculties, tournaments, fixtures, live results, create/delete teams and assign their manager, user accounts |
"""

# The server log (Render → Logs) shows warnings of every library and the INFO lines of this app's own modules,
# such as one line per Gemini call, next to uvicorn's request lines.
logging.basicConfig(level=logging.WARNING, format="%(levelname)s:     %(name)s - %(message)s")
logging.getLogger("app").setLevel(logging.INFO)

app = FastAPI(title=settings.app_name, version="1.1.0", description=DESCRIPTION)
register_exception_handlers(app)

for module in (auth, users, favorites, faculties, teams, players, tournaments, matches, stats, assistant):
    app.include_router(module.router)


STATIC_DIR = Path(__file__).parent / "static"
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.api_route("/", methods=["GET", "HEAD"], include_in_schema=False)  # HEAD: uptime checks (Render probes it)
def website():
    """The SDU Score website (plain HTML/CSS/JS that calls this API)."""
    return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/health", tags=["Meta"])
def health():
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        database = "ok"
    except Exception:
        database = "unavailable"
    return {"status": "ok" if database == "ok" else "degraded", "database": database}
