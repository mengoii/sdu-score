"""The assistant's tools for teams, tournaments, scorer rankings and player comparison.

Gemini is never called: `assistant._generate` is replaced by a fake that asks for tools (mode "AUTO") and then
records what the tools returned (mode "NONE"). The tool results must be the numbers the site pages show.
The seed: tournament 1 "SDU Autumn Cup 2026/2027" (ongoing, no stages), 4 teams, 4 finished matches.
"""

import json
from datetime import date, datetime

from pydantic import SecretStr

from app.config import settings
from app.db.models import Match, Tournament
from app.enums import MatchStatus, TournamentStatus
from app.repositories.sql import SqlStore
from app.services import assistant


def fake_gemini(monkeypatch, calls, seen=None):
    """Answers the first request with `calls` and keeps the tool results (by tool name) in the returned dict."""
    results = {}

    def generate(_, contents, mode, tools):
        if mode == "AUTO":
            if seen is not None:
                seen.append(contents[0]["parts"][0]["text"])
            assert {"player_records", "top_scorers", "team_records", "tournament_summary", "compare_players"} \
                <= {tool["name"] for tool in tools}
            return {"role": "model", "parts": [{"functionCall": {"name": name, "args": args}} for name, args in calls]}
        parts = [part["functionResponse"] for part in contents[-1]["parts"]]
        json.dumps(parts)  # everything a tool returns can be sent to Gemini
        results.update((part["name"], part["response"]) for part in parts)
        return {"role": "model", "parts": [{"text": "Ответ по базе."}]}

    monkeypatch.setattr(settings, "gemini_api_key", SecretStr("test"))
    monkeypatch.setattr(assistant, "_generate", generate)
    return results


def ask(client, **body):
    r = client.post("/assistant/ask", json={"question": "Вопрос", **body})
    assert r.status_code == 200, r.text
    return r.json()


def unique_players(client, count=2):
    rows = client.get("/stats/players", params={"limit": 100}).json()["items"]
    names = [r["player_name"] for r in rows]
    return [r for r in rows if names.count(r["player_name"]) == 1 and r["goals"]][:count]


def test_tools_return_the_numbers_of_the_site(client, monkeypatch):
    a, b = unique_players(client)
    results = fake_gemini(monkeypatch, [
        ("top_scorers", {"tournament_id": 1}),
        ("team_records", {"name": "ens eagles"}),
        ("tournament_summary", {"tournament_id": 1}),
        ("compare_players", {"first": a["player_name"], "second": b["player_name"]}),
    ])
    answer = ask(client)
    assert answer["answer"] == "Ответ по базе."
    assert [s["href"] for s in answer["sources"]] == [
        "#/tournament/1/scorers", "#/team/1/analytics", "#/tournament/1", "#/tournament/1/table",
        f"#/players/compare?a={a['player_id']}&b={b['player_id']}",
    ]

    scorers = client.get("/tournaments/1/top-scorers", params={"limit": 10}).json()
    assert [(r["player"], r["goals"], r["assists"]) for r in results["top_scorers"]["top_scorers"]] \
        == [(r["player_name"], r["goals"], r["assists"]) for r in scorers]

    team = results["team_records"]
    stats = client.get("/teams/1/stats").json()
    analytics = client.get("/teams/1/analytics").json()
    assert team["team"] == "ENS Eagles"
    for key in ("played", "wins", "draws", "losses", "goals_for", "goals_against", "clean_sheets"):
        assert team[key] == stats[key], key
    assert team["win_rate"] == analytics["win_rate"]
    assert [r["result"] for r in team["last_results"]] == [r["result"] for r in analytics["last_matches"]]
    assert [p["player"] for p in team["top_scorers"]] == [p["player_name"] for p in analytics["top_scorers"]]

    summary = results["tournament_summary"]
    standings = client.get("/tournaments/1/standings").json()
    assert (summary["status"], summary["match_count"], summary["finished_match_count"]) == ("ongoing", 6, 4)
    assert [(r["team"], r["points"]) for r in summary["table"]] == [(r["team_name"], r["points"]) for r in standings]
    assert summary["champion_or_leader"] is None  # no stages: the page shows no champion or leader either
    assert "bracket" not in summary

    compared = client.get("/stats/players/compare", params={"ids": [a["player_id"], b["player_id"]]}).json()
    assert results["compare_players"]["players"] == [
        {key: row[key] for key in ("player_name", "team_name", "goals", "assists", "goal_contributions", "matches",
                                   "goals_per_match", "yellow_cards", "red_cards", "own_goals")} for row in compared]


def test_open_page_is_the_default_team_and_tournament(client, monkeypatch):
    seen = []
    results = fake_gemini(monkeypatch, [("team_records", {}), ("tournament_summary", {})], seen)
    answer = ask(client, team_id=2, tournament_id=1)
    assert "Optional open team page: SBS Bulls." in seen[0]
    assert "Optional open tournament page: SDU Autumn Cup 2026/2027 (id 1)." in seen[0]
    assert "1: SDU Autumn Cup 2026/2027 (ongoing)" in seen[0]  # the ids the model may use
    assert results["team_records"]["team"] == "SBS Bulls"
    assert results["tournament_summary"]["name"] == "SDU Autumn Cup"
    assert answer["sources"][0]["href"] == "#/team/2/analytics"

    # Without an open page the tools ask for a name or an id instead of guessing.
    results = fake_gemini(monkeypatch, [("team_records", {}), ("tournament_summary", {})])
    assert ask(client)["sources"] == []
    assert "error" in results["team_records"] and "error" in results["tournament_summary"]


def test_missing_and_ambiguous_names_return_no_invented_data(client, monkeypatch):
    a, = unique_players(client, 1)
    results = fake_gemini(monkeypatch, [
        ("team_records", {"name": "Real Madrid"}),
        ("compare_players", {"first": "Aidar", "second": a["player_name"]}),
        ("tournament_summary", {"tournament_id": 999}),
        ("top_scorers", {"season": "1999"}),
    ])
    answer = ask(client)
    assert results["team_records"] == {"match_count": 0, "candidates": []}
    compared = results["compare_players"]
    assert compared["name_asked"] == "Aidar" and compared["match_count"] > 1 and "players" not in compared
    assert "error" in results["tournament_summary"] and "error" in results["top_scorers"]
    assert all(s["href"].startswith("#/player/") for s in answer["sources"])  # only the "Aidar" candidates

    results = fake_gemini(monkeypatch, [
        ("team_records", {"name": "E"}),  # several teams contain the letter
        ("compare_players", {"first": a["player_name"], "second": a["player_name"].upper()}),
        ("top_scorers", {"tournament_id": "first"}),
    ])
    ask(client)
    assert results["team_records"]["match_count"] > 1 and "played" not in results["team_records"]
    assert "same player" in results["compare_players"]["error"]
    assert "error" in results["top_scorers"]


def test_champion_or_leader_follows_the_tournament_page(session_factory):
    with session_factory() as db:
        cup = Tournament(name="Spring Cup", season="2027", start_date=date(2027, 3, 1), end_date=date(2027, 4, 1),
                         status=TournamentStatus.FINISHED)
        league = Tournament(name="Winter League", season="2027", start_date=date(2027, 1, 1),
                            end_date=date(2027, 2, 1), status=TournamentStatus.ONGOING)
        db.add_all([cup, league])
        db.flush()
        games = [  # (tournament, stage, home, away, score, penalties)
            (cup, "Semi-final", 1, 2, (2, 0), None), (cup, "Semi-final", 3, 4, (1, 1), (4, 3)),
            (cup, "Final", 1, 3, (0, 1), None),
            (league, "Tour 1", 1, 2, (3, 0), None), (league, "Tour 1", 3, 4, (0, 0), None),
        ]
        for i, (t, stage, home, away, (hs, as_), pens) in enumerate(games):
            db.add(Match(tournament_id=t.id, stage=stage, home_team_id=home, away_team_id=away, venue="SDU",
                         kickoff=datetime(2027, 1, 1 + i), status=MatchStatus.FINISHED, home_score=hs, away_score=as_,
                         home_penalties=pens and pens[0], away_penalties=pens and pens[1]))
        db.commit()
        store = SqlStore(db)

        facts, sources = assistant._tournament_summary(store, {"tournament_id": cup.id}, None)
        assert facts["champion_or_leader"] == {"team": "LSS Lions", "title": "champion", "basis": "won the final"}
        semis, final = facts["bracket"]
        assert [tie["winner"] for tie in semis["ties"]] == ["ENS Eagles", "LSS Lions"]
        assert semis["ties"][1]["penalties"] == "4:3" and final["ties"][0]["goals"] == "0:1"
        assert f"#/tournament/{cup.id}/bracket" in [s["href"] for s in sources]

        facts, _ = assistant._tournament_summary(store, {}, league)  # the open tournament page
        assert facts["champion_or_leader"] == {"team": "ENS Eagles", "basis": "first in the table",
                                               "title": "leader so far"}  # not finished: not a champion yet
        assert facts["table_name"] == "regular season" and facts["table"][0]["points"] == 3


def test_bad_page_ids_and_provider_errors(client, monkeypatch):
    import httpx

    monkeypatch.setattr(settings, "gemini_api_key", SecretStr(""))
    question = {"question": "Как играет команда?"}
    assert client.post("/assistant/ask", json={**question, "team_id": 999}).status_code == 404
    assert client.post("/assistant/ask", json={**question, "tournament_id": 999}).status_code == 404
    assert client.post("/assistant/ask", json={**question, "team_id": 0}).status_code == 422
    assert client.post("/assistant/ask", json={**question, "team_id": 1}).status_code == 503  # not configured
    monkeypatch.setattr(settings, "gemini_api_key", SecretStr("test-key"))
    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", lambda self, req: httpx.Response(429))
    assert client.post("/assistant/ask", json={**question, "tournament_id": 1}).status_code == 429


def test_gemini_errors_are_logged_without_key_or_question(client, monkeypatch, caplog):
    """Render's log gets Gemini's own error text (to find the cause), never the API key or the question."""
    import httpx

    monkeypatch.setattr(settings, "gemini_api_key", SecretStr("secret-key-123"))
    monkeypatch.setattr(assistant, "sleep", lambda seconds: None)
    replies = []
    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", lambda self, req: replies.pop(0))
    question = {"question": "Секретный вопрос про Turan", "tournament_id": 1}

    replies[:] = [httpx.Response(400, json={"error": {"message": "Invalid schema; key secret-key-123"}})]
    with caplog.at_level("WARNING", logger="app.services.assistant"):
        assert client.post("/assistant/ask", json=question).status_code == 502
    assert "Gemini error 400 (mode AUTO, 5 tools)" in caplog.text and "Invalid schema" in caplog.text
    assert "secret-key-123" not in caplog.text and "Секретный" not in caplog.text

    caplog.clear()
    replies[:] = [httpx.Response(503, text="overloaded"), httpx.Response(503, text="still overloaded")]
    with caplog.at_level("WARNING", logger="app.services.assistant"):
        assert client.post("/assistant/ask", json=question).status_code == 503
    assert caplog.text.count("Gemini error 503") == 2 and "still overloaded" in caplog.text

    caplog.clear()
    replies[:] = [httpx.Response(200, json={"candidates": [{"finishReason": "MALFORMED_FUNCTION_CALL"}]})]
    with caplog.at_level("WARNING", logger="app.services.assistant"):
        assert client.post("/assistant/ask", json=question).status_code == 502
    assert "finishReason=MALFORMED_FUNCTION_CALL" in caplog.text and "Секретный" not in caplog.text

    caplog.clear()
    replies[:] = [
        httpx.Response(200, json={"candidates": [{"finishReason": "STOP", "content": {"role": "model", "parts": [
            {"functionCall": {"name": "tournament_summary", "args": {"tournament_id": 1}}}]}}],
            "usageMetadata": {"promptTokenCount": 900, "candidatesTokenCount": 12}}),
        httpx.Response(200, json={"candidates": [{"finishReason": "STOP", "content": {"role": "model", "parts": [
            {"text": "Ответ по базе."}]}}]}),
    ]
    with caplog.at_level("INFO", logger="app.services.assistant"):
        assert client.post("/assistant/ask", json=question).json()["answer"] == "Ответ по базе."
    assert "Gemini AUTO:" in caplog.text and "calls=tournament_summary" in caplog.text
    assert "tokens prompt=900 output=12" in caplog.text and "Gemini NONE:" in caplog.text
    assert "Секретный" not in caplog.text and "Ответ по базе" not in caplog.text
