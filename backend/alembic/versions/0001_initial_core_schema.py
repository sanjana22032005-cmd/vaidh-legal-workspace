"""Initial core schema (18 core tables + triggers T1-T8).

Revision ID: 0001_initial_core_schema
Revises:
Create Date: 2026-12-19 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0001_initial_core_schema"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_FOLDER_PATH_CHECK = (
    "folder_path = '' OR ("
    "left(folder_path, 1) <> '/' "
    "AND right(folder_path, 1) <> '/' "
    "AND folder_path !~ '(^|/)\\.\\.(/|$)' "
    "AND folder_path !~ '//'"
    ")"
)


def upgrade() -> None:
    # Step 1: PostgreSQL extensions
    op.execute("CREATE EXTENSION IF NOT EXISTS citext")
    op.execute("CREATE EXTENSION IF NOT EXISTS pgcrypto")
    op.execute("CREATE EXTENSION IF NOT EXISTS btree_gin")

    # Step 2: firms, users, sessions
    op.create_table(
        "firms",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("slug", postgresql.CITEXT(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_firms"),
        sa.UniqueConstraint("slug", name="uq_firms_slug"),
    )

    op.create_table(
        "users",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("firm_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("firm_role", sa.Text(), nullable=False),
        sa.Column("email", postgresql.CITEXT(), nullable=False),
        sa.Column("display_name", sa.Text(), nullable=False),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), server_default=sa.text("'active'"), nullable=False),
        sa.Column("password_changed_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("firm_role IN ('partner','member','guest')", name="ck_users_firm_role"),
        sa.CheckConstraint("status IN ('active','disabled')", name="ck_users_status"),
        sa.ForeignKeyConstraint(["firm_id"], ["firms.id"], name="fk_users_firm_id_firms", ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id", name="pk_users"),
        sa.UniqueConstraint("email", name="uq_users_email"),
        sa.UniqueConstraint("id", "firm_id", name="uq_users_id_firm_id"),
    )
    op.create_index("ix_users_firm_id", "users", ["firm_id"])

    op.create_table(
        "sessions",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("token_hash", sa.LargeBinary(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("idle_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("absolute_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_reason", sa.Text(), nullable=True),
        sa.Column("user_agent", sa.Text(), nullable=True),
        sa.Column("ip", postgresql.INET(), nullable=True),
        sa.CheckConstraint("octet_length(token_hash) = 32", name="ck_sessions_token_hash_len"),
        sa.CheckConstraint(
            "revoked_reason IS NULL OR revoked_reason IN ('logout','user_disabled','admin')",
            name="ck_sessions_revoked_reason",
        ),
        sa.CheckConstraint("(revoked_at IS NULL) = (revoked_reason IS NULL)", name="ck_sessions_revoked_pair"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name="fk_sessions_user_id_users", ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id", name="pk_sessions"),
        sa.UniqueConstraint("token_hash", name="uq_sessions_token_hash"),
    )
    op.create_index(
        "ix_sessions_user_active",
        "sessions",
        ["user_id"],
        postgresql_where=sa.text("revoked_at IS NULL"),
    )

    # Step 3: cases, invitations, case_memberships
    op.create_table(
        "cases",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("firm_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("client_name", sa.Text(), nullable=False),
        sa.Column("external_ref", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("restricted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("ai_enabled", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("status", sa.Text(), server_default=sa.text("'open'"), nullable=False),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("status IN ('open','closed')", name="ck_cases_status"),
        sa.CheckConstraint("NOT restricted OR NOT ai_enabled", name="ck_cases_restricted_disables_ai"),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], name="fk_cases_created_by_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["firm_id"], ["firms.id"], name="fk_cases_firm_id_firms", ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id", name="pk_cases"),
        sa.UniqueConstraint("firm_id", "external_ref", name="uq_cases_firm_external_ref"),
        sa.UniqueConstraint("id", "firm_id", name="uq_cases_id_firm_id"),
    )
    op.create_index("ix_cases_firm_status", "cases", ["firm_id", "status"])

    op.create_table(
        "invitations",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("firm_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("invited_email", postgresql.CITEXT(), nullable=False),
        sa.Column("case_role", sa.Text(), nullable=False),
        sa.Column("token_hash", sa.LargeBinary(), nullable=False),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("accepted_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.CheckConstraint("case_role IN ('editor','reviewer')", name="ck_invitations_case_role"),
        sa.CheckConstraint("octet_length(token_hash) = 32", name="ck_invitations_token_hash_len"),
        sa.CheckConstraint(
            "expires_at > created_at AND expires_at <= created_at + interval '14 days'",
            name="ck_invitations_expires_window",
        ),
        sa.CheckConstraint("(accepted_at IS NULL) = (accepted_by IS NULL)", name="ck_invitations_accepted_pair"),
        sa.CheckConstraint("(revoked_at IS NULL) = (revoked_by IS NULL)", name="ck_invitations_revoked_pair"),
        sa.CheckConstraint(
            "NOT (accepted_at IS NOT NULL AND revoked_at IS NOT NULL)",
            name="ck_invitations_not_accepted_and_revoked",
        ),
        sa.ForeignKeyConstraint(
            ["case_id", "firm_id"],
            ["cases.id", "cases.firm_id"],
            name="fk_invitations_case_firm",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], name="fk_invitations_created_by_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["accepted_by"], ["users.id"], name="fk_invitations_accepted_by_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["revoked_by"], ["users.id"], name="fk_invitations_revoked_by_users", ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id", name="pk_invitations"),
        sa.UniqueConstraint("token_hash", name="uq_invitations_token_hash"),
    )
    op.create_index(
        "uq_invitations_open_case_email",
        "invitations",
        ["case_id", "invited_email"],
        unique=True,
        postgresql_where=sa.text("accepted_at IS NULL AND revoked_at IS NULL"),
    )
    op.create_index("ix_invitations_case_id", "invitations", ["case_id"])

    op.create_table(
        "case_memberships",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("firm_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("role", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), server_default=sa.text("'active'"), nullable=False),
        sa.Column("membership_version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("granted_by", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("granted_via_invitation_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.CheckConstraint("role IN ('partner','editor','reviewer')", name="ck_case_memberships_role"),
        sa.CheckConstraint("status IN ('active','revoked')", name="ck_case_memberships_status"),
        sa.CheckConstraint("membership_version >= 1", name="ck_case_memberships_membership_version_pos"),
        sa.CheckConstraint("(status = 'revoked') = (revoked_at IS NOT NULL)", name="ck_case_memberships_revoked_status"),
        sa.CheckConstraint("(revoked_at IS NULL) = (revoked_by IS NULL)", name="ck_case_memberships_revoked_pair"),
        sa.ForeignKeyConstraint(
            ["case_id", "firm_id"],
            ["cases.id", "cases.firm_id"],
            name="fk_case_memberships_case_firm",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["user_id", "firm_id"],
            ["users.id", "users.firm_id"],
            name="fk_case_memberships_user_firm",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(["granted_by"], ["users.id"], name="fk_case_memberships_granted_by_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(
            ["granted_via_invitation_id"],
            ["invitations.id"],
            name="fk_case_memberships_granted_via_invitation_id_invitations",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(["revoked_by"], ["users.id"], name="fk_case_memberships_revoked_by_users", ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id", name="pk_case_memberships"),
        sa.UniqueConstraint("case_id", "user_id", name="uq_case_memberships_case_user"),
        sa.UniqueConstraint("id", "user_id", name="uq_case_memberships_id_user_id"),
    )
    op.create_index(
        "ix_case_memberships_user_status_lookup",
        "case_memberships",
        ["user_id", "status"],
        postgresql_include=["case_id", "role"],
    )

    # Step 4: source_files
    op.create_table(
        "source_files",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("source_group_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("source_key", sa.Text(), nullable=True),
        sa.Column("revision_no", sa.Integer(), nullable=False),
        sa.Column("replaces_file_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("display_name", postgresql.CITEXT(), nullable=False),
        sa.Column("folder_path", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column("original_filename", sa.Text(), nullable=False),
        sa.Column("media_type", sa.Text(), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("sha256", sa.CHAR(length=64), nullable=False),
        sa.Column("ciphertext", sa.LargeBinary(), nullable=False),
        sa.Column("nonce", sa.LargeBinary(), nullable=False),
        sa.Column("wrapped_dek", sa.LargeBinary(), nullable=False),
        sa.Column("kek_id", sa.Text(), nullable=False),
        sa.Column("blocks", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("search_text", sa.Text(), nullable=False),
        sa.Column(
            "tsv",
            postgresql.TSVECTOR(),
            sa.Computed("to_tsvector('simple', search_text)", persisted=True),
            nullable=False,
        ),
        sa.Column("parser_version", sa.Text(), nullable=False),
        sa.Column("uploaded_by", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("revision_no >= 1", name="ck_source_files_revision_no_pos"),
        sa.CheckConstraint("(revision_no = 1) = (replaces_file_id IS NULL)", name="ck_source_files_rev1_replaces_null"),
        sa.CheckConstraint("revision_no <> 1 OR source_group_id = id", name="ck_source_files_rev1_group_eq_id"),
        sa.CheckConstraint(_FOLDER_PATH_CHECK, name="ck_source_files_folder_path_safe"),
        sa.CheckConstraint(
            "media_type IN ('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document')",
            name="ck_source_files_media_type",
        ),
        sa.CheckConstraint("size_bytes > 0 AND size_bytes <= 20971520", name="ck_source_files_size_bytes"),
        sa.CheckConstraint("sha256 ~ '^[0-9a-f]{64}$'", name="ck_source_files_sha256_hex"),
        sa.CheckConstraint("octet_length(nonce) = 12", name="ck_source_files_nonce_len"),
        sa.CheckConstraint("jsonb_typeof(blocks) = 'array'", name="ck_source_files_blocks_array"),
        sa.ForeignKeyConstraint(["case_id"], ["cases.id"], name="fk_source_files_case_id_cases", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["uploaded_by"], ["users.id"], name="fk_source_files_uploaded_by_users", ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id", name="pk_source_files"),
        sa.UniqueConstraint("source_group_id", "revision_no", name="uq_source_files_group_rev"),
        sa.UniqueConstraint("source_group_id", "replaces_file_id", name="uq_source_files_group_replaces"),
        sa.UniqueConstraint("id", "case_id", name="uq_source_files_id_case_id"),
        sa.UniqueConstraint("id", "source_group_id", name="uq_source_files_id_group_id"),
    )
    # Self-referencing FKs added after table creation
    op.create_foreign_key(
        "fk_source_files_group",
        "source_files",
        "source_files",
        ["source_group_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_foreign_key(
        "fk_source_files_replaces",
        "source_files",
        "source_files",
        ["replaces_file_id", "source_group_id"],
        ["id", "source_group_id"],
        ondelete="RESTRICT",
    )
    op.create_index(
        "uq_source_files_case_source_key_rev1",
        "source_files",
        ["case_id", "source_key"],
        unique=True,
        postgresql_where=sa.text("revision_no = 1 AND source_key IS NOT NULL"),
    )
    op.create_index(
        "uq_source_files_case_folder_name_rev1",
        "source_files",
        ["case_id", "folder_path", "display_name"],
        unique=True,
        postgresql_where=sa.text("revision_no = 1"),
    )
    op.create_index("ix_source_files_group_rev_desc", "source_files", ["source_group_id", sa.text("revision_no DESC")])
    op.create_index("ix_source_files_case_folder", "source_files", ["case_id", "folder_path"])
    op.create_index("ix_source_files_case_tsv_gin", "source_files", ["case_id", "tsv"], postgresql_using="gin")

    # Step 5: documents, revisions, branches, edit_ops
    op.create_table(
        "documents",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("folder_path", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column("title", postgresql.CITEXT(), nullable=False),
        sa.Column("origin_source_file_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint(_FOLDER_PATH_CHECK, name="ck_documents_folder_path_safe"),
        sa.ForeignKeyConstraint(["case_id"], ["cases.id"], name="fk_documents_case_id_cases", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], name="fk_documents_created_by_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(
            ["origin_source_file_id", "case_id"],
            ["source_files.id", "source_files.case_id"],
            name="fk_documents_origin_source_case",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_documents"),
        sa.UniqueConstraint("case_id", "folder_path", "title", name="uq_documents_case_folder_title"),
        sa.UniqueConstraint("id", "case_id", name="uq_documents_id_case_id"),
    )

    op.create_table(
        "revisions",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("document_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("revision_no", sa.Integer(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("content", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("content_hash", sa.CHAR(length=64), nullable=False),
        sa.Column("block_ids", postgresql.ARRAY(postgresql.UUID(as_uuid=True)), nullable=False),
        sa.Column("plain_text", sa.Text(), nullable=False),
        sa.Column(
            "tsv",
            postgresql.TSVECTOR(),
            sa.Computed("to_tsvector('simple', plain_text)", persisted=True),
            nullable=False,
        ),
        sa.Column("change_note", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column("author_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("parent_revision_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("merge_parent_revision_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("restored_from_revision_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("branch_name", sa.Text(), nullable=False),
        sa.Column("working_version", sa.BigInteger(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("revision_no >= 1", name="ck_revisions_revision_no_pos"),
        sa.CheckConstraint("kind IN ('import','checkpoint','restore','merge','ai_accept')", name="ck_revisions_kind"),
        sa.CheckConstraint("jsonb_typeof(content) = 'array'", name="ck_revisions_content_array"),
        sa.CheckConstraint("content_hash ~ '^[0-9a-f]{64}$'", name="ck_revisions_content_hash_hex"),
        sa.CheckConstraint("(kind = 'import') = (parent_revision_id IS NULL)", name="ck_revisions_import_parent_null"),
        sa.CheckConstraint("(kind = 'merge') = (merge_parent_revision_id IS NOT NULL)", name="ck_revisions_merge_parent_required"),
        sa.CheckConstraint("(kind = 'restore') = (restored_from_revision_id IS NOT NULL)", name="ck_revisions_restore_source_required"),
        sa.CheckConstraint(
            "merge_parent_revision_id IS NULL OR merge_parent_revision_id <> parent_revision_id",
            name="ck_revisions_distinct_merge_parents",
        ),
        sa.ForeignKeyConstraint(["author_id"], ["users.id"], name="fk_revisions_author_id_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["case_id"], ["cases.id"], name="fk_revisions_case_id_cases", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(
            ["document_id", "case_id"],
            ["documents.id", "documents.case_id"],
            name="fk_revisions_document_case",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_revisions"),
        sa.UniqueConstraint("document_id", "revision_no", name="uq_revisions_doc_rev_no"),
        sa.UniqueConstraint("id", "document_id", name="uq_revisions_id_document_id"),
        sa.UniqueConstraint("id", "content_hash", name="uq_revisions_id_content_hash"),
        sa.UniqueConstraint("id", "parent_revision_id", "merge_parent_revision_id", name="uq_revisions_id_parents"),
    )
    op.create_foreign_key(
        "fk_revisions_parent",
        "revisions",
        "revisions",
        ["parent_revision_id", "document_id"],
        ["id", "document_id"],
        ondelete="RESTRICT",
    )
    op.create_foreign_key(
        "fk_revisions_merge_parent",
        "revisions",
        "revisions",
        ["merge_parent_revision_id", "document_id"],
        ["id", "document_id"],
        ondelete="RESTRICT",
    )
    op.create_foreign_key(
        "fk_revisions_restored_from",
        "revisions",
        "revisions",
        ["restored_from_revision_id", "document_id"],
        ["id", "document_id"],
        ondelete="RESTRICT",
    )
    op.create_index("ix_revisions_doc_rev_desc", "revisions", ["document_id", sa.text("revision_no DESC")])
    op.create_index("ix_revisions_parent_revision_id", "revisions", ["parent_revision_id"])
    op.create_index(
        "ix_revisions_merge_parent_revision_id",
        "revisions",
        ["merge_parent_revision_id"],
        postgresql_where=sa.text("merge_parent_revision_id IS NOT NULL"),
    )
    op.create_index("ix_revisions_block_ids_gin", "revisions", ["block_ids"], postgresql_using="gin")
    op.create_index("ix_revisions_case_tsv_gin", "revisions", ["case_id", "tsv"], postgresql_using="gin")

    op.create_table(
        "branches",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("document_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", postgresql.CITEXT(), nullable=False),
        sa.Column("is_default", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("created_from_revision_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("head_revision_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("head_version", sa.BigInteger(), server_default=sa.text("1"), nullable=False),
        sa.Column("working_content", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("working_version", sa.BigInteger(), server_default=sa.text("1"), nullable=False),
        sa.Column("saved_version", sa.BigInteger(), server_default=sa.text("1"), nullable=False),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("head_version >= 1", name="ck_branches_head_version_pos"),
        sa.CheckConstraint("working_version >= 1", name="ck_branches_working_version_pos"),
        sa.CheckConstraint("saved_version >= 1", name="ck_branches_saved_version_pos"),
        sa.CheckConstraint("saved_version <= working_version", name="ck_branches_saved_le_working"),
        sa.CheckConstraint("jsonb_typeof(working_content) = 'array'", name="ck_branches_working_content_array"),
        sa.ForeignKeyConstraint(["case_id"], ["cases.id"], name="fk_branches_case_id_cases", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], name="fk_branches_created_by_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(
            ["document_id", "case_id"],
            ["documents.id", "documents.case_id"],
            name="fk_branches_document_case",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["created_from_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            name="fk_branches_created_from_rev",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["head_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            name="fk_branches_head_rev",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_branches"),
        sa.UniqueConstraint("document_id", "name", name="uq_branches_document_name"),
        sa.UniqueConstraint("id", "document_id", name="uq_branches_id_document_id"),
        sa.UniqueConstraint("id", "case_id", name="uq_branches_id_case_id"),
    )
    op.create_index(
        "uq_branches_document_default",
        "branches",
        ["document_id"],
        unique=True,
        postgresql_where=sa.text("is_default"),
    )
    op.create_index("ix_branches_document_id", "branches", ["document_id"])
    op.create_index("ix_branches_head_revision_id", "branches", ["head_revision_id"])

    op.create_table(
        "edit_ops",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("document_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("client_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("op_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("origin", sa.Text(), server_default=sa.text("'client'"), nullable=False),
        sa.Column("author_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("base_version", sa.BigInteger(), nullable=False),
        sa.Column("applied_version", sa.BigInteger(), nullable=True),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("changes", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("conflicts", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("resolution", sa.Text(), nullable=True),
        sa.Column("resolved_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("origin IN ('client','conflict_resolution','ai_accept')", name="ck_edit_ops_origin"),
        sa.CheckConstraint("status IN ('applied','conflicted','resolved')", name="ck_edit_ops_status"),
        sa.CheckConstraint(
            "resolution IS NULL OR resolution IN ('kept_theirs','kept_yours','custom')",
            name="ck_edit_ops_resolution",
        ),
        sa.CheckConstraint("jsonb_typeof(changes) = 'array'", name="ck_edit_ops_changes_array"),
        sa.CheckConstraint("conflicts IS NULL OR jsonb_typeof(conflicts) = 'array'", name="ck_edit_ops_conflicts_array"),
        sa.CheckConstraint("status <> 'conflicted' OR conflicts IS NOT NULL", name="ck_edit_ops_conflicted_requires_conflicts"),
        sa.CheckConstraint(
            "(status = 'resolved') = (resolution IS NOT NULL AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL)",
            name="ck_edit_ops_resolved_fields",
        ),
        sa.ForeignKeyConstraint(["author_id"], ["users.id"], name="fk_edit_ops_author_id_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["case_id"], ["cases.id"], name="fk_edit_ops_case_id_cases", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["resolved_by"], ["users.id"], name="fk_edit_ops_resolved_by_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(
            ["branch_id", "document_id"],
            ["branches.id", "branches.document_id"],
            name="fk_edit_ops_branch_doc",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["branch_id", "case_id"],
            ["branches.id", "branches.case_id"],
            name="fk_edit_ops_branch_case",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_edit_ops"),
        sa.UniqueConstraint("branch_id", "client_id", "op_id", name="uq_edit_ops_branch_client_op"),
    )
    op.create_index("ix_edit_ops_branch_applied_version", "edit_ops", ["branch_id", "applied_version"])
    op.create_index(
        "ix_edit_ops_branch_conflicted",
        "edit_ops",
        ["branch_id"],
        postgresql_where=sa.text("status = 'conflicted'"),
    )

    # Step 6: evidence_entries
    op.create_table(
        "evidence_entries",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("field_key", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("value_state", sa.Text(), nullable=False),
        sa.Column("value_date", sa.Date(), nullable=True),
        sa.Column("value_amount_minor", sa.BigInteger(), nullable=True),
        sa.Column("value_currency", sa.CHAR(length=3), nullable=True),
        sa.Column("value_days", sa.Integer(), nullable=True),
        sa.Column("unknown_reason", sa.Text(), nullable=True),
        sa.Column("display_text", sa.Text(), nullable=False),
        sa.Column("qualifier", sa.Text(), nullable=True),
        sa.Column("source_file_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("block_ordinal", sa.Integer(), nullable=True),
        sa.Column("quote", sa.Text(), nullable=True),
        sa.Column("quote_start", sa.Integer(), nullable=True),
        sa.Column("quote_end", sa.Integer(), nullable=True),
        sa.Column("method", sa.Text(), nullable=False),
        sa.Column("extractor_version", sa.Text(), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("supersedes_entry_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("approved_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("approved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("approval_revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("approval_revoked_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("field_key IN ('effective_date','liability_cap','notice_period')", name="ck_evidence_entries_field_key"),
        sa.CheckConstraint("kind IN ('extracted','correction')", name="ck_evidence_entries_kind"),
        sa.CheckConstraint("value_state IN ('value','unknown')", name="ck_evidence_entries_value_state"),
        sa.CheckConstraint("value_days IS NULL OR value_days >= 0", name="ck_evidence_entries_value_days_nonneg"),
        sa.CheckConstraint(
            "unknown_reason IS NULL OR unknown_reason IN ('clause_absent','stated_undecided')",
            name="ck_evidence_entries_unknown_reason",
        ),
        sa.CheckConstraint("qualifier IS NULL OR qualifier IN ('stated','proposed')", name="ck_evidence_entries_qualifier"),
        sa.CheckConstraint("method IN ('rule','demo_ai','manual')", name="ck_evidence_entries_method"),
        sa.CheckConstraint("block_ordinal IS NULL OR block_ordinal >= 0", name="ck_evidence_entries_block_ordinal_nonneg"),
        sa.CheckConstraint("quote_start IS NULL OR quote_start >= 0", name="ck_evidence_entries_quote_start_nonneg"),
        sa.CheckConstraint("quote_end IS NULL OR quote_end >= 0", name="ck_evidence_entries_quote_end_nonneg"),
        sa.CheckConstraint(
            "("
            "value_state = 'unknown' AND unknown_reason IS NOT NULL "
            "AND value_date IS NULL AND value_amount_minor IS NULL "
            "AND value_currency IS NULL AND value_days IS NULL"
            ") OR ("
            "value_state = 'value' AND unknown_reason IS NULL AND ("
            "  (field_key = 'effective_date' AND value_date IS NOT NULL "
            "   AND value_amount_minor IS NULL AND value_currency IS NULL AND value_days IS NULL)"
            "  OR (field_key = 'liability_cap' AND value_amount_minor IS NOT NULL "
            "      AND value_currency IS NOT NULL AND value_date IS NULL AND value_days IS NULL)"
            "  OR (field_key = 'notice_period' AND value_days IS NOT NULL "
            "      AND value_date IS NULL AND value_amount_minor IS NULL AND value_currency IS NULL)"
            ")"
            ")",
            name="ck_evidence_entries_typed_value_shape",
        ),
        sa.CheckConstraint(
            "("
            "kind = 'extracted' AND source_file_id IS NOT NULL "
            "AND qualifier IS NOT NULL AND extractor_version IS NOT NULL "
            "AND supersedes_entry_id IS NULL "
            "AND (block_ordinal IS NOT NULL OR value_state = 'unknown')"
            ") OR ("
            "kind = 'correction' AND note IS NOT NULL AND btrim(note) <> '' "
            "AND source_file_id IS NULL AND qualifier IS NULL AND method = 'manual'"
            ")",
            name="ck_evidence_entries_kind_requirements",
        ),
        sa.CheckConstraint(
            "(quote IS NULL) = (quote_start IS NULL) "
            "AND (quote IS NULL) = (quote_end IS NULL) "
            "AND (quote_start IS NULL OR quote_end > quote_start)",
            name="ck_evidence_entries_quote_all_or_none",
        ),
        sa.CheckConstraint("(approved_by IS NULL) = (approved_at IS NULL)", name="ck_evidence_entries_approval_pair"),
        sa.CheckConstraint(
            "(approval_revoked_at IS NULL) = (approval_revoked_by IS NULL)",
            name="ck_evidence_entries_revoked_pair",
        ),
        sa.CheckConstraint(
            "approval_revoked_at IS NULL OR approved_at IS NOT NULL",
            name="ck_evidence_entries_revoke_requires_approval",
        ),
        sa.ForeignKeyConstraint(["approved_by"], ["users.id"], name="fk_evidence_entries_approved_by_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(
            ["approval_revoked_by"],
            ["users.id"],
            name="fk_evidence_entries_approval_revoked_by_users",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(["case_id"], ["cases.id"], name="fk_evidence_entries_case_id_cases", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], name="fk_evidence_entries_created_by_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(
            ["source_file_id", "case_id"],
            ["source_files.id", "source_files.case_id"],
            name="fk_evidence_entries_source_case",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_evidence_entries"),
        sa.UniqueConstraint("id", "case_id", "field_key", name="uq_evidence_entries_id_case_field"),
    )
    op.create_foreign_key(
        "fk_evidence_entries_supersedes",
        "evidence_entries",
        "evidence_entries",
        ["supersedes_entry_id", "case_id", "field_key"],
        ["id", "case_id", "field_key"],
        ondelete="RESTRICT",
    )
    op.create_index(
        "uq_evidence_entries_extracted_locator",
        "evidence_entries",
        ["source_file_id", "field_key", "extractor_version", "block_ordinal", "quote_start"],
        unique=True,
        postgresql_nulls_not_distinct=True,
        postgresql_where=sa.text("kind = 'extracted'"),
    )
    op.create_index(
        "uq_evidence_entries_supersedes",
        "evidence_entries",
        ["supersedes_entry_id"],
        unique=True,
        postgresql_where=sa.text("supersedes_entry_id IS NOT NULL"),
    )
    op.create_index("ix_evidence_entries_case_field", "evidence_entries", ["case_id", "field_key"])
    op.create_index("ix_evidence_entries_source_file_id", "evidence_entries", ["source_file_id"])

    # Step 7: review_requests, comments, merge_previews, approvals
    op.create_table(
        "review_requests",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("document_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("target_branch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("source_branch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column("state", sa.Text(), server_default=sa.text("'draft'"), nullable=False),
        sa.Column("state_version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("requested_by", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("merged_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("merged_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("merge_revision_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("target_branch_id <> source_branch_id", name="ck_review_requests_distinct_branches"),
        sa.CheckConstraint(
            "state IN ('draft','in_review','changes_requested','approved','merged')",
            name="ck_review_requests_state",
        ),
        sa.CheckConstraint("state_version >= 1", name="ck_review_requests_state_version_pos"),
        sa.CheckConstraint(
            "(state = 'merged') = (merged_at IS NOT NULL AND merged_by IS NOT NULL AND merge_revision_id IS NOT NULL)",
            name="ck_review_requests_merged_fields",
        ),
        sa.ForeignKeyConstraint(["case_id"], ["cases.id"], name="fk_review_requests_case_id_cases", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["merged_by"], ["users.id"], name="fk_review_requests_merged_by_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["requested_by"], ["users.id"], name="fk_review_requests_requested_by_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(
            ["document_id", "case_id"],
            ["documents.id", "documents.case_id"],
            name="fk_review_requests_document_case",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["target_branch_id", "document_id"],
            ["branches.id", "branches.document_id"],
            name="fk_review_requests_target_branch",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["source_branch_id", "document_id"],
            ["branches.id", "branches.document_id"],
            name="fk_review_requests_source_branch",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["merge_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            name="fk_review_requests_merge_revision",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_review_requests"),
        sa.UniqueConstraint("id", "case_id", name="uq_review_requests_id_case_id"),
        sa.UniqueConstraint("id", "document_id", name="uq_review_requests_id_document_id"),
    )
    op.create_index(
        "uq_review_requests_open_pair",
        "review_requests",
        ["target_branch_id", "source_branch_id"],
        unique=True,
        postgresql_where=sa.text("state <> 'merged'"),
    )
    op.create_index("ix_review_requests_case_state", "review_requests", ["case_id", "state"])
    op.create_index("ix_review_requests_target_branch_id", "review_requests", ["target_branch_id"])
    op.create_index("ix_review_requests_source_branch_id", "review_requests", ["source_branch_id"])

    op.create_table(
        "comments",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("document_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("anchor_revision_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("block_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("quote", sa.Text(), nullable=True),
        sa.Column("quote_start", sa.Integer(), nullable=True),
        sa.Column("quote_end", sa.Integer(), nullable=True),
        sa.Column("quote_prefix", sa.Text(), nullable=True),
        sa.Column("quote_suffix", sa.Text(), nullable=True),
        sa.Column("parent_comment_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), server_default=sa.text("'open'"), nullable=False),
        sa.Column("resolved_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("anchor_status", sa.Text(), server_default=sa.text("'attached'"), nullable=False),
        sa.Column("unresolved_since_revision_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("carried_from_comment_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("review_request_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("author_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("char_length(body) BETWEEN 1 AND 10000", name="ck_comments_body_len"),
        sa.CheckConstraint("status IN ('open','resolved')", name="ck_comments_status"),
        sa.CheckConstraint(
            "anchor_status IN ('attached','passage_unresolved','block_unresolved')",
            name="ck_comments_anchor_status",
        ),
        sa.CheckConstraint("(status = 'resolved') = (resolved_at IS NOT NULL)", name="ck_comments_resolved_status"),
        sa.CheckConstraint("(resolved_at IS NULL) = (resolved_by IS NULL)", name="ck_comments_resolved_pair"),
        sa.CheckConstraint(
            "(anchor_status <> 'attached') = (unresolved_since_revision_id IS NOT NULL)",
            name="ck_comments_unresolved_rev_required",
        ),
        sa.CheckConstraint(
            "(quote IS NULL) = (quote_start IS NULL) "
            "AND (quote IS NULL) = (quote_end IS NULL) "
            "AND (quote IS NULL) = (quote_prefix IS NULL) "
            "AND (quote IS NULL) = (quote_suffix IS NULL) "
            "AND (quote_start IS NULL OR (quote_start >= 0 AND quote_end > quote_start))",
            name="ck_comments_quote_all_or_none",
        ),
        sa.ForeignKeyConstraint(["author_id"], ["users.id"], name="fk_comments_author_id_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["case_id"], ["cases.id"], name="fk_comments_case_id_cases", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["resolved_by"], ["users.id"], name="fk_comments_resolved_by_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(
            ["document_id", "case_id"],
            ["documents.id", "documents.case_id"],
            name="fk_comments_document_case",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["branch_id", "document_id"],
            ["branches.id", "branches.document_id"],
            name="fk_comments_branch_doc",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["anchor_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            name="fk_comments_anchor_rev",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["unresolved_since_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            name="fk_comments_unresolved_rev",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["review_request_id", "case_id"],
            ["review_requests.id", "review_requests.case_id"],
            name="fk_comments_review_case",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_comments"),
        sa.UniqueConstraint("id", "document_id", name="uq_comments_id_document_id"),
    )
    op.create_foreign_key(
        "fk_comments_parent",
        "comments",
        "comments",
        ["parent_comment_id", "document_id"],
        ["id", "document_id"],
        ondelete="RESTRICT",
    )
    op.create_foreign_key(
        "fk_comments_carried_from",
        "comments",
        "comments",
        ["carried_from_comment_id", "document_id"],
        ["id", "document_id"],
        ondelete="RESTRICT",
    )
    op.create_index("ix_comments_branch_block", "comments", ["branch_id", "block_id"])
    op.create_index("ix_comments_document_status", "comments", ["document_id", "status"])
    op.create_index(
        "ix_comments_branch_unresolved",
        "comments",
        ["branch_id"],
        postgresql_where=sa.text("anchor_status <> 'attached'"),
    )
    op.create_index("ix_comments_review_request_id", "comments", ["review_request_id"])

    op.create_table(
        "merge_previews",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("document_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("review_request_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("left_revision_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("right_revision_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("base_revision_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("engine_version", sa.Text(), nullable=False),
        sa.Column("inputs_hash", sa.CHAR(length=64), nullable=False),
        sa.Column("conflicts", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("auto_merged", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("resolutions", postgresql.JSONB(astext_type=sa.Text()), server_default=sa.text("'{}'::jsonb"), nullable=False),
        sa.Column("resolution_version", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("result_content", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("result_hash", sa.CHAR(length=64), nullable=True),
        sa.Column("is_complete", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("left_revision_id <> right_revision_id", name="ck_merge_previews_distinct_sides"),
        sa.CheckConstraint("inputs_hash ~ '^[0-9a-f]{64}$'", name="ck_merge_previews_inputs_hash_hex"),
        sa.CheckConstraint("jsonb_typeof(conflicts) = 'array'", name="ck_merge_previews_conflicts_array"),
        sa.CheckConstraint("jsonb_typeof(auto_merged) = 'array'", name="ck_merge_previews_auto_merged_array"),
        sa.CheckConstraint("jsonb_typeof(resolutions) = 'object'", name="ck_merge_previews_resolutions_object"),
        sa.CheckConstraint("resolution_version >= 0", name="ck_merge_previews_resolution_version_nonneg"),
        sa.CheckConstraint(
            "result_content IS NULL OR jsonb_typeof(result_content) = 'array'",
            name="ck_merge_previews_result_content_array",
        ),
        sa.CheckConstraint("result_hash IS NULL OR result_hash ~ '^[0-9a-f]{64}$'", name="ck_merge_previews_result_hash_hex"),
        sa.CheckConstraint(
            "is_complete = (result_hash IS NOT NULL AND result_content IS NOT NULL)",
            name="ck_merge_previews_complete_requires_result",
        ),
        sa.ForeignKeyConstraint(["case_id"], ["cases.id"], name="fk_merge_previews_case_id_cases", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], name="fk_merge_previews_created_by_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(
            ["review_request_id", "document_id"],
            ["review_requests.id", "review_requests.document_id"],
            name="fk_merge_previews_review_doc",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["review_request_id", "case_id"],
            ["review_requests.id", "review_requests.case_id"],
            name="fk_merge_previews_review_case",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["left_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            name="fk_merge_previews_left_rev",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["right_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            name="fk_merge_previews_right_rev",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["base_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            name="fk_merge_previews_base_rev",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_merge_previews"),
        sa.UniqueConstraint("review_request_id", "inputs_hash", name="uq_merge_previews_review_inputs"),
        sa.UniqueConstraint("id", "review_request_id", name="uq_merge_previews_id_review"),
        sa.UniqueConstraint(
            "id",
            "left_revision_id",
            "right_revision_id",
            "base_revision_id",
            name="uq_merge_previews_id_revisions",
        ),
    )
    op.create_index(
        "ix_merge_previews_review_created_desc",
        "merge_previews",
        ["review_request_id", sa.text("created_at DESC")],
    )

    op.create_table(
        "approvals",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("document_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("review_request_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("preview_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("resolution_version", sa.Integer(), nullable=False),
        sa.Column("left_revision_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("right_revision_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("base_revision_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("result_hash", sa.CHAR(length=64), nullable=False),
        sa.Column("approved_by", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("status", sa.Text(), server_default=sa.text("'active'"), nullable=False),
        sa.Column("status_reason", sa.Text(), nullable=True),
        sa.Column("status_changed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("merge_revision_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("result_hash ~ '^[0-9a-f]{64}$'", name="ck_approvals_result_hash_hex"),
        sa.CheckConstraint("status IN ('active','superseded','consumed','revoked')", name="ck_approvals_status"),
        sa.CheckConstraint(
            "status_reason IS NULL OR status_reason IN ("
            "'left_head_changed','right_head_changed','result_changed',"
            "'access_revoked','role_changed','manual_revoke','merged'"
            ")",
            name="ck_approvals_status_reason",
        ),
        sa.CheckConstraint(
            "(status = 'consumed') = (merge_revision_id IS NOT NULL)",
            name="ck_approvals_consumed_requires_merge_rev",
        ),
        sa.ForeignKeyConstraint(["approved_by"], ["users.id"], name="fk_approvals_approved_by_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["case_id"], ["cases.id"], name="fk_approvals_case_id_cases", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(
            ["review_request_id", "document_id"],
            ["review_requests.id", "review_requests.document_id"],
            name="fk_approvals_review_doc",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["review_request_id", "case_id"],
            ["review_requests.id", "review_requests.case_id"],
            name="fk_approvals_review_case",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["preview_id", "review_request_id"],
            ["merge_previews.id", "merge_previews.review_request_id"],
            name="fk_approvals_preview_review",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["preview_id", "left_revision_id", "right_revision_id", "base_revision_id"],
            [
                "merge_previews.id",
                "merge_previews.left_revision_id",
                "merge_previews.right_revision_id",
                "merge_previews.base_revision_id",
            ],
            name="fk_approvals_preview_revisions",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["merge_revision_id", "result_hash"],
            ["revisions.id", "revisions.content_hash"],
            name="fk_approvals_merge_rev_hash",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["merge_revision_id", "left_revision_id", "right_revision_id"],
            ["revisions.id", "revisions.parent_revision_id", "revisions.merge_parent_revision_id"],
            name="fk_approvals_merge_rev_parents",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_approvals"),
        sa.UniqueConstraint("preview_id", "resolution_version", "approved_by", name="uq_approvals_preview_res_approver"),
    )
    op.create_index(
        "uq_approvals_review_active",
        "approvals",
        ["review_request_id"],
        unique=True,
        postgresql_where=sa.text("status = 'active'"),
    )
    op.create_index(
        "uq_approvals_review_consumed",
        "approvals",
        ["review_request_id"],
        unique=True,
        postgresql_where=sa.text("status = 'consumed'"),
    )
    op.create_index("ix_approvals_review_created_desc", "approvals", ["review_request_id", sa.text("created_at DESC")])
    op.create_index("ix_approvals_status", "approvals", ["status"])

    # Step 8: idempotency_keys, audit_log
    op.create_table(
        "idempotency_keys",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("scope", sa.Text(), nullable=False),
        sa.Column("idempotency_key", sa.Text(), nullable=False),
        sa.Column("request_hash", sa.CHAR(length=64), nullable=False),
        sa.Column("response_status", sa.SmallInteger(), nullable=False),
        sa.Column("response_body", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("char_length(idempotency_key) BETWEEN 1 AND 128", name="ck_idempotency_keys_idempotency_key_len"),
        sa.CheckConstraint("request_hash ~ '^[0-9a-f]{64}$'", name="ck_idempotency_keys_request_hash_hex"),
        sa.ForeignKeyConstraint(["case_id"], ["cases.id"], name="fk_idempotency_keys_case_id_cases", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name="fk_idempotency_keys_user_id_users", ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id", name="pk_idempotency_keys"),
        sa.UniqueConstraint("user_id", "scope", "idempotency_key", name="uq_idempotency_keys_user_scope_key"),
    )
    op.create_index("ix_idempotency_keys_expires_at", "idempotency_keys", ["expires_at"])

    op.create_table(
        "audit_log",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("firm_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("actor_kind", sa.Text(), nullable=False),
        sa.Column("actor_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("request_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("action", sa.Text(), nullable=False),
        sa.Column("outcome", sa.Text(), nullable=False),
        sa.Column("entity_type", sa.Text(), nullable=False),
        sa.Column("entity_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("document_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("revision_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("details", postgresql.JSONB(astext_type=sa.Text()), server_default=sa.text("'{}'::jsonb"), nullable=False),
        sa.Column("ip", postgresql.INET(), nullable=True),
        sa.CheckConstraint("actor_kind IN ('user','system')", name="ck_audit_log_actor_kind"),
        sa.CheckConstraint("(actor_kind = 'user') = (actor_user_id IS NOT NULL)", name="ck_audit_log_actor_user_required"),
        sa.CheckConstraint(
            "outcome IN ('success','denied','rejected','duplicate','failed')",
            name="ck_audit_log_outcome",
        ),
        sa.CheckConstraint(
            "jsonb_typeof(details) = 'object' AND pg_column_size(details) <= 4096",
            name="ck_audit_log_details_object_size",
        ),
        sa.ForeignKeyConstraint(["actor_user_id"], ["users.id"], name="fk_audit_log_actor_user_id_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["case_id"], ["cases.id"], name="fk_audit_log_case_id_cases", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["firm_id"], ["firms.id"], name="fk_audit_log_firm_id_firms", ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id", name="pk_audit_log"),
    )
    op.create_index("ix_audit_log_case_occurred_desc", "audit_log", ["case_id", sa.text("occurred_at DESC")])
    op.create_index("ix_audit_log_entity_occurred", "audit_log", ["entity_type", "entity_id", "occurred_at"])
    op.create_index("ix_audit_log_actor_occurred_desc", "audit_log", ["actor_user_id", sa.text("occurred_at DESC")])
    op.create_index("ix_audit_log_occurred_brin", "audit_log", ["occurred_at"], postgresql_using="brin")

    # Step 10 (core): Trigger functions and triggers T1-T8 + updated_at
    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_set_updated_at()
    RETURNS TRIGGER AS $$
    BEGIN
        NEW.updated_at := now();
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    """)

    for tbl in ("users", "cases", "case_memberships", "branches", "comments", "review_requests", "merge_previews"):
        op.execute(f"""
        CREATE TRIGGER trg_{tbl}_updated_at
        BEFORE UPDATE ON {tbl}
        FOR EACH ROW EXECUTE FUNCTION vaidh_set_updated_at();
        """)

    # T1: Immutability (source_files, revisions, audit_log)
    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_prevent_mutation()
    RETURNS TRIGGER AS $$
    BEGIN
        RAISE EXCEPTION 'Table % is immutable (% not allowed)', TG_TABLE_NAME, TG_OP;
    END;
    $$ LANGUAGE plpgsql;
    """)
    for tbl in ("source_files", "revisions", "audit_log"):
        op.execute(f"""
        CREATE TRIGGER trg_{tbl}_immutable
        BEFORE UPDATE OR DELETE ON {tbl}
        FOR EACH ROW EXECUTE FUNCTION vaidh_prevent_mutation();
        """)

    # T2: Frozen content, forward-only status/flags
    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_guard_edit_ops_mutation()
    RETURNS TRIGGER AS $$
    BEGIN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'DELETE is not allowed on edit_ops';
        END IF;
        IF NEW.id <> OLD.id OR NEW.case_id <> OLD.case_id OR NEW.document_id <> OLD.document_id
           OR NEW.branch_id <> OLD.branch_id OR NEW.client_id <> OLD.client_id
           OR NEW.op_id <> OLD.op_id OR NEW.origin <> OLD.origin OR NEW.author_id <> OLD.author_id
           OR NEW.base_version <> OLD.base_version
           OR NEW.applied_version IS DISTINCT FROM OLD.applied_version
           OR NEW.changes IS DISTINCT FROM OLD.changes
           OR NEW.conflicts IS DISTINCT FROM OLD.conflicts
           OR NEW.created_at <> OLD.created_at THEN
            RAISE EXCEPTION 'edit_ops content columns are immutable';
        END IF;
        IF NEW.status <> OLD.status AND NOT (OLD.status = 'conflicted' AND NEW.status = 'resolved') THEN
            RAISE EXCEPTION 'Invalid edit_ops status transition: % -> %', OLD.status, NEW.status;
        END IF;
        IF OLD.status = 'resolved' AND (
            NEW.resolution IS DISTINCT FROM OLD.resolution
            OR NEW.resolved_by IS DISTINCT FROM OLD.resolved_by
            OR NEW.resolved_at IS DISTINCT FROM OLD.resolved_at
        ) THEN
            RAISE EXCEPTION 'Resolved edit_ops row is frozen';
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    """)
    op.execute("""
    CREATE TRIGGER trg_edit_ops_forward_only
    BEFORE UPDATE OR DELETE ON edit_ops
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_edit_ops_mutation();
    """)

    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_guard_evidence_mutation()
    RETURNS TRIGGER AS $$
    BEGIN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'DELETE is not allowed on evidence_entries';
        END IF;
        IF NEW.id <> OLD.id OR NEW.case_id <> OLD.case_id OR NEW.field_key <> OLD.field_key
           OR NEW.kind <> OLD.kind OR NEW.value_state <> OLD.value_state
           OR NEW.value_date IS DISTINCT FROM OLD.value_date
           OR NEW.value_amount_minor IS DISTINCT FROM OLD.value_amount_minor
           OR NEW.value_currency IS DISTINCT FROM OLD.value_currency
           OR NEW.value_days IS DISTINCT FROM OLD.value_days
           OR NEW.unknown_reason IS DISTINCT FROM OLD.unknown_reason
           OR NEW.display_text <> OLD.display_text
           OR NEW.qualifier IS DISTINCT FROM OLD.qualifier
           OR NEW.source_file_id IS DISTINCT FROM OLD.source_file_id
           OR NEW.block_ordinal IS DISTINCT FROM OLD.block_ordinal
           OR NEW.quote IS DISTINCT FROM OLD.quote
           OR NEW.quote_start IS DISTINCT FROM OLD.quote_start
           OR NEW.quote_end IS DISTINCT FROM OLD.quote_end
           OR NEW.method <> OLD.method
           OR NEW.extractor_version IS DISTINCT FROM OLD.extractor_version
           OR NEW.note IS DISTINCT FROM OLD.note
           OR NEW.created_by <> OLD.created_by
           OR NEW.supersedes_entry_id IS DISTINCT FROM OLD.supersedes_entry_id
           OR NEW.created_at <> OLD.created_at THEN
            RAISE EXCEPTION 'evidence_entries content columns are immutable';
        END IF;
        IF OLD.approved_at IS NOT NULL AND (
            NEW.approved_by IS DISTINCT FROM OLD.approved_by
            OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
        ) THEN
            RAISE EXCEPTION 'evidence_entries approval cannot be overwritten once set';
        END IF;
        IF OLD.approval_revoked_at IS NOT NULL AND (
            NEW.approval_revoked_at IS DISTINCT FROM OLD.approval_revoked_at
            OR NEW.approval_revoked_by IS DISTINCT FROM OLD.approval_revoked_by
        ) THEN
            RAISE EXCEPTION 'evidence_entries approval revocation is terminal';
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    """)
    op.execute("""
    CREATE TRIGGER trg_evidence_entries_forward_only
    BEFORE UPDATE OR DELETE ON evidence_entries
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_evidence_mutation();
    """)

    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_guard_approvals_mutation()
    RETURNS TRIGGER AS $$
    BEGIN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'DELETE is not allowed on approvals';
        END IF;
        IF NEW.id <> OLD.id OR NEW.case_id <> OLD.case_id OR NEW.document_id <> OLD.document_id
           OR NEW.review_request_id <> OLD.review_request_id OR NEW.preview_id <> OLD.preview_id
           OR NEW.resolution_version <> OLD.resolution_version
           OR NEW.left_revision_id <> OLD.left_revision_id
           OR NEW.right_revision_id <> OLD.right_revision_id
           OR NEW.base_revision_id <> OLD.base_revision_id
           OR NEW.result_hash <> OLD.result_hash
           OR NEW.approved_by <> OLD.approved_by
           OR NEW.created_at <> OLD.created_at THEN
            RAISE EXCEPTION 'approvals content columns are immutable';
        END IF;
        IF OLD.status <> 'active' THEN
            RAISE EXCEPTION 'Approval in terminal status % cannot be modified', OLD.status;
        END IF;
        IF NEW.status NOT IN ('active','superseded','revoked','consumed') THEN
            RAISE EXCEPTION 'Invalid approval status: %', NEW.status;
        END IF;
        IF NEW.status <> 'consumed' AND NEW.merge_revision_id IS NOT NULL THEN
            RAISE EXCEPTION 'merge_revision_id may only be set when status is consumed';
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    """)
    op.execute("""
    CREATE TRIGGER trg_approvals_forward_only
    BEFORE UPDATE OR DELETE ON approvals
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_approvals_mutation();
    """)

    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_guard_invitations_mutation()
    RETURNS TRIGGER AS $$
    BEGIN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'DELETE is not allowed on invitations';
        END IF;
        IF NEW.id <> OLD.id OR NEW.case_id <> OLD.case_id OR NEW.firm_id <> OLD.firm_id
           OR NEW.invited_email <> OLD.invited_email OR NEW.case_role <> OLD.case_role
           OR NEW.token_hash <> OLD.token_hash OR NEW.created_by <> OLD.created_by
           OR NEW.created_at <> OLD.created_at OR NEW.expires_at <> OLD.expires_at THEN
            RAISE EXCEPTION 'invitations core columns are immutable';
        END IF;
        IF OLD.accepted_at IS NOT NULL OR OLD.revoked_at IS NOT NULL THEN
            RAISE EXCEPTION 'invitations row is frozen after acceptance or revocation';
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    """)
    op.execute("""
    CREATE TRIGGER trg_invitations_forward_only
    BEFORE UPDATE OR DELETE ON invitations
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_invitations_mutation();
    """)

    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_guard_merge_previews_mutation()
    RETURNS TRIGGER AS $$
    BEGIN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'DELETE is not allowed on merge_previews';
        END IF;
        IF NEW.id <> OLD.id OR NEW.case_id <> OLD.case_id OR NEW.document_id <> OLD.document_id
           OR NEW.review_request_id <> OLD.review_request_id
           OR NEW.left_revision_id <> OLD.left_revision_id
           OR NEW.right_revision_id <> OLD.right_revision_id
           OR NEW.base_revision_id <> OLD.base_revision_id
           OR NEW.engine_version <> OLD.engine_version
           OR NEW.inputs_hash <> OLD.inputs_hash
           OR NEW.conflicts IS DISTINCT FROM OLD.conflicts
           OR NEW.auto_merged IS DISTINCT FROM OLD.auto_merged
           OR NEW.created_by <> OLD.created_by
           OR NEW.created_at <> OLD.created_at THEN
            RAISE EXCEPTION 'merge_previews input columns are immutable';
        END IF;
        IF NEW.resolution_version <> OLD.resolution_version + 1 THEN
            RAISE EXCEPTION 'merge_previews.resolution_version must increment by exactly 1 (got % -> %)',
                OLD.resolution_version, NEW.resolution_version;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    """)
    op.execute("""
    CREATE TRIGGER trg_merge_previews_forward_only
    BEFORE UPDATE OR DELETE ON merge_previews
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_merge_previews_mutation();
    """)

    # T3: Role rules and last-partner guard on case_memberships
    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_guard_case_memberships()
    RETURNS TRIGGER AS $$
    DECLARE
        v_firm_role text;
        v_other_partners int;
    BEGIN
        SELECT firm_role INTO v_firm_role FROM users WHERE id = NEW.user_id;
        IF v_firm_role IS NULL THEN
            RAISE EXCEPTION 'User % not found', NEW.user_id;
        END IF;
        IF NEW.role = 'partner' AND v_firm_role <> 'partner' THEN
            RAISE EXCEPTION 'Only users with firm_role=partner may hold case role=partner';
        END IF;
        IF v_firm_role = 'guest' AND NEW.role <> 'reviewer' THEN
            RAISE EXCEPTION 'Users with firm_role=guest may only hold case role=reviewer';
        END IF;

        IF TG_OP = 'UPDATE' THEN
            IF OLD.status = 'active' AND OLD.role = 'partner'
               AND (NEW.status <> 'active' OR NEW.role <> 'partner') THEN
                SELECT count(*) INTO v_other_partners
                FROM case_memberships
                WHERE case_id = OLD.case_id
                  AND id <> OLD.id
                  AND role = 'partner'
                  AND status = 'active';
                IF v_other_partners = 0 THEN
                    RAISE EXCEPTION 'Cannot revoke or demote the last active partner of case %', OLD.case_id;
                END IF;
            END IF;

            IF NEW.membership_version < OLD.membership_version THEN
                RAISE EXCEPTION 'membership_version cannot decrease';
            END IF;
            IF (NEW.role IS DISTINCT FROM OLD.role OR NEW.status IS DISTINCT FROM OLD.status)
               AND NEW.membership_version = OLD.membership_version THEN
                NEW.membership_version := OLD.membership_version + 1;
            END IF;
        END IF;

        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    """)
    op.execute("""
    CREATE TRIGGER trg_case_memberships_rules
    BEFORE INSERT OR UPDATE ON case_memberships
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_case_memberships();
    """)

    # T4: review_requests state machine
    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_guard_review_state()
    RETURNS TRIGGER AS $$
    DECLARE
        v_allowed boolean := false;
    BEGIN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'DELETE is not allowed on review_requests';
        END IF;
        IF OLD.state = 'merged' THEN
            RAISE EXCEPTION 'Merged review_request % is terminal and frozen', OLD.id;
        END IF;
        IF NEW.state <> OLD.state THEN
            v_allowed := (OLD.state = 'draft' AND NEW.state = 'in_review')
                OR (OLD.state = 'in_review' AND NEW.state = 'changes_requested')
                OR (OLD.state = 'changes_requested' AND NEW.state = 'in_review')
                OR (OLD.state = 'in_review' AND NEW.state = 'approved')
                OR (OLD.state = 'approved' AND NEW.state = 'in_review')
                OR (OLD.state = 'approved' AND NEW.state = 'merged');
            IF NOT v_allowed THEN
                RAISE EXCEPTION 'Invalid review_requests state transition: % -> %', OLD.state, NEW.state;
            END IF;
            IF NEW.state_version < OLD.state_version THEN
                RAISE EXCEPTION 'state_version cannot decrease';
            END IF;
            IF NEW.state_version = OLD.state_version THEN
                NEW.state_version := OLD.state_version + 1;
            END IF;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    """)
    op.execute("""
    CREATE TRIGGER trg_review_requests_state_machine
    BEFORE UPDATE OR DELETE ON review_requests
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_review_state();
    """)

    # T5: branch head moves only to a child of old head with head_version + 1
    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_guard_branch_head_move()
    RETURNS TRIGGER AS $$
    DECLARE
        v_parent uuid;
    BEGIN
        IF NEW.head_revision_id <> OLD.head_revision_id THEN
            IF NEW.head_version <> OLD.head_version + 1 THEN
                RAISE EXCEPTION 'head_version must increment by 1 on head move (got % -> %)',
                    OLD.head_version, NEW.head_version;
            END IF;
            SELECT parent_revision_id INTO v_parent
            FROM revisions
            WHERE id = NEW.head_revision_id AND document_id = NEW.document_id;
            IF v_parent IS DISTINCT FROM OLD.head_revision_id THEN
                RAISE EXCEPTION 'New head revision % is not a direct child of old head %',
                    NEW.head_revision_id, OLD.head_revision_id;
            END IF;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    """)
    op.execute("""
    CREATE TRIGGER trg_branches_head_move
    BEFORE UPDATE ON branches
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_branch_head_move();
    """)

    # T6: revisions parent has lower revision_no (acyclic DAG)
    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_guard_revision_acyclic()
    RETURNS TRIGGER AS $$
    DECLARE
        v_no int;
    BEGIN
        IF NEW.parent_revision_id IS NOT NULL THEN
            SELECT revision_no INTO v_no FROM revisions
            WHERE id = NEW.parent_revision_id AND document_id = NEW.document_id;
            IF v_no IS NULL OR v_no >= NEW.revision_no THEN
                RAISE EXCEPTION 'parent_revision_id must have lower revision_no than %', NEW.revision_no;
            END IF;
        END IF;
        IF NEW.merge_parent_revision_id IS NOT NULL THEN
            SELECT revision_no INTO v_no FROM revisions
            WHERE id = NEW.merge_parent_revision_id AND document_id = NEW.document_id;
            IF v_no IS NULL OR v_no >= NEW.revision_no THEN
                RAISE EXCEPTION 'merge_parent_revision_id must have lower revision_no than %', NEW.revision_no;
            END IF;
        END IF;
        IF NEW.restored_from_revision_id IS NOT NULL THEN
            SELECT revision_no INTO v_no FROM revisions
            WHERE id = NEW.restored_from_revision_id AND document_id = NEW.document_id;
            IF v_no IS NULL OR v_no >= NEW.revision_no THEN
                RAISE EXCEPTION 'restored_from_revision_id must have lower revision_no than %', NEW.revision_no;
            END IF;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    """)
    op.execute("""
    CREATE TRIGGER trg_revisions_acyclic
    BEFORE INSERT ON revisions
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_revision_acyclic();
    """)

    # T7: evidence locator matches source text & approver is active case partner
    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_guard_evidence_insert_and_approve()
    RETURNS TRIGGER AS $$
    DECLARE
        v_block_text text;
        v_slice text;
        v_is_partner boolean;
    BEGIN
        IF TG_OP = 'INSERT' AND NEW.kind = 'extracted' AND NEW.block_ordinal IS NOT NULL THEN
            SELECT (blocks -> NEW.block_ordinal ->> 'text') INTO v_block_text
            FROM source_files
            WHERE id = NEW.source_file_id AND case_id = NEW.case_id;
            IF v_block_text IS NULL THEN
                RAISE EXCEPTION 'source_files block_ordinal % does not exist for file %',
                    NEW.block_ordinal, NEW.source_file_id;
            END IF;
            IF NEW.quote IS NOT NULL THEN
                v_slice := substring(v_block_text FROM (NEW.quote_start + 1) FOR (NEW.quote_end - NEW.quote_start));
                IF v_slice IS DISTINCT FROM NEW.quote THEN
                    RAISE EXCEPTION 'Evidence quote does not match source block text at [%, %)',
                        NEW.quote_start, NEW.quote_end;
                END IF;
            END IF;
        END IF;

        IF NEW.approved_by IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.approved_by IS DISTINCT FROM OLD.approved_by) THEN
            SELECT EXISTS (
                SELECT 1 FROM case_memberships
                WHERE case_id = NEW.case_id
                  AND user_id = NEW.approved_by
                  AND role = 'partner'
                  AND status = 'active'
            ) INTO v_is_partner;
            IF NOT v_is_partner THEN
                RAISE EXCEPTION 'Evidence approver % is not an active partner of case %',
                    NEW.approved_by, NEW.case_id;
            END IF;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    """)
    op.execute("""
    CREATE TRIGGER trg_evidence_entries_locator_approver
    BEFORE INSERT OR UPDATE ON evidence_entries
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_evidence_insert_and_approve();
    """)

    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_guard_approval_partner()
    RETURNS TRIGGER AS $$
    DECLARE
        v_is_partner boolean;
    BEGIN
        SELECT EXISTS (
            SELECT 1 FROM case_memberships
            WHERE case_id = NEW.case_id
              AND user_id = NEW.approved_by
              AND role = 'partner'
              AND status = 'active'
        ) INTO v_is_partner;
        IF NOT v_is_partner THEN
            RAISE EXCEPTION 'Approver % is not an active partner of case %',
                NEW.approved_by, NEW.case_id;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    """)
    op.execute("""
    CREATE TRIGGER trg_approvals_partner_check
    BEFORE INSERT ON approvals
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_approval_partner();
    """)

    # T8: write guard — author holds active membership with permitted role
    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_guard_writer_membership()
    RETURNS TRIGGER AS $$
    DECLARE
        v_role text;
    BEGIN
        SELECT role INTO v_role
        FROM case_memberships
        WHERE case_id = NEW.case_id
          AND user_id = NEW.author_id
          AND status = 'active';
        IF v_role IS NULL THEN
            RAISE EXCEPTION 'Author % does not hold an active membership on case %',
                NEW.author_id, NEW.case_id;
        END IF;
        IF TG_TABLE_NAME IN ('edit_ops', 'revisions') AND v_role NOT IN ('partner', 'editor') THEN
            RAISE EXCEPTION 'Role % cannot write to %', v_role, TG_TABLE_NAME;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    """)
    op.execute("""
    CREATE TRIGGER trg_edit_ops_writer_guard
    BEFORE INSERT ON edit_ops
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_writer_membership();
    """)
    op.execute("""
    CREATE TRIGGER trg_revisions_writer_guard
    BEFORE INSERT ON revisions
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_writer_membership();
    """)
    op.execute("""
    CREATE TRIGGER trg_comments_writer_guard
    BEFORE INSERT ON comments
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_writer_membership();
    """)

    # Source file replacement linearity guard
    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_guard_source_file_replacement()
    RETURNS TRIGGER AS $$
    DECLARE
        v_latest_id uuid;
        v_latest_rev int;
    BEGIN
        IF NEW.replaces_file_id IS NOT NULL THEN
            SELECT id, revision_no INTO v_latest_id, v_latest_rev
            FROM source_files
            WHERE source_group_id = NEW.source_group_id
            ORDER BY revision_no DESC
            LIMIT 1;
            IF v_latest_id IS DISTINCT FROM NEW.replaces_file_id THEN
                RAISE EXCEPTION 'Replacement target % is not the latest version (%) of group %',
                    NEW.replaces_file_id, v_latest_id, NEW.source_group_id;
            END IF;
            IF NEW.revision_no <> v_latest_rev + 1 THEN
                RAISE EXCEPTION 'Replacement revision_no must be % (got %)',
                    v_latest_rev + 1, NEW.revision_no;
            END IF;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    """)
    op.execute("""
    CREATE TRIGGER trg_source_files_latest_replacement
    BEFORE INSERT ON source_files
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_source_file_replacement();
    """)

    # Comment reply shares parent's branch and block
    op.execute("""
    CREATE OR REPLACE FUNCTION vaidh_guard_comment_reply_anchor()
    RETURNS TRIGGER AS $$
    DECLARE
        v_parent_branch uuid;
        v_parent_block uuid;
    BEGIN
        IF NEW.parent_comment_id IS NOT NULL THEN
            SELECT branch_id, block_id INTO v_parent_branch, v_parent_block
            FROM comments
            WHERE id = NEW.parent_comment_id AND document_id = NEW.document_id;
            IF v_parent_branch IS DISTINCT FROM NEW.branch_id
               OR v_parent_block IS DISTINCT FROM NEW.block_id THEN
                RAISE EXCEPTION 'Reply comment must share parent branch_id and block_id';
            END IF;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    """)
    op.execute("""
    CREATE TRIGGER trg_comments_reply_anchor
    BEFORE INSERT ON comments
    FOR EACH ROW EXECUTE FUNCTION vaidh_guard_comment_reply_anchor();
    """)


def downgrade() -> None:
    # Drop tables in reverse dependency order (cascading attached triggers)
    tables = [
        "audit_log",
        "idempotency_keys",
        "approvals",
        "merge_previews",
        "comments",
        "review_requests",
        "evidence_entries",
        "edit_ops",
        "branches",
        "revisions",
        "documents",
        "source_files",
        "case_memberships",
        "invitations",
        "cases",
        "sessions",
        "users",
        "firms",
    ]
    for tbl in tables:
        op.drop_table(tbl)

    functions = [
        "vaidh_guard_comment_reply_anchor",
        "vaidh_guard_source_file_replacement",
        "vaidh_guard_writer_membership",
        "vaidh_guard_approval_partner",
        "vaidh_guard_evidence_insert_and_approve",
        "vaidh_guard_revision_acyclic",
        "vaidh_guard_branch_head_move",
        "vaidh_guard_review_state",
        "vaidh_guard_case_memberships",
        "vaidh_guard_merge_previews_mutation",
        "vaidh_guard_invitations_mutation",
        "vaidh_guard_approvals_mutation",
        "vaidh_guard_evidence_mutation",
        "vaidh_guard_edit_ops_mutation",
        "vaidh_prevent_mutation",
        "vaidh_set_updated_at",
    ]
    for fn in functions:
        op.execute(f"DROP FUNCTION IF EXISTS {fn}()")

    op.execute("DROP EXTENSION IF EXISTS btree_gin")
    op.execute("DROP EXTENSION IF EXISTS pgcrypto")
    op.execute("DROP EXTENSION IF EXISTS citext")
