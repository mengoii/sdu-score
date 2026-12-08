"""Knockout bracket: GET /tournaments/{id}/bracket.

Every test builds its own small cup with 8 teams (4 from the seed + 4 new) and adds knockout matches directly
to the database, like the importer does. Winners must come only from the records: the score, the penalties,
or the round a team played next.
"""

from datetime import date, datetime, timedelta

import pytest

from app.db.models import Match, Team, Tournament
from app.enums import MatchStatus

FINISHED, SCHEDULED, LIVE = MatchStatus.FINISHED, MatchStatus.SCHEDULED, MatchStatus.LIVE


@pytest.fixture
def cup(session_factory):
    """Returns add(stage, home, away, score=None, pens=None, status=FINISHED) and the cup's id."""
    with session_factory() as db:
        tournament = Tournament(name="Knockout Cup", season="2027", start_date=date(2027, 3, 1),
                                end_date=date(2027, 5, 1))
        db.add(tournament)
        db.add_all(Team(name=f"Team {n}") for n in range(5, 9))  # the seed already has teams 1-4
        db.commit()
        tournament_id = tournament.id
    day = iter(range(100))

    def add(stage, home, away, score=None, pens=None, status=FINISHED, tournament=None):
        home_score, away_score = score or (0, 0)
        with session_factory() as db:
            db.add(Match(tournament_id=tournament or tournament_id, home_team_id=home, away_team_id=away,
                         kickoff=datetime(2027, 3, 1, 18) + timedelta(days=next(day)), venue="SDU Arena",
                         status=status, stage=stage, home_score=home_score, away_score=away_score,
                         home_penalties=pens[0] if pens else None, away_penalties=pens[1] if pens else None))
            db.commit()

    add.tournament_id = tournament_id
    return add


def bracket(client, tournament_id):
    r = client.get(f"/tournaments/{tournament_id}/bracket")
    assert r.status_code == 200, r.text
    return r.json()


def pairs(round_):
    return [[team["id"] for team in tie["teams"]] for tie in round_["ties"]]


def test_full_cup_single_legs_two_legs_and_penalties(client, cup):
    cup("Quarter-final", 5, 6, (1, 1), pens=(4, 3))  # penalties
    cup("Quarter-final", 1, 2, (2, 0))  # one match
    cup("Quarter-final", 3, 4, (1, 1))  # two legs without leg numbers: 4 wins 3:1 on aggregate
    cup("Quarter-final", 7, 8, (1, 0))
    cup("Quarter-final", 4, 3, (2, 0))
    cup("Quarter-final", 8, 7, (1, 0), pens=(4, 2))  # 1:1 on aggregate, penalties after the second leg
    cup("Semi-final", 1, 4, (3, 1))
    cup("Semi-final", 5, 8, (0, 0))  # a draw with no penalties recorded, but 8 plays the final
    cup("3rd place", 4, 5, (1, 1))  # no winner recorded
    cup("Final", 1, 8, (2, 1))
    data = bracket(client, cup.tournament_id)

    assert [r["name"] for r in data["rounds"]] == ["1/4 финала", "1/2 финала", "Финал"]
    quarter, semi, final = data["rounds"]
    # Ties that meet in the next round stand next to each other, in the order of the next round.
    assert pairs(final) == [[1, 8]]
    assert pairs(semi) == [[1, 4], [5, 8]]
    assert pairs(quarter) == [[1, 2], [3, 4], [5, 6], [7, 8]]
    assert [tie["feeds"] for tie in quarter["ties"]] == [0, 0, 1, 1]
    assert [tie["feeds"] for tie in semi["ties"]] == [0, 0]
    assert final["ties"][0]["feeds"] is None

    one, two_legs, shootout, second_leg_shootout = quarter["ties"]
    assert len(two_legs["matches"]) == 2
    assert [(t["id"], t["score"], t["winner"]) for t in two_legs["teams"]] == [(3, 1, False), (4, 3, True)]
    assert [tie["decided_by"] for tie in semi["ties"]] == ["next_round", "next_round"]
    assert all(tie["decided_by"] == "next_round" and not tie["record_incomplete"] for tie in quarter["ties"])
    assert [(t["penalties"], t["winner"]) for t in shootout["teams"]] == [(4, True), (3, False)]
    assert [(t["id"], t["penalties"]) for t in second_leg_shootout["teams"]] == [(7, 2), (8, 4)]

    tie = final["ties"][0]
    assert (tie["winner_team_id"], tie["decided_by"], tie["status"]) == (1, "score", "finished")
    third = data["third_place"]
    assert [t["id"] for t in third["teams"]] == [4, 5] and third["winner_team_id"] is None
    assert any(note.startswith("«?»") for note in data["notes"])
    assert all(r["recorded"] for r in data["rounds"])


def test_who_went_through_beats_an_incomplete_score(client, cup):
    cup("Semi-final", 1, 2, (2, 1))  # only one leg recorded, yet team 2 played the final
    cup("Final", 2, 3, (0, 1))
    data = bracket(client, cup.tournament_id)
    tie = data["rounds"][0]["ties"][0]
    assert (tie["winner_team_id"], tie["decided_by"], tie["record_incomplete"]) == (2, "next_round", True)
    assert [t["score"] for t in tie["teams"]] == [2, 1]  # the score stays as recorded
    assert any(note.startswith("* ") for note in data["notes"])


def test_unrecorded_final_shows_the_semi_final_winners(client, cup):
    cup("Semi-final", 1, 2, (1, 1))  # draw, no penalties: team 1 played the 3rd-place match, so 2 won
    cup("Semi-final", 3, 4, (0, 2))
    cup("3rd place", 1, 3, (2, 0))
    data = bracket(client, cup.tournament_id)
    semi, final = data["rounds"]
    assert [(tie["winner_team_id"], tie["decided_by"]) for tie in semi["ties"]] == [(2, "third_place"), (4, "third_place")]
    assert final["recorded"] is False
    placeholder = final["ties"][0]
    assert [t["id"] for t in placeholder["teams"]] == [2, 4]
    assert (placeholder["status"], placeholder["matches"], placeholder["winner_team_id"]) == ("not_recorded", [], None)
    assert all(t["score"] is None and not t["winner"] for t in placeholder["teams"])
    assert data["third_place"]["winner_team_id"] == 1
    assert any("Финал не записан" in note for note in data["notes"])


def test_missing_round_and_unknown_winner(client, cup):
    cup("Quarter-final", 1, 2, (3, 0))
    cup("Quarter-final", 3, 4, (2, 2))  # draw, no penalties, and neither team played again
    cup("Quarter-final", 5, 6, (0, 1))
    cup("Quarter-final", 7, 8, (1, 0))
    cup("3rd place", 6, 7, (1, 0))  # only semi-finalists play for 3rd place, so 6 and 7 won their quarters
    cup("Final", 1, 6, (1, 0))
    data = bracket(client, cup.tournament_id)
    quarter, semi, final = data["rounds"]
    assert (semi["recorded"], semi["ties"]) == (False, [])
    winners = {tuple(pair): tie["winner_team_id"] for pair, tie in zip(pairs(quarter), quarter["ties"])}
    assert winners == {(1, 2): 1, (3, 4): None, (5, 6): 6, (7, 8): 7}
    assert all(tie["feeds"] is None for tie in quarter["ties"])  # the semi-finals are not in the records
    assert final["ties"][0]["winner_team_id"] == 1
    assert "1/2 финала: матчи не записаны в протоколах." in data["notes"]
    assert any(note.startswith("«?»") for note in data["notes"])


def test_ties_still_being_played(client, cup):
    cup("Semi-final", 1, 2, (1, 0))
    cup("Semi-final", 2, 1, status=SCHEDULED)  # second leg still to come
    cup("Semi-final", 3, 4, (0, 0), status=LIVE)
    cup("Final", 5, 6, status=SCHEDULED)
    semi, final = bracket(client, cup.tournament_id)["rounds"]
    first, second = semi["ties"]
    assert (first["status"], first["winner_team_id"]) == ("in_progress", None)
    assert [t["score"] for t in first["teams"]] == [1, 0]
    assert (second["status"], second["winner_team_id"]) == ("live", None)
    tie = final["ties"][0]
    assert (tie["status"], tie["winner_team_id"], [t["score"] for t in tie["teams"]]) == ("scheduled", None, [None, None])


def test_tournaments_without_a_bracket(client, cup):
    assert bracket(client, 1) == {"tournament_id": 1, "rounds": [], "third_place": None, "notes": []}  # league
    # A league whose last matchday is labelled "Final" has several "final" pairs: that is not a bracket.
    cup("Final", 1, 2, (1, 0))
    cup("Final", 3, 4, (2, 2))
    data = bracket(client, cup.tournament_id)
    assert data["rounds"] == [] and len(data["notes"]) == 1
    assert client.get("/tournaments/999/bracket").status_code == 404
    assert client.get("/tournaments/0/bracket").status_code == 422
