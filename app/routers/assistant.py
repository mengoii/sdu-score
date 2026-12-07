from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, StringConstraints

from app.deps import get_store
from app.services.assistant import answer_question, match_preview

router = APIRouter(prefix="/assistant", tags=["Football assistant"])


class MatchQuestion(BaseModel):
    match_id: int | None = Field(default=None, gt=0)
    previous_player_id: int | None = Field(default=None, gt=0)
    question: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]


class Source(BaseModel):
    label: str
    href: str


class MatchAnswer(BaseModel):
    answer: str
    sources: list[Source]


@router.post("/ask", response_model=MatchAnswer)
def ask(data: MatchQuestion, store=Depends(get_store)):
    return answer_question(store, data.match_id, data.question, data.previous_player_id)


@router.post("/matches/{match_id}/preview", response_model=MatchAnswer)
def preview(match_id: int, store=Depends(get_store)):
    return match_preview(store, match_id)
