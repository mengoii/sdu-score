"""Responses of the statistics endpoints (GET /stats/players, /stats/players/compare, /stats/teams)."""

from typing import Literal

from pydantic import BaseModel, Field

PlayerSort = Literal["goals", "assists", "goal_contributions", "matches", "yellow_cards", "red_cards", "name"]


class PlayerStatRow(BaseModel):
    player_id: int
    player_name: str
    team_id: int = Field(description="Current team, or the filtered team when team_id is given")
    team_name: str
    goals: int
    assists: int
    goal_contributions: int = Field(description="Goals + assists")
    matches: int = Field(description="Matches with at least one recorded event or assist (reports have no line-ups)")
    own_goals: int
    yellow_cards: int
    red_cards: int


class PlayerCompareRow(PlayerStatRow):
    goals_per_match: float | None = Field(description="Goals / matches with an event, 2 decimals; null with no matches")


class PlayerStatPage(BaseModel):
    total: int = Field(description="Players matching the filters (all pages)")
    limit: int
    offset: int
    items: list[PlayerStatRow]


class TeamSummaryRow(BaseModel):
    team_id: int
    team_name: str
    faculty_id: int | None
    players: int = Field(description="Players in the current roster")
    played: int = Field(description="Finished matches")
    wins: int
    draws: int
    losses: int
    goals_for: int
    goals_against: int
    goal_difference: int
