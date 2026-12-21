"""Add finalized AI slice tables: case_context_items, ai_requests, ai_replies.

Revision ID: 0002_add_ai_slice
Revises: 0001_initial_core_schema
Create Date: 2026-12-21
"""

from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0002_add_ai_slice"
down_revision = "0001_initial_core_schema"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "case_context_items",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "case_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("cases.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.Column("source_file_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("source_block_ordinal", sa.Integer(), nullable=True),
        sa.Column("source_quote", sa.Text(), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "deleted_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=True,
        ),
        sa.Column(
            "created_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.ForeignKeyConstraint(
            ["source_file_id", "case_id"],
            ["source_files.id", "source_files.case_id"],
            name="fk_case_context_items_source_same_case",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint("kind IN ('instruction','fact')", name="ck_case_context_items_kind"),
        sa.CheckConstraint("version >= 1", name="ck_case_context_items_version_pos"),
        sa.CheckConstraint(
            "(source_file_id IS NULL) = (source_block_ordinal IS NULL)",
            name="ck_case_context_items_source_pair",
        ),
        sa.CheckConstraint(
            "length(btrim(title)) > 0 AND length(btrim(body)) > 0",
            name="ck_case_context_items_nonempty",
        ),
    )
    op.create_index(
        "ix_case_context_items_case_active",
        "case_context_items",
        ["case_id"],
        postgresql_where=sa.text("deleted_at IS NULL"),
    )

    op.create_table(
        "ai_requests",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "case_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("cases.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("document_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "requested_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("input_revision_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("input_working_version", sa.BigInteger(), nullable=False),
        sa.Column("selection_block_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("selection_start", sa.Integer(), nullable=False),
        sa.Column("selection_end", sa.Integer(), nullable=False),
        sa.Column("selection_text", sa.Text(), nullable=False),
        sa.Column("selection_text_hash", sa.CHAR(64), nullable=False),
        sa.Column("instruction", sa.Text(), nullable=False),
        sa.Column(
            "action_type",
            sa.Text(),
            nullable=False,
            server_default=sa.text("'rewrite'"),
        ),
        sa.Column("provider_key", sa.Text(), nullable=False),
        sa.Column("model_name", sa.Text(), nullable=True),
        sa.Column("demo_scenario", sa.Text(), nullable=True),
        sa.Column(
            "status",
            sa.Text(),
            nullable=False,
            server_default=sa.text("'queued'"),
        ),
        sa.Column("progress", sa.SmallInteger(), nullable=False, server_default=sa.text("0")),
        sa.Column("attempt_no", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.Column("attempt_token", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "context_snapshot",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column("failure_code", sa.Text(), nullable=True),
        sa.Column("failure_message", sa.Text(), nullable=True),
        sa.Column("idempotency_key", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "cancelled_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=True,
        ),
        sa.ForeignKeyConstraint(
            ["branch_id", "document_id"],
            ["branches.id", "branches.document_id"],
            name="fk_ai_requests_branch_doc",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["input_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            name="fk_ai_requests_rev_doc",
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("attempt_token", name="uq_ai_requests_attempt_token"),
        sa.UniqueConstraint(
            "requested_by", "idempotency_key", name="uq_ai_requests_user_idem"
        ),
        sa.UniqueConstraint("id", "case_id", name="uq_ai_requests_id_case_id"),
        sa.CheckConstraint(
            "selection_start >= 0 AND selection_end > selection_start",
            name="ck_ai_requests_selection_span",
        ),
        sa.CheckConstraint(
            "selection_text_hash ~ '^[0-9a-f]{64}$'",
            name="ck_ai_requests_sel_hash_hex",
        ),
        sa.CheckConstraint(
            "action_type IN ('rewrite','summarize','explain','draft','suggest')",
            name="ck_ai_requests_action_type",
        ),
        sa.CheckConstraint(
            "provider_key IN ('demo','gemini')",
            name="ck_ai_requests_provider_key",
        ),
        sa.CheckConstraint(
            "demo_scenario IS NULL OR demo_scenario IN ("
            "'NORMAL','DELAYED_RESULT','DUPLICATE_RESULT','CANCELLED',"
            "'RETRY_OLD_REPLY','ACCESS_REMOVED','CONTEXT_REMOVED','FAILED'"
            ")",
            name="ck_ai_requests_demo_scenario",
        ),
        sa.CheckConstraint(
            "status IN ('queued','running','waiting_for_review','completed','failed','cancelled')",
            name="ck_ai_requests_status",
        ),
        sa.CheckConstraint(
            "progress BETWEEN 0 AND 100", name="ck_ai_requests_progress_range"
        ),
        sa.CheckConstraint("attempt_no >= 1", name="ck_ai_requests_attempt_pos"),
        sa.CheckConstraint(
            "(status = 'cancelled') = (cancelled_at IS NOT NULL)",
            name="ck_ai_requests_cancelled_pair",
        ),
    )
    op.create_index("ix_ai_requests_case_status", "ai_requests", ["case_id", "status"])
    op.create_index(
        "ix_ai_requests_branch_created",
        "ai_requests",
        ["branch_id", sa.text("created_at DESC")],
    )
    op.create_index(
        "ix_ai_requests_active_status",
        "ai_requests",
        ["status"],
        postgresql_where=sa.text("status IN ('queued','running')"),
    )

    op.create_table(
        "ai_replies",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "case_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("cases.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("request_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("attempt_no", sa.Integer(), nullable=False),
        sa.Column("provider_reply_id", sa.Text(), nullable=False),
        sa.Column("payload_hash", sa.CHAR(64), nullable=False),
        sa.Column("delivery_count", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.Column("disposition", sa.Text(), nullable=False),
        sa.Column("proposed_text", sa.Text(), nullable=True),
        sa.Column(
            "source_refs",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column("proposal_status", sa.Text(), nullable=True),
        sa.Column("stale_reason", sa.Text(), nullable=True),
        sa.Column("reject_reason", sa.Text(), nullable=True),
        sa.Column(
            "decided_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=True,
        ),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "applied_revision_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("revisions.id", ondelete="RESTRICT"),
            nullable=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.ForeignKeyConstraint(
            ["request_id", "case_id"],
            ["ai_requests.id", "ai_requests.case_id"],
            name="fk_ai_replies_request_same_case",
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint(
            "request_id",
            "attempt_no",
            "provider_reply_id",
            name="uq_ai_replies_dedupe",
        ),
        sa.UniqueConstraint("applied_revision_id", name="uq_ai_replies_applied_rev"),
        sa.CheckConstraint(
            "payload_hash ~ '^[0-9a-f]{64}$'", name="ck_ai_replies_payload_hash_hex"
        ),
        sa.CheckConstraint("delivery_count >= 1", name="ck_ai_replies_delivery_pos"),
        sa.CheckConstraint(
            "disposition IN ("
            "'proposed','stale_selection','context_changed','stale_attempt',"
            "'cancelled','not_running','access_blocked','failed'"
            ")",
            name="ck_ai_replies_disposition",
        ),
        sa.CheckConstraint(
            "proposal_status IS NULL OR proposal_status IN ("
            "'pending_review','accepted','rejected','stale'"
            ")",
            name="ck_ai_replies_proposal_status",
        ),
        sa.CheckConstraint(
            "stale_reason IS NULL OR stale_reason IN ('selection_changed','context_changed')",
            name="ck_ai_replies_stale_reason",
        ),
        sa.CheckConstraint(
            "(proposal_status IS NULL) = (proposed_text IS NULL)",
            name="ck_ai_replies_proposal_text_pair",
        ),
        sa.CheckConstraint(
            "proposal_status IS DISTINCT FROM 'accepted' OR applied_revision_id IS NOT NULL",
            name="ck_ai_replies_accepted_has_rev",
        ),
        sa.CheckConstraint(
            "proposal_status IS DISTINCT FROM 'stale' OR stale_reason IS NOT NULL",
            name="ck_ai_replies_stale_has_reason",
        ),
    )
    op.create_index("ix_ai_replies_request_id", "ai_replies", ["request_id"])
    op.create_index(
        "uq_ai_replies_one_pending_per_request",
        "ai_replies",
        ["request_id"],
        unique=True,
        postgresql_where=sa.text("proposal_status = 'pending_review'"),
    )

    # DB-level guard: requires cases.ai_enabled = true and active editor/partner membership
    op.execute(
        """
        CREATE OR REPLACE FUNCTION fn_ai_requests_guard() RETURNS trigger AS $$
        DECLARE
            v_ai_enabled boolean;
            v_restricted boolean;
            v_role text;
        BEGIN
            SELECT ai_enabled, restricted INTO v_ai_enabled, v_restricted
            FROM cases WHERE id = NEW.case_id;
            IF NOT FOUND OR NOT v_ai_enabled OR v_restricted THEN
                RAISE EXCEPTION 'AI is disabled for this case';
            END IF;
            SELECT role INTO v_role
            FROM case_memberships
            WHERE case_id = NEW.case_id
              AND user_id = NEW.requested_by
              AND status = 'active';
            IF NOT FOUND OR v_role NOT IN ('partner', 'editor') THEN
                RAISE EXCEPTION 'Active partner or editor membership required for AI requests';
            END IF;
            RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_ai_requests_guard
        BEFORE INSERT ON ai_requests
        FOR EACH ROW EXECUTE FUNCTION fn_ai_requests_guard();
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS trg_ai_requests_guard ON ai_requests;")
    op.execute("DROP FUNCTION IF EXISTS fn_ai_requests_guard();")
    op.drop_table("ai_replies")
    op.drop_table("ai_requests")
    op.drop_table("case_context_items")
