from fastapi import APIRouter, Depends, Path, Response
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, joinedload

from app.db.models import FavoriteMatch, Match
from app.db.session import get_db
from app.deps import CurrentUser
from app.errors import NotFoundError
from app.schemas.match import MatchRead

router = APIRouter(prefix="/favorites", tags=["Favorites"])


@router.get("", response_model=list[MatchRead])
def list_favorites(user: CurrentUser, db: Session = Depends(get_db)):
    query = (
        select(Match)
        .join(FavoriteMatch, FavoriteMatch.match_id == Match.id)
        .where(FavoriteMatch.user_id == user.id)
        .options(joinedload(Match.home_team), joinedload(Match.away_team))
        .order_by(FavoriteMatch.saved_at.desc(), Match.id.desc())
    )
    return db.scalars(query).all()


@router.put("/{match_id}", status_code=204)
def save_favorite(user: CurrentUser, match_id: int = Path(gt=0), db: Session = Depends(get_db)):
    if db.get(Match, match_id) is None:
        raise NotFoundError("Match not found")
    db.execute(insert(FavoriteMatch).values(user_id=user.id, match_id=match_id).on_conflict_do_nothing())
    db.commit()
    return Response(status_code=204)


@router.delete("/{match_id}", status_code=204)
def remove_favorite(user: CurrentUser, match_id: int = Path(gt=0), db: Session = Depends(get_db)):
    db.execute(delete(FavoriteMatch).where(FavoriteMatch.user_id == user.id, FavoriteMatch.match_id == match_id))
    db.commit()
    return Response(status_code=204)
