from app.enums import MatchStatus
from app.errors import ConflictError
from app.schemas.team import TeamCreate, TeamUpdate
from app.services.common import changes, get_or_404


def get_team(store, team_id: int):
    return get_or_404(store.teams, team_id, "Team")


def team_matches(store, team_id: int, status: MatchStatus | None = None, tournament_id: int | None = None):
    matches = [m for m in store.matches.all() if team_id in (m.home_team_id, m.away_team_id)]
    if status:
        matches = [m for m in matches if m.status == status]
    if tournament_id:
        matches = [m for m in matches if m.tournament_id == tournament_id]
    return sorted(matches, key=lambda m: m.kickoff)


def _check_name_unique(store, name: str, exclude_id: int | None = None) -> None:
    for t in store.teams.all():
        if t.id != exclude_id and t.name.lower() == name.lower():
            raise ConflictError(f"Team named '{name}' already exists")


def list_teams(store, faculty_id: int | None = None, search: str | None = None):
    teams = store.teams.all()
    if faculty_id:
        teams = [t for t in teams if t.faculty_id == faculty_id]
    if search:
        teams = [t for t in teams if search.lower() in t.name.lower()]
    return sorted(teams, key=lambda t: t.name)


def get_team_detail(store, team_id: int) -> dict:
    team = get_team(store, team_id)
    return {
        "id": team.id,
        "name": team.name,
        "faculty_id": team.faculty_id,
        "coach_name": team.coach_name,
        "faculty": team.faculty,
        "players": team.players,
        "tournament_ids": sorted(e.tournament_id for e in team.enrollments),
    }


def create_team(store, data: TeamCreate):
    if data.faculty_id is not None:
        get_or_404(store.faculties, data.faculty_id, "Faculty")
    _check_name_unique(store, data.name)
    team = store.teams.add(name=data.name, faculty_id=data.faculty_id, coach_name=data.coach_name)
    store.commit()
    return team


def update_team(store, team_id: int, data: TeamUpdate):
    team = get_team(store, team_id)
    fields = changes(data)
    if fields.get("faculty_id") is not None:
        get_or_404(store.faculties, fields["faculty_id"], "Faculty")
    if "name" in fields:
        _check_name_unique(store, fields["name"], exclude_id=team_id)
    store.teams.update(team, **fields)
    store.commit()
    return team


def delete_team(store, team_id: int) -> None:
    """A team that already has matches is part of tournament history and cannot be deleted."""
    team = get_team(store, team_id)
    matches = team_matches(store, team_id)
    if matches:
        raise ConflictError(
            f"Team has {len(matches)} match(es) and cannot be deleted",
            details={"match_ids": [m.id for m in matches]},
        )
    for player in store.players.where(team_id=team_id):
        store.players.delete(player)
    for enrollment in store.enrollments.where(team_id=team_id):
        store.enrollments.delete(enrollment)
    store.teams.delete(team)
    store.commit()
