import json

import httpx
from pydantic import SecretStr

from app.config import settings
from app.services import assistant


def test_card_questions_use_recorded_events_without_provider(client, monkeypatch):
    monkeypatch.setattr(settings, "gemini_api_key", SecretStr(""))
    match = client.get("/matches/1").json()
    event = next(e for e in match["events"] if e["type"] == "yellow_card")
    for question in ["Кто получил карточку в этом матче", "Кто получил жёлтую карточку?", "Who got a yellow card?"]:
        result = client.post("/assistant/ask", json={"match_id": 1, "question": question})
        assert result.status_code == 200
        assert event["player_name"] in result.json()["answer"]
        assert f"{event['minute']}′" in result.json()["answer"]
        assert result.json()["sources"][0]["href"] == "#/match/1"
    result = client.post("/assistant/ask", json={"match_id": 1, "question": "Who got a red card?"})
    assert result.json()["answer"] == "No matching cards are recorded in the match timeline."


def test_temporarily_busy_provider_retries_once(monkeypatch):
    attempts = []

    def reply(request):
        attempts.append(json.loads(request.content))
        if len(attempts) == 1:
            return httpx.Response(503)
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "Ready"}]}}]})

    monkeypatch.setattr(assistant, "sleep", lambda seconds: None)
    with httpx.Client(base_url="https://example.org", transport=httpx.MockTransport(reply)) as client:
        assert assistant._generate(client, [], "NONE", [assistant.PLAYER_TOOL])["parts"][0]["text"] == "Ready"
    assert len(attempts) == 2 and attempts[0] == attempts[1]


def test_match_agent_uses_selected_match_and_tournament(client, monkeypatch):
    monkeypatch.setattr(settings, "gemini_api_key", SecretStr("test-key"))
    match = client.get("/matches/1").json()
    selection = {"role": "model", "parts": [
        {"functionCall": {"name": "match_report", "args": {}, "id": "first"}, "thoughtSignature": "opaque"},
        {"functionCall": {"name": "tournament_scorers", "args": {}}},
    ]}
    requests = []

    def gemini(transport, request):
        body = json.loads(request.content)
        assert request.headers["x-goog-api-key"] == "test-key"
        requests.append(body)
        if len(requests) == 1:
            assert body["toolConfig"]["functionCallingConfig"]["mode"] == "AUTO"
            content = selection
        else:
            assert body["contents"][-2] == selection
            assert body["toolConfig"]["functionCallingConfig"]["mode"] == "NONE"
            report, scorers = [p["functionResponse"] for p in body["contents"][-1]["parts"]]
            assert report["id"] == "first"
            assert report["response"]["id"] == match["id"]
            assert report["response"]["events"] == match["events"]
            assert scorers["response"]["top_scorers"]
            content = {"role": "model", "parts": [{"text": "Ответ по протоколу."}]}
        return httpx.Response(200, json={"candidates": [{"content": content}]})

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", gemini)
    result = client.post("/assistant/ask", json={"match_id": 1, "question": "Кто забил?"})
    assert result.status_code == 200
    answer = result.json()
    assert len(requests) == 2
    assert answer["answer"] == "Ответ по протоколу."
    assert [s["href"] for s in answer["sources"]] == [
        "#/match/1", f"#/tournament/{match['tournament_id']}/scorers",
    ]


def test_assistant_handles_unconfigured_and_quota_errors(client, monkeypatch):
    question = {"match_id": 1, "question": "Счёт?"}
    monkeypatch.setattr(settings, "gemini_api_key", SecretStr(""))
    assert client.post("/assistant/ask", json=question).status_code == 503
    assert client.post("/assistant/ask", json={**question, "question": "  "}).status_code == 422
    monkeypatch.setattr(settings, "gemini_api_key", SecretStr("test-key"))
    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", lambda self, req: httpx.Response(429))
    assert client.post("/assistant/ask", json=question).status_code == 429
    assert client.post("/assistant/ask", json={**question, "match_id": 999999}).status_code == 404


def test_player_answers_across_fixtures_and_years(client, monkeypatch, session_factory):
    from datetime import datetime

    from app.db.models import Match, MatchEvent, Player
    from app.enums import EventType, MatchStatus

    with session_factory() as db:
        player = db.get(Player, 1)
        player.first_name, player.last_name = "Almat", "Abdimanap"
        team = player.team_id
        for year, status in [(2025, MatchStatus.FINISHED), (2026, MatchStatus.LIVE), (2026, MatchStatus.CANCELLED)]:
            match = Match(tournament_id=1, home_team_id=team, away_team_id=2,
                          kickoff=datetime(year, 1, 1), status=status, venue="SDU")
            db.add(match)
            db.flush()
            for kind in (EventType.GOAL, EventType.OWN_GOAL):
                db.add(MatchEvent(match_id=match.id, player_id=1, team_id=team, type=kind))
        db.commit()

    def generate(_, contents, mode, tools):
        if mode == "AUTO":
            assert "player_records" in [tool["name"] for tool in tools]
            if "did he" in contents[0]["parts"][0]["text"]:
                assert "Previous player (for follow-up pronouns only): Almat Abdimanap" in contents[0]["parts"][0]["text"]
            return {"role": "model", "parts": [{"functionCall": {"name": "player_records",
                                                                  "args": {"name": "Abdimanap Almat"}}}]}
        facts = contents[-1]["parts"][0]["functionResponse"]["response"]
        assert facts["calendar_years"]["2025"]["goals"] == facts["calendar_years"]["2026"]["goals"] == 1
        assert facts["career"]["goals"] == 2
        assert facts["name"] == "Almat Abdimanap" and facts["team"] == "ENS Eagles"
        return {"role": "model", "parts": [{"text": "Almat Abdimanap scored one recorded goal in 2026."}]}

    monkeypatch.setattr(settings, "gemini_api_key", SecretStr("test"))
    monkeypatch.setattr(assistant, "_generate", generate)
    for context in [{}, {"match_id": 2}, {"previous_player_id": 1, "question": "How many did he score in 2026?"}]:
        response = client.post("/assistant/ask", json={"question": "Who is Almat Abdimanap?", **context})
        assert response.status_code == 200
        assert response.json()["sources"] == [{"label": "Almat Abdimanap", "href": "#/player/1"}]


def test_player_lookup_distinguishes_ambiguous_and_missing_names(session_factory):
    from app.repositories.sql import SqlStore

    with session_factory() as db:
        store = SqlStore(db)
        records, links = assistant._player_records(store, "Aidar", 2026)
        assert records["match_count"] > 1
        assert len(records["candidates"]) == len(links)
        records, links = assistant._player_records(store, "Missing Player", 2026)
        assert records["match_count"] == 0 and links == []


def test_preview_only_uses_completed_matches_before_kickoff(client, monkeypatch, session_factory):
    from datetime import datetime

    from app.db.models import Match
    from app.enums import MatchStatus

    fixture = client.get("/matches/5").json()
    with session_factory() as db:
        # A later score and a live meeting must never enter a pre-match preview.
        for kickoff, status in [(datetime(2027, 1, 1), MatchStatus.FINISHED),
                                (datetime(2026, 11, 1), MatchStatus.LIVE)]:
            db.add(Match(tournament_id=1, home_team_id=fixture["away_team_id"], away_team_id=fixture["home_team_id"],
                         status=status, kickoff=kickoff, venue="SDU", home_score=99))
        db.commit()

    def generate(_, contents, mode, tools):
        facts = json.loads(contents[0]["parts"][0]["text"].split("\n", 1)[1])
        assert facts["home_form"] and facts["away_form"]
        assert not facts["head_to_head"]
        assert "99:" not in str(facts)
        return {"parts": [{"text": "Предматчевый обзор."}]}

    monkeypatch.setattr(settings, "gemini_api_key", SecretStr("test"))
    monkeypatch.setattr(assistant, "_generate", generate)
    assert client.post("/assistant/matches/1/preview").json()["sources"] == []
    r = client.post("/assistant/matches/5/preview")
    assert r.status_code == 200
    assert r.json()["answer"] == "Предматчевый обзор."
    assert {source["href"] for source in r.json()["sources"]} == {f"#/match/{i}" for i in range(1, 5)}


def _limited_setup(monkeypatch, **limits):
    """No Gemini key (an allowed question answers 503 without any network call) and a controllable clock."""
    from app import rate_limit

    now = [1000.0]
    monkeypatch.setattr(rate_limit, "clock", lambda: now[0])
    monkeypatch.setattr(settings, "gemini_api_key", SecretStr(""))
    for name, value in limits.items():
        monkeypatch.setattr(settings, name, value)
    return now


def test_assistant_limit_per_visitor_per_minute(client, monkeypatch):
    now = _limited_setup(monkeypatch, assistant_per_minute=5)
    question = {"question": "Кто лучший бомбардир?"}
    for _ in range(5):
        assert client.post("/assistant/ask", json=question).status_code == 503  # allowed, just not configured
    blocked = client.post("/assistant/ask", json=question)
    assert blocked.status_code == 429
    assert blocked.json()["error"]["code"] == "rate_limited"
    assert "Слишком много вопросов" in blocked.json()["error"]["message"]
    assert 1 <= int(blocked.headers["Retry-After"]) <= 60
    # the match preview shares the same limit
    assert client.post("/assistant/matches/5/preview").status_code == 429

    now[0] += 61  # a minute later the visitor may ask again
    assert client.post("/assistant/ask", json=question).status_code == 503


def test_assistant_limit_per_visitor_per_day(client, monkeypatch):
    now = _limited_setup(monkeypatch, assistant_per_minute=100, assistant_per_day=3)
    question = {"question": "Кто лучший бомбардир?"}
    for _ in range(3):
        assert client.post("/assistant/ask", json=question).status_code == 503
        now[0] += 120
    blocked = client.post("/assistant/ask", json=question)
    assert blocked.status_code == 429 and int(blocked.headers["Retry-After"]) > 3600
    assert "ч." in blocked.json()["error"]["message"]


def test_assistant_daily_limit_for_the_whole_site(client, monkeypatch):
    from fastapi.testclient import TestClient

    from app.main import app

    _limited_setup(monkeypatch, assistant_site_per_day=2)
    question = {"question": "Кто лучший бомбардир?"}
    visitors = [TestClient(app, client=(f"10.0.0.{n}", 50000)) for n in (1, 2, 3)]
    assert visitors[0].post("/assistant/ask", json=question).status_code == 503
    assert visitors[1].post("/assistant/ask", json=question).status_code == 503
    # a new IP does not help: the site-wide cap protects the Gemini quota
    blocked = visitors[2].post("/assistant/ask", json=question)
    assert blocked.status_code == 429
    assert "Дневной лимит" in blocked.json()["error"]["message"]
