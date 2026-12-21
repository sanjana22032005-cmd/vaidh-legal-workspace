"""Add auth_provider and google_sub columns to users for safe OAuth sign-up/login.

Revision ID: 0003_add_user_oauth_fields
Revises: 0002_add_ai_slice
Create Date: 2026-12-21
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "0003_add_user_oauth_fields"
down_revision = "0002_add_ai_slice"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column(
            "auth_provider",
            sa.Text(),
            nullable=False,
            server_default=sa.text("'password'"),
        ),
    )
    op.add_column(
        "users",
        sa.Column("google_sub", sa.Text(), nullable=True),
    )
    op.create_check_constraint(
        "ck_users_auth_provider",
        "users",
        "auth_provider IN ('password','google')",
    )
    op.create_unique_constraint("uq_users_google_sub", "users", ["google_sub"])


def downgrade() -> None:
    op.drop_constraint("uq_users_google_sub", "users", type_="unique")
    op.drop_constraint("ck_users_auth_provider", "users", type_="check")
    op.drop_column("users", "google_sub")
    op.drop_column("users", "auth_provider")
