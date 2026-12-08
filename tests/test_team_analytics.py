"""Team analytics: GET /teams/{id}/analytics must agree with /teams/{id}/stats and the player numbers.

The seed has 4 teams, 4 finished matches (tournament 1) and 2 scheduled ones.
"""

from datetime import date, datetime, timedelta

from app.db.models import Match, Tournament
from app.enums import MatchStatus
from tests.conftest import ADMIN

STATS_KEYS = ("played", "wins", "draws", "losses", "goals_for", "goals_against", "goal_difference", "points",
              "clean_sheets", "yellow_cards", "red_cards")


def analytics(client, team_id, **params):
    r = client.get(f"/teams/{team_id}/analytics", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def test_analytics_agree_with_team_stats_and_players(client):
    for team_id in range(1, 5):
        data = analytics(client, team_id)
        stats = client.get(f"/teams/{team_id}/stats").json()
        assert {key: data[key] for key in STATS_KEYS} == {key: stats[key] for key in STATS_KEYS}
        played = data["played"]
        assert played > 0
        assert data["win_rate"] == round(data["wins"] / played * 100, 1)
        assert data["goals_for_per_match"] == round(data["goals_for"] / played, 2)
        assert data["goals_against_per_match"] == round(data["goals_against"] / played, 2)

        # The last results are the team's finished matches, oldest first, seen from the team's side.
        finished = client.get(f"/teams/{team_id}/matches", params={"status": "finished"}).json()
        assert [r["match_id"] for r in data["last_matches"]] == [m["id"] for m in finished][-10:]
        assert sum(r["scored"] for r in data["last_matches"]) == data["goals_for"]
        assert [r["result"] for r in data["last_matches"]].count("W") == data["wins"]

        assert sum(t["played"] for t in data["by_tournament"]) == played
        assert sum(t["goals_for"] for t in data["by_tournament"]) == data["goals_for"]

        # Leaders: the same numbers as the players directory filtered by this team.
        rows = client.get("/stats/players", params={"team_id": team_id, "limit": 100}).json()["items"]
        scorers = client.get(f"/teams/{team_id}/top-scorers", params={"limit": 5}).json()
        assert [(p["player_id"], p["goals"]) for p in data["top_scorers"]] == [(p["player_id"], p["goals"]) for p in scorers]
        for key in ("top_assists", "most_matches"):
            metric = {"top_assists": "assists", "most_matches": "matches"}[key]
            values = [p[metric] for p in data[key]]
            assert values == sorted(values, reverse=True) and all(v > 0 for v in values)
            assert values == sorted((r[metric] for r in rows if r[metric]), reverse=True)[:5]
        cards = [p["yellow_cards"] + p["red_cards"] for p in data["most_cards"]]
        assert sum(cards) == data["yellow_cards"] + data["red_cards"]


def test_tournament_filter(client, session_factory):
    with session_factory() as db:
        other = Tournament(name="Winter Cup", season="2026", start_date=date(2026, 1, 1), end_date=date(2026, 2, 1))
        db.add(other)
        db.flush()
        moved = db.get(Match, 1)
        moved.tournament_id, team_id, other_id = other.id, moved.home_team_id, other.id
        db.commit()

    everything = analytics(client, team_id)
    assert [t["tournament_id"] for t in everything["by_tournament"]] == [other_id, 1]  # oldest tournament first
    for tid in (1, other_id):
        part = analytics(client, team_id, tournament_id=tid)
        stats = client.get(f"/teams/{team_id}/stats", params={"tournament_id": tid}).json()
        assert {key: part[key] for key in STATS_KEYS} == {key: stats[key] for key in STATS_KEYS}
        assert [t["tournament_id"] for t in part["by_tournament"]] == [tid]
        assert all(r["tournament_id"] == tid for r in part["last_matches"])
    assert analytics(client, team_id, tournament_id=1)["played"] + analytics(client, team_id, tournament_id=other_id)["played"] \
        == everything["played"]


def test_last_ten_results_and_penalty_draws(client, session_factory):
    with session_factory() as db:
        for i in range(11):  # team 1 wins 11 more matches; the last one only on penalties
            db.add(Match(tournament_id=1, home_team_id=1, away_team_id=2, kickoff=datetime(2027, 1, 1) + timedelta(days=i),
                         venue="SDU Arena", status=MatchStatus.FINISHED, home_score=1, away_score=0 if i < 10 else 1,
                         home_penalties=4 if i == 10 else None, away_penalties=2 if i == 10 else None))
        db.commit()
    data = analytics(client, 1)
    last = data["last_matches"]
    assert len(last) == 10
    assert [r["kickoff"] for r in last] == sorted(r["kickoff"] for r in last)
    assert last[-1]["result"] == "D" and last[-1]["kickoff"].startswith("2027-01-11")  # the official score is 1:1
    assert last[-2] == {**last[-2], "result": "W", "scored": 1, "conceded": 0, "home": True, "opponent_id": 2}


def test_team_without_matches_and_bad_requests(client):
    team = client.post("/teams", json={"name": "Brand New FC"}, headers=ADMIN).json()
    data = analytics(client, team["id"])
    assert data["played"] == 0
    assert data["win_rate"] is data["goals_for_per_match"] is data["goals_against_per_match"] is None
    for key in ("last_matches", "by_tournament", "top_scorers", "top_assists", "most_matches", "most_cards"):
        assert data[key] == [], key
    assert client.get("/teams/999/analytics").status_code == 404
    assert client.get("/teams/1/analytics", params={"tournament_id": 999}).status_code == 404
    assert client.get("/teams/1/analytics", params={"tournament_id": 0}).status_code == 422
