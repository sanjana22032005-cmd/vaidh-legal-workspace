"""SQLAlchemy 2.0 models for review, merge preview, and approvals (3 core tables)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    CHAR,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.ids import uuid7


class ReviewRequest(Base):
    """Review workflow merging a source branch ('right') into a target branch ('left')."""

    __tablename__ = "review_requests"
    __table_args__ = (
        ForeignKeyConstraint(
            ["document_id", "case_id"],
            ["documents.id", "documents.case_id"],
            ondelete="RESTRICT",
            name="fk_review_requests_document_case",
        ),
        ForeignKeyConstraint(
            ["target_branch_id", "document_id"],
            ["branches.id", "branches.document_id"],
            ondelete="RESTRICT",
            name="fk_review_requests_target_branch",
        ),
        ForeignKeyConstraint(
            ["source_branch_id", "document_id"],
            ["branches.id", "branches.document_id"],
            ondelete="RESTRICT",
            name="fk_review_requests_source_branch",
        ),
        ForeignKeyConstraint(
            ["merge_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            ondelete="RESTRICT",
            name="fk_review_requests_merge_revision",
        ),
        CheckConstraint("target_branch_id <> source_branch_id", name="distinct_branches"),
        CheckConstraint(
            "state IN ('draft','in_review','changes_requested','approved','merged')",
            name="state",
        ),
        CheckConstraint("state_version >= 1", name="state_version_pos"),
        CheckConstraint(
            "(state = 'merged') = ("
            "merged_at IS NOT NULL AND merged_by IS NOT NULL AND merge_revision_id IS NOT NULL"
            ")",
            name="merged_fields",
        ),
        UniqueConstraint("id", "case_id", name="uq_review_requests_id_case_id"),
        UniqueConstraint("id", "document_id", name="uq_review_requests_id_document_id"),
        Index(
            "uq_review_requests_open_pair",
            "target_branch_id",
            "source_branch_id",
            unique=True,
            postgresql_where=text("state <> 'merged'"),
        ),
        Index("ix_review_requests_case_state", "case_id", "state"),
        Index("ix_review_requests_target_branch_id", "target_branch_id"),
        Index("ix_review_requests_source_branch_id", "source_branch_id"),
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
    target_branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    source_branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("''"))
    state: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("'draft'"))
    state_version: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("1")
    )
    requested_by: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    merged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    merged_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=True,
    )
    merge_revision_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class MergePreview(Base):
    """Computed three-way merge snapshot and mutable conflict resolutions."""

    __tablename__ = "merge_previews"
    __table_args__ = (
        ForeignKeyConstraint(
            ["review_request_id", "document_id"],
            ["review_requests.id", "review_requests.document_id"],
            ondelete="RESTRICT",
            name="fk_merge_previews_review_doc",
        ),
        ForeignKeyConstraint(
            ["review_request_id", "case_id"],
            ["review_requests.id", "review_requests.case_id"],
            ondelete="RESTRICT",
            name="fk_merge_previews_review_case",
        ),
        ForeignKeyConstraint(
            ["left_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            ondelete="RESTRICT",
            name="fk_merge_previews_left_rev",
        ),
        ForeignKeyConstraint(
            ["right_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            ondelete="RESTRICT",
            name="fk_merge_previews_right_rev",
        ),
        ForeignKeyConstraint(
            ["base_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            ondelete="RESTRICT",
            name="fk_merge_previews_base_rev",
        ),
        CheckConstraint("left_revision_id <> right_revision_id", name="distinct_sides"),
        CheckConstraint("inputs_hash ~ '^[0-9a-f]{64}$'", name="inputs_hash_hex"),
        CheckConstraint("jsonb_typeof(conflicts) = 'array'", name="conflicts_array"),
        CheckConstraint("jsonb_typeof(auto_merged) = 'array'", name="auto_merged_array"),
        CheckConstraint("jsonb_typeof(resolutions) = 'object'", name="resolutions_object"),
        CheckConstraint("resolution_version >= 0", name="resolution_version_nonneg"),
        CheckConstraint(
            "result_content IS NULL OR jsonb_typeof(result_content) = 'array'",
            name="result_content_array",
        ),
        CheckConstraint(
            "result_hash IS NULL OR result_hash ~ '^[0-9a-f]{64}$'",
            name="result_hash_hex",
        ),
        CheckConstraint(
            "is_complete = (result_hash IS NOT NULL AND result_content IS NOT NULL)",
            name="complete_requires_result",
        ),
        UniqueConstraint(
            "review_request_id",
            "inputs_hash",
            name="uq_merge_previews_review_inputs",
        ),
        UniqueConstraint("id", "review_request_id", name="uq_merge_previews_id_review"),
        UniqueConstraint(
            "id",
            "left_revision_id",
            "right_revision_id",
            "base_revision_id",
            name="uq_merge_previews_id_revisions",
        ),
        Index(
            "ix_merge_previews_review_created_desc",
            "review_request_id",
            text("created_at DESC"),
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
    review_request_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    left_revision_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    right_revision_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    base_revision_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    engine_version: Mapped[str] = mapped_column(Text, nullable=False)
    inputs_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    conflicts: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
    auto_merged: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
    resolutions: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    resolution_version: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("0")
    )
    result_content: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB, nullable=True)
    result_hash: Mapped[str | None] = mapped_column(CHAR(64), nullable=True)
    is_complete: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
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


class Approval(Base):
    """Partner approval bound to exact revisions and content hash, plus merge record."""

    __tablename__ = "approvals"
    __table_args__ = (
        ForeignKeyConstraint(
            ["review_request_id", "document_id"],
            ["review_requests.id", "review_requests.document_id"],
            ondelete="RESTRICT",
            name="fk_approvals_review_doc",
        ),
        ForeignKeyConstraint(
            ["review_request_id", "case_id"],
            ["review_requests.id", "review_requests.case_id"],
            ondelete="RESTRICT",
            name="fk_approvals_review_case",
        ),
        ForeignKeyConstraint(
            ["preview_id", "review_request_id"],
            ["merge_previews.id", "merge_previews.review_request_id"],
            ondelete="RESTRICT",
            name="fk_approvals_preview_review",
        ),
        ForeignKeyConstraint(
            ["preview_id", "left_revision_id", "right_revision_id", "base_revision_id"],
            [
                "merge_previews.id",
                "merge_previews.left_revision_id",
                "merge_previews.right_revision_id",
                "merge_previews.base_revision_id",
            ],
            ondelete="RESTRICT",
            name="fk_approvals_preview_revisions",
        ),
        ForeignKeyConstraint(
            ["merge_revision_id", "result_hash"],
            ["revisions.id", "revisions.content_hash"],
            ondelete="RESTRICT",
            name="fk_approvals_merge_rev_hash",
        ),
        ForeignKeyConstraint(
            ["merge_revision_id", "left_revision_id", "right_revision_id"],
            [
                "revisions.id",
                "revisions.parent_revision_id",
                "revisions.merge_parent_revision_id",
            ],
            ondelete="RESTRICT",
            name="fk_approvals_merge_rev_parents",
        ),
        CheckConstraint("result_hash ~ '^[0-9a-f]{64}$'", name="result_hash_hex"),
        CheckConstraint(
            "status IN ('active','superseded','consumed','revoked')",
            name="status",
        ),
        CheckConstraint(
            "status_reason IS NULL OR status_reason IN ("
            "'left_head_changed','right_head_changed','result_changed',"
            "'access_revoked','role_changed','manual_revoke','merged'"
            ")",
            name="status_reason",
        ),
        CheckConstraint(
            "(status = 'consumed') = (merge_revision_id IS NOT NULL)",
            name="consumed_requires_merge_rev",
        ),
        UniqueConstraint(
            "preview_id",
            "resolution_version",
            "approved_by",
            name="uq_approvals_preview_res_approver",
        ),
        Index(
            "uq_approvals_review_active",
            "review_request_id",
            unique=True,
            postgresql_where=text("status = 'active'"),
        ),
        Index(
            "uq_approvals_review_consumed",
            "review_request_id",
            unique=True,
            postgresql_where=text("status = 'consumed'"),
        ),
        Index(
            "ix_approvals_review_created_desc",
            "review_request_id",
            text("created_at DESC"),
        ),
        Index("ix_approvals_status", "status"),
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
    review_request_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    preview_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    resolution_version: Mapped[int] = mapped_column(Integer, nullable=False)
    left_revision_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    right_revision_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    base_revision_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    result_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    approved_by: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    status: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("'active'"))
    status_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    status_changed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    merge_revision_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
