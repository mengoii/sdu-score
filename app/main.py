from fastapi import FastAPI

from app.config import settings
from app.deps import store
from app.errors import register_exception_handlers
from app.routers import faculties, matches, players, stats, teams, tournaments
from app.seed import seed

DESCRIPTION = """
Backend for **SDU Score**, the site that follows SDU's inter-faculty football tournaments:
teams and rosters, fixtures, live goals and cards, league tables and top scorers.

* Data is kept **in memory**; restarting the server brings back the demo data.
* Read endpoints are public.
* Write endpoints need the admin key: click **Authorize** and enter the `X-API-Key`
  (default `sdu-admin-key`, set `ADMIN_API_KEY` to change it).
"""

app = FastAPI(title=settings.app_name, version="0.1.0", description=DESCRIPTION)
register_exception_handlers(app)

for module in (faculties, teams, players, tournaments, matches, stats):
    app.include_router(module.router)

seed(store)  # demo data on startup


@app.get("/health", tags=["Meta"])
def health():
    return {"status": "ok", "storage": "in-memory", "teams": len(store.teams.all()), "matches": len(store.matches.all())}
