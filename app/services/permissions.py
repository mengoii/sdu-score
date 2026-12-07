"""Who may do what.

Roles
* admin   - the league organiser: faculties, tournaments, fixtures, live results, users and their roles;
            creates any number of teams and assigns each team's manager (teams.owner_id).
* manager - a team manager. Only an administrator gives this role. A manager creates one team of their own
            (or gets one from an administrator) and manages only the teams they own: details, roster,
            enrolling into / withdrawing from tournaments.
* viewer  - every new account (password or Google). Reads everything and keeps favourite matches.

Everyone, even without an account, can read all public data (GET endpoints).
"""

from app.enums import UserRole
from app.errors import ForbiddenError


def is_admin(user) -> bool:
    return user.role == UserRole.ADMIN


def is_manager(user) -> bool:
    return user.role == UserRole.MANAGER


def ensure_admin(user, action: str = "do this") -> None:
    if not is_admin(user):
        raise ForbiddenError(f"Only administrators can {action}")


def can_manage_team(user, team) -> bool:
    """Admins manage every team; a manager manages the teams they own. A viewer who still owns a team
    (an admin took the manager role away) can't change it until they are a manager again."""
    if is_admin(user):
        return True
    return is_manager(user) and team.owner_id is not None and team.owner_id == user.id


def ensure_team_manager(user, team, action: str = "change this team") -> None:
    if not can_manage_team(user, team):
        raise ForbiddenError(
            f"Only the manager of '{team.name}' or an administrator can {action}",
            details={"team_id": team.id, "team_owner_id": team.owner_id, "your_user_id": user.id},
        )
