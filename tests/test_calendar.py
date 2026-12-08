"""The match calendar (calendar.js) uses GET /matches with a month as date_from / date_to. These tests pin
the rules it relies on: both ends are included, filters combine, an empty month is an empty list.

The seed has 6 matches in November 2026: the 5th and 12th (finished) and the 26th (scheduled), at 15:00 and 18:00.
"""

from datetime import datetime

from app.db.models import Match
from app.enums import MatchStatus

NOVEMBER = {"date_from": "2026-11-01T00:00:00", "date_to": "2026-11-30T23:59:59.999999"}


def matches(client, **params):
    r = client.get("/matches", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def test_month_includes_its_first_and_last_moment_only(client, session_factory):
    with session_factory() as db:
        for kickoff in (datetime(2026, 10, 31, 23, 59, 59), datetime(2026, 11, 1, 0, 0), datetime(2026, 11, 30, 23, 59, 59),
                        datetime(2026, 12, 1, 0, 0)):
            db.add(Match(tournament_id=1, home_team_id=1, away_team_id=2, kickoff=kickoff, venue="SDU Arena",
                         status=MatchStatus.SCHEDULED))
        db.commit()
    kickoffs = [m["kickoff"] for m in matches(client, **NOVEMBER)]
    assert kickoffs[0] == "2026-11-01T00:00:00" and kickoffs[-1] == "2026-11-30T23:59:59"
    assert len(kickoffs) == 8 and kickoffs == sorted(kickoffs)
    assert "2026-10-31T23:59:59" not in kickoffs and "2026-12-01T00:00:00" not in kickoffs


def test_team_status_and_dates_combine(client):
    team_1 = matches(client, team_id=1, **NOVEMBER)
    assert len(team_1) == 3 and all(1 in (m["home_team_id"], m["away_team_id"]) for m in team_1)
    finished = matches(client, team_id=1, status="finished", **NOVEMBER)
    assert [m["kickoff"][:10] for m in finished] == ["2026-11-05", "2026-11-12"]
    one_day = matches(client, team_id=1, date_from="2026-11-12T00:00:00", date_to="2026-11-12T23:59:59.999999")
    assert [m["kickoff"] for m in one_day] == ["2026-11-12T15:00:00"]
    assert matches(client, tournament_id=1, team_id=2, status="scheduled", **NOVEMBER)[0]["kickoff"] == "2026-11-26T18:00:00"


def test_empty_month_and_latest_match(client):
    assert matches(client, date_from="2019-01-01T00:00:00", date_to="2019-01-31T23:59:59.999999") == []
    # "Перейти к последнему месяцу с матчами" asks for the newest match with the same filters.
    latest = matches(client, newest_first="true", limit=1)
    assert [m["kickoff"] for m in latest] == ["2026-11-26T18:00:00"]
    assert matches(client, newest_first="true", limit=1, status="finished")[0]["kickoff"] == "2026-11-12T18:00:00"
    assert matches(client, newest_first="true", limit=1, team_id=999) == []
    assert client.get("/matches", params={"date_from": "not a date"}).status_code == 422
