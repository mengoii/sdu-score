"""Account management (administrators), plus users reading and editing their own account."""

from datetime import UTC, datetime

from sqlalchemy import or_, select

from app.db.models import User
from app.enums import UserRole
from app.errors import AppError, BusinessRuleError, ConflictError, NotFoundError
from app.schemas.user import PasswordChange, ProfileUpdate, UserAdminUpdate
from app.security import hash_password, verify_password
from app.services.common import changes, get_or_404
from app.services.permissions import ensure_admin

# The website shrinks photos to 256x256 before uploading (about 20 KB), so this limit is generous.
AVATAR_MAX_BYTES = 200 * 1024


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


PROFILE_FIELDS = ("id", "email", "username", "full_name", "role", "is_active", "created_at",
                  "google_account", "avatar_updated_at")


def profile(user) -> dict:
    return {**{k: getattr(user, k) for k in PROFILE_FIELDS}, "teams": user.teams}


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


# ------------------------------------------------------------------ my own profile


def update_profile(store, user, data: ProfileUpdate) -> dict:
    """Change my login and/or name. Login must stay unique; a null login means "leave as is"."""
    fields = changes(data)
    if fields.get("username", ...) is None:
        fields.pop("username", None)
    new_username = fields.get("username")
    if new_username and new_username != user.username and store.users.where(username=new_username):
        raise ConflictError(f"Логин «{new_username}» уже занят")
    store.users.update(user, **fields)
    store.commit()
    return profile(user)


def change_password(store, user, data: PasswordChange) -> None:
    if user.google_account:
        raise ConflictError("Этот аккаунт создан через Google: входите кнопкой Google, пароль у него не используется")
    if not verify_password(data.current_password, user.hashed_password):
        raise AppError("Текущий пароль указан неверно")  # 400, not 401: the session itself is fine
    store.users.update(user, hashed_password=hash_password(data.new_password))
    store.commit()


def _image_type(data: bytes) -> str | None:
    """Trust the file's first bytes, not its name or the browser's Content-Type."""
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def set_avatar(store, user, data: bytes):
    if len(data) > AVATAR_MAX_BYTES:
        raise BusinessRuleError(f"Фото больше {AVATAR_MAX_BYTES // 1024} КБ", {"max_bytes": AVATAR_MAX_BYTES})
    content_type = _image_type(data)
    if content_type is None:
        raise BusinessRuleError("Нужна картинка JPEG, PNG или WebP")
    avatar = store.avatars.get(user.id)
    if avatar:
        store.avatars.update(avatar, content_type=content_type, data=data)
    else:
        store.avatars.add(user_id=user.id, content_type=content_type, data=data)
    store.users.update(user, avatar_updated_at=datetime.now(UTC).replace(tzinfo=None))
    store.commit()
    return user


def remove_avatar(store, user) -> None:
    avatar = store.avatars.get(user.id)
    if avatar:
        store.avatars.delete(avatar)
    store.users.update(user, avatar_updated_at=None)
    store.commit()


def get_avatar(store, user_id: int, actor):
    """Photos are private like the rest of the account: yours, or anyone's for administrators."""
    if actor.id != user_id:
        ensure_admin(actor, "view other users' photos")
    avatar = store.avatars.get(user_id)
    if avatar is None:
        raise NotFoundError("У пользователя нет фото профиля")
    return avatar
