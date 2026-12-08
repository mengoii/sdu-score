from datetime import date, datetime
from typing import Annotated, Literal, Self

from pydantic import BaseModel, Field, StringConstraints, model_validator

from app.enums import MatchStatus, TournamentStatus
from app.schemas.common import ORMModel

TournamentName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=100)]
Season = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^\d{4}(/\d{4})?$")]
MaxTeams = Annotated[int, Field(ge=2, le=64)]


class TournamentCreate(BaseModel):
    name: TournamentName = Field(examples=["SDU Autumn Cup"])
    season: Season = Field(examples=["2026/2027"], description="e.g. 2026 or 2026/2027")
    start_date: date = Field(examples=["2026-11-01"])
    end_date: date = Field(examples=["2026-12-20"])
    max_teams: MaxTeams = Field(default=8, examples=[8])

    @model_validator(mode="after")
    def check_dates(self) -> Self:
        if self.end_date < self.start_date:
            raise ValueError("end_date must be on or after start_date")
        return self


class TournamentUpdate(BaseModel):
    name: TournamentName | None = None
    season: Season | None = None
    start_date: date | None = None
    end_date: date | None = None
    max_teams: MaxTeams | None = None


class TournamentRead(ORMModel):
    id: int
    name: str
    season: str
    start_date: date
    end_date: date
    max_teams: int
    status: TournamentStatus


class TournamentDetail(TournamentRead):
    team_count: int
    match_count: int
    finished_match_count: int
    stages: list[str]
    groups: list[str]


class EnrollmentCreate(BaseModel):
    team_id: int = Field(gt=0, examples=[1])


class StandingRow(BaseModel):
    position: int
    team_id: int
    team_name: str
    played: int
    wins: int
    draws: int
    losses: int
    goals_for: int
    goals_against: int
    goal_difference: int
    points: int


class TopScorerRow(BaseModel):
    rank: int
    player_id: int
    player_name: str
    team_id: int
    team_name: str
    goals: int
    assists: int


class BracketMatch(BaseModel):
    id: int
    kickoff: datetime
    kickoff_time_known: bool
    status: MatchStatus
    leg: int | None
    home_team_id: int
    away_team_id: int
    home_score: int
    away_score: int
    home_penalties: int | None
    away_penalties: int | None


class BracketTeam(BaseModel):
    id: int
    name: str
    score: int | None = Field(description="Goals in the finished matches of the tie (aggregate); null if none")
    penalties: int | None = Field(description="Penalty shoot-out of the last finished match, if there was one")
    winner: bool


class BracketTie(BaseModel):
    teams: list[BracketTeam]
    matches: list[BracketMatch]
    status: Literal["scheduled", "live", "in_progress", "finished", "cancelled", "not_recorded"]
    winner_team_id: int | None = Field(description="Null when the records do not show who went through")
    decided_by: Literal["next_round", "third_place", "score", "aggregate", "penalties"] | None
    record_incomplete: bool = Field(description="The recorded score disagrees with the team that went through")
    feeds: int | None = Field(description="Index of the tie in the next round that the winner plays")


class BracketRound(BaseModel):
    stage: str
    name: str
    expected_ties: int
    recorded: bool = Field(description="False when no match of this round is in the records")
    ties: list[BracketTie]


class Bracket(BaseModel):
    tournament_id: int
    rounds: list[BracketRound] = Field(description="Knockout rounds, first to final; empty without a knockout stage")
    third_place: BracketTie | None
    notes: list[str]
