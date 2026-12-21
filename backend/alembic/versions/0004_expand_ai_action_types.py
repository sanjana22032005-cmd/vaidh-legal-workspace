"""Expand ai_requests.action_type check constraint to support all 8 editor AI actions.

Revision ID: 0004_expand_ai_action_types
Revises: 0003_add_user_oauth_fields
Create Date: 2026-12-21
"""

from __future__ import annotations

from alembic import op

revision = "0004_expand_ai_action_types"
down_revision = "0003_add_user_oauth_fields"
branch_labels = None
depends_on = None

_NEW_VALUES = (
    "'rewrite','summarize','explain','draft','suggest',"
    "'fix_grammar','improve_clarity','change_tone'"
)
_OLD_VALUES = "'rewrite','summarize','explain','draft','suggest'"


def upgrade() -> None:
    op.drop_constraint("ck_ai_requests_action_type", "ai_requests", type_="check")
    op.create_check_constraint(
        "ck_ai_requests_action_type",
        "ai_requests",
        f"action_type IN ({_NEW_VALUES})",
    )


def downgrade() -> None:
    op.drop_constraint("ck_ai_requests_action_type", "ai_requests", type_="check")
    op.create_check_constraint(
        "ck_ai_requests_action_type",
        "ai_requests",
        f"action_type IN ({_OLD_VALUES})",
    )
