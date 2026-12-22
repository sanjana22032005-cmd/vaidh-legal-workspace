"""Add persistent notifications table scoped by firm, user, and optional case.

Revision ID: 0005_add_notifications_table
Revises: 0004_expand_ai_action_types
Create Date: 2026-12-22
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0005_add_notifications_table"
down_revision = "0004_expand_ai_action_types"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "notifications",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "firm_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("firms.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("target", postgresql.JSONB(), nullable=True),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id", "firm_id"],
            ["users.id", "users.firm_id"],
            ondelete="RESTRICT",
            name="fk_notifications_user_firm",
        ),
        sa.ForeignKeyConstraint(
            ["case_id", "firm_id"],
            ["cases.id", "cases.firm_id"],
            ondelete="RESTRICT",
            name="fk_notifications_case_firm",
        ),
        sa.CheckConstraint(
            "kind IN ('review','approval','merge','comment','evidence','access')",
            name="ck_notifications_kind",
        ),
        sa.CheckConstraint(
            "char_length(title) BETWEEN 1 AND 240",
            name="ck_notifications_title_len",
        ),
        sa.CheckConstraint(
            "char_length(body) <= 1000",
            name="ck_notifications_body_len",
        ),
        sa.CheckConstraint(
            "target IS NULL OR (jsonb_typeof(target) = 'object' AND pg_column_size(target) <= 2048)",
            name="ck_notifications_target_object_size",
        ),
    )
    op.create_index(
        "ix_notifications_user_firm_created_desc",
        "notifications",
        ["user_id", "firm_id", sa.text("created_at DESC"), sa.text("id DESC")],
    )
    op.create_index(
        "ix_notifications_user_firm_unread",
        "notifications",
        ["user_id", "firm_id"],
        postgresql_where=sa.text("read_at IS NULL"),
    )


def downgrade() -> None:
    op.drop_index("ix_notifications_user_firm_unread", table_name="notifications")
    op.drop_index("ix_notifications_user_firm_created_desc", table_name="notifications")
    op.drop_table("notifications")
