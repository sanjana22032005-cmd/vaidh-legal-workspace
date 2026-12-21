"""Business logic, gate checks, provider execution, and atomic accept for AI1-AI12."""

from __future__ import annotations

import hashlib
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.errors import AppError
from app.core.ids import uuid7
from app.core.rate_limit import rate_limiter
from app.modules.ai.models import AiReply, AiRequest, CaseContextItem
from app.modules.ai.providers import (
    AiInput,
    AiOutput,
    AIProviderError,
    get_ai_provider,
)
from app.modules.ai.schemas import (
    AcceptAiProposalBody,
    AiProposalResponse,
    AiRequestListResponse,
    AiRequestResponse,
    AiStatusResponse,
    ContextItemListResponse,
    ContextItemResponse,
    ContextSourceRef,
    CreateAiRequestBody,
    CreateContextItemBody,
    DemoControlBody,
    RejectAiProposalBody,
    UpdateContextItemBody,
)
from app.modules.documents.blocks import (
    blocks_plain_text,
    clone_blocks,
    compute_content_hash,
    extract_block_ids,
    strip_rev,
)
from app.modules.documents.models import Branch, Revision
from app.modules.documents.service import (
    _branch_response,
    _get_branch_or_404,
    _get_doc_or_404,
    _next_revision_no,
    _rev_summary,
    _supersede_branch_approvals,
)
from app.modules.files.models import SourceFile
from app.modules.identity.models import Case, CaseMembership
from app.modules.identity.policy import ROLE_PERMISSIONS, CaseAccess
from app.modules.platform.service import (
    canonical_request_hash,
    lookup_idempotency_key,
    store_idempotency_key,
    write_audit_event,
)

# Scenarios that intentionally pause at status="running" until AI12 triggers delivery.
_DELAYED_SCENARIOS = frozenset({"DELAYED_RESULT", "CANCELLED", "ACCESS_REMOVED", "CONTEXT_REMOVED"})

_AI_WORKFLOWS = [
    "rewrite",
    "summarize",
    "explain",
    "draft",
    "suggest",
    "fix_grammar",
    "improve_clarity",
    "change_tone",
]
_GEMINI_PRIVACY_NOTICE = (
    "Google AI Studio Free Tier prompts and outputs may be reviewed by Google and used to "
    "improve models. Use synthetic test documents only unless running on a paid tier with "
    "zero-training terms."
)


def _sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _block_plain_text(block: dict[str, Any]) -> str:
    return "".join(str(r.get("text", "")) for r in (block.get("runs") or []))


def _require_ai_enabled(case: Case) -> None:
    if case.restricted or not case.ai_enabled:
        raise AppError(
            status_code=409,
            code="ai_disabled",
            message="AI assistance is disabled for this case.",
        )


def _replace_block_span(
    block: dict[str, Any], start: int, end: int, replacement: str
) -> dict[str, Any]:
    """Replace [start:end] inside block plain text while preserving block metadata."""
    plain = _block_plain_text(block)
    updated_text = plain[:start] + replacement + plain[end:]
    new_block = dict(block)
    new_block["runs"] = [{"text": updated_text, "bold": False, "italic": False}]
    new_block["rev"] = int(block.get("rev", 1)) + 1
    return new_block


def _context_item_response(row: CaseContextItem) -> ContextItemResponse:
    source = None
    if row.source_file_id is not None and row.source_block_ordinal is not None:
        source = ContextSourceRef(
            source_file_id=row.source_file_id,
            block_ordinal=row.source_block_ordinal,
            quote=row.source_quote or "",
        )
    return ContextItemResponse(
        id=row.id,
        kind=row.kind,
        title=row.title,
        body=row.body,
        version=row.version,
        source=source,
        updated_at=row.updated_at,
    )


def _proposal_response(reply: AiReply | None) -> AiProposalResponse | None:
    if reply is None or reply.proposal_status is None:
        return None
    return AiProposalResponse(
        id=reply.id,
        attempt_no=reply.attempt_no,
        provider_reply_id=reply.provider_reply_id,
        delivery_count=reply.delivery_count,
        disposition=reply.disposition,
        proposed_text=reply.proposed_text,
        source_refs=reply.source_refs or [],
        proposal_status=reply.proposal_status,
        stale_reason=reply.stale_reason,
        reject_reason=reply.reject_reason,
        applied_revision_id=reply.applied_revision_id,
        decided_at=reply.decided_at,
        created_at=reply.created_at,
    )


def _request_response(req: AiRequest, reply: AiReply | None) -> AiRequestResponse:
    return AiRequestResponse(
        id=req.id,
        case_id=req.case_id,
        document_id=req.document_id,
        branch_id=req.branch_id,
        requested_by=req.requested_by,
        input_revision_id=req.input_revision_id,
        input_working_version=req.input_working_version,
        selection_block_id=req.selection_block_id,
        selection_start=req.selection_start,
        selection_end=req.selection_end,
        selection_text=req.selection_text,
        selection_text_hash=req.selection_text_hash,
        instruction=req.instruction,
        action_type=req.action_type,
        provider_key=req.provider_key,
        model_name=req.model_name,
        demo_scenario=req.demo_scenario,
        status=req.status,
        progress=req.progress,
        attempt_no=req.attempt_no,
        context_snapshot=req.context_snapshot or [],
        failure_code=req.failure_code,
        failure_message=req.failure_message,
        proposal=_proposal_response(reply),
        created_at=req.created_at,
        updated_at=req.updated_at,
        finished_at=req.finished_at,
        cancelled_at=req.cancelled_at,
    )


async def _latest_proposal_reply(session: AsyncSession, request_id: uuid.UUID) -> AiReply | None:
    return await session.scalar(
        select(AiReply)
        .where(AiReply.request_id == request_id, AiReply.proposal_status.is_not(None))
        .order_by(AiReply.created_at.desc())
        .limit(1)
    )


async def _get_request_or_404(
    session: AsyncSession,
    *,
    access: CaseAccess,
    request_id: str | uuid.UUID,
    for_update: bool = False,
) -> AiRequest:
    rid = (
        request_id
        if isinstance(request_id, uuid.UUID)
        else _parse_uuid_or_404(request_id)
    )
    stmt = select(AiRequest).where(AiRequest.id == rid, AiRequest.case_id == access.case.id)
    if for_update:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    req = await session.scalar(stmt)
    if req is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    if access.role != "partner" and req.requested_by != access.user.id:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    return req


def _parse_uuid_or_404(raw: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw)
    except (ValueError, TypeError) as exc:
        raise AppError(status_code=404, code="not_found", message="Resource not found.") from exc


async def _build_context_snapshot(
    session: AsyncSession, *, case_id: uuid.UUID, item_ids: list[uuid.UUID]
) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    if not item_ids:
        return [], []
    unique_ids = list(dict.fromkeys(item_ids))
    rows = (
        await session.scalars(
            select(CaseContextItem).where(
                CaseContextItem.case_id == case_id,
                CaseContextItem.id.in_(unique_ids),
                CaseContextItem.deleted_at.is_(None),
            )
        )
    ).all()
    if len(rows) != len(unique_ids):
        raise AppError(
            status_code=404,
            code="not_found",
            message="One or more context items were not found in this case.",
        )
    by_id = {r.id: r for r in rows}
    snapshot: list[dict[str, Any]] = []
    provider_items: list[dict[str, str]] = []
    for iid in unique_ids:
        row = by_id[iid]
        snapshot.append(
            {
                "item_id": str(row.id),
                "version": row.version,
                "body_hash": _sha256_hex(row.body),
            }
        )
        provider_items.append({"kind": row.kind, "title": row.title, "body": row.body})
    return snapshot, provider_items


async def _context_still_matches(
    session: AsyncSession, *, case_id: uuid.UUID, snapshot: list[dict[str, Any]]
) -> bool:
    if not snapshot:
        return True
    ids = [uuid.UUID(s["item_id"]) for s in snapshot]
    rows = (
        await session.scalars(
            select(CaseContextItem).where(
                CaseContextItem.case_id == case_id,
                CaseContextItem.id.in_(ids),
            )
        )
    ).all()
    by_id = {str(r.id): r for r in rows}
    for entry in snapshot:
        row = by_id.get(entry["item_id"])
        if row is None or row.deleted_at is not None or row.version != entry["version"]:
            return False
    return True


def _extract_selection_from_branch(
    branch: Branch, *, block_id: uuid.UUID, start: int, end: int
) -> tuple[dict[str, Any] | None, str | None, str | None]:
    target_id = str(block_id)
    block = next(
        (b for b in (branch.working_content or []) if b.get("block_id") == target_id), None
    )
    if block is None:
        return None, None, None
    plain = _block_plain_text(block)
    if start < 0 or end > len(plain) or end <= start:
        return block, None, None
    excerpt = plain[start:end]
    return block, excerpt, _sha256_hex(excerpt)


async def get_ai_status(access: CaseAccess) -> AiStatusResponse:
    """Return non-secret active AI provider status for UI display."""
    settings = get_settings()
    key = settings.ai_provider.strip().lower()
    if key == "gemini":
        return AiStatusResponse(
            provider="gemini",
            model=settings.gemini_model,
            configured=bool(settings.gemini_api_key.strip()),
            demo_mode=settings.demo_mode,
            workflows=_AI_WORKFLOWS,
            free_tier_privacy_notice=_GEMINI_PRIVACY_NOTICE,
        )
    return AiStatusResponse(
        provider="demo",
        model="demo-scripted-v1",
        configured=True,
        demo_mode=settings.demo_mode,
        workflows=_AI_WORKFLOWS,
        free_tier_privacy_notice=None,
    )


async def _deliver_reply(
    session: AsyncSession,
    *,
    req: AiRequest,
    attempt_no: int,
    output: AiOutput,
    request_id_hdr: str | None,
    ip: str | None,
) -> AiReply:
    """Single authoritative gate for every AI reply delivery (normal, delayed, dup, retry)."""
    payload_hash = _sha256_hex(output.proposed_text)

    # 1. Duplicate delivery check: UNIQUE (request_id, attempt_no, provider_reply_id)
    existing = await session.scalar(
        select(AiReply)
        .where(
            AiReply.request_id == req.id,
            AiReply.attempt_no == attempt_no,
            AiReply.provider_reply_id == output.provider_reply_id,
        )
        .with_for_update()
    )
    if existing is not None:
        existing.delivery_count += 1
        existing.updated_at = datetime.now(UTC)
        await session.flush()
        return existing

    now = datetime.now(UTC)
    disposition = "proposed"
    proposal_status: str | None = "pending_review"
    stale_reason: str | None = None
    stored_text: str | None = output.proposed_text

    # 2. Attempt check
    if attempt_no != req.attempt_no:
        disposition = "stale_attempt"
        proposal_status = None
        stored_text = None
    # 3. Lifecycle state check
    elif req.status == "cancelled":
        disposition = "cancelled"
        proposal_status = None
        stored_text = None
    elif req.status != "running":
        disposition = "not_running"
        proposal_status = None
        stored_text = None
    else:
        # 4. Fresh permission & case.ai_enabled check
        case_row = await session.scalar(select(Case).where(Case.id == req.case_id))
        membership = await session.scalar(
            select(CaseMembership).where(
                CaseMembership.case_id == req.case_id,
                CaseMembership.user_id == req.requested_by,
                CaseMembership.status == "active",
            )
        )
        if (
            case_row is None
            or case_row.restricted
            or not case_row.ai_enabled
            or membership is None
            or "ai.use" not in ROLE_PERMISSIONS.get(membership.role, frozenset())
        ):
            disposition = "access_blocked"
            proposal_status = None
            stored_text = None
        else:
            # 5. Selection hash gate against current branch working copy
            branch = await _get_branch_or_404(
                session,
                case_id=req.case_id,
                document_id=req.document_id,
                branch_id=req.branch_id,
            )
            _blk, _excerpt, cur_hash = _extract_selection_from_branch(
                branch,
                block_id=req.selection_block_id,
                start=req.selection_start,
                end=req.selection_end,
            )
            if cur_hash != req.selection_text_hash:
                disposition = "stale_selection"
                proposal_status = "stale"
                stale_reason = "selection_changed"
            # 6. Context snapshot gate
            elif not await _context_still_matches(
                session, case_id=req.case_id, snapshot=req.context_snapshot or []
            ):
                disposition = "context_changed"
                proposal_status = "stale"
                stale_reason = "context_changed"

    reply = AiReply(
        id=uuid7(),
        case_id=req.case_id,
        request_id=req.id,
        attempt_no=attempt_no,
        provider_reply_id=output.provider_reply_id,
        payload_hash=payload_hash,
        delivery_count=1,
        disposition=disposition,
        proposed_text=stored_text,
        source_refs=output.source_refs or [],
        proposal_status=proposal_status,
        stale_reason=stale_reason,
        created_at=now,
        updated_at=now,
    )
    session.add(reply)

    if disposition in {"proposed", "stale_selection", "context_changed"}:
        req.status = "waiting_for_review"
        req.progress = 100
        req.model_name = output.model_name or req.model_name
        req.updated_at = now
    elif disposition == "access_blocked":
        req.status = "failed"
        req.failure_code = "access_blocked"
        req.failure_message = "Requester no longer has AI permission on this case."
        req.finished_at = now
        req.updated_at = now

    await session.flush()
    await write_audit_event(
        session,
        action="ai.reply_delivered",
        outcome="success" if disposition == "proposed" else "rejected",
        entity_type="ai_request",
        actor_user_id=req.requested_by,
        firm_id=None,
        case_id=req.case_id,
        entity_id=req.id,
        request_id=request_id_hdr,
        details={
            "request_id": str(req.id),
            "attempt_no": attempt_no,
            "disposition": disposition,
            "stale_reason": stale_reason,
            "provider_key": req.provider_key,
        },
        ip=ip,
    )
    return reply


async def _run_attempt(
    session: AsyncSession,
    *,
    req: AiRequest,
    provider_context_items: list[dict[str, str]],
    request_id_hdr: str | None,
    ip: str | None,
) -> AiReply | None:
    """Move queued -> running and invoke configured provider (unless delayed demo scenario)."""
    req.status = "running"
    req.progress = 35
    req.updated_at = datetime.now(UTC)
    await session.flush()

    settings = get_settings()
    if (
        req.provider_key == "demo"
        and settings.demo_mode
        and req.demo_scenario in _DELAYED_SCENARIOS
        and req.attempt_no == 1
    ):
        # Intentionally stay running until AI12 triggers delivery.
        return None

    provider = get_ai_provider(req.provider_key)
    ai_input = AiInput(
        action_type=req.action_type,
        instruction=req.instruction,
        selection_text=req.selection_text,
        context_items=provider_context_items,
        demo_scenario=req.demo_scenario if settings.demo_mode else None,
        attempt_no=req.attempt_no,
    )
    try:
        output = await provider.generate(ai_input)
    except AIProviderError as exc:
        now = datetime.now(UTC)
        req.status = "failed"
        req.failure_code = exc.code
        req.failure_message = exc.message
        req.finished_at = now
        req.updated_at = now
        await session.flush()
        await write_audit_event(
            session,
            action="ai.request_failed",
            outcome="failed",
            entity_type="ai_request",
            actor_user_id=req.requested_by,
            case_id=req.case_id,
            entity_id=req.id,
            request_id=request_id_hdr,
            details={"provider_key": req.provider_key, "failure_code": exc.code},
            ip=ip,
        )
        return None

    return await _deliver_reply(
        session,
        req=req,
        attempt_no=req.attempt_no,
        output=output,
        request_id_hdr=request_id_hdr,
        ip=ip,
    )


async def create_ai_request(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    branch_id: str,
    payload: CreateAiRequestBody,
    idempotency_key: str,
    request_id_hdr: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    """AI1: Validate, snapshot context & selection hash, queue, and execute (or delay demo)."""
    settings = get_settings()
    _require_ai_enabled(access.case)
    rate_limiter.check(
        f"ai:user:{access.user.id}",
        limit=settings.ai_user_rate_limit_per_min,
        window_seconds=60.0,
    )

    body_dict = payload.model_dump(mode="json")
    scope = f"POST:/cases/{access.case.id}/documents/{document_id}/branches/{branch_id}/ai/requests"
    req_hash = canonical_request_hash(body_dict)
    replay = await lookup_idempotency_key(
        session,
        user_id=access.user.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
    )
    if replay is not None:
        return replay[1], replay[0], True

    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    branch = await _get_branch_or_404(
        session, case_id=access.case.id, document_id=doc.id, branch_id=branch_id
    )

    _blk, excerpt, server_hash = _extract_selection_from_branch(
        branch,
        block_id=payload.selection.block_id,
        start=payload.selection.start,
        end=payload.selection.end,
    )
    if excerpt is None or server_hash is None:
        raise AppError(
            status_code=409,
            code="selection_mismatch",
            message="Selected passage no longer matches the current block text.",
        )
    if server_hash != payload.selection.text_hash:
        raise AppError(
            status_code=409,
            code="selection_mismatch",
            message="Selected text hash does not match the current server draft.",
            details={"current_hash": server_hash},
        )

    context_snapshot, provider_items = await _build_context_snapshot(
        session, case_id=access.case.id, item_ids=payload.context_item_ids
    )

    provider_key = settings.ai_provider.strip().lower()
    demo_scenario = (
        payload.demo_scenario if (provider_key == "demo" and settings.demo_mode) else None
    )

    try:
        idem_uuid = uuid.UUID(idempotency_key)
    except ValueError:
        idem_uuid = uuid.uuid5(uuid.NAMESPACE_URL, idempotency_key)

    req = AiRequest(
        id=uuid7(),
        case_id=access.case.id,
        document_id=doc.id,
        branch_id=branch.id,
        requested_by=access.user.id,
        input_revision_id=branch.head_revision_id,
        input_working_version=branch.working_version,
        selection_block_id=payload.selection.block_id,
        selection_start=payload.selection.start,
        selection_end=payload.selection.end,
        selection_text=excerpt,
        selection_text_hash=server_hash,
        instruction=payload.instruction.strip(),
        action_type=payload.action_type,
        provider_key=provider_key,
        model_name=settings.gemini_model if provider_key == "gemini" else "demo-scripted-v1",
        demo_scenario=demo_scenario,
        status="queued",
        progress=0,
        attempt_no=1,
        attempt_token=uuid.uuid4(),
        context_snapshot=context_snapshot,
        idempotency_key=idem_uuid,
    )
    session.add(req)
    await session.flush()

    await write_audit_event(
        session,
        action="ai.request_created",
        outcome="success",
        entity_type="ai_request",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=req.id,
        request_id=request_id_hdr,
        details={
            "document_id": str(doc.id),
            "branch_id": str(branch.id),
            "provider_key": provider_key,
            "action_type": payload.action_type,
            "context_count": len(context_snapshot),
            "demo_scenario": demo_scenario,
        },
        ip=ip,
    )

    reply = await _run_attempt(
        session,
        req=req,
        provider_context_items=provider_items,
        request_id_hdr=request_id_hdr,
        ip=ip,
    )
    resp = _request_response(req, reply).model_dump(mode="json")

    await store_idempotency_key(
        session,
        user_id=access.user.id,
        case_id=access.case.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
        response_status=202,
        response_body=resp,
    )
    await session.commit()
    return resp, 202, False


async def get_ai_request(
    session: AsyncSession, *, access: CaseAccess, request_id: str
) -> AiRequestResponse:
    req = await _get_request_or_404(session, access=access, request_id=request_id)
    reply = await _latest_proposal_reply(session, req.id)
    return _request_response(req, reply)


async def list_ai_requests(
    session: AsyncSession,
    *,
    access: CaseAccess,
    branch_id: str | None = None,
    status_filter: str | None = None,
) -> AiRequestListResponse:
    stmt = select(AiRequest).where(AiRequest.case_id == access.case.id)
    if access.role != "partner":
        stmt = stmt.where(AiRequest.requested_by == access.user.id)
    if branch_id:
        stmt = stmt.where(AiRequest.branch_id == _parse_uuid_or_404(branch_id))
    if status_filter:
        stmt = stmt.where(AiRequest.status == status_filter)
    rows = (await session.scalars(stmt.order_by(AiRequest.created_at.desc()).limit(100))).all()
    items: list[AiRequestResponse] = []
    for req in rows:
        reply = await _latest_proposal_reply(session, req.id)
        items.append(_request_response(req, reply))
    return AiRequestListResponse(items=items)


async def cancel_ai_request(
    session: AsyncSession,
    *,
    access: CaseAccess,
    request_id: str,
    request_id_hdr: str | None,
    ip: str | None,
) -> AiRequestResponse:
    req = await _get_request_or_404(
        session, access=access, request_id=request_id, for_update=True
    )
    if req.status == "cancelled":
        reply = await _latest_proposal_reply(session, req.id)
        return _request_response(req, reply)
    if req.status not in {"queued", "running", "waiting_for_review"}:
        raise AppError(
            status_code=409,
            code="request_not_cancellable",
            message="Completed or failed requests cannot be cancelled.",
        )
    now = datetime.now(UTC)
    req.status = "cancelled"
    req.cancelled_at = now
    req.cancelled_by = access.user.id
    req.finished_at = now
    req.updated_at = now
    await write_audit_event(
        session,
        action="ai.request_cancelled",
        outcome="success",
        entity_type="ai_request",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=req.id,
        request_id=request_id_hdr,
        details={"attempt_no": req.attempt_no},
        ip=ip,
    )
    await session.commit()
    reply = await _latest_proposal_reply(session, req.id)
    return _request_response(req, reply)


async def retry_ai_request(
    session: AsyncSession,
    *,
    access: CaseAccess,
    request_id: str,
    idempotency_key: str,
    request_id_hdr: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    _require_ai_enabled(access.case)
    scope = f"POST:/cases/{access.case.id}/ai/requests/{request_id}/retry"
    req_hash = canonical_request_hash({"request_id": request_id})
    replay = await lookup_idempotency_key(
        session,
        user_id=access.user.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
    )
    if replay is not None:
        return replay[1], replay[0], True

    req = await _get_request_or_404(
        session, access=access, request_id=request_id, for_update=True
    )
    if req.status != "failed":
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="Only failed AI requests can be retried.",
        )

    branch = await _get_branch_or_404(
        session, case_id=access.case.id, document_id=req.document_id, branch_id=req.branch_id
    )
    blk, excerpt, server_hash = _extract_selection_from_branch(
        branch,
        block_id=req.selection_block_id,
        start=req.selection_start,
        end=req.selection_end,
    )
    if blk is None or excerpt is None or server_hash is None:
        raise AppError(
            status_code=409,
            code="selection_mismatch",
            message="The selected passage was changed or deleted and must be re-selected.",
        )

    # Refresh context snapshot with currently active items from prior snapshot
    old_ids = [uuid.UUID(s["item_id"]) for s in (req.context_snapshot or [])]
    active_items = (
        await session.scalars(
            select(CaseContextItem).where(
                CaseContextItem.case_id == access.case.id,
                CaseContextItem.id.in_(old_ids),
                CaseContextItem.deleted_at.is_(None),
            )
        )
    ).all() if old_ids else []
    new_snap = [
        {"item_id": str(i.id), "version": i.version, "body_hash": _sha256_hex(i.body)}
        for i in active_items
    ]
    provider_items = [{"kind": i.kind, "title": i.title, "body": i.body} for i in active_items]

    req.attempt_no += 1
    req.attempt_token = uuid.uuid4()
    req.input_revision_id = branch.head_revision_id
    req.input_working_version = branch.working_version
    req.selection_text = excerpt
    req.selection_text_hash = server_hash
    req.context_snapshot = new_snap
    req.status = "queued"
    req.progress = 0
    req.failure_code = None
    req.failure_message = None
    req.finished_at = None
    req.updated_at = datetime.now(UTC)
    await session.flush()

    reply = await _run_attempt(
        session,
        req=req,
        provider_context_items=provider_items,
        request_id_hdr=request_id_hdr,
        ip=ip,
    )
    resp = _request_response(req, reply).model_dump(mode="json")
    await store_idempotency_key(
        session,
        user_id=access.user.id,
        case_id=access.case.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
        response_status=202,
        response_body=resp,
    )
    await session.commit()
    return resp, 202, False


async def accept_ai_proposal(
    session: AsyncSession,
    *,
    access: CaseAccess,
    request_id: str,
    payload: AcceptAiProposalBody,
    idempotency_key: str,
    request_id_hdr: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    """AI6: Re-run full gate, apply proposal text, save immutable ai_accept revision atomically."""
    _require_ai_enabled(access.case)
    scope = f"POST:/cases/{access.case.id}/ai/requests/{request_id}/accept"
    body_dict = payload.model_dump(mode="json")
    req_hash = canonical_request_hash(body_dict)
    replay = await lookup_idempotency_key(
        session,
        user_id=access.user.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
    )
    if replay is not None:
        return replay[1], replay[0], True

    req = await _get_request_or_404(
        session, access=access, request_id=request_id, for_update=True
    )
    reply = await session.scalar(
        select(AiReply)
        .where(AiReply.request_id == req.id, AiReply.proposal_status.is_not(None))
        .order_by(AiReply.created_at.desc())
        .limit(1)
        .with_for_update()
    )
    if reply is None or reply.proposal_status != "pending_review":
        if reply is not None and reply.proposal_status == "stale":
            code = (
                "context_changed"
                if reply.stale_reason == "context_changed"
                else "proposal_stale"
            )
            raise AppError(
                status_code=409,
                code=code,
                message="This AI suggestion is stale and cannot be applied.",
                details={"reason": reply.stale_reason},
            )
        raise AppError(
            status_code=409,
            code="proposal_not_pending",
            message="No pending AI proposal is available to accept.",
        )

    # Lock branch with populate_existing=True (prevents stale identity-map reads!)
    branch = await _get_branch_or_404(
        session,
        case_id=access.case.id,
        document_id=req.document_id,
        branch_id=req.branch_id,
        for_update=True,
    )
    cur_blk, _excerpt, cur_hash = _extract_selection_from_branch(
        branch,
        block_id=req.selection_block_id,
        start=req.selection_start,
        end=req.selection_end,
    )
    if cur_blk is None or cur_hash != req.selection_text_hash:
        reply.proposal_status = "stale"
        reply.stale_reason = "selection_changed"
        reply.updated_at = datetime.now(UTC)
        await session.commit()
        raise AppError(
            status_code=409,
            code="proposal_stale",
            message="The selected text has changed since this suggestion was generated.",
            details={"reason": "selection_changed"},
        )
    if not await _context_still_matches(
        session, case_id=access.case.id, snapshot=req.context_snapshot or []
    ):
        reply.proposal_status = "stale"
        reply.stale_reason = "context_changed"
        reply.updated_at = datetime.now(UTC)
        await session.commit()
        raise AppError(
            status_code=409,
            code="context_changed",
            message="Case context changed since this suggestion was generated.",
            details={"reason": "context_changed"},
        )

    # Apply spliced text as one new immutable ai_accept revision
    new_working = clone_blocks(branch.working_content)
    for idx, blk in enumerate(new_working):
        if blk.get("block_id") == str(req.selection_block_id):
            new_working[idx] = _replace_block_span(
                blk, req.selection_start, req.selection_end, reply.proposed_text or ""
            )
            break

    canonical = strip_rev(new_working)
    content_hash = compute_content_hash(canonical)
    rev_no = await _next_revision_no(
        session, case_id=access.case.id, document_id=req.document_id
    )
    rev = Revision(
        id=uuid7(),
        case_id=access.case.id,
        document_id=req.document_id,
        revision_no=rev_no,
        kind="ai_accept",
        content=canonical,
        content_hash=content_hash,
        block_ids=extract_block_ids(canonical),
        plain_text=blocks_plain_text(canonical),
        change_note=(payload.change_note or f"Accepted AI {req.action_type} suggestion").strip(),
        author_id=access.user.id,
        parent_revision_id=branch.head_revision_id,
        merge_parent_revision_id=None,
        restored_from_revision_id=None,
        branch_name=branch.name,
        working_version=branch.working_version + 1,
    )
    session.add(rev)
    await session.flush()

    now = datetime.now(UTC)
    branch.working_content = new_working
    branch.working_version += 1
    branch.saved_version = branch.working_version
    branch.head_revision_id = rev.id
    branch.head_version += 1

    await _supersede_branch_approvals(
        session,
        case_id=access.case.id,
        firm_id=access.user.firm_id,
        document_id=req.document_id,
        branch_id=branch.id,
        request_id=request_id_hdr,
    )

    reply.proposal_status = "accepted"
    reply.applied_revision_id = rev.id
    reply.decided_by = access.user.id
    reply.decided_at = now
    reply.updated_at = now
    req.status = "completed"
    req.finished_at = now
    req.updated_at = now

    await write_audit_event(
        session,
        action="ai.proposal_accepted",
        outcome="success",
        entity_type="ai_request",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=req.id,
        request_id=request_id_hdr,
        details={
            "revision_id": str(rev.id),
            "branch_id": str(branch.id),
            "provider_key": req.provider_key,
        },
        ip=ip,
    )

    show_email = access.role == "partner"
    resp = {
        "request": _request_response(req, reply).model_dump(mode="json"),
        "proposal": _proposal_response(reply).model_dump(mode="json"),
        "revision": _rev_summary(rev, access.user, show_email=show_email).model_dump(mode="json"),
        "branch": _branch_response(branch, access.user, show_email=show_email).model_dump(
            mode="json"
        ),
    }
    await store_idempotency_key(
        session,
        user_id=access.user.id,
        case_id=access.case.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
        response_status=201,
        response_body=resp,
    )
    await session.commit()

    # Notify live WebSocket viewers that branch head moved
    from app.modules.collaboration.hub import collaboration_hub

    await collaboration_hub.broadcast(
        branch.id,
        {
            "type": "working_copy.reset",
            "branch_id": str(branch.id),
            "head_revision_id": str(rev.id),
            "head_version": branch.head_version,
            "working_version": branch.working_version,
            "saved_version": branch.saved_version,
            "blocks": branch.working_content,
            "reason": "ai_accept",
        },
    )
    return resp, 201, False


async def reject_ai_proposal(
    session: AsyncSession,
    *,
    access: CaseAccess,
    request_id: str,
    payload: RejectAiProposalBody,
    request_id_hdr: str | None,
    ip: str | None,
) -> AiRequestResponse:
    req = await _get_request_or_404(
        session, access=access, request_id=request_id, for_update=True
    )
    reply = await session.scalar(
        select(AiReply)
        .where(AiReply.request_id == req.id, AiReply.proposal_status.is_not(None))
        .order_by(AiReply.created_at.desc())
        .limit(1)
        .with_for_update()
    )
    if reply is None or reply.proposal_status not in {"pending_review", "stale"}:
        raise AppError(
            status_code=409,
            code="proposal_not_pending",
            message="No reviewable AI proposal is available to reject.",
        )
    now = datetime.now(UTC)
    reply.proposal_status = "rejected"
    reply.reject_reason = (payload.reason or "").strip() or None
    reply.decided_by = access.user.id
    reply.decided_at = now
    reply.updated_at = now
    req.status = "completed"
    req.finished_at = now
    req.updated_at = now
    await write_audit_event(
        session,
        action="ai.proposal_rejected",
        outcome="success",
        entity_type="ai_request",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=req.id,
        request_id=request_id_hdr,
        details={"attempt_no": req.attempt_no},
        ip=ip,
    )
    await session.commit()
    return _request_response(req, reply)


# ---------------------------------------------------------------------------
# AI8 - AI11: Case context items
# ---------------------------------------------------------------------------


async def list_context_items(
    session: AsyncSession, *, access: CaseAccess
) -> ContextItemListResponse:
    rows = (
        await session.scalars(
            select(CaseContextItem)
            .where(
                CaseContextItem.case_id == access.case.id,
                CaseContextItem.deleted_at.is_(None),
            )
            .order_by(CaseContextItem.updated_at.desc())
        )
    ).all()
    return ContextItemListResponse(items=[_context_item_response(r) for r in rows])


async def create_context_item(
    session: AsyncSession,
    *,
    access: CaseAccess,
    payload: CreateContextItemBody,
    request_id_hdr: str | None,
    ip: str | None,
) -> ContextItemResponse:
    src_file_id = None
    src_ordinal = None
    src_quote = None
    if payload.source is not None:
        sf = await session.scalar(
            select(SourceFile.id).where(
                SourceFile.id == payload.source.source_file_id,
                SourceFile.case_id == access.case.id,
            )
        )
        if sf is None:
            raise AppError(status_code=404, code="not_found", message="Source file not found.")
        src_file_id = payload.source.source_file_id
        src_ordinal = payload.source.block_ordinal
        src_quote = payload.source.quote

    item = CaseContextItem(
        id=uuid7(),
        case_id=access.case.id,
        kind=payload.kind,
        title=payload.title.strip(),
        body=payload.body.strip(),
        version=1,
        source_file_id=src_file_id,
        source_block_ordinal=src_ordinal,
        source_quote=src_quote,
        created_by=access.user.id,
        updated_by=access.user.id,
    )
    session.add(item)
    await session.flush()
    await write_audit_event(
        session,
        action="ai.context_created",
        outcome="success",
        entity_type="case_context_item",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=item.id,
        request_id=request_id_hdr,
        details={"kind": item.kind, "version": item.version},
        ip=ip,
    )
    await session.commit()
    return _context_item_response(item)


async def update_context_item(
    session: AsyncSession,
    *,
    access: CaseAccess,
    item_id: str,
    payload: UpdateContextItemBody,
    request_id_hdr: str | None,
    ip: str | None,
) -> ContextItemResponse:
    iid = _parse_uuid_or_404(item_id)
    item = await session.scalar(
        select(CaseContextItem)
        .where(
            CaseContextItem.id == iid,
            CaseContextItem.case_id == access.case.id,
            CaseContextItem.deleted_at.is_(None),
        )
        .with_for_update()
    )
    if item is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    if payload.title is not None:
        item.title = payload.title.strip()
    if payload.body is not None:
        item.body = payload.body.strip()
    item.version += 1
    item.updated_by = access.user.id
    item.updated_at = datetime.now(UTC)
    await write_audit_event(
        session,
        action="ai.context_updated",
        outcome="success",
        entity_type="case_context_item",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=item.id,
        request_id=request_id_hdr,
        details={"version": item.version},
        ip=ip,
    )
    await session.commit()
    return _context_item_response(item)


async def delete_context_item(
    session: AsyncSession,
    *,
    access: CaseAccess,
    item_id: str,
    request_id_hdr: str | None,
    ip: str | None,
) -> None:
    iid = _parse_uuid_or_404(item_id)
    item = await session.scalar(
        select(CaseContextItem)
        .where(
            CaseContextItem.id == iid,
            CaseContextItem.case_id == access.case.id,
            CaseContextItem.deleted_at.is_(None),
        )
        .with_for_update()
    )
    if item is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    now = datetime.now(UTC)
    item.deleted_at = now
    item.deleted_by = access.user.id
    item.updated_at = now
    await write_audit_event(
        session,
        action="ai.context_deleted",
        outcome="success",
        entity_type="case_context_item",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=item.id,
        request_id=request_id_hdr,
        details={"version": item.version},
        ip=ip,
    )
    await session.commit()


# ---------------------------------------------------------------------------
# AI12: Demo controls (DEMO_MODE=true only)
# ---------------------------------------------------------------------------


async def trigger_demo_control(
    session: AsyncSession,
    *,
    access: CaseAccess,
    request_id: str,
    payload: DemoControlBody,
    request_id_hdr: str | None,
    ip: str | None,
) -> dict[str, bool]:
    settings = get_settings()
    if not settings.demo_mode:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")

    req = await _get_request_or_404(
        session, access=access, request_id=request_id, for_update=True
    )
    provider = get_ai_provider("demo")

    if payload.action == "release":
        output = await provider.generate(
            AiInput(
                action_type=req.action_type,
                instruction=req.instruction,
                selection_text=req.selection_text,
                demo_scenario="NORMAL",
                attempt_no=req.attempt_no,
            )
        )
        await _deliver_reply(
            session,
            req=req,
            attempt_no=req.attempt_no,
            output=output,
            request_id_hdr=request_id_hdr,
            ip=ip,
        )
    elif payload.action == "redeliver_duplicate":
        existing = await _latest_proposal_reply(session, req.id)
        if existing is None:
            raise AppError(status_code=409, code="no_reply", message="No reply to redeliver.")
        await _deliver_reply(
            session,
            req=req,
            attempt_no=existing.attempt_no,
            output=AiOutput(
                provider_reply_id=existing.provider_reply_id,
                proposed_text=existing.proposed_text or "",
                model_name=req.model_name,
                source_refs=existing.source_refs or [],
            ),
            request_id_hdr=request_id_hdr,
            ip=ip,
        )
    elif payload.action == "redeliver_old_attempt":
        await _deliver_reply(
            session,
            req=req,
            attempt_no=max(0, req.attempt_no - 1),
            output=AiOutput(
                provider_reply_id=f"demo-old-{uuid.uuid4().hex[:8]}",
                proposed_text="Stale reply from previous attempt.",
                model_name="demo-scripted-v1",
            ),
            request_id_hdr=request_id_hdr,
            ip=ip,
        )

    await session.commit()
    return {"delivered": True}
