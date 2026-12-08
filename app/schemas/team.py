from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints

from app.schemas.common import ORMModel
from app.schemas.faculty import FacultyRead
from app.schemas.player import PlayerRead
from app.schemas.stats import PlayerStatRow

TeamName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=60)]
CoachName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=60)]


OWNER_HELP = "User who will manage the team (roster, details, tournament entries). Leave empty for no manager."


class TeamCreate(BaseModel):
    name: TeamName = Field(examples=["ENS Eagles"])
    faculty_id: int | None = Field(default=None, gt=0, examples=[1])
    coach_name: CoachName | None = Field(default=None, examples=["Bekzat Ospanov"])
    owner_id: int | None = Field(default=None, gt=0, description=OWNER_HELP)


class TeamUpdate(BaseModel):
    name: TeamName | None = None
    faculty_id: int | None = Field(default=None, gt=0)
    coach_name: CoachName | None = None
    owner_id: int | None = Field(default=None, gt=0, description="Hand the team to another user (administrators only)")


class TeamRead(ORMModel):
    id: int
    name: str
    faculty_id: int | None
    coach_name: str | None
    owner_id: int | None = Field(description="User who manages the team (null: only administrators)")


class TeamDetail(TeamRead):
    faculty: FacultyRead | None
    players: list[PlayerRead]
    tournament_ids: list[int]


class TeamStats(BaseModel):
    team_id: int
    team_name: str
    tournament_id: int | None
    played: int
    wins: int
    draws: int
    losses: int
    goals_for: int
    goals_against: int
    goal_difference: int
    points: int
    clean_sheets: int
    yellow_cards: int
    red_cards: int


class TeamResult(BaseModel):
    match_id: int
    kickoff: datetime
    kickoff_time_known: bool
    tournament_id: int
    home: bool
    opponent_id: int
    opponent_name: str
    scored: int
    conceded: int
    result: Literal["W", "D", "L"] = Field(description="By the official score: a draw won on penalties is D")


class TeamTournamentResults(BaseModel):
    tournament_id: int
    tournament_name: str
    season: str
    played: int
    wins: int
    draws: int
    losses: int
    goals_for: int
    goals_against: int


class TeamAnalytics(TeamStats):
    win_rate: float | None = Field(description="Wins / finished matches, in %, 1 decimal; null without matches")
    goals_for_per_match: float | None
    goals_against_per_match: float | None
    last_matches: list[TeamResult] = Field(description="Up to 10 last finished matches, oldest first")
    by_tournament: list[TeamTournamentResults] = Field(description="Results per tournament, oldest first")
    top_scorers: list[PlayerStatRow] = Field(description="Up to 5, goals for this team")
    top_assists: list[PlayerStatRow]
    most_matches: list[PlayerStatRow] = Field(description="Matches with an event for this team")
    most_cards: list[PlayerStatRow] = Field(description="Most yellow + red cards")
