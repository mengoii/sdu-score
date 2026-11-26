from typing import Annotated

from fastapi import APIRouter, Depends, Form, status

from app.deps import CurrentUser, get_store
from app.schemas.user import LoginForm, RegisterRequest, TokenResponse, UserProfile, UserRead
from app.services import auth as service
from app.services import users as user_service

router = APIRouter(prefix="/auth", tags=["Authentication"])


@router.post(
    "/register",
    response_model=UserRead,
    status_code=status.HTTP_201_CREATED,
    summary="Create an account",
    responses={409: {"description": "Email or username already taken"}},
)
def register(data: RegisterRequest, store=Depends(get_store)):
    """New accounts get the regular **user** role (team manager). Administrators are created by another admin
    or with `python -m app.create_admin`."""
    return service.register(store, data)


@router.post(
    "/login",
    response_model=TokenResponse,
    summary="Log in and get a JWT access token",
    responses={401: {"description": "Wrong username/email or password"}, 403: {"description": "Account deactivated"}},
)
def login(form: Annotated[LoginForm, Form()], store=Depends(get_store)):
    """OAuth2 password form: `username` (or email) and `password`, sent as form data.

    Send the returned token as `Authorization: Bearer <access_token>`, or use **Authorize** in Swagger."""
    return service.login(store, form.username, form.password)


@router.get("/me", response_model=UserProfile, summary="My account and the teams I manage")
def me(user: CurrentUser):
    return user_service.profile(user)
