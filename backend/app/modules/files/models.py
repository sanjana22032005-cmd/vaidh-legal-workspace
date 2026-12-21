"""SQLAlchemy 2.0 models for files and evidence (2 core tables)."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import (
    CHAR,
    BigInteger,
    CheckConstraint,
    Computed,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    LargeBinary,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import CITEXT, JSONB, TSVECTOR, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.ids import uuid7


class SourceFile(Base):
    """One immutable row per uploaded file version (ciphertext + parsed blocks)."""

    __tablename__ = "source_files"
    __table_args__ = (
        ForeignKeyConstraint(
            ["source_group_id"],
            ["source_files.id"],
            ondelete="RESTRICT",
            name="fk_source_files_group",
        ),
        ForeignKeyConstraint(
            ["replaces_file_id", "source_group_id"],
            ["source_files.id", "source_files.source_group_id"],
            ondelete="RESTRICT",
            name="fk_source_files_replaces",
        ),
        CheckConstraint("revision_no >= 1", name="revision_no_pos"),
        CheckConstraint(
            "(revision_no = 1) = (replaces_file_id IS NULL)",
            name="rev1_replaces_null",
        ),
        CheckConstraint(
            "revision_no <> 1 OR source_group_id = id",
            name="rev1_group_eq_id",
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
        CheckConstraint(
            "media_type IN ("
            "'application/pdf',"
            "'application/vnd.openxmlformats-officedocument.wordprocessingml.document'"
            ")",
            name="media_type",
        ),
        CheckConstraint("size_bytes > 0 AND size_bytes <= 20971520", name="size_bytes"),
        CheckConstraint("sha256 ~ '^[0-9a-f]{64}$'", name="sha256_hex"),
        CheckConstraint("octet_length(nonce) = 12", name="nonce_len"),
        CheckConstraint("jsonb_typeof(blocks) = 'array'", name="blocks_array"),
        UniqueConstraint("source_group_id", "revision_no", name="uq_source_files_group_rev"),
        UniqueConstraint(
            "source_group_id",
            "replaces_file_id",
            name="uq_source_files_group_replaces",
        ),
        UniqueConstraint("id", "case_id", name="uq_source_files_id_case_id"),
        UniqueConstraint("id", "source_group_id", name="uq_source_files_id_group_id"),
        Index(
            "uq_source_files_case_source_key_rev1",
            "case_id",
            "source_key",
            unique=True,
            postgresql_where=text("revision_no = 1 AND source_key IS NOT NULL"),
        ),
        Index(
            "uq_source_files_case_folder_name_rev1",
            "case_id",
            "folder_path",
            "display_name",
            unique=True,
            postgresql_where=text("revision_no = 1"),
        ),
        Index(
            "ix_source_files_group_rev_desc",
            "source_group_id",
            text("revision_no DESC"),
        ),
        Index("ix_source_files_case_folder", "case_id", "folder_path"),
        Index(
            "ix_source_files_case_tsv_gin",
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
    source_group_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    source_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    revision_no: Mapped[int] = mapped_column(Integer, nullable=False)
    replaces_file_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    display_name: Mapped[str] = mapped_column(CITEXT, nullable=False)
    folder_path: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("''"))
    original_filename: Mapped[str] = mapped_column(Text, nullable=False)
    media_type: Mapped[str] = mapped_column(Text, nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    sha256: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    ciphertext: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    nonce: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    wrapped_dek: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    kek_id: Mapped[str] = mapped_column(Text, nullable=False)
    blocks: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
    search_text: Mapped[str] = mapped_column(Text, nullable=False)
    tsv: Mapped[str] = mapped_column(
        TSVECTOR,
        Computed("to_tsvector('simple', search_text)", persisted=True),
        nullable=False,
    )
    parser_version: Mapped[str] = mapped_column(Text, nullable=False)
    uploaded_by: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class EvidenceEntry(Base):
    """Extracted evidence values, lawyer corrections, and partner approval flags."""

    __tablename__ = "evidence_entries"
    __table_args__ = (
        ForeignKeyConstraint(
            ["source_file_id", "case_id"],
            ["source_files.id", "source_files.case_id"],
            ondelete="RESTRICT",
            name="fk_evidence_entries_source_case",
        ),
        ForeignKeyConstraint(
            ["supersedes_entry_id", "case_id", "field_key"],
            [
                "evidence_entries.id",
                "evidence_entries.case_id",
                "evidence_entries.field_key",
            ],
            ondelete="RESTRICT",
            name="fk_evidence_entries_supersedes",
        ),
        CheckConstraint(
            "field_key IN ('effective_date','liability_cap','notice_period')",
            name="field_key",
        ),
        CheckConstraint("kind IN ('extracted','correction')", name="kind"),
        CheckConstraint("value_state IN ('value','unknown')", name="value_state"),
        CheckConstraint("value_days IS NULL OR value_days >= 0", name="value_days_nonneg"),
        CheckConstraint(
            "unknown_reason IS NULL OR unknown_reason IN ('clause_absent','stated_undecided')",
            name="unknown_reason",
        ),
        CheckConstraint(
            "qualifier IS NULL OR qualifier IN ('stated','proposed')",
            name="qualifier",
        ),
        CheckConstraint("method IN ('rule','demo_ai','manual')", name="method"),
        CheckConstraint(
            "block_ordinal IS NULL OR block_ordinal >= 0",
            name="block_ordinal_nonneg",
        ),
        CheckConstraint(
            "quote_start IS NULL OR quote_start >= 0",
            name="quote_start_nonneg",
        ),
        CheckConstraint(
            "quote_end IS NULL OR quote_end >= 0",
            name="quote_end_nonneg",
        ),
        CheckConstraint(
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
            "      AND value_date IS NULL AND value_amount_minor IS NULL"
            "      AND value_currency IS NULL)"
            ")"
            ")",
            name="typed_value_shape",
        ),
        CheckConstraint(
            "("
            "kind = 'extracted' AND source_file_id IS NOT NULL "
            "AND qualifier IS NOT NULL AND extractor_version IS NOT NULL "
            "AND supersedes_entry_id IS NULL "
            "AND (block_ordinal IS NOT NULL OR value_state = 'unknown')"
            ") OR ("
            "kind = 'correction' AND note IS NOT NULL AND btrim(note) <> '' "
            "AND source_file_id IS NULL AND qualifier IS NULL AND method = 'manual'"
            ")",
            name="kind_requirements",
        ),
        CheckConstraint(
            "(quote IS NULL) = (quote_start IS NULL) "
            "AND (quote IS NULL) = (quote_end IS NULL) "
            "AND (quote_start IS NULL OR quote_end > quote_start)",
            name="quote_all_or_none",
        ),
        CheckConstraint("(approved_by IS NULL) = (approved_at IS NULL)", name="approval_pair"),
        CheckConstraint(
            "(approval_revoked_at IS NULL) = (approval_revoked_by IS NULL)",
            name="revoked_pair",
        ),
        CheckConstraint(
            "approval_revoked_at IS NULL OR approved_at IS NOT NULL",
            name="revoke_requires_approval",
        ),
        UniqueConstraint(
            "id",
            "case_id",
            "field_key",
            name="uq_evidence_entries_id_case_field",
        ),
        Index(
            "uq_evidence_entries_extracted_locator",
            "source_file_id",
            "field_key",
            "extractor_version",
            "block_ordinal",
            "quote_start",
            unique=True,
            postgresql_nulls_not_distinct=True,
            postgresql_where=text("kind = 'extracted'"),
        ),
        Index(
            "uq_evidence_entries_supersedes",
            "supersedes_entry_id",
            unique=True,
            postgresql_where=text("supersedes_entry_id IS NOT NULL"),
        ),
        Index("ix_evidence_entries_case_field", "case_id", "field_key"),
        Index("ix_evidence_entries_source_file_id", "source_file_id"),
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
    field_key: Mapped[str] = mapped_column(Text, nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    value_state: Mapped[str] = mapped_column(Text, nullable=False)
    value_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    value_amount_minor: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    value_currency: Mapped[str | None] = mapped_column(CHAR(3), nullable=True)
    value_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    unknown_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    display_text: Mapped[str] = mapped_column(Text, nullable=False)
    qualifier: Mapped[str | None] = mapped_column(Text, nullable=True)
    source_file_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    block_ordinal: Mapped[int | None] = mapped_column(Integer, nullable=True)
    quote: Mapped[str | None] = mapped_column(Text, nullable=True)
    quote_start: Mapped[int | None] = mapped_column(Integer, nullable=True)
    quote_end: Mapped[int | None] = mapped_column(Integer, nullable=True)
    method: Mapped[str] = mapped_column(Text, nullable=False)
    extractor_version: Mapped[str | None] = mapped_column(Text, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    supersedes_entry_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    approved_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=True,
    )
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    approval_revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    approval_revoked_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
