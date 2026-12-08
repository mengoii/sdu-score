from sqlalchemy import and_, distinct, false, func, or_, select, true, union_all

from app.db.models import Match, MatchEvent, Player, Team, Tournament
from app.enums import EventType, MatchStatus
from app.errors import BusinessRuleError
from app.services.players import full_name, get_player
from app.services.teams import get_team, team_matches
from app.services.tournaments import get_tournament

POINTS_WIN, POINTS_DRAW = 3, 1


def _empty_row() -> dict:
    return {"played": 0, "wins": 0, "draws": 0, "losses": 0, "goals_for": 0, "goals_against": 0}


def _apply_result(row: dict, scored: int, conceded: int) -> None:
    row["played"] += 1
    row["goals_for"] += scored
    row["goals_against"] += conceded
    if scored > conceded:
        row["wins"] += 1
    elif scored == conceded:
        row["draws"] += 1
    else:
        row["losses"] += 1


def _finalize(row: dict) -> dict:
    row["goal_difference"] = row["goals_for"] - row["goals_against"]
    row["points"] = row["wins"] * POINTS_WIN + row["draws"] * POINTS_DRAW
    return row


def standings(
    store, tournament_id: int, group_name: str | None = None, stage: str | None = None, stage_prefix: str | None = None
) -> list[dict]:
    """League table: 3 points per win, 1 per draw; ties broken by goal difference, then goals scored.

    With `group_name` / `stage` only that group's or stage's matches count (e.g. a cup's Group A).
    """
    get_tournament(store, tournament_id)
    filters = {"tournament_id": tournament_id, "status": MatchStatus.FINISHED}
    if group_name:
        filters["group_name"] = group_name.upper()
    if stage:
        filters["stage"] = stage
    if group_name or stage or stage_prefix:
        rows = {}
    else:
        rows = {e.team_id: _empty_row() for e in store.enrollments.where(tournament_id=tournament_id)}
    for m in store.matches.where(**filters):
        if stage_prefix and not (m.stage or "").lower().startswith(stage_prefix.lower()):
            continue
        _apply_result(rows.setdefault(m.home_team_id, _empty_row()), m.home_score, m.away_score)
        _apply_result(rows.setdefault(m.away_team_id, _empty_row()), m.away_score, m.home_score)

    table = []
    for team_id, row in rows.items():
        team = store.teams.get(team_id)
        table.append({"team_id": team_id, "team_name": team.name if team else "?", **_finalize(row)})
    table.sort(key=lambda r: (-r["points"], -r["goal_difference"], -r["goals_for"], r["team_name"]))
    return [{"position": i, **r} for i, r in enumerate(table, start=1)]


# Every player statistic on the site (directory, player page, top scorers, comparison) comes from
# player_table(), so the numbers always agree. Rules:
# * only events of live and finished matches count;
# * goals are "goal" events (own goals are counted separately), assists are goals with an assist;
# * "matches" = matches with at least one recorded event or assist for the player. The match reports
#   have no line-ups, so a player who played without scoring or being booked is not counted.
COUNTED_STATUSES = (MatchStatus.LIVE, MatchStatus.FINISHED)
PLAYER_SORTS = ("goals", "assists", "goal_contributions", "matches", "yellow_cards", "red_cards", "name")


def _zero_if_null(column):
    return func.coalesce(column, 0)


def counted_matches(tournament_id: int | None = None, season: str | None = None):
    """IDs of the matches whose events count in statistics."""
    query = select(Match.id).where(Match.status.in_(COUNTED_STATUSES))
    if tournament_id:
        query = query.where(Match.tournament_id == tournament_id)
    if season is not None:
        query = query.join(Tournament).where(Tournament.season == season)
    return query


def player_table(store, *, tournament_id: int | None = None, season: str | None = None, team_id: int | None = None,
                 player_ids: list[int] | None = None, search: str | None = None, scorers_only: bool = False,
                 sort: str = "goals", limit: int | None = None, offset: int = 0) -> tuple[int, list[dict]]:
    """Per-player statistics in one SQL query. Returns (number of matching players, rows of this page).

    `team_id` counts only what players did for that team (events remember the player's team at the time)
    and also lists the team's current players without events. Without a tournament, season or team filter
    every player is listed, even with no events yet.
    """
    in_scope = [MatchEvent.match_id.in_(counted_matches(tournament_id, season))]
    if team_id:
        in_scope.append(MatchEvent.team_id == team_id)
    own = select(MatchEvent.player_id.label("player_id"), MatchEvent.match_id, MatchEvent.type,
                 false().label("is_assist")).where(*in_scope)
    assisted = select(MatchEvent.assist_player_id, MatchEvent.match_id, MatchEvent.type, true()).where(
        *in_scope, MatchEvent.type == EventType.GOAL, MatchEvent.assist_player_id.is_not(None))
    events = union_all(own, assisted).subquery()

    def count_of(event_type, assist=False):
        return func.count().filter(and_(events.c.type == event_type, events.c.is_assist.is_(assist)))

    totals = (
        select(
            events.c.player_id,
            count_of(EventType.GOAL).label("goals"),
            count_of(EventType.GOAL, assist=True).label("assists"),
            count_of(EventType.OWN_GOAL).label("own_goals"),
            count_of(EventType.YELLOW_CARD).label("yellow_cards"),
            count_of(EventType.RED_CARD).label("red_cards"),
            func.count(distinct(events.c.match_id)).label("matches"),
        )
        .group_by(events.c.player_id)
        .subquery()
    )

    goals, assists = _zero_if_null(totals.c.goals), _zero_if_null(totals.c.assists)
    columns = {
        "goals": goals, "assists": assists, "goal_contributions": goals + assists,
        "matches": _zero_if_null(totals.c.matches), "yellow_cards": _zero_if_null(totals.c.yellow_cards),
        "red_cards": _zero_if_null(totals.c.red_cards), "own_goals": _zero_if_null(totals.c.own_goals),
    }
    name = func.concat(Player.first_name, " ", Player.last_name)
    query = (
        select(Player.id.label("player_id"), name.label("player_name"), Team.id.label("team_id"),
               Team.name.label("team_name"), *(column.label(key) for key, column in columns.items()))
        .outerjoin(totals, totals.c.player_id == Player.id)
        .join(Team, Team.id == Player.team_id)
    )
    has_events = totals.c.player_id.is_not(None)
    if tournament_id or season is not None:
        query = query.where(has_events)
    if team_id:
        query = query.where(or_(has_events, Player.team_id == team_id))
    if scorers_only:
        query = query.where(goals > 0)
    if player_ids is not None:
        query = query.where(Player.id.in_(player_ids))
    if search:
        query = query.where(name.icontains(search, autoescape=True))

    total = store.session.scalar(select(func.count()).select_from(query.subquery()))
    if sort not in PLAYER_SORTS:
        raise ValueError(f"Unknown sort '{sort}'")
    order = [name, Player.id] if sort == "name" else [columns[sort].desc(), goals.desc(), assists.desc(), name, Player.id]
    query = query.order_by(*order).offset(offset)
    if limit is not None:
        query = query.limit(limit)
    rows = [dict(row._mapping) for row in store.session.execute(query)]
    if team_id:  # show the team they played for, not where they play now
        team = store.teams.get(team_id)
        for row in rows:
            row.update(team_id=team.id, team_name=team.name)
    return total, rows


def player_directory(store, *, tournament_id: int | None = None, season: str | None = None,
                     team_id: int | None = None, search: str | None = None, sort: str = "goals",
                     limit: int = 25, offset: int = 0) -> dict:
    """GET /stats/players: one page of the players directory."""
    if tournament_id:
        get_tournament(store, tournament_id)
    if team_id:
        get_team(store, team_id)
    total, rows = player_table(store, tournament_id=tournament_id, season=season, team_id=team_id,
                               search=search, sort=sort, limit=limit, offset=offset)
    return {"total": total, "limit": limit, "offset": offset, "items": rows}


def compare_players(store, player_ids: list[int]) -> list[dict]:
    """GET /stats/players/compare: the directory rows of two players, in the order asked, plus goals per match.

    Goals per match = goals / matches with an event (the reports have no line-ups); null without matches.
    """
    if len(set(player_ids)) != len(player_ids):
        raise BusinessRuleError("Choose two different players")
    for player_id in player_ids:
        get_player(store, player_id)  # 404 for an unknown player
    _, rows = player_table(store, player_ids=player_ids)
    by_id = {row["player_id"]: row for row in rows}
    result = []
    for player_id in player_ids:
        row = by_id[player_id]
        row["goals_per_match"] = round(row["goals"] / row["matches"], 2) if row["matches"] else None
        result.append(row)
    return result


def top_scorers(store, tournament_id: int | None = None, limit: int = 10, team_id: int | None = None,
                season: str | None = None) -> list[dict]:
    """Players with at least one goal, most goals first (then assists, then name).

    Without `tournament_id` it covers all tournaments (all-time); `team_id` limits it to one team.
    """
    if tournament_id:
        get_tournament(store, tournament_id)
    if team_id:
        get_team(store, team_id)
    _, rows = player_table(store, tournament_id=tournament_id, season=season, team_id=team_id,
                           scorers_only=True, limit=limit)
    keys = ("player_id", "player_name", "team_id", "team_name", "goals", "assists")
    return [{"rank": i, **{key: row[key] for key in keys}} for i, row in enumerate(rows, start=1)]


def team_table(store) -> list[dict]:
    """GET /stats/teams: every team with its roster size and all-time results, in one SQL query.

    Results use the official score of finished matches, the same rule as team_stats() and the league tables
    (a draw decided on penalties is a draw).
    """
    finished = Match.status == MatchStatus.FINISHED
    sides = union_all(
        select(Match.home_team_id.label("team_id"), Match.home_score.label("scored"),
               Match.away_score.label("conceded")).where(finished),
        select(Match.away_team_id, Match.away_score, Match.home_score).where(finished),
    ).subquery()
    results = (
        select(
            sides.c.team_id,
            func.count().label("played"),
            func.count().filter(sides.c.scored > sides.c.conceded).label("wins"),
            func.count().filter(sides.c.scored == sides.c.conceded).label("draws"),
            func.count().filter(sides.c.scored < sides.c.conceded).label("losses"),
            func.sum(sides.c.scored).label("goals_for"),
            func.sum(sides.c.conceded).label("goals_against"),
        )
        .group_by(sides.c.team_id)
        .subquery()
    )
    roster = select(Player.team_id, func.count().label("players")).group_by(Player.team_id).subquery()
    number = _zero_if_null
    query = (
        select(Team.id.label("team_id"), Team.name.label("team_name"), Team.faculty_id,
               number(roster.c.players).label("players"), number(results.c.played).label("played"),
               number(results.c.wins).label("wins"), number(results.c.draws).label("draws"),
               number(results.c.losses).label("losses"), number(results.c.goals_for).label("goals_for"),
               number(results.c.goals_against).label("goals_against"))
        .outerjoin(roster, roster.c.team_id == Team.id)
        .outerjoin(results, results.c.team_id == Team.id)
        .order_by(Team.name)
    )
    rows = [dict(row._mapping) for row in store.session.execute(query)]
    for row in rows:
        row["goal_difference"] = row["goals_for"] - row["goals_against"]
    return rows


def team_stats(store, team_id: int, tournament_id: int | None = None) -> dict:
    team = get_team(store, team_id)
    if tournament_id:
        get_tournament(store, tournament_id)
    row = _empty_row()
    clean_sheets = 0
    for m in team_matches(store, team_id, status=MatchStatus.FINISHED, tournament_id=tournament_id):
        home = m.home_team_id == team_id
        scored, conceded = (m.home_score, m.away_score) if home else (m.away_score, m.home_score)
        _apply_result(row, scored, conceded)
        clean_sheets += conceded == 0

    match_ids = {m.id for m in team_matches(store, team_id, tournament_id=tournament_id)}
    cards = [e for e in store.events.where(team_id=team_id) if e.match_id in match_ids]
    return {
        "team_id": team.id,
        "team_name": team.name,
        "tournament_id": tournament_id,
        **_finalize(row),
        "clean_sheets": clean_sheets,
        "yellow_cards": sum(e.type == EventType.YELLOW_CARD for e in cards),
        "red_cards": sum(e.type == EventType.RED_CARD for e in cards),
    }


def _leaders(rows: list[dict], key, limit: int = 5) -> list[dict]:
    """Players with a non-zero value, highest first. Ties: more goals, more assists, then the order of
    player_table (name, sorted by the database). sort() is stable, so that order is kept."""
    value = key if callable(key) else (lambda row: row[key])
    chosen = [row for row in rows if value(row) > 0]
    chosen.sort(key=lambda row: (-value(row), -row["goals"], -row["assists"]))
    return chosen[:limit]


def team_analytics(store, team_id: int, tournament_id: int | None = None) -> dict:
    """GET /teams/{id}/analytics: team_stats() plus rates, recent form, results by tournament and player leaders.

    Results use the official score of finished matches, like team_stats() (a draw won on penalties is a draw);
    player numbers are what the players did for this team (player_table with team_id). Rates are null
    without finished matches.
    """
    stats = team_stats(store, team_id, tournament_id)  # 404 for an unknown team or tournament
    finished = team_matches(store, team_id, status=MatchStatus.FINISHED, tournament_id=tournament_id)
    played = stats["played"]

    def side(m):
        home = m.home_team_id == team_id
        scored, conceded = (m.home_score, m.away_score) if home else (m.away_score, m.home_score)
        return home, scored, conceded

    last_matches = []
    for m in finished[-10:]:
        home, scored, conceded = side(m)
        last_matches.append({
            "match_id": m.id, "kickoff": m.kickoff, "kickoff_time_known": m.kickoff_time_known,
            "tournament_id": m.tournament_id, "home": home,
            "opponent_id": m.away_team_id if home else m.home_team_id,
            "opponent_name": m.away_team_name if home else m.home_team_name,
            "scored": scored, "conceded": conceded,
            "result": "W" if scored > conceded else "D" if scored == conceded else "L",
        })

    per_tournament: dict[int, dict] = {}
    for m in finished:
        _, scored, conceded = side(m)
        _apply_result(per_tournament.setdefault(m.tournament_id, _empty_row()), scored, conceded)
    tournaments = sorted((store.tournaments.get(i) for i in per_tournament), key=lambda t: (t.start_date, t.id))
    by_tournament = [{"tournament_id": t.id, "tournament_name": t.name, "season": t.season, **per_tournament[t.id]}
                     for t in tournaments]

    _, players = player_table(store, team_id=team_id, tournament_id=tournament_id)
    return {
        **stats,
        "win_rate": round(stats["wins"] / played * 100, 1) if played else None,
        "goals_for_per_match": round(stats["goals_for"] / played, 2) if played else None,
        "goals_against_per_match": round(stats["goals_against"] / played, 2) if played else None,
        "last_matches": last_matches,
        "by_tournament": by_tournament,
        "top_scorers": _leaders(players, "goals"),
        "top_assists": _leaders(players, "assists"),
        "most_matches": _leaders(players, "matches"),
        "most_cards": _leaders(players, lambda row: row["yellow_cards"] + row["red_cards"]),
    }


def player_stats(store, player_id: int, tournament_id: int | None = None) -> dict:
    player = get_player(store, player_id)
    if tournament_id:
        get_tournament(store, tournament_id)
    _, rows = player_table(store, tournament_id=tournament_id, player_ids=[player_id])
    numbers = rows[0] if rows else {}

    # Teams the player played for (current team first, then the most recent), from their events in scope.
    counted = set(store.session.scalars(counted_matches(tournament_id)))
    events = [e for e in store.events.where(player_id=player_id) + store.events.where(assist_player_id=player_id)
              if e.match_id in counted]
    team_ids = list(dict.fromkeys([player.team_id] + [e.team_id for e in sorted(events, key=lambda e: -e.match_id)]))
    return {
        "teams": [{"id": t.id, "name": t.name} for t in (store.teams.get(i) for i in team_ids) if t],
        "player_id": player.id,
        "full_name": full_name(player),
        "team_id": player.team_id,
        "tournament_id": tournament_id,
        "matches_with_events": numbers.get("matches", 0),
        "goals": numbers.get("goals", 0),
        "assists": numbers.get("assists", 0),
        "own_goals": numbers.get("own_goals", 0),
        "yellow_cards": numbers.get("yellow_cards", 0),
        "red_cards": numbers.get("red_cards", 0),
    }
