from typing import Annotated

from fastapi import APIRouter, Depends, Query
from pydantic import Field

from app.deps import get_store
from app.schemas.stats import PlayerCompareRow, PlayerSort, PlayerStatPage, TeamSummaryRow
from app.schemas.tournament import Season, TopScorerRow
from app.services import stats as stats_service

router = APIRouter(prefix="/stats", tags=["Statistics"])


@router.get("/top-scorers", response_model=list[TopScorerRow], summary="Top scorers across tournaments")
def get_top_scorers(
    tournament_id: int | None = Query(None, gt=0, description="Leave empty for all-time"),
    team_id: int | None = Query(None, gt=0),
    limit: int = Query(20, ge=1, le=100),
    season: Season | None = None,
    store=Depends(get_store),
):
    return stats_service.top_scorers(store, tournament_id, limit, team_id=team_id, season=season)


@router.get("/players", response_model=PlayerStatPage, summary="Players directory with statistics")
def get_player_directory(
    tournament_id: int | None = Query(None, gt=0, description="Only this tournament"),
    season: Season | None = None,
    team_id: int | None = Query(None, gt=0, description="What players did for this team, plus its current roster"),
    search: str | None = Query(None, min_length=1, max_length=100, description="Part of the player's name"),
    sort: PlayerSort = Query("goals", description="Highest first; 'name' sorts A–Z"),
    limit: int = Query(25, ge=1, le=100),
    offset: int = Query(0, ge=0),
    store=Depends(get_store),
):
    """Every player with goals, assists, matches and cards, counted the same way as on the player page.

    Without filters all players are listed, including those without events."""
    return stats_service.player_directory(store, tournament_id=tournament_id, season=season, team_id=team_id,
                                          search=search, sort=sort, limit=limit, offset=offset)


@router.get("/players/compare", response_model=list[PlayerCompareRow], summary="Compare two players")
def compare_players(
    ids: list[Annotated[int, Field(gt=0)]] = Query(min_length=2, max_length=2, description="Two player IDs: ?ids=1&ids=2"),
    store=Depends(get_store),
):
    """All-time numbers of two players, counted the same way as in the directory and on the player page."""
    return stats_service.compare_players(store, ids)


@router.get("/teams", response_model=list[TeamSummaryRow], summary="All teams with roster size and results")
def get_team_table(store=Depends(get_store)):
    return stats_service.team_table(store)
