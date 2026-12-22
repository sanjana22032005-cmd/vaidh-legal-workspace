"""SQLAlchemy 2.0 models for cross-cutting tables (2 core tables)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    CHAR,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    SmallInteger,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import INET, JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.ids import uuid7


class IdempotencyKey(Base):
    """Generic command response replay cache committed with its domain effect."""

    __tablename__ = "idempotency_keys"
    __table_args__ = (
        CheckConstraint(
            "char_length(idempotency_key) BETWEEN 1 AND 128",
            name="idempotency_key_len",
        ),
        CheckConstraint("request_hash ~ '^[0-9a-f]{64}$'", name="request_hash_hex"),
        UniqueConstraint(
            "user_id",
            "scope",
            "idempotency_key",
            name="uq_idempotency_keys_user_scope_key",
        ),
        Index("ix_idempotency_keys_expires_at", "expires_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid7,
        server_default=text("gen_random_uuid()"),
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    case_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("cases.id", ondelete="RESTRICT"),
        nullable=True,
    )
    scope: Mapped[str] = mapped_column(Text, nullable=False)
    idempotency_key: Mapped[str] = mapped_column(Text, nullable=False)
    request_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    response_status: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    response_body: Mapped[Any] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class AuditLog(Base):
    """Append-only audit trail attributable to actor, case, and version."""

    __tablename__ = "audit_log"
    __table_args__ = (
        CheckConstraint("actor_kind IN ('user','system')", name="actor_kind"),
        CheckConstraint(
            "(actor_kind = 'user') = (actor_user_id IS NOT NULL)",
            name="actor_user_required",
        ),
        CheckConstraint(
            "outcome IN ('success','denied','rejected','duplicate','failed')",
            name="outcome",
        ),
        CheckConstraint(
            "jsonb_typeof(details) = 'object' AND pg_column_size(details) <= 4096",
            name="details_object_size",
        ),
        Index(
            "ix_audit_log_case_occurred_desc",
            "case_id",
            text("occurred_at DESC"),
        ),
        Index(
            "ix_audit_log_entity_occurred",
            "entity_type",
            "entity_id",
            "occurred_at",
        ),
        Index(
            "ix_audit_log_actor_occurred_desc",
            "actor_user_id",
            text("occurred_at DESC"),
        ),
        Index(
            "ix_audit_log_occurred_brin",
            "occurred_at",
            postgresql_using="brin",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid7,
        server_default=text("gen_random_uuid()"),
    )
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    firm_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("firms.id", ondelete="RESTRICT"),
        nullable=True,
    )
    case_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("cases.id", ondelete="RESTRICT"),
        nullable=True,
    )
    actor_kind: Mapped[str] = mapped_column(Text, nullable=False)
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=True,
    )
    request_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    action: Mapped[str] = mapped_column(Text, nullable=False)
    outcome: Mapped[str] = mapped_column(Text, nullable=False)
    entity_type: Mapped[str] = mapped_column(Text, nullable=False)
    entity_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    document_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    branch_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    revision_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    details: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    ip: Mapped[str | None] = mapped_column(INET, nullable=True)


class Notification(Base):
    """Persistent firm- and user-scoped notification record."""

    __tablename__ = "notifications"
    __table_args__ = (
        ForeignKeyConstraint(
            ["user_id", "firm_id"],
            ["users.id", "users.firm_id"],
            ondelete="RESTRICT",
            name="fk_notifications_user_firm",
        ),
        ForeignKeyConstraint(
            ["case_id", "firm_id"],
            ["cases.id", "cases.firm_id"],
            ondelete="RESTRICT",
            name="fk_notifications_case_firm",
        ),
        CheckConstraint(
            "kind IN ('review','approval','merge','comment','evidence','access')",
            name="kind",
        ),
        CheckConstraint("char_length(title) BETWEEN 1 AND 240", name="title_len"),
        CheckConstraint("char_length(body) <= 1000", name="body_len"),
        CheckConstraint(
            "target IS NULL OR ("
            "jsonb_typeof(target) = 'object' AND pg_column_size(target) <= 2048"
            ")",
            name="target_object_size",
        ),
        Index(
            "ix_notifications_user_firm_created_desc",
            "user_id",
            "firm_id",
            text("created_at DESC"),
            text("id DESC"),
        ),
        Index(
            "ix_notifications_user_firm_unread",
            "user_id",
            "firm_id",
            postgresql_where=text("read_at IS NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid7,
        server_default=text("gen_random_uuid()"),
    )
    firm_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("firms.id", ondelete="RESTRICT"),
        nullable=False,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    case_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    target: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB(none_as_null=True), nullable=True
    )
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
