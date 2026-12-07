"""Three roles (viewer, manager, admin) and profile photos.

Roles: the old regular role 'user' is renamed to 'viewer', and 'manager' is added. Accounts that already
manage a team (teams.owner_id) become managers, so nobody loses the rights they had; everyone else becomes
a viewer. Administrators stay administrators.

Profile photos: users.avatar_updated_at (null = no photo) and a user_avatars table with the image bytes.

Revision ID: d9925d3350cd
Revises: b88d74a1fc02
"""

from alembic import op
import sqlalchemy as sa

revision = "d9925d3350cd"
down_revision = "b88d74a1fc02"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TYPE user_role RENAME VALUE 'user' TO 'viewer'")
    # PostgreSQL can't use a new enum value in the transaction that added it, so add it outside one.
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'manager' BEFORE 'admin'")
    op.alter_column("users", "role", server_default="viewer")
    op.execute(
        "UPDATE users SET role = 'manager' WHERE role = 'viewer' "
        "AND id IN (SELECT owner_id FROM teams WHERE owner_id IS NOT NULL)"
    )

    op.add_column("users", sa.Column("avatar_updated_at", sa.DateTime(), nullable=True))
    op.create_table(
        "user_avatars",
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("content_type", sa.String(length=20), nullable=False),
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_user_avatars_user_id_users"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_user_avatars")),
    )


def downgrade() -> None:
    op.drop_table("user_avatars")
    op.drop_column("users", "avatar_updated_at")
    # Managers and viewers become regular users again. PostgreSQL can't drop an enum value,
    # so 'manager' stays in the type but is no longer used.
    op.execute("UPDATE users SET role = 'viewer' WHERE role = 'manager'")
    op.execute("ALTER TYPE user_role RENAME VALUE 'viewer' TO 'user'")
    op.alter_column("users", "role", server_default="user")
