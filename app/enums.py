from enum import StrEnum


class UserRole(StrEnum):
    VIEWER = "viewer"  # a spectator: reads everything, keeps favourites; every new account starts here
    MANAGER = "manager"  # a team manager (an admin gives this role): creates one team, manages the teams they own
    ADMIN = "admin"  # league organiser: manages everything


class Position(StrEnum):
    GOALKEEPER = "GK"
    DEFENDER = "DF"
    MIDFIELDER = "MF"
    FORWARD = "FW"


class TournamentStatus(StrEnum):
    UPCOMING = "upcoming"
    ONGOING = "ongoing"
    FINISHED = "finished"


class MatchStatus(StrEnum):
    SCHEDULED = "scheduled"
    LIVE = "live"
    FINISHED = "finished"
    CANCELLED = "cancelled"


class EventType(StrEnum):
    GOAL = "goal"
    OWN_GOAL = "own_goal"
    YELLOW_CARD = "yellow_card"
    RED_CARD = "red_card"
