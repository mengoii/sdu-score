"""Knockout bracket of a tournament (GET /tournaments/{id}/bracket), built only from recorded matches.

How it works
* Knockout rounds are the stages "Round of 16", "Quarter-final", "Semi-final" and "Final"; "3rd place" is
  shown separately. Group stages and league tours are not part of the bracket.
* A tie is every match of one round between the same two teams: one match, or two legs. Many imported
  two-legged ties have no leg number, so ties are found by the pair of teams, not by `leg`.
* The winner of a tie, strongest evidence first:
  1. "next_round"  - only one of the two teams plays in a later knockout round (before the semi-finals the
     3rd-place match counts too: only semi-finalists play it);
  2. "third_place" - (semi-finals) one of the two teams plays the 3rd-place match, so it lost the semi-final;
  3. "penalties" / "aggregate" / "score" - the recorded score of the finished tie.
  The match reports are sometimes incomplete (a missing second leg), so the score can disagree with who went
  through. Then the team that went through wins and `record_incomplete` is set: the score is shown as recorded.
  With no evidence (a draw without penalties and no later round) the winner is unknown (null).
* A tournament with more than one "Final" pair (a league whose last matchday is labelled "Final") gets no bracket.
* Missing rounds stay in the list with no ties (`recorded` = false). The only thing filled in is an unrecorded
  final whose two finalists are known (the two semi-final winners): it is shown with no matches.
Nothing is invented: every team, score and match comes from the database.
"""

from app.enums import MatchStatus
from app.services.tournaments import get_tournament

ROUNDS = ("Round of 16", "Quarter-final", "Semi-final", "Final")
THIRD_PLACE = "3rd place"
EXPECTED_TIES = {"Round of 16": 8, "Quarter-final": 4, "Semi-final": 2, "Final": 1}
ROUND_RU = {"Round of 16": "1/8 финала", "Quarter-final": "1/4 финала", "Semi-final": "1/2 финала", "Final": "Финал"}


def _match_row(m) -> dict:
    return {
        "id": m.id, "kickoff": m.kickoff, "kickoff_time_known": m.kickoff_time_known, "status": m.status, "leg": m.leg,
        "home_team_id": m.home_team_id, "away_team_id": m.away_team_id,
        "home_score": m.home_score, "away_score": m.away_score,
        "home_penalties": m.home_penalties, "away_penalties": m.away_penalties,
    }


def _status(matches) -> str:
    statuses = {m.status for m in matches}
    if not matches:
        return "not_recorded"
    if MatchStatus.LIVE in statuses:
        return "live"
    played = statuses - {MatchStatus.CANCELLED}
    if not played:
        return "cancelled"
    if played == {MatchStatus.FINISHED}:
        return "finished"
    if played == {MatchStatus.SCHEDULED}:
        return "scheduled"
    return "in_progress"  # one leg played, the other still to come


def _score_winner(tie: dict, matches) -> tuple[int | None, str | None]:
    """Winner by the recorded score of a finished tie: aggregate, then the last penalty shoot-out."""
    if tie["status"] != "finished":
        return None, None
    (a, b) = (team["id"] for team in tie["teams"])
    goals = {a: 0, b: 0}
    for m in matches:
        if m.status == MatchStatus.FINISHED:
            goals[m.home_team_id] += m.home_score
            goals[m.away_team_id] += m.away_score
    if goals[a] != goals[b]:
        return (a if goals[a] > goals[b] else b), ("score" if len(matches) == 1 else "aggregate")
    shootouts = [m for m in matches if m.status == MatchStatus.FINISHED and m.home_penalties is not None
                 and m.away_penalties is not None and m.home_penalties != m.away_penalties]
    if shootouts:
        last = shootouts[-1]
        return (last.home_team_id if last.home_penalties > last.away_penalties else last.away_team_id), "penalties"
    return None, None


def _tie(stage: str, matches, later_teams: set[int], third_place_teams: set[int]) -> dict:
    matches = sorted(matches, key=lambda m: (m.kickoff, m.id))
    first = matches[0]
    names = {first.home_team_id: first.home_team_name, first.away_team_id: first.away_team_name}
    teams = [{"id": team_id, "name": name} for team_id, name in names.items()]
    finished = [m for m in matches if m.status == MatchStatus.FINISHED]
    for team in teams:
        team["score"] = sum(m.home_score if m.home_team_id == team["id"] else m.away_score for m in finished) if finished else None
    if finished and finished[-1].home_penalties is not None:
        last = finished[-1]
        for team in teams:
            team["penalties"] = last.home_penalties if last.home_team_id == team["id"] else last.away_penalties
    tie = {"teams": teams, "matches": [_match_row(m) for m in matches], "status": _status(matches)}

    by_score, score_basis = _score_winner(tie, matches)
    went_through = [team["id"] for team in teams if team["id"] in later_teams]
    lost_semi = [team["id"] for team in teams if team["id"] in third_place_teams] if stage == "Semi-final" else []
    if len(went_through) == 1:
        winner, basis = went_through[0], "next_round"
    elif len(lost_semi) == 1:
        winner, basis = next(team["id"] for team in teams if team["id"] != lost_semi[0]), "third_place"
    else:
        winner, basis = by_score, score_basis
    tie["winner_team_id"] = winner
    tie["decided_by"] = basis
    tie["record_incomplete"] = basis in ("next_round", "third_place") and by_score is not None and by_score != winner
    for team in teams:
        team.setdefault("penalties", None)
        team["winner"] = team["id"] == winner
    return tie


def _group_ties(matches) -> list[list]:
    """Matches of one round grouped by the pair of teams, in order of their first kickoff."""
    pairs: dict[frozenset, list] = {}
    for m in sorted(matches, key=lambda m: (m.kickoff, m.id)):
        pairs.setdefault(frozenset((m.home_team_id, m.away_team_id)), []).append(m)
    return list(pairs.values())


def _order_like_next_round(ties: list[dict], next_ties: list[dict]) -> list[dict]:
    """Put the ties that feed the same next tie next to each other, in the order of the next round."""
    ordered = []
    for next_tie in next_ties:
        for team in next_tie["teams"]:
            for tie in ties:
                if tie not in ordered and any(t["id"] == team["id"] for t in tie["teams"]):
                    ordered.append(tie)
    return ordered + [tie for tie in ties if tie not in ordered]


def build_bracket(store, tournament_id: int) -> dict:
    get_tournament(store, tournament_id)
    matches = store.matches.where(tournament_id=tournament_id)
    by_stage = {stage: [m for m in matches if m.stage == stage] for stage in (*ROUNDS, THIRD_PLACE)}
    present = [stage for stage in ROUNDS if by_stage[stage]]
    if not present:
        return {"tournament_id": tournament_id, "rounds": [], "third_place": None, "notes": []}
    finals = _group_ties(by_stage["Final"])
    if len(finals) > 1:  # e.g. a league whose last matchday is labelled "Final": not one final pair
        return {"tournament_id": tournament_id, "rounds": [], "third_place": None,
                "notes": [f"В протоколах {len(finals)} разные пары со стадией «Финал», поэтому сетку построить нельзя. "
                          "Все матчи есть во вкладке «Матчи»."]}

    stages = list(ROUNDS[ROUNDS.index(present[0]):])  # from the first recorded round to the final
    third_place_teams = {t for m in by_stage[THIRD_PLACE] for t in (m.home_team_id, m.away_team_id)}
    rounds = []
    for i, stage in enumerate(stages):
        later_teams = {t for later in stages[i + 1:] for m in by_stage[later] for t in (m.home_team_id, m.away_team_id)}
        if ROUNDS.index(stage) < ROUNDS.index("Semi-final"):
            later_teams |= third_place_teams
        ties = [_tie(stage, group, later_teams, third_place_teams) for group in _group_ties(by_stage[stage])]
        rounds.append({"stage": stage, "name": ROUND_RU[stage], "expected_ties": EXPECTED_TIES[stage],
                       "recorded": bool(ties), "ties": ties})

    notes = []
    final, semis = rounds[-1], next((r for r in rounds if r["stage"] == "Semi-final"), None)
    if not final["recorded"] and semis and len(semis["ties"]) == 2 and all(t["winner_team_id"] for t in semis["ties"]):
        finalists = [team for tie in semis["ties"] for team in tie["teams"] if team["winner"]]
        final["ties"] = [{"teams": [{"id": t["id"], "name": t["name"], "score": None, "penalties": None, "winner": False}
                                    for t in finalists],
                          "matches": [], "status": "not_recorded", "winner_team_id": None, "decided_by": None,
                          "record_incomplete": False}]
        notes.append("Финал не записан в протоколах: показаны победители полуфиналов.")

    # Order every round like the round after it, so the two ties that feed one tie stand together.
    for i in range(len(rounds) - 2, -1, -1):
        if rounds[i + 1]["ties"]:
            rounds[i]["ties"] = _order_like_next_round(rounds[i]["ties"], rounds[i + 1]["ties"])
    for current, following in zip(rounds, rounds[1:] + [None]):
        for tie in current["ties"]:
            feeds = None
            if following and tie["winner_team_id"]:
                feeds = next((j for j, nxt in enumerate(following["ties"])
                              if any(t["id"] == tie["winner_team_id"] for t in nxt["teams"])), None)
            tie["feeds"] = feeds

    for r in rounds:
        if not r["ties"]:
            notes.append(f"{r['name']}: матчи не записаны в протоколах.")
        elif len(r["ties"]) > r["expected_ties"]:
            notes.append(f"{r['name']}: записано пар — {len(r['ties'])}, обычно {r['expected_ties']}. "
                         "Возможно, стадия в протоколе подписана иначе.")
    if any(tie["record_incomplete"] for r in rounds for tie in r["ties"]):
        notes.append("* Счёт пары записан не полностью (нет одного из матчей): дальше прошла другая команда.")
    third = _group_ties(by_stage[THIRD_PLACE])
    third_place = _tie(THIRD_PLACE, third[-1], set(), set()) if third else None
    if third_place:
        third_place["feeds"] = None
    all_ties = [tie for r in rounds for tie in r["ties"]] + ([third_place] if third_place else [])
    if any(tie["status"] == "finished" and tie["winner_team_id"] is None for tie in all_ties):
        notes.append("«?» — победитель не записан: ничья без серии пенальти, и команды больше не играли.")
    return {"tournament_id": tournament_id, "rounds": rounds, "third_place": third_place, "notes": notes}
