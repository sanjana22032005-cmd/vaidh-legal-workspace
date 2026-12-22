"""Platform HTTP endpoints: health check (H1) and case audit log (AU1)."""

from __future__ import annotations

import base64
import ipaddress
import json
import uuid
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import check_db_connection, get_db
from app.core.errors import AppError
from app.modules.identity.models import Case, CaseMembership, User
from app.modules.identity.policy import CasePolicy
from app.modules.identity.router import get_current_auth, require_csrf
from app.modules.identity.schemas import UserRef
from app.modules.identity.service import AuthenticatedContext
from app.modules.platform.models import AuditLog, Notification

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


# ---------------------------------------------------------------------------
# Notifications (persistent, firm/user/case scoped)
# ---------------------------------------------------------------------------

NotificationKind = Literal["review", "approval", "merge", "comment", "evidence", "access"]


class NotificationItem(BaseModel):
    id: uuid.UUID
    kind: NotificationKind
    title: str
    body: str
    case_id: uuid.UUID | None = None
    case_name: str | None = None
    created_at: datetime
    read: bool
    read_at: datetime | None = None
    target: dict[str, Any] | None = None


class NotificationListResponse(BaseModel):
    items: list[NotificationItem]
    unread_count: int
    next_cursor: str | None = None


class MarkAllReadResponse(BaseModel):
    updated: int


def _visible_notifications_clause(user: User):
    active_case_ids = select(CaseMembership.case_id).where(
        CaseMembership.user_id == user.id,
        CaseMembership.firm_id == user.firm_id,
        CaseMembership.status == "active",
    )
    return and_(
        Notification.user_id == user.id,
        Notification.firm_id == user.firm_id,
        or_(Notification.case_id.is_(None), Notification.case_id.in_(active_case_ids)),
    )


def _to_notification_item(row: Notification, case_name: str | None) -> NotificationItem:
    return NotificationItem(
        id=row.id,
        kind=row.kind,  # type: ignore[arg-type]
        title=row.title,
        body=row.body,
        case_id=row.case_id,
        case_name=case_name,
        created_at=row.created_at,
        read=row.read_at is not None,
        read_at=row.read_at,
        target=row.target,
    )


@router.get(
    "/notifications",
    response_model=NotificationListResponse,
    summary="List persistent notifications for the authenticated user",
)
async def list_notifications(
    unread_only: bool = Query(default=False),
    limit: int = Query(default=50, ge=1, le=200),
    cursor: str | None = Query(default=None),
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> NotificationListResponse:
    base_clause = _visible_notifications_clause(ctx.user)
    unread_count = int(
        (
            await db.scalar(
                select(func.count(Notification.id)).where(
                    base_clause, Notification.read_at.is_(None)
                )
            )
        )
        or 0
    )

    stmt = (
        select(Notification, Case.name.label("case_name"))
        .outerjoin(
            Case,
            and_(Case.id == Notification.case_id, Case.firm_id == ctx.user.firm_id),
        )
        .where(base_clause)
    )
    if unread_only:
        stmt = stmt.where(Notification.read_at.is_(None))
    if cursor is not None and cursor.strip() != "":
        cur_dt, cur_id = _decode_cursor(cursor.strip())
        stmt = stmt.where(
            or_(
                Notification.created_at < cur_dt,
                and_(Notification.created_at == cur_dt, Notification.id < cur_id),
            )
        )
    stmt = stmt.order_by(Notification.created_at.desc(), Notification.id.desc()).limit(limit + 1)
    rows = list((await db.execute(stmt)).all())
    has_more = len(rows) > limit
    page = rows[:limit]
    items = [_to_notification_item(r.Notification, r.case_name) for r in page]
    next_cursor = (
        _encode_cursor(page[-1].Notification.created_at, page[-1].Notification.id)
        if has_more and page
        else None
    )
    return NotificationListResponse(
        items=items, unread_count=unread_count, next_cursor=next_cursor
    )


async def _load_owned_notification(
    db: AsyncSession, *, user: User, notification_id: str
) -> tuple[Notification, str | None]:
    try:
        nid = uuid.UUID(notification_id)
    except (ValueError, TypeError) as exc:
        raise AppError(
            status_code=404, code="not_found", message="Notification not found."
        ) from exc
    row = (
        await db.execute(
            select(Notification, Case.name.label("case_name"))
            .outerjoin(
                Case,
                and_(Case.id == Notification.case_id, Case.firm_id == user.firm_id),
            )
            .where(_visible_notifications_clause(user), Notification.id == nid)
        )
    ).first()
    if row is None:
        raise AppError(status_code=404, code="not_found", message="Notification not found.")
    return row.Notification, row.case_name


@router.post(
    "/notifications/{notification_id}/read",
    response_model=NotificationItem,
    summary="Mark a notification as read",
)
async def mark_notification_read(
    notification_id: str,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> NotificationItem:
    notif, case_name = await _load_owned_notification(
        db, user=ctx.user, notification_id=notification_id
    )
    if notif.read_at is None:
        notif.read_at = datetime.now(UTC)
        await db.commit()
    return _to_notification_item(notif, case_name)


@router.post(
    "/notifications/{notification_id}/unread",
    response_model=NotificationItem,
    summary="Mark a notification as unread",
)
async def mark_notification_unread(
    notification_id: str,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> NotificationItem:
    notif, case_name = await _load_owned_notification(
        db, user=ctx.user, notification_id=notification_id
    )
    if notif.read_at is not None:
        notif.read_at = None
        await db.commit()
    return _to_notification_item(notif, case_name)


@router.post(
    "/notifications/read-all",
    response_model=MarkAllReadResponse,
    summary="Mark all visible notifications as read",
)
async def mark_all_notifications_read(
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> MarkAllReadResponse:
    now = datetime.now(UTC)
    result = await db.execute(
        update(Notification)
        .where(_visible_notifications_clause(ctx.user), Notification.read_at.is_(None))
        .values(read_at=now)
    )
    await db.commit()
    return MarkAllReadResponse(updated=int(result.rowcount or 0))


@router.delete(
    "/notifications/{notification_id}",
    status_code=204,
    summary="Delete a notification owned by the authenticated user",
)
async def delete_notification(
    notification_id: str,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> Response:
    notif, _case_name = await _load_owned_notification(
        db, user=ctx.user, notification_id=notification_id
    )
    await db.delete(notif)
    await db.commit()
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# Cross-case Recent Activity (reuses append-only audit_log with strict RBAC)
# ---------------------------------------------------------------------------

_PARTNER_ONLY_ACTIVITY_PREFIXES = ("access.", "members.", "invitations.", "audit.", "case.")
_ACTIVITY_ALLOWED_ACTIONS = frozenset(
    {
        "case.created",
        "case.updated",
        "source.uploaded",
        "document.created",
        "document.exported",
        "branch.created",
        "revision.saved",
        "revision.restored",
        "edit.conflict_resolved",
        "comment.created",
        "evidence.extracted",
        "evidence.corrected",
        "evidence.approved",
        "evidence.approval_revoked",
        "review.created",
        "review.submitted",
        "review.changes_requested",
        "review.approved",
        "review.approval_revoked",
        "review.state_changed",
        "merge.executed",
        "ai.proposal_accepted",
        "ai.proposal_rejected",
        "access.member_granted",
        "access.member_updated",
        "access.member_revoked",
    }
)
_ACTIVITY_SUMMARIES: dict[str, str] = {
    "case.created": "Created the case",
    "case.updated": "Updated case settings",
    "source.uploaded": "Uploaded a source document",
    "document.created": "Created a working document",
    "document.exported": "Exported a revision",
    "branch.created": "Created a draft branch",
    "revision.saved": "Saved a document version",
    "revision.restored": "Restored a previous version",
    "edit.conflict_resolved": "Resolved an edit conflict",
    "comment.created": "Added a comment",
    "evidence.extracted": "Extracted evidence fields",
    "evidence.corrected": "Corrected an evidence value",
    "evidence.approved": "Approved an evidence value",
    "evidence.approval_revoked": "Revoked an evidence approval",
    "review.created": "Opened a review request",
    "review.submitted": "Submitted a review request",
    "review.changes_requested": "Requested changes on a review",
    "review.approved": "Approved a review request",
    "review.approval_revoked": "Revoked a review approval",
    "review.state_changed": "Updated review state",
    "merge.executed": "Merged approved changes",
    "ai.proposal_accepted": "Accepted an AI suggestion",
    "ai.proposal_rejected": "Rejected an AI suggestion",
    "access.member_granted": "Added a member to the case",
    "access.member_updated": "Updated a member's access",
    "access.member_revoked": "Revoked a member's access",
}


class ActivityEventItem(BaseModel):
    id: uuid.UUID
    occurred_at: datetime
    case_id: uuid.UUID
    case_name: str
    actor: AuditActorUser | AuditActorSystem
    action: str
    summary: str
    outcome: str
    entity_type: str
    entity_id: uuid.UUID | None = None
    document_id: uuid.UUID | None = None
    branch_id: uuid.UUID | None = None
    revision_id: uuid.UUID | None = None
    details: dict[str, Any]


class ActivityResponse(BaseModel):
    items: list[ActivityEventItem]
    next_cursor: str | None = None


@router.get(
    "/activity",
    response_model=ActivityResponse,
    summary="Authorized cross-case recent activity derived from audit_log",
)
async def list_recent_activity(
    limit: int = Query(default=20, ge=1, le=100),
    cursor: str | None = Query(default=None),
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> ActivityResponse:
    """Return recent authorized events across cases where caller holds active membership."""
    partner_safe_actions = sorted(_ACTIVITY_ALLOWED_ACTIONS)
    non_partner_safe_actions = sorted(
        a for a in _ACTIVITY_ALLOWED_ACTIONS if not a.startswith(_PARTNER_ONLY_ACTIVITY_PREFIXES)
    )

    stmt = (
        select(
            AuditLog,
            Case.name.label("case_name"),
            CaseMembership.role.label("caller_role"),
        )
        .join(
            CaseMembership,
            and_(
                CaseMembership.case_id == AuditLog.case_id,
                CaseMembership.firm_id == ctx.user.firm_id,
                CaseMembership.user_id == ctx.user.id,
                CaseMembership.status == "active",
            ),
        )
        .join(
            Case,
            and_(Case.id == AuditLog.case_id, Case.firm_id == ctx.user.firm_id),
        )
        .where(
            AuditLog.firm_id == ctx.user.firm_id,
            AuditLog.outcome == "success",
            or_(
                and_(
                    CaseMembership.role == "partner",
                    AuditLog.action.in_(partner_safe_actions),
                ),
                and_(
                    CaseMembership.role != "partner",
                    AuditLog.action.in_(non_partner_safe_actions),
                ),
            ),
        )
    )

    if cursor is not None and cursor.strip() != "":
        cur_dt, cur_id = _decode_cursor(cursor.strip())
        stmt = stmt.where(
            or_(
                AuditLog.occurred_at < cur_dt,
                and_(AuditLog.occurred_at == cur_dt, AuditLog.id < cur_id),
            )
        )

    stmt = stmt.order_by(AuditLog.occurred_at.desc(), AuditLog.id.desc()).limit(limit + 1)
    rows = list((await db.execute(stmt)).all())
    has_more = len(rows) > limit
    page = rows[:limit]

    user_ids = {r.AuditLog.actor_user_id for r in page if r.AuditLog.actor_user_id is not None}
    users: dict[uuid.UUID, User] = {}
    if user_ids:
        for u in (
            await db.scalars(
                select(User).where(User.id.in_(user_ids), User.firm_id == ctx.user.firm_id)
            )
        ).all():
            users[u.id] = u

    items: list[ActivityEventItem] = []
    for row in page:
        log = row.AuditLog
        show_email = row.caller_role == "partner"
        if log.actor_kind == "user" and log.actor_user_id in users:
            u = users[log.actor_user_id]
            actor: AuditActorUser | AuditActorSystem = AuditActorUser(
                user=UserRef(
                    id=u.id,
                    display_name=u.display_name,
                    email=u.email if show_email else None,
                )
            )
        else:
            actor = AuditActorSystem()
        assert log.case_id is not None
        items.append(
            ActivityEventItem(
                id=log.id,
                occurred_at=log.occurred_at,
                case_id=log.case_id,
                case_name=row.case_name,
                actor=actor,
                action=log.action,
                summary=_ACTIVITY_SUMMARIES.get(log.action, log.action.replace(".", " ")),
                outcome=log.outcome,
                entity_type=log.entity_type,
                entity_id=log.entity_id,
                document_id=log.document_id,
                branch_id=log.branch_id,
                revision_id=log.revision_id,
                details=_sanitize_details(log.details),
            )
        )

    next_cursor = (
        _encode_cursor(page[-1].AuditLog.occurred_at, page[-1].AuditLog.id)
        if has_more and page
        else None
    )
    return ActivityResponse(items=items, next_cursor=next_cursor)
