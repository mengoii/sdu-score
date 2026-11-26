from fastapi import APIRouter, Depends, Path, Query, status

from app.deps import AdminUser, CurrentUser, get_store
from app.enums import UserRole
from app.schemas.user import UserAdminUpdate, UserProfile, UserRead
from app.services import users as service

router = APIRouter(prefix="/users", tags=["Users"])
UserId = Path(gt=0, description="User ID")


@router.get("", response_model=list[UserRead], summary="List accounts (admin)")
def list_users(
    admin: AdminUser,
    role: UserRole | None = None,
    search: str | None = Query(None, min_length=1, max_length=100, description="Part of username, email or name"),
    store=Depends(get_store),
):
    return service.list_users(store, role, search)


@router.get("/{user_id}", response_model=UserProfile, summary="An account (yourself, or anyone for admins)")
def get_user(user: CurrentUser, user_id: int = UserId, store=Depends(get_store)):
    return service.view_user(store, user_id, user)


@router.patch("/{user_id}", response_model=UserRead, summary="Change role or block an account (admin)")
def update_user(data: UserAdminUpdate, admin: AdminUser, user_id: int = UserId, store=Depends(get_store)):
    return service.update_user(store, user_id, data, admin)


@router.delete("/{user_id}", status_code=status.HTTP_204_NO_CONTENT, summary="Delete an account (admin)")
def delete_user(admin: AdminUser, user_id: int = UserId, store=Depends(get_store)):
    service.delete_user(store, user_id, admin)
