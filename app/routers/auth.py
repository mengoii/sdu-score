from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, UploadFile, status

from app.deps import CurrentUser, get_store
from app.config import settings
from app.schemas.user import (
    GoogleLogin, LoginForm, PasswordChange, ProfileUpdate, RegisterRequest, TokenResponse, UserProfile, UserRead,
)
from app.services import auth as service
from app.services import users as user_service

router = APIRouter(prefix="/auth", tags=["Authentication"])


@router.get("/google/config", summary="Public Google sign-in configuration")
def google_config() -> dict[str, str]:
    return {"client_id": settings.google_client_id}


@router.post("/google", response_model=TokenResponse, summary="Sign in with Google")
def google_login(data: GoogleLogin, store=Depends(get_store)):
    return service.google_login(store, data.credential)


@router.post(
    "/register",
    response_model=UserRead,
    status_code=status.HTTP_201_CREATED,
    summary="Create an account",
    responses={409: {"description": "Email or username already taken"}},
)
def register(data: RegisterRequest, store=Depends(get_store)):
    """New accounts are **viewers**. An administrator can make someone a **manager** (or an admin) with
    `PATCH /users/{id}`; the first administrator comes from `python -m app.create_admin` or the deploy bootstrap."""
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


@router.patch(
    "/me",
    response_model=UserProfile,
    summary="Edit my profile (login and name)",
    responses={409: {"description": "Login already taken"}},
)
def update_me(data: ProfileUpdate, user: CurrentUser, store=Depends(get_store)):
    return user_service.update_profile(store, user, data)


@router.post(
    "/me/password",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Change my password",
    responses={400: {"description": "Wrong current password"}, 409: {"description": "Google account: no password"}},
)
def change_my_password(data: PasswordChange, user: CurrentUser, store=Depends(get_store)):
    user_service.change_password(store, user, data)


@router.put(
    "/me/avatar",
    response_model=UserRead,
    summary="Upload my profile photo",
    responses={422: {"description": "Not a JPEG/PNG/WebP image, or larger than 200 KB"}},
)
def upload_my_avatar(
    user: CurrentUser,
    file: UploadFile = File(description="JPEG, PNG or WebP, up to 200 KB (the website shrinks it to 256x256 first)"),
    store=Depends(get_store),
):
    # Read one byte more than allowed, so a too-big file is noticed without reading all of it.
    return user_service.set_avatar(store, user, file.file.read(user_service.AVATAR_MAX_BYTES + 1))


@router.delete("/me/avatar", status_code=status.HTTP_204_NO_CONTENT, summary="Remove my profile photo")
def delete_my_avatar(user: CurrentUser, store=Depends(get_store)):
    user_service.remove_avatar(store, user)
