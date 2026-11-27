"""Who may do what.

Roles
* admin - the league organiser: faculties, tournaments, fixtures, live results, users;
          creates and deletes teams and assigns each team's manager (teams.owner_id).
* user  - a regular account. Can't create teams; an administrator assigns a team to them,
          and then they manage only that team (details, roster, enrolling into / withdrawing from tournaments).

Everyone, even without an account, can read all public data (GET endpoints).
"""

from app.enums import UserRole
from app.errors import ForbiddenError


def is_admin(user) -> bool:
    return user.role == UserRole.ADMIN


def ensure_admin(user, action: str = "do this") -> None:
    if not is_admin(user):
        raise ForbiddenError(f"Only administrators can {action}")


def can_manage_team(user, team) -> bool:
    return is_admin(user) or (team.owner_id is not None and team.owner_id == user.id)


def ensure_team_manager(user, team, action: str = "change this team") -> None:
    if not can_manage_team(user, team):
        raise ForbiddenError(
            f"Only the manager of '{team.name}' or an administrator can {action}",
            details={"team_id": team.id, "team_owner_id": team.owner_id, "your_user_id": user.id},
        )
