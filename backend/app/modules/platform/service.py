"""Platform service helpers: audit logging and transactional idempotency keys."""

from __future__ import annotations

import hashlib
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.ids import uuid7
from app.modules.platform.models import AuditLog, IdempotencyKey, Notification

# Maximum JSON payload size enforced by ck_audit_log_details_object_size (4 kB).
_SAFE_DETAIL_KEY_LIMIT = 4096


def canonical_request_hash(payload: Any) -> str:
    """Compute a deterministic SHA-256 hex digest of a JSON-serialisable request body."""
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str).encode(
        "utf-8"
    )
    return hashlib.sha256(encoded).hexdigest()


def parse_uuid_or_none(value: str | None) -> uuid.UUID | None:
    if not value:
        return None
    try:
        return uuid.UUID(value)
    except (ValueError, TypeError):
        return None


async def write_audit_event(
    session: AsyncSession,
    *,
    action: str,
    outcome: str,
    entity_type: str,
    actor_user_id: uuid.UUID | None = None,
    actor_kind: str = "user",
    firm_id: uuid.UUID | None = None,
    case_id: uuid.UUID | None = None,
    request_id: str | None = None,
    entity_id: uuid.UUID | None = None,
    document_id: uuid.UUID | None = None,
    branch_id: uuid.UUID | None = None,
    revision_id: uuid.UUID | None = None,
    details: dict[str, Any] | None = None,
    ip: str | None = None,
) -> AuditLog:
    """Append an audit_log entry with allowlisted metadata only (never document text/secrets)."""
    resolved_actor_kind = actor_kind if actor_user_id is not None else "system"
    if resolved_actor_kind == "system":
        actor_user_id = None

    safe_details = dict(details or {})
    if len(json.dumps(safe_details, default=str).encode("utf-8")) > _SAFE_DETAIL_KEY_LIMIT:
        safe_details = {"truncated": True}

    entry = AuditLog(
        id=uuid7(),
        firm_id=firm_id,
        case_id=case_id,
        actor_kind=resolved_actor_kind,
        actor_user_id=actor_user_id,
        request_id=parse_uuid_or_none(request_id),
        action=action,
        outcome=outcome,
        entity_type=entity_type,
        entity_id=entity_id,
        document_id=document_id,
        branch_id=branch_id,
        revision_id=revision_id,
        details=safe_details,
        ip=ip,
    )
    session.add(entry)
    return entry


async def create_notification(
    session: AsyncSession,
    *,
    firm_id: uuid.UUID,
    user_id: uuid.UUID,
    kind: str,
    title: str,
    body: str,
    case_id: uuid.UUID | None = None,
    target: dict[str, Any] | None = None,
) -> Notification:
    """Persist a single firm- and user-scoped notification inside the current transaction."""
    row = Notification(
        id=uuid7(),
        firm_id=firm_id,
        user_id=user_id,
        case_id=case_id,
        kind=kind,
        title=title.strip()[:240] or "Update",
        body=body.strip()[:1000],
        target=target,
    )
    session.add(row)
    return row


async def notify_case_members(
    session: AsyncSession,
    *,
    firm_id: uuid.UUID,
    case_id: uuid.UUID,
    kind: str,
    title: str,
    body: str,
    actor_user_id: uuid.UUID | None = None,
    roles: set[str] | None = None,
    target: dict[str, Any] | None = None,
) -> int:
    """Create notifications for active members of a case (same firm, excluding actor)."""
    from app.modules.identity.models import CaseMembership

    stmt = select(CaseMembership.user_id).where(
        CaseMembership.case_id == case_id,
        CaseMembership.firm_id == firm_id,
        CaseMembership.status == "active",
    )
    if roles:
        stmt = stmt.where(CaseMembership.role.in_(sorted(roles)))
    recipient_ids = list((await session.scalars(stmt)).all())
    created = 0
    for uid in recipient_ids:
        if actor_user_id is not None and uid == actor_user_id:
            continue
        await create_notification(
            session,
            firm_id=firm_id,
            user_id=uid,
            case_id=case_id,
            kind=kind,
            title=title,
            body=body,
            target=target,
        )
        created += 1
    return created


def require_idempotency_key(raw_key: str | None) -> str:
    """Validate mandatory Idempotency-Key header (1..128 chars)."""
    if raw_key is None or not raw_key.strip():
        raise AppError(
            status_code=400,
            code="idempotency_key_required",
            message="Idempotency-Key header is required for this endpoint.",
        )
    key = raw_key.strip()
    if len(key) > 128:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="Idempotency-Key must be at most 128 characters.",
        )
    return key


async def lookup_idempotency_key(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    scope: str,
    idempotency_key: str,
    request_hash: str,
) -> tuple[int, Any] | None:
    """Return stored (status, body) on replay, raise 422 on body mismatch, else None."""
    existing = await session.scalar(
        select(IdempotencyKey).where(
            IdempotencyKey.user_id == user_id,
            IdempotencyKey.scope == scope,
            IdempotencyKey.idempotency_key == idempotency_key,
        )
    )
    if existing is None:
        return None
    if existing.expires_at <= datetime.now(UTC):
        return None
    if existing.request_hash != request_hash:
        raise AppError(
            status_code=422,
            code="idempotency_key_reuse",
            message="Idempotency-Key was already used with a different request body.",
        )
    return int(existing.response_status), existing.response_body


async def store_idempotency_key(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    case_id: uuid.UUID | None,
    scope: str,
    idempotency_key: str,
    request_hash: str,
    response_status: int,
    response_body: Any,
    ttl_days: int = 7,
) -> tuple[int, Any] | None:
    """Insert an idempotency key row inside the same transaction as its domain effect.

    Returns the previously stored ``(status, body)`` if a concurrent duplicate won the race,
    or ``None`` when this transaction inserted the key.
    """
    now = datetime.now(UTC)
    row = IdempotencyKey(
        id=uuid7(),
        user_id=user_id,
        case_id=case_id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=request_hash,
        response_status=response_status,
        response_body=response_body,
        created_at=now,
        expires_at=now + timedelta(days=ttl_days),
    )
    try:
        async with session.begin_nested():
            session.add(row)
            await session.flush()
        return None
    except IntegrityError:
        existing = await lookup_idempotency_key(
            session,
            user_id=user_id,
            scope=scope,
            idempotency_key=idempotency_key,
            request_hash=request_hash,
        )
        if existing is None:
            raise
        return existing
