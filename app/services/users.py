"""Account management (administrators), plus users reading their own account."""

from sqlalchemy import or_, select

from app.db.models import User
from app.enums import UserRole
from app.errors import ConflictError
from app.schemas.user import UserAdminUpdate
from app.services.common import changes, get_or_404
from app.services.permissions import ensure_admin


def get_user(store, user_id: int):
    return get_or_404(store.users, user_id, "User")


def list_users(store, role: UserRole | None = None, search: str | None = None):
    query = select(User)
    if role:
        query = query.where(User.role == role)
    if search:
        query = query.where(
            or_(
                User.username.icontains(search, autoescape=True),
                User.email.icontains(search, autoescape=True),
                User.full_name.icontains(search, autoescape=True),
            )
        )
    return list(store.session.scalars(query.order_by(User.id)))


def profile(user) -> dict:
    return {
        **{k: getattr(user, k) for k in ("id", "email", "username", "full_name", "role", "is_active", "created_at")},
        "teams": user.teams,
    }


def view_user(store, user_id: int, actor) -> dict:
    """Users can see their own account; administrators can see anyone's."""
    if actor.id != user_id:
        ensure_admin(actor, "view other users' accounts")
    return profile(get_user(store, user_id))


def update_user(store, user_id: int, data: UserAdminUpdate, actor):
    ensure_admin(actor, "change accounts")
    user = get_user(store, user_id)
    fields = changes(data)
    for key in ("role", "is_active"):  # null means "leave as is" for required columns
        if fields.get(key, ...) is None:
            del fields[key]
    if user.id == actor.id:
        if fields.get("role", user.role) != UserRole.ADMIN or fields.get("is_active", True) is False:
            raise ConflictError("You cannot remove your own admin role or deactivate your own account")
    store.users.update(user, **fields)
    store.commit()
    return user


def delete_user(store, user_id: int, actor) -> None:
    """Delete an account. The teams it managed stay, without a manager (only admins can edit them)."""
    ensure_admin(actor, "delete accounts")
    user = get_user(store, user_id)
    if user.id == actor.id:
        raise ConflictError("You cannot delete your own account")
    for team in store.teams.where(owner_id=user.id):
        store.teams.update(team, owner_id=None)
    store.users.delete(user)
    store.commit()
