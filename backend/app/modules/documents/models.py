"""SQLAlchemy 2.0 models for documents, history, editing, and comments (5 core tables)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    ARRAY,
    CHAR,
    BigInteger,
    Boolean,
    CheckConstraint,
    Computed,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import CITEXT, JSONB, TSVECTOR, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.ids import uuid7


class Document(Base):
    """Editable legal draft whose content lives in revisions and branches."""

    __tablename__ = "documents"
    __table_args__ = (
        ForeignKeyConstraint(
            ["origin_source_file_id", "case_id"],
            ["source_files.id", "source_files.case_id"],
            ondelete="RESTRICT",
            name="fk_documents_origin_source_case",
        ),
        CheckConstraint(
            "folder_path = '' OR ("
            "left(folder_path, 1) <> '/' "
            "AND right(folder_path, 1) <> '/' "
            "AND folder_path !~ '(^|/)\\.\\.(/|$)' "
            "AND folder_path !~ '//'"
            ")",
            name="folder_path_safe",
        ),
        UniqueConstraint("case_id", "folder_path", "title", name="uq_documents_case_folder_title"),
        UniqueConstraint("id", "case_id", name="uq_documents_id_case_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid7,
        server_default=text("gen_random_uuid()"),
    )
    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("cases.id", ondelete="RESTRICT"),
        nullable=False,
    )
    folder_path: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("''"))
    title: Mapped[str] = mapped_column(CITEXT, nullable=False)
    origin_source_file_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    created_by: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class Revision(Base):
    """Immutable saved document version forming a DAG via two parent columns."""

    __tablename__ = "revisions"
    __table_args__ = (
        ForeignKeyConstraint(
            ["document_id", "case_id"],
            ["documents.id", "documents.case_id"],
            ondelete="RESTRICT",
            name="fk_revisions_document_case",
        ),
        ForeignKeyConstraint(
            ["parent_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            ondelete="RESTRICT",
            name="fk_revisions_parent",
        ),
        ForeignKeyConstraint(
            ["merge_parent_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            ondelete="RESTRICT",
            name="fk_revisions_merge_parent",
        ),
        ForeignKeyConstraint(
            ["restored_from_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            ondelete="RESTRICT",
            name="fk_revisions_restored_from",
        ),
        CheckConstraint("revision_no >= 1", name="revision_no_pos"),
        CheckConstraint(
            "kind IN ('import','checkpoint','restore','merge','ai_accept')",
            name="kind",
        ),
        CheckConstraint("jsonb_typeof(content) = 'array'", name="content_array"),
        CheckConstraint("content_hash ~ '^[0-9a-f]{64}$'", name="content_hash_hex"),
        CheckConstraint(
            "(kind = 'import') = (parent_revision_id IS NULL)",
            name="import_parent_null",
        ),
        CheckConstraint(
            "(kind = 'merge') = (merge_parent_revision_id IS NOT NULL)",
            name="merge_parent_required",
        ),
        CheckConstraint(
            "(kind = 'restore') = (restored_from_revision_id IS NOT NULL)",
            name="restore_source_required",
        ),
        CheckConstraint(
            "merge_parent_revision_id IS NULL OR merge_parent_revision_id <> parent_revision_id",
            name="distinct_merge_parents",
        ),
        UniqueConstraint("document_id", "revision_no", name="uq_revisions_doc_rev_no"),
        UniqueConstraint("id", "document_id", name="uq_revisions_id_document_id"),
        UniqueConstraint("id", "content_hash", name="uq_revisions_id_content_hash"),
        UniqueConstraint(
            "id",
            "parent_revision_id",
            "merge_parent_revision_id",
            name="uq_revisions_id_parents",
        ),
        Index(
            "ix_revisions_doc_rev_desc",
            "document_id",
            text("revision_no DESC"),
        ),
        Index("ix_revisions_parent_revision_id", "parent_revision_id"),
        Index(
            "ix_revisions_merge_parent_revision_id",
            "merge_parent_revision_id",
            postgresql_where=text("merge_parent_revision_id IS NOT NULL"),
        ),
        Index("ix_revisions_block_ids_gin", "block_ids", postgresql_using="gin"),
        Index(
            "ix_revisions_case_tsv_gin",
            "case_id",
            "tsv",
            postgresql_using="gin",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid7,
        server_default=text("gen_random_uuid()"),
    )
    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("cases.id", ondelete="RESTRICT"),
        nullable=False,
    )
    document_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    revision_no: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    content: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
    content_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    block_ids: Mapped[list[uuid.UUID]] = mapped_column(ARRAY(UUID(as_uuid=True)), nullable=False)
    plain_text: Mapped[str] = mapped_column(Text, nullable=False)
    tsv: Mapped[str] = mapped_column(
        TSVECTOR,
        Computed("to_tsvector('simple', plain_text)", persisted=True),
        nullable=False,
    )
    change_note: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("''"))
    author_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    parent_revision_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    merge_parent_revision_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    restored_from_revision_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    branch_name: Mapped[str] = mapped_column(Text, nullable=False)
    working_version: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class Branch(Base):
    """Movable head pointer plus the live server-authoritative working copy."""

    __tablename__ = "branches"
    __table_args__ = (
        ForeignKeyConstraint(
            ["document_id", "case_id"],
            ["documents.id", "documents.case_id"],
            ondelete="RESTRICT",
            name="fk_branches_document_case",
        ),
        ForeignKeyConstraint(
            ["created_from_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            ondelete="RESTRICT",
            name="fk_branches_created_from_rev",
        ),
        ForeignKeyConstraint(
            ["head_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            ondelete="RESTRICT",
            name="fk_branches_head_rev",
        ),
        CheckConstraint("head_version >= 1", name="head_version_pos"),
        CheckConstraint("working_version >= 1", name="working_version_pos"),
        CheckConstraint("saved_version >= 1", name="saved_version_pos"),
        CheckConstraint("saved_version <= working_version", name="saved_le_working"),
        CheckConstraint("jsonb_typeof(working_content) = 'array'", name="working_content_array"),
        UniqueConstraint("document_id", "name", name="uq_branches_document_name"),
        UniqueConstraint("id", "document_id", name="uq_branches_id_document_id"),
        UniqueConstraint("id", "case_id", name="uq_branches_id_case_id"),
        Index(
            "uq_branches_document_default",
            "document_id",
            unique=True,
            postgresql_where=text("is_default"),
        ),
        Index("ix_branches_document_id", "document_id"),
        Index("ix_branches_head_revision_id", "head_revision_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid7,
        server_default=text("gen_random_uuid()"),
    )
    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("cases.id", ondelete="RESTRICT"),
        nullable=False,
    )
    document_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    name: Mapped[str] = mapped_column(CITEXT, nullable=False)
    is_default: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    created_from_revision_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False
    )
    head_revision_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    head_version: Mapped[int] = mapped_column(
        BigInteger, nullable=False, server_default=text("1")
    )
    working_content: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
    working_version: Mapped[int] = mapped_column(
        BigInteger, nullable=False, server_default=text("1")
    )
    saved_version: Mapped[int] = mapped_column(
        BigInteger, nullable=False, server_default=text("1")
    )
    created_by: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class EditOp(Base):
    """Append-only record of accepted and conflicted block-level edit submissions."""

    __tablename__ = "edit_ops"
    __table_args__ = (
        ForeignKeyConstraint(
            ["branch_id", "document_id"],
            ["branches.id", "branches.document_id"],
            ondelete="RESTRICT",
            name="fk_edit_ops_branch_doc",
        ),
        ForeignKeyConstraint(
            ["branch_id", "case_id"],
            ["branches.id", "branches.case_id"],
            ondelete="RESTRICT",
            name="fk_edit_ops_branch_case",
        ),
        CheckConstraint(
            "origin IN ('client','conflict_resolution','ai_accept')",
            name="origin",
        ),
        CheckConstraint("status IN ('applied','conflicted','resolved')", name="status"),
        CheckConstraint(
            "resolution IS NULL OR resolution IN ('kept_theirs','kept_yours','custom')",
            name="resolution",
        ),
        CheckConstraint("jsonb_typeof(changes) = 'array'", name="changes_array"),
        CheckConstraint(
            "conflicts IS NULL OR jsonb_typeof(conflicts) = 'array'",
            name="conflicts_array",
        ),
        CheckConstraint(
            "status <> 'conflicted' OR conflicts IS NOT NULL",
            name="conflicted_requires_conflicts",
        ),
        CheckConstraint(
            "(status = 'resolved') = ("
            "resolution IS NOT NULL AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL"
            ")",
            name="resolved_fields",
        ),
        UniqueConstraint(
            "branch_id",
            "client_id",
            "op_id",
            name="uq_edit_ops_branch_client_op",
        ),
        Index("ix_edit_ops_branch_applied_version", "branch_id", "applied_version"),
        Index(
            "ix_edit_ops_branch_conflicted",
            "branch_id",
            postgresql_where=text("status = 'conflicted'"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid7,
        server_default=text("gen_random_uuid()"),
    )
    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("cases.id", ondelete="RESTRICT"),
        nullable=False,
    )
    document_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    client_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    op_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    origin: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("'client'"))
    author_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    base_version: Mapped[int] = mapped_column(BigInteger, nullable=False)
    applied_version: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    status: Mapped[str] = mapped_column(Text, nullable=False)
    changes: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
    conflicts: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB, nullable=True)
    resolution: Mapped[str | None] = mapped_column(Text, nullable=True)
    resolved_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=True,
    )
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class Comment(Base):
    """Comments anchored to stable block IDs with quote selectors."""

    __tablename__ = "comments"
    __table_args__ = (
        ForeignKeyConstraint(
            ["document_id", "case_id"],
            ["documents.id", "documents.case_id"],
            ondelete="RESTRICT",
            name="fk_comments_document_case",
        ),
        ForeignKeyConstraint(
            ["branch_id", "document_id"],
            ["branches.id", "branches.document_id"],
            ondelete="RESTRICT",
            name="fk_comments_branch_doc",
        ),
        ForeignKeyConstraint(
            ["anchor_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            ondelete="RESTRICT",
            name="fk_comments_anchor_rev",
        ),
        ForeignKeyConstraint(
            ["parent_comment_id", "document_id"],
            ["comments.id", "comments.document_id"],
            ondelete="RESTRICT",
            name="fk_comments_parent",
        ),
        ForeignKeyConstraint(
            ["unresolved_since_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            ondelete="RESTRICT",
            name="fk_comments_unresolved_rev",
        ),
        ForeignKeyConstraint(
            ["carried_from_comment_id", "document_id"],
            ["comments.id", "comments.document_id"],
            ondelete="RESTRICT",
            name="fk_comments_carried_from",
        ),
        ForeignKeyConstraint(
            ["review_request_id", "case_id"],
            ["review_requests.id", "review_requests.case_id"],
            ondelete="RESTRICT",
            name="fk_comments_review_case",
        ),
        CheckConstraint("char_length(body) BETWEEN 1 AND 10000", name="body_len"),
        CheckConstraint("status IN ('open','resolved')", name="status"),
        CheckConstraint(
            "anchor_status IN ('attached','passage_unresolved','block_unresolved')",
            name="anchor_status",
        ),
        CheckConstraint(
            "(status = 'resolved') = (resolved_at IS NOT NULL)",
            name="resolved_status",
        ),
        CheckConstraint("(resolved_at IS NULL) = (resolved_by IS NULL)", name="resolved_pair"),
        CheckConstraint(
            "(anchor_status <> 'attached') = (unresolved_since_revision_id IS NOT NULL)",
            name="unresolved_rev_required",
        ),
        CheckConstraint(
            "(quote IS NULL) = (quote_start IS NULL) "
            "AND (quote IS NULL) = (quote_end IS NULL) "
            "AND (quote IS NULL) = (quote_prefix IS NULL) "
            "AND (quote IS NULL) = (quote_suffix IS NULL) "
            "AND (quote_start IS NULL OR (quote_start >= 0 AND quote_end > quote_start))",
            name="quote_all_or_none",
        ),
        UniqueConstraint("id", "document_id", name="uq_comments_id_document_id"),
        Index("ix_comments_branch_block", "branch_id", "block_id"),
        Index("ix_comments_document_status", "document_id", "status"),
        Index(
            "ix_comments_branch_unresolved",
            "branch_id",
            postgresql_where=text("anchor_status <> 'attached'"),
        ),
        Index("ix_comments_review_request_id", "review_request_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid7,
        server_default=text("gen_random_uuid()"),
    )
    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("cases.id", ondelete="RESTRICT"),
        nullable=False,
    )
    document_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    anchor_revision_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    block_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    quote: Mapped[str | None] = mapped_column(Text, nullable=True)
    quote_start: Mapped[int | None] = mapped_column(Integer, nullable=True)
    quote_end: Mapped[int | None] = mapped_column(Integer, nullable=True)
    quote_prefix: Mapped[str | None] = mapped_column(Text, nullable=True)
    quote_suffix: Mapped[str | None] = mapped_column(Text, nullable=True)
    parent_comment_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("'open'"))
    resolved_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=True,
    )
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    anchor_status: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'attached'")
    )
    unresolved_since_revision_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    carried_from_comment_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    review_request_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    author_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
