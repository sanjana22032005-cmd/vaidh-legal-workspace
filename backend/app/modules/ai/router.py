"""FastAPI router for AI Assistant endpoints (AI1-AI12 + non-secret status)."""

from __future__ import annotations

import ipaddress

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_db
from app.modules.ai import service
from app.modules.ai.schemas import (
    AcceptAiProposalBody,
    AiRequestListResponse,
    AiRequestResponse,
    AiStatusResponse,
    ContextItemListResponse,
    ContextItemResponse,
    CreateAiRequestBody,
    CreateContextItemBody,
    DemoControlBody,
    DemoControlResponse,
    RejectAiProposalBody,
    UpdateContextItemBody,
)
from app.modules.identity.policy import CasePolicy
from app.modules.identity.router import get_current_auth, require_csrf
from app.modules.identity.service import AuthenticatedContext
from app.modules.platform.service import require_idempotency_key

ai_router = APIRouter(tags=["ai"])


def _client_ip(request: Request) -> str | None:
    if request.client is None or not request.client.host:
        return None
    try:
        return str(ipaddress.ip_address(request.client.host))
    except ValueError:
        return None


def _request_id(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


@ai_router.get(
    "/cases/{case_id}/ai/status",
    response_model=AiStatusResponse,
    summary="AI provider status (non-secret)",
)
async def ai_status_endpoint(
    case_id: str,
    request: Request,
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> AiStatusResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="ai.status",
    )
    return await service.get_ai_status(access)


@ai_router.post(
    "/cases/{case_id}/documents/{document_id}/branches/{branch_id}/ai/requests",
    status_code=202,
    summary="AI1: Create AI assistant request",
)
async def create_ai_request_endpoint(
    case_id: str,
    document_id: str,
    branch_id: str,
    payload: CreateAiRequestBody,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="ai.use",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="ai.request_create",
    )
    key = require_idempotency_key(idempotency_key)
    body, status_code, is_replay = await service.create_ai_request(
        db,
        access=access,
        document_id=document_id,
        branch_id=branch_id,
        payload=payload,
        idempotency_key=key,
        request_id_hdr=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"Idempotent-Replay": "true"} if is_replay else {}
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@ai_router.get(
    "/cases/{case_id}/ai/requests/{request_id}",
    response_model=AiRequestResponse,
    summary="AI2: Get AI request and proposal",
)
async def get_ai_request_endpoint(
    case_id: str,
    request_id: str,
    request: Request,
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> AiRequestResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="ai.use",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="ai.request_read",
    )
    return await service.get_ai_request(db, access=access, request_id=request_id)


@ai_router.get(
    "/cases/{case_id}/ai/requests",
    response_model=AiRequestListResponse,
    summary="AI3: List AI requests",
)
async def list_ai_requests_endpoint(
    case_id: str,
    request: Request,
    branch_id: str | None = Query(default=None),
    status: str | None = Query(default=None),
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> AiRequestListResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="ai.use",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="ai.request_list",
    )
    return await service.list_ai_requests(
        db, access=access, branch_id=branch_id, status_filter=status
    )


@ai_router.post(
    "/cases/{case_id}/ai/requests/{request_id}/cancel",
    response_model=AiRequestResponse,
    summary="AI4: Cancel AI request",
)
async def cancel_ai_request_endpoint(
    case_id: str,
    request_id: str,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> AiRequestResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="ai.use",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="ai.request_cancel",
    )
    return await service.cancel_ai_request(
        db,
        access=access,
        request_id=request_id,
        request_id_hdr=_request_id(request),
        ip=_client_ip(request),
    )


@ai_router.post(
    "/cases/{case_id}/ai/requests/{request_id}/retry",
    status_code=202,
    summary="AI5: Retry failed AI request",
)
async def retry_ai_request_endpoint(
    case_id: str,
    request_id: str,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="ai.use",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="ai.request_retry",
    )
    key = require_idempotency_key(idempotency_key)
    body, status_code, is_replay = await service.retry_ai_request(
        db,
        access=access,
        request_id=request_id,
        idempotency_key=key,
        request_id_hdr=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"Idempotent-Replay": "true"} if is_replay else {}
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@ai_router.post(
    "/cases/{case_id}/ai/requests/{request_id}/accept",
    status_code=201,
    summary="AI6: Accept AI proposal and create ai_accept revision",
)
async def accept_ai_proposal_endpoint(
    case_id: str,
    request_id: str,
    payload: AcceptAiProposalBody,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="ai.use",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="ai.proposal_accept",
    )
    key = require_idempotency_key(idempotency_key)
    body, status_code, is_replay = await service.accept_ai_proposal(
        db,
        access=access,
        request_id=request_id,
        payload=payload,
        idempotency_key=key,
        request_id_hdr=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"Idempotent-Replay": "true"} if is_replay else {}
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@ai_router.post(
    "/cases/{case_id}/ai/requests/{request_id}/reject",
    response_model=AiRequestResponse,
    summary="AI7: Reject AI proposal",
)
async def reject_ai_proposal_endpoint(
    case_id: str,
    request_id: str,
    payload: RejectAiProposalBody,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> AiRequestResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="ai.use",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="ai.proposal_reject",
    )
    return await service.reject_ai_proposal(
        db,
        access=access,
        request_id=request_id,
        payload=payload,
        request_id_hdr=_request_id(request),
        ip=_client_ip(request),
    )


@ai_router.get(
    "/cases/{case_id}/ai/context-items",
    response_model=ContextItemListResponse,
    summary="AI8: List active case context items",
)
async def list_context_items_endpoint(
    case_id: str,
    request: Request,
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> ContextItemListResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="ai.use",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="ai.context_list",
    )
    return await service.list_context_items(db, access=access)


@ai_router.post(
    "/cases/{case_id}/ai/context-items",
    response_model=ContextItemResponse,
    status_code=201,
    summary="AI9: Create case context item",
)
async def create_context_item_endpoint(
    case_id: str,
    payload: CreateContextItemBody,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> ContextItemResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="ai.use",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="ai.context_create",
    )
    return await service.create_context_item(
        db,
        access=access,
        payload=payload,
        request_id_hdr=_request_id(request),
        ip=_client_ip(request),
    )


@ai_router.patch(
    "/cases/{case_id}/ai/context-items/{item_id}",
    response_model=ContextItemResponse,
    summary="AI10: Update case context item (bumps version)",
)
async def update_context_item_endpoint(
    case_id: str,
    item_id: str,
    payload: UpdateContextItemBody,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> ContextItemResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="ai.use",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="ai.context_update",
    )
    return await service.update_context_item(
        db,
        access=access,
        item_id=item_id,
        payload=payload,
        request_id_hdr=_request_id(request),
        ip=_client_ip(request),
    )


@ai_router.delete(
    "/cases/{case_id}/ai/context-items/{item_id}",
    status_code=204,
    summary="AI11: Tombstone case context item",
)
async def delete_context_item_endpoint(
    case_id: str,
    item_id: str,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> Response:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="ai.use",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="ai.context_delete",
    )
    await service.delete_context_item(
        db,
        access=access,
        item_id=item_id,
        request_id_hdr=_request_id(request),
        ip=_client_ip(request),
    )
    return Response(status_code=204)


@ai_router.post(
    "/cases/{case_id}/ai/requests/{request_id}/demo",
    response_model=DemoControlResponse,
    summary="AI12: Demo controls (DEMO_MODE=true only)",
)
async def demo_control_endpoint(
    case_id: str,
    request_id: str,
    payload: DemoControlBody,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> DemoControlResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="ai.use",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="ai.demo_control",
    )
    res = await service.trigger_demo_control(
        db,
        access=access,
        request_id=request_id,
        payload=payload,
        request_id_hdr=_request_id(request),
        ip=_client_ip(request),
    )
    return DemoControlResponse(**res)
