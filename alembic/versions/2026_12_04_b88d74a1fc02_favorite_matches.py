"""Store each account's saved matches."""

from alembic import op
import sqlalchemy as sa

revision = "b88d74a1fc02"
down_revision = "136d910be801"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "favorite_matches",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("match_id", sa.Integer(), sa.ForeignKey("matches.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("saved_at", sa.DateTime(), nullable=False, server_default=sa.func.now()),
    )


def downgrade() -> None:
    op.drop_table("favorite_matches")
