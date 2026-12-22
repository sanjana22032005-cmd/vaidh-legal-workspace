"""Evidence service (E1-E5): extraction, corrections, review table, and partner approval."""

from __future__ import annotations

import datetime as dt
import ipaddress
import uuid
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_db
from app.core.errors import AppError
from app.core.ids import uuid7
from app.modules.files.evidence_extractor import EXTRACTOR_VERSION, extract_evidence_from_blocks
from app.modules.files.models import EvidenceEntry, SourceFile
from app.modules.identity.models import User
from app.modules.identity.policy import CaseAccess, CasePolicy
from app.modules.identity.router import get_current_auth, require_csrf
from app.modules.identity.schemas import UserRef
from app.modules.identity.service import AuthenticatedContext
from app.modules.platform.service import (
    canonical_request_hash,
    lookup_idempotency_key,
    require_idempotency_key,
    store_idempotency_key,
    write_audit_event,
)

FIELD_ORDER = ("effective_date", "liability_cap", "notice_period")


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ExtractEvidenceRequest(_StrictModel):
    source_file_id: uuid.UUID


class EvidenceValueInput(_StrictModel):
    state: Literal["value", "unknown"]
    date: dt.date | None = None
    amount_minor: int | None = None
    currency: str | None = Field(default=None, min_length=3, max_length=3)
    days: int | None = Field(default=None, ge=0)
    unknown_reason: Literal["clause_absent", "stated_undecided"] | None = None


class CreateCorrectionRequest(_StrictModel):
    field_key: Literal["effective_date", "liability_cap", "notice_period"]
    value: EvidenceValueInput
    display_text: str = Field(min_length=1, max_length=200)
    note: str = Field(min_length=1, max_length=2000)
    supersedes_entry_id: uuid.UUID | None = None

    @field_validator("display_text", "note")
    @classmethod
    def validate_non_blank(cls, v: str) -> str:
        s = v.strip()
        if not s:
            raise ValueError("Field must not be empty or whitespace-only.")
        return s


class EvidenceSourceRef(BaseModel):
    source_file_id: uuid.UUID
    source_key: str | None = None
    revision_no: int
    is_latest: bool
    label: str | None = None
    block_ordinal: int | None = None
    page: int | None = None
    quote: str | None = None
    quote_start: int | None = None
    quote_end: int | None = None


class EvidenceApprovalRef(BaseModel):
    approved_by: UserRef
    approved_at: datetime


class EvidenceEntryResponse(BaseModel):
    id: uuid.UUID
    field_key: str
    kind: Literal["extracted", "correction"]
    value: dict[str, Any]
    display_text: str
    qualifier: Literal["stated", "proposed"] | None = None
    source: EvidenceSourceRef | None = None
    note: str | None = None
    created_by: UserRef
    supersedes_entry_id: uuid.UUID | None = None
    approval: EvidenceApprovalRef | None = None
    created_at: datetime


class EvidenceFieldGroup(BaseModel):
    field_key: str
    status: Literal["single", "conflict", "unknown"]
    entries: list[EvidenceEntryResponse]


class EvidenceTableResponse(BaseModel):
    fields: list[EvidenceFieldGroup]


class ExtractEvidenceResponse(BaseModel):
    created: list[EvidenceEntryResponse]
    already_present: int


def _user_ref(user: User, *, show_email: bool) -> UserRef:
    return UserRef(
        id=user.id, display_name=user.display_name, email=user.email if show_email else None
    )


def _value_dict(entry: EvidenceEntry) -> dict[str, Any]:
    if entry.value_state == "unknown":
        return {"state": "unknown", "unknown_reason": entry.unknown_reason}
    if entry.field_key == "effective_date":
        return {
            "state": "value",
            "date": entry.value_date.isoformat() if entry.value_date else None,
        }
    if entry.field_key == "liability_cap":
        return {
            "state": "value",
            "amount_minor": entry.value_amount_minor,
            "currency": entry.value_currency,
        }
    return {"state": "value", "days": entry.value_days}


def _value_signature(entry: EvidenceEntry) -> tuple[Any, ...]:
    if entry.value_state == "unknown":
        return ("unknown",)
    if entry.field_key == "effective_date":
        return ("value", entry.value_date)
    if entry.field_key == "liability_cap":
        return ("value", entry.value_amount_minor, entry.value_currency)
    return ("value", entry.value_days)


def _build_entry_response(
    entry: EvidenceEntry,
    *,
    creator: User,
    approver: User | None,
    sf_meta: Any | None,
    sf_is_latest: bool,
    show_email: bool,
) -> EvidenceEntryResponse:
    source_ref = None
    if entry.kind == "extracted" and sf_meta is not None:
        page = None
        if entry.block_ordinal is not None and sf_meta.blocks:
            for b in sf_meta.blocks:
                if b.get("ordinal") == entry.block_ordinal:
                    page = b.get("page")
                    break
        source_ref = EvidenceSourceRef(
            source_file_id=sf_meta.id,
            source_key=sf_meta.source_key,
            revision_no=sf_meta.revision_no,
            is_latest=sf_is_latest,
            label=None if sf_is_latest else "Older version",
            block_ordinal=entry.block_ordinal,
            page=page,
            quote=entry.quote,
            quote_start=entry.quote_start,
            quote_end=entry.quote_end,
        )

    approval_ref = None
    if (
        entry.approved_by is not None
        and entry.approved_at is not None
        and entry.approval_revoked_at is None
    ):
        assert approver is not None
        approval_ref = EvidenceApprovalRef(
            approved_by=_user_ref(approver, show_email=show_email),
            approved_at=entry.approved_at,
        )

    return EvidenceEntryResponse(
        id=entry.id,
        field_key=entry.field_key,
        kind=entry.kind,  # type: ignore[arg-type]
        value=_value_dict(entry),
        display_text=entry.display_text,
        qualifier=entry.qualifier,  # type: ignore[arg-type]
        source=source_ref,
        note=entry.note,
        created_by=_user_ref(creator, show_email=show_email),
        supersedes_entry_id=entry.supersedes_entry_id,
        approval=approval_ref,
        created_at=entry.created_at,
    )


async def _load_entry_response(
    session: AsyncSession, *, entry: EvidenceEntry, access: CaseAccess
) -> EvidenceEntryResponse:
    creator = await session.get(User, entry.created_by)
    assert creator is not None
    approver = (
        await session.get(User, entry.approved_by)
        if entry.approved_by is not None and entry.approval_revoked_at is None
        else None
    )
    sf_meta = None
    sf_is_latest = True
    if entry.source_file_id is not None:
        sf_meta = (
            await session.execute(
                select(
                    SourceFile.id,
                    SourceFile.source_group_id,
                    SourceFile.source_key,
                    SourceFile.revision_no,
                    SourceFile.blocks,
                ).where(SourceFile.id == entry.source_file_id, SourceFile.case_id == access.case.id)
            )
        ).first()
        if sf_meta is not None:
            max_rev = await session.scalar(
                select(func.max(SourceFile.revision_no)).where(
                    SourceFile.case_id == access.case.id,
                    SourceFile.source_group_id == sf_meta.source_group_id,
                )
            )
            sf_is_latest = max_rev == sf_meta.revision_no
    return _build_entry_response(
        entry,
        creator=creator,
        approver=approver,
        sf_meta=sf_meta,
        sf_is_latest=sf_is_latest,
        show_email=access.role == "partner",
    )


async def get_evidence_table(
    session: AsyncSession, *, access: CaseAccess
) -> EvidenceTableResponse:
    """E1: Return per-field evidence entries with derived single/conflict/unknown status."""
    entries = list(
        (
            await session.scalars(
                select(EvidenceEntry)
                .where(EvidenceEntry.case_id == access.case.id)
                .order_by(EvidenceEntry.created_at.asc(), EvidenceEntry.id.asc())
            )
        ).all()
    )

    superseded_ids = {e.supersedes_entry_id for e in entries if e.supersedes_entry_id is not None}
    user_ids = {e.created_by for e in entries} | {e.approved_by for e in entries if e.approved_by}
    users: dict[uuid.UUID, User] = {}
    if user_ids:
        for u in (await session.scalars(select(User).where(User.id.in_(user_ids)))).all():
            users[u.id] = u

    sf_ids = {e.source_file_id for e in entries if e.source_file_id is not None}
    sf_map: dict[uuid.UUID, Any] = {}
    group_max: dict[uuid.UUID, int] = {}
    if sf_ids:
        sf_rows = (
            await session.execute(
                select(
                    SourceFile.id,
                    SourceFile.source_group_id,
                    SourceFile.source_key,
                    SourceFile.revision_no,
                    SourceFile.blocks,
                ).where(SourceFile.case_id == access.case.id, SourceFile.id.in_(sf_ids))
            )
        ).all()
        for r in sf_rows:
            sf_map[r.id] = r
        group_ids = {r.source_group_id for r in sf_rows}
        if group_ids:
            max_rows = (
                await session.execute(
                    select(SourceFile.source_group_id, func.max(SourceFile.revision_no))
                    .where(
                        SourceFile.case_id == access.case.id,
                        SourceFile.source_group_id.in_(group_ids),
                    )
                    .group_by(SourceFile.source_group_id)
                )
            ).all()
            group_max = {gid: int(mrev) for gid, mrev in max_rows}

    by_field: dict[str, list[EvidenceEntry]] = {k: [] for k in FIELD_ORDER}
    for e in entries:
        by_field.setdefault(e.field_key, []).append(e)

    show_email = access.role == "partner"
    groups: list[EvidenceFieldGroup] = []
    for field_key in FIELD_ORDER:
        fentries = by_field.get(field_key, [])
        if not fentries:
            continue
        active_entries = [e for e in fentries if e.id not in superseded_ids]
        known_sigs = {_value_signature(e) for e in active_entries if e.value_state == "value"}
        if not known_sigs:
            status: Literal["single", "conflict", "unknown"] = "unknown"
        elif len(known_sigs) > 1:
            status = "conflict"
        else:
            status = "single"

        serialized = []
        for e in fentries:
            sf_meta = sf_map.get(e.source_file_id) if e.source_file_id else None
            sf_latest = (
                sf_meta is not None
                and group_max.get(sf_meta.source_group_id) == sf_meta.revision_no
            )
            approver = (
                users.get(e.approved_by)
                if e.approved_by and e.approval_revoked_at is None
                else None
            )
            serialized.append(
                _build_entry_response(
                    e,
                    creator=users[e.created_by],
                    approver=approver,
                    sf_meta=sf_meta,
                    sf_is_latest=sf_latest,
                    show_email=show_email,
                )
            )
        groups.append(EvidenceFieldGroup(field_key=field_key, status=status, entries=serialized))

    return EvidenceTableResponse(fields=groups)


async def extract_evidence(
    session: AsyncSession,
    *,
    access: CaseAccess,
    payload: ExtractEvidenceRequest,
    request_id: str | None,
    ip: str | None,
) -> ExtractEvidenceResponse:
    """E2: Run deterministic extractors on one source file version (idempotent)."""
    sf_row = (
        await session.execute(
            select(
                SourceFile.id,
                SourceFile.source_group_id,
                SourceFile.source_key,
                SourceFile.revision_no,
                SourceFile.blocks,
            ).where(
                SourceFile.case_id == access.case.id,
                SourceFile.id == payload.source_file_id,
            )
        )
    ).first()
    if sf_row is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")

    candidates = extract_evidence_from_blocks(sf_row.blocks or [])
    created_entries: list[EvidenceEntry] = []
    already_present = 0

    for cand in candidates:
        entry_id = uuid7()
        stmt = (
            pg_insert(EvidenceEntry)
            .values(
                id=entry_id,
                case_id=access.case.id,
                field_key=cand.field_key,
                kind="extracted",
                value_state=cand.value_state,
                value_date=cand.value_date,
                value_amount_minor=cand.value_amount_minor,
                value_currency=cand.value_currency,
                value_days=cand.value_days,
                unknown_reason=cand.unknown_reason,
                display_text=cand.display_text,
                qualifier=cand.qualifier,
                source_file_id=sf_row.id,
                block_ordinal=cand.block_ordinal,
                quote=cand.quote,
                quote_start=cand.quote_start,
                quote_end=cand.quote_end,
                method="rule",
                extractor_version=EXTRACTOR_VERSION,
                created_by=access.user.id,
            )
            .on_conflict_do_nothing(
                index_elements=[
                    EvidenceEntry.source_file_id,
                    EvidenceEntry.field_key,
                    EvidenceEntry.extractor_version,
                    EvidenceEntry.block_ordinal,
                    EvidenceEntry.quote_start,
                ],
                index_where=text("kind = 'extracted'"),
            )
        )
        res = await session.execute(stmt)
        if res.rowcount == 1:
            created = await session.get(EvidenceEntry, entry_id)
            assert created is not None
            created_entries.append(created)
        else:
            already_present += 1

    await write_audit_event(
        session,
        action="evidence.extracted",
        outcome="success",
        entity_type="source_file",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=sf_row.id,
        request_id=request_id,
        details={"created": len(created_entries), "already_present": already_present},
        ip=ip,
    )
    await session.commit()

    max_rev = await session.scalar(
        select(func.max(SourceFile.revision_no)).where(
            SourceFile.case_id == access.case.id,
            SourceFile.source_group_id == sf_row.source_group_id,
        )
    )
    sf_latest = max_rev == sf_row.revision_no
    show_email = access.role == "partner"
    created_resp = [
        _build_entry_response(
            e,
            creator=access.user,
            approver=None,
            sf_meta=sf_row,
            sf_is_latest=sf_latest,
            show_email=show_email,
        )
        for e in created_entries
    ]
    return ExtractEvidenceResponse(created=created_resp, already_present=already_present)


async def create_correction(
    session: AsyncSession,
    *,
    access: CaseAccess,
    payload: CreateCorrectionRequest,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    """E3: Add a lawyer correction (separate from extracted values and NOT an approval)."""
    scope = f"case.{access.case.id}.evidence.correction"
    req_hash = canonical_request_hash(payload.model_dump(mode="json"))

    replay = await lookup_idempotency_key(
        session,
        user_id=access.user.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
    )
    if replay is not None:
        status_code, body = replay
        return body, status_code, True

    v = payload.value
    value_date = value_amount_minor = value_currency = value_days = unknown_reason = None
    if v.state == "unknown":
        if v.unknown_reason is None:
            raise AppError(
                status_code=422,
                code="validation_error",
                message="unknown_reason is required when state is 'unknown'.",
            )
        unknown_reason = v.unknown_reason
    else:
        if payload.field_key == "effective_date":
            if (
                v.date is None
                or v.amount_minor is not None
                or v.currency is not None
                or v.days is not None
            ):
                raise AppError(
                    status_code=422,
                    code="validation_error",
                    message="effective_date requires only 'date'.",
                )
            value_date = v.date
        elif payload.field_key == "liability_cap":
            if (
                v.amount_minor is None
                or v.currency is None
                or v.date is not None
                or v.days is not None
            ):
                raise AppError(
                    status_code=422,
                    code="validation_error",
                    message="liability_cap requires 'amount_minor' and 'currency'.",
                )
            value_amount_minor = v.amount_minor
            value_currency = v.currency.upper()
        else:
            if (
                v.days is None
                or v.date is not None
                or v.amount_minor is not None
                or v.currency is not None
            ):
                raise AppError(
                    status_code=422,
                    code="validation_error",
                    message="notice_period requires only 'days'.",
                )
            value_days = v.days

    if payload.supersedes_entry_id is not None:
        target = await session.scalar(
            select(EvidenceEntry).where(
                EvidenceEntry.id == payload.supersedes_entry_id,
                EvidenceEntry.case_id == access.case.id,
                EvidenceEntry.field_key == payload.field_key,
            )
        )
        if target is None:
            raise AppError(status_code=404, code="not_found", message="Resource not found.")
        already = await session.scalar(
            select(EvidenceEntry.id).where(
                EvidenceEntry.supersedes_entry_id == payload.supersedes_entry_id
            )
        )
        if already is not None:
            raise AppError(
                status_code=409,
                code="name_conflict",
                message="That entry has already been superseded.",
                details={"current_entry_id": str(already)},
            )

    entry = EvidenceEntry(
        id=uuid7(),
        case_id=access.case.id,
        field_key=payload.field_key,
        kind="correction",
        value_state=v.state,
        value_date=value_date,
        value_amount_minor=value_amount_minor,
        value_currency=value_currency,
        value_days=value_days,
        unknown_reason=unknown_reason,
        display_text=payload.display_text,
        qualifier=None,
        source_file_id=None,
        block_ordinal=None,
        quote=None,
        quote_start=None,
        quote_end=None,
        method="manual",
        extractor_version=None,
        note=payload.note,
        created_by=access.user.id,
        supersedes_entry_id=payload.supersedes_entry_id,
    )
    session.add(entry)
    await session.flush()

    body = (await _load_entry_response(session, entry=entry, access=access)).model_dump(mode="json")
    await write_audit_event(
        session,
        action="evidence.corrected",
        outcome="success",
        entity_type="evidence_entry",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=entry.id,
        request_id=request_id,
        details={"field_key": entry.field_key, "value_state": entry.value_state},
        ip=ip,
    )
    from app.modules.platform.service import notify_case_members

    await notify_case_members(
        session,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        actor_user_id=access.user.id,
        roles={"partner"},
        kind="evidence",
        title=f"{access.user.display_name} corrected an evidence value",
        body=f"Field '{entry.field_key}' has a corrected value awaiting approval.",
        target={
            "type": "evidence",
            "caseId": str(access.case.id),
            "entryId": str(entry.id),
        },
    )
    concurrent_replay = await store_idempotency_key(
        session,
        user_id=access.user.id,
        case_id=access.case.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
        response_status=201,
        response_body=body,
    )
    if concurrent_replay is not None:
        await session.rollback()
        r_status, r_body = concurrent_replay
        return r_body, r_status, True

    await session.commit()
    return body, 201, False


async def approve_evidence_entry(
    session: AsyncSession,
    *,
    access: CaseAccess,
    entry_id: str,
    request_id: str | None,
    ip: str | None,
) -> EvidenceEntryResponse:
    parsed_id = CasePolicy.parse_uuid_or_404(entry_id)
    entry = await session.scalar(
        select(EvidenceEntry)
        .where(EvidenceEntry.id == parsed_id, EvidenceEntry.case_id == access.case.id)
        .with_for_update()
    )
    if entry is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    if entry.approved_at is not None:
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="This evidence entry has already been approved.",
        )
    entry.approved_by = access.user.id
    entry.approved_at = datetime.now(UTC)
    await session.flush()
    await write_audit_event(
        session,
        action="evidence.approved",
        outcome="success",
        entity_type="evidence_entry",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=entry.id,
        request_id=request_id,
        details={"field_key": entry.field_key},
        ip=ip,
    )
    from app.modules.platform.service import notify_case_members

    await notify_case_members(
        session,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        actor_user_id=access.user.id,
        kind="evidence",
        title=f"{access.user.display_name} approved an evidence value",
        body=f"Field '{entry.field_key}' has been approved.",
        target={
            "type": "evidence",
            "caseId": str(access.case.id),
            "entryId": str(entry.id),
        },
    )
    await session.commit()
    return await _load_entry_response(session, entry=entry, access=access)


async def revoke_evidence_approval(
    session: AsyncSession,
    *,
    access: CaseAccess,
    entry_id: str,
    request_id: str | None,
    ip: str | None,
) -> EvidenceEntryResponse:
    parsed_id = CasePolicy.parse_uuid_or_404(entry_id)
    entry = await session.scalar(
        select(EvidenceEntry)
        .where(EvidenceEntry.id == parsed_id, EvidenceEntry.case_id == access.case.id)
        .with_for_update()
    )
    if entry is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    if entry.approved_at is None or entry.approval_revoked_at is not None:
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="This evidence entry does not have an active approval to revoke.",
        )
    entry.approval_revoked_at = datetime.now(UTC)
    entry.approval_revoked_by = access.user.id
    await session.flush()
    await write_audit_event(
        session,
        action="evidence.approval_revoked",
        outcome="success",
        entity_type="evidence_entry",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=entry.id,
        request_id=request_id,
        details={"field_key": entry.field_key},
        ip=ip,
    )
    await session.commit()
    return await _load_entry_response(session, entry=entry, access=access)


# ---------------------------------------------------------------------------
# Router (E1 - E5)
# ---------------------------------------------------------------------------

evidence_router = APIRouter(prefix="/cases/{case_id}/evidence", tags=["evidence"])


def _client_ip(request: Request) -> str | None:
    if request.client is None or not request.client.host:
        return None
    try:
        return str(ipaddress.ip_address(request.client.host))
    except ValueError:
        return None


def _request_id(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


@evidence_router.get("", response_model=EvidenceTableResponse, summary="E1: Evidence review table")
async def get_evidence_endpoint(
    case_id: str,
    request: Request,
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> EvidenceTableResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="evidence.list",
    )
    return await get_evidence_table(db, access=access)


@evidence_router.post(
    "/extract",
    response_model=ExtractEvidenceResponse,
    summary="E2: Run deterministic evidence extractors",
)
async def extract_evidence_endpoint(
    case_id: str,
    payload: ExtractEvidenceRequest,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> ExtractEvidenceResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="evidence.correct",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="evidence.extract",
    )
    return await extract_evidence(
        db,
        access=access,
        payload=payload,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )


@evidence_router.post("/corrections", status_code=201, summary="E3: Add lawyer evidence correction")
async def create_correction_endpoint(
    case_id: str,
    payload: CreateCorrectionRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="evidence.correct",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="evidence.correct",
    )
    key = require_idempotency_key(idempotency_key)
    body, status_code, is_replay = await create_correction(
        db,
        access=access,
        payload=payload,
        idempotency_key=key,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"Idempotent-Replay": "true"} if is_replay else {}
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@evidence_router.post(
    "/entries/{entry_id}/approve",
    response_model=EvidenceEntryResponse,
    summary="E4: Partner approves specific evidence value",
)
async def approve_evidence_endpoint(
    case_id: str,
    entry_id: str,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> EvidenceEntryResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="evidence.approve",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="evidence.approve",
    )
    return await approve_evidence_entry(
        db,
        access=access,
        entry_id=entry_id,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )


@evidence_router.post(
    "/entries/{entry_id}/revoke-approval",
    response_model=EvidenceEntryResponse,
    summary="E5: Partner revokes evidence value approval",
)
async def revoke_evidence_approval_endpoint(
    case_id: str,
    entry_id: str,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> EvidenceEntryResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="evidence.approve",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="evidence.revoke_approval",
    )
    return await revoke_evidence_approval(
        db,
        access=access,
        entry_id=entry_id,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
