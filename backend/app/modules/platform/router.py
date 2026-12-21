"""Platform HTTP endpoints: health check (H1) and case audit log (AU1)."""

from __future__ import annotations

import base64
import ipaddress
import json
import uuid
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import check_db_connection, get_db
from app.core.errors import AppError
from app.modules.identity.models import User
from app.modules.identity.policy import CasePolicy
from app.modules.identity.router import get_current_auth
from app.modules.identity.schemas import UserRef
from app.modules.identity.service import AuthenticatedContext
from app.modules.platform.models import AuditLog

router = APIRouter(tags=["platform"])

# Defensive allow-deny filter so secrets, document contents, or sensitive paths never leak.
_SENSITIVE_DETAIL_KEYS = frozenset(
    {
        "password",
        "password_hash",
        "token",
        "token_hash",
        "secret",
        "csrf_token",
        "master_key",
        "dek",
        "wrapped_dek",
        "kek",
        "ciphertext",
        "nonce",
        "content",
        "text",
        "body",
        "quote",
        "blocks",
        "plain_text",
        "search_text",
        "file_path",
        "original_filename",
    }
)


class AuditActorUser(BaseModel):
    kind: Literal["user"] = "user"
    user: UserRef


class AuditActorSystem(BaseModel):
    kind: Literal["system"] = "system"


class AuditEventItem(BaseModel):
    id: uuid.UUID
    occurred_at: datetime
    actor: AuditActorUser | AuditActorSystem
    case_id: uuid.UUID
    action: str
    outcome: str
    entity_type: str
    entity_id: uuid.UUID | None = None
    document_id: uuid.UUID | None = None
    branch_id: uuid.UUID | None = None
    revision_id: uuid.UUID | None = None
    details: dict[str, Any]


class AuditLogResponse(BaseModel):
    items: list[AuditEventItem]
    next_cursor: str | None = None


def _client_ip(request: Request) -> str | None:
    if request.client is None or not request.client.host:
        return None
    try:
        return str(ipaddress.ip_address(request.client.host))
    except ValueError:
        return None


def _request_id(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


def _sanitize_details(raw: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    clean: dict[str, Any] = {}
    for key, val in raw.items():
        if str(key).lower() in _SENSITIVE_DETAIL_KEYS:
            continue
        if isinstance(val, dict):
            clean[key] = _sanitize_details(val)
        else:
            clean[key] = val
    return clean


def _parse_iso_ts(raw: str | None, *, field_name: str) -> datetime | None:
    if raw is None or raw.strip() == "":
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError as exc:
        raise AppError(
            status_code=422,
            code="validation_error",
            message=f"{field_name} must be a valid ISO-8601 timestamp.",
        ) from exc
    if dt.tzinfo is None:
        raise AppError(
            status_code=422,
            code="validation_error",
            message=f"{field_name} must include a timezone offset.",
        )
    return dt.astimezone(UTC)


def _encode_cursor(occurred_at: datetime, row_id: uuid.UUID) -> str:
    payload = json.dumps(
        {"t": occurred_at.astimezone(UTC).isoformat(), "i": str(row_id)},
        separators=(",", ":"),
    ).encode("utf-8")
    return base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=")


def _decode_cursor(raw: str) -> tuple[datetime, uuid.UUID]:
    try:
        padded = raw + "=" * (-len(raw) % 4)
        obj = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        dt = datetime.fromisoformat(obj["t"].replace("Z", "+00:00"))
        if dt.tzinfo is None:
            raise ValueError("naive cursor timestamp")
        rid = uuid.UUID(obj["i"])
        return dt.astimezone(UTC), rid
    except Exception as exc:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="Invalid pagination cursor.",
        ) from exc


def _escape_like(prefix: str) -> str:
    return prefix.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


@router.get("/health", summary="Liveness and PostgreSQL readiness check")
async def health_check() -> JSONResponse:
    """Return 200 ok when the database is reachable, else 503 service_unavailable."""
    if not await check_db_connection():
        raise AppError(
            status_code=503,
            code="service_unavailable",
            message="Database is unavailable.",
        )
    return JSONResponse(status_code=200, content={"status": "ok"})


@router.get(
    "/cases/{case_id}/audit",
    response_model=AuditLogResponse,
    summary="AU1: Read-only case audit log",
)
async def list_case_audit(
    case_id: str,
    request: Request,
    action: str | None = Query(default=None, max_length=120),
    outcome: str | None = Query(default=None, max_length=40),
    actor_id: str | None = Query(default=None),
    entity_type: str | None = Query(default=None, max_length=80),
    entity_id: str | None = Query(default=None),
    from_ts: str | None = Query(default=None, alias="from"),
    to_ts: str | None = Query(default=None, alias="to"),
    limit: int = Query(default=50, ge=1, le=200),
    cursor: str | None = Query(default=None),
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> AuditLogResponse:
    """Return append-only audit events for a single case (partner-only: audit.read)."""
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="audit.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="audit.list",
    )

    stmt = select(AuditLog).where(
        AuditLog.case_id == access.case.id,
        or_(AuditLog.firm_id == access.user.firm_id, AuditLog.firm_id.is_(None)),
    )

    if action and action.strip():
        escaped = _escape_like(action.strip())
        stmt = stmt.where(AuditLog.action.ilike(f"{escaped}%", escape="\\"))

    if outcome and outcome.strip():
        val = outcome.strip()
        if val not in {"success", "denied", "rejected", "duplicate", "failed"}:
            raise AppError(
                status_code=422,
                code="validation_error",
                message="Invalid outcome filter.",
            )
        stmt = stmt.where(AuditLog.outcome == val)

    if actor_id and actor_id.strip():
        try:
            actor_uuid = uuid.UUID(actor_id.strip())
        except ValueError as exc:
            raise AppError(
                status_code=422,
                code="validation_error",
                message="actor_id must be a valid UUID.",
            ) from exc
        stmt = stmt.where(AuditLog.actor_user_id == actor_uuid)

    if entity_type and entity_type.strip():
        stmt = stmt.where(AuditLog.entity_type == entity_type.strip())

    if entity_id and entity_id.strip():
        try:
            ent_uuid = uuid.UUID(entity_id.strip())
        except ValueError as exc:
            raise AppError(
                status_code=422,
                code="validation_error",
                message="entity_id must be a valid UUID.",
            ) from exc
        stmt = stmt.where(AuditLog.entity_id == ent_uuid)

    dt_from = _parse_iso_ts(from_ts, field_name="from")
    dt_to = _parse_iso_ts(to_ts, field_name="to")
    if dt_from is not None:
        stmt = stmt.where(AuditLog.occurred_at >= dt_from)
    if dt_to is not None:
        stmt = stmt.where(AuditLog.occurred_at <= dt_to)

    if cursor is not None and cursor.strip() != "":
        cur_dt, cur_id = _decode_cursor(cursor.strip())
        stmt = stmt.where(
            or_(
                AuditLog.occurred_at < cur_dt,
                and_(AuditLog.occurred_at == cur_dt, AuditLog.id < cur_id),
            )
        )

    stmt = stmt.order_by(AuditLog.occurred_at.desc(), AuditLog.id.desc()).limit(limit + 1)
    rows = list((await db.scalars(stmt)).all())

    has_more = len(rows) > limit
    page_rows = rows[:limit]

    user_ids = {r.actor_user_id for r in page_rows if r.actor_user_id is not None}
    users: dict[uuid.UUID, User] = {}
    if user_ids:
        for u in (await db.scalars(select(User).where(User.id.in_(user_ids)))).all():
            users[u.id] = u

    items: list[AuditEventItem] = []
    for r in page_rows:
        if r.actor_kind == "user" and r.actor_user_id in users:
            u = users[r.actor_user_id]
            actor: AuditActorUser | AuditActorSystem = AuditActorUser(
                user=UserRef(id=u.id, display_name=u.display_name, email=u.email)
            )
        else:
            actor = AuditActorSystem()
        assert r.case_id is not None
        items.append(
            AuditEventItem(
                id=r.id,
                occurred_at=r.occurred_at,
                actor=actor,
                case_id=r.case_id,
                action=r.action,
                outcome=r.outcome,
                entity_type=r.entity_type,
                entity_id=r.entity_id,
                document_id=r.document_id,
                branch_id=r.branch_id,
                revision_id=r.revision_id,
                details=_sanitize_details(r.details),
            )
        )

    next_cursor = (
        _encode_cursor(page_rows[-1].occurred_at, page_rows[-1].id)
        if has_more and page_rows
        else None
    )
    return AuditLogResponse(items=items, next_cursor=next_cursor)
