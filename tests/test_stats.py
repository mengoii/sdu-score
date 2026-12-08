"""Statistics endpoints: GET /stats/players, GET /stats/teams, and the rules they share with the other pages.

The seed has 4 teams x 8 players, 4 finished matches with 8 goals, 4 assists, 1 own goal, 1 yellow and
1 red card, and 2 scheduled matches.
"""

from tests.conftest import ADMIN

STAT_KEYS = ("goals", "assists", "own_goals", "yellow_cards", "red_cards")


def directory(client, **params):
    r = client.get("/stats/players", params={"limit": 100, **params})
    assert r.status_code == 200, r.text
    return r.json()


def test_directory_lists_every_player_with_the_numbers_of_the_player_page(client):
    page = directory(client)
    rows = page["items"]
    assert page["total"] == len(rows) == 32
    totals = {key: sum(row[key] for row in rows) for key in STAT_KEYS}
    assert totals == {"goals": 8, "assists": 4, "own_goals": 1, "yellow_cards": 1, "red_cards": 1}
    assert [row["goals"] for row in rows] == sorted((row["goals"] for row in rows), reverse=True)
    for row in rows:
        assert row["goal_contributions"] == row["goals"] + row["assists"]
        stats = client.get(f"/players/{row['player_id']}/stats").json()
        assert {key: stats[key] for key in STAT_KEYS} == {key: row[key] for key in STAT_KEYS}
        assert stats["matches_with_events"] == row["matches"]

    # The top-scorer lists are the same rows, limited to players with a goal.
    scorers = client.get("/stats/top-scorers", params={"limit": 100}).json()
    with_goals = [row for row in rows if row["goals"]]
    assert [(s["player_id"], s["goals"], s["assists"]) for s in scorers] == \
        [(row["player_id"], row["goals"], row["assists"]) for row in with_goals]


def test_directory_sorts_searches_and_pages(client):
    by_assists = directory(client, sort="assists")["items"]
    assert [row["assists"] for row in by_assists] == sorted((row["assists"] for row in by_assists), reverse=True)
    by_name = directory(client, sort="name")["items"]
    assert [row["player_name"] for row in by_name] == sorted(row["player_name"] for row in by_name)

    first, second = directory(client, limit=5)["items"], directory(client, limit=5, offset=5)["items"]
    assert len(first) == len(second) == 5
    assert not {row["player_id"] for row in first} & {row["player_id"] for row in second}
    beyond = directory(client, offset=500)
    assert beyond["total"] == 32 and beyond["items"] == []

    name = by_name[0]["player_name"]
    part = name.split()[0][1:4].upper()  # case does not matter
    found = directory(client, search=part)
    assert found["total"] >= 1 and all(part.lower() in row["player_name"].lower() for row in found["items"])
    assert directory(client, search="Nobody-With-This-Name") == {"total": 0, "limit": 100, "offset": 0, "items": []}


def test_directory_filters_by_team_tournament_and_season(client):
    team = directory(client, team_id=1)
    assert team["total"] == 8 and {row["team_id"] for row in team["items"]} == {1}

    in_cup = directory(client, tournament_id=1)
    assert in_cup == directory(client, season="2026/2027")
    assert 0 < in_cup["total"] < 32  # only players with an event in the cup
    assert all(row["matches"] > 0 for row in in_cup["items"])
    assert directory(client, season="2019") == {"total": 0, "limit": 100, "offset": 0, "items": []}

    # A new player without matches is in the full list (with zeros) but not in the tournament list.
    r = client.post("/teams/1/players", json={"first_name": "Zero", "last_name": "Events"}, headers=ADMIN)
    assert r.status_code == 201
    newcomer = [row for row in directory(client, search="Zero Events")["items"]]
    assert len(newcomer) == 1 and all(newcomer[0][key] == 0 for key in (*STAT_KEYS, "matches"))
    assert directory(client)["total"] == 33
    assert directory(client, tournament_id=1)["total"] == in_cup["total"]


def test_directory_rejects_bad_filters(client):
    for params in ({"sort": "speed"}, {"limit": 0}, {"limit": 101}, {"offset": -1}, {"season": "last year"},
                   {"team_id": 0}, {"search": ""}):
        assert client.get("/stats/players", params=params).status_code == 422, params
    assert client.get("/stats/players", params={"team_id": 999}).status_code == 404
    assert client.get("/stats/players", params={"tournament_id": 999}).status_code == 404


def test_live_goal_is_counted_once_everywhere(client):
    assert client.post("/matches/5/start", headers=ADMIN).status_code == 200
    match = client.get("/matches/5").json()
    scorer = client.get(f"/teams/{match['home_team_id']}/players").json()[0]
    before = client.get(f"/players/{scorer['id']}/stats").json()
    r = client.post("/matches/5/events", json={"type": "goal", "minute": 10, "player_id": scorer["id"]}, headers=ADMIN)
    assert r.status_code == 201, r.text

    rows = directory(client)["items"]
    assert sum(row["goals"] for row in rows) == 9
    row = next(row for row in rows if row["player_id"] == scorer["id"])
    assert row["goals"] == before["goals"] + 1
    assert client.get(f"/players/{scorer['id']}/stats").json()["goals"] == row["goals"]


def test_team_table_matches_team_pages(client):
    r = client.get("/stats/teams")
    assert r.status_code == 200
    rows = r.json()
    assert [row["team_name"] for row in rows] == sorted(row["team_name"] for row in rows)
    for row in rows:
        stats = client.get(f"/teams/{row['team_id']}/stats").json()
        for key in ("played", "wins", "draws", "losses", "goals_for", "goals_against", "goal_difference"):
            assert row[key] == stats[key], (row["team_name"], key)
        assert row["players"] == 8
    assert sum(row["wins"] for row in rows) == sum(row["losses"] for row in rows) == 3
    assert sum(row["goals_for"] for row in rows) == sum(row["goals_against"] for row in rows)

    created = client.post("/teams", json={"name": "Brand New FC"}, headers=ADMIN).json()
    new_row = next(row for row in client.get("/stats/teams").json() if row["team_id"] == created["id"])
    assert {key: new_row[key] for key in ("players", "played", "wins", "goals_for", "goal_difference")} == \
        {"players": 0, "played": 0, "wins": 0, "goals_for": 0, "goal_difference": 0}


def test_imported_matches_have_no_known_kickoff_time(client, session_factory):
    assert client.get("/matches/1").json()["kickoff_time_known"] is True
    from app.db.models import Match

    with session_factory() as session:
        session.get(Match, 1).source_post_id = 4242  # as if imported from the Telegram channel
        session.commit()
    assert client.get("/matches/1").json()["kickoff_time_known"] is False
    assert all("kickoff_time_known" in m for m in client.get("/matches").json())


def test_times_with_a_zone_are_read_as_almaty_time(client):
    # 12:00 UTC is 17:00 in Almaty: the 15:00 match on 12 November is before it, the 18:00 one after it.
    later = client.get("/matches", params={"date_from": "2026-11-12T12:00:00Z"}).json()
    assert [m["kickoff"] for m in later] == ["2026-11-12T18:00:00", "2026-11-26T15:00:00", "2026-11-26T18:00:00"]
    same = client.get("/matches", params={"date_from": "2026-11-12T17:00:00"}).json()
    assert same == later


def test_public_player_data_has_no_student_id(client):
    assert "student_id" not in client.get("/players/1").json()
    assert all("student_id" not in p for p in client.get("/players", params={"team_id": 1}).json())
    assert all("student_id" not in p for p in client.get("/teams/1").json()["players"])


def compare(client, *ids):
    return client.get("/stats/players/compare", params={"ids": list(ids)})


def test_compare_shows_the_numbers_of_the_player_pages(client):
    rows = directory(client)["items"]
    first, second = rows[0]["player_id"], rows[1]["player_id"]  # the two best scorers
    r = compare(client, second, first)
    assert r.status_code == 200, r.text
    pair = r.json()
    assert [row["player_id"] for row in pair] == [second, first]  # in the order asked
    for row in pair:
        assert {key: value for key, value in row.items() if key != "goals_per_match"} == \
            next(d for d in rows if d["player_id"] == row["player_id"])
        stats = client.get(f"/players/{row['player_id']}/stats").json()
        assert {key: stats[key] for key in STAT_KEYS} == {key: row[key] for key in STAT_KEYS}
        assert stats["matches_with_events"] == row["matches"] > 0
        assert row["goals_per_match"] == round(row["goals"] / row["matches"], 2)


def test_compare_a_player_without_matches(client):
    r = client.post("/teams/1/players", json={"first_name": "Zero", "last_name": "Events"}, headers=ADMIN)
    newcomer = r.json()["id"]
    pair = compare(client, 1, newcomer).json()
    assert pair[1]["matches"] == pair[1]["goals"] == 0 and pair[1]["goals_per_match"] is None


def test_compare_needs_two_different_existing_players(client):
    for ids in ((1,), (1, 2, 3), (0, 2), ()):
        assert compare(client, *ids).status_code == 422, ids
    same = compare(client, 3, 3)
    assert same.status_code == 422 and same.json()["error"]["code"] == "business_rule_violation"
    assert compare(client, 1, 999).status_code == 404
