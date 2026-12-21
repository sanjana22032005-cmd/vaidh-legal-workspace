"""FastAPI router for diff/merge previews (X1-X4) and reviews/approvals/merges (V1-V9)."""

from __future__ import annotations

import ipaddress

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_db
from app.modules.identity.policy import CasePolicy
from app.modules.identity.router import get_current_auth, require_csrf
from app.modules.identity.service import AuthenticatedContext
from app.modules.merge import service
from app.modules.merge.schemas import (
    CreateApprovalRequest,
    CreatePreviewRequest,
    CreateReviewRequest,
    DiffResponse,
    ExecuteMergeRequest,
    GetPreviewResponse,
    RequestChangesRequest,
    ReviewDetailResponse,
    ReviewHistoryResponse,
    ReviewListResponse,
    ReviewRequestResponse,
    RevokeApprovalRequest,
    RevokeApprovalResponse,
    SubmitReviewRequest,
    UpdateResolutionsRequest,
)
from app.modules.platform.service import require_idempotency_key

merge_router = APIRouter(
    prefix="/cases/{case_id}/documents/{document_id}",
    tags=["merge-and-review"],
)


def _client_ip(request: Request) -> str | None:
    if request.client is None or not request.client.host:
        return None
    try:
        return str(ipaddress.ip_address(request.client.host))
    except ValueError:
        return None


def _request_id(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


# ---------------------------------------------------------------------------
# X1: Two-way block & word diff
# ---------------------------------------------------------------------------


@merge_router.get("/diff", response_model=DiffResponse, summary="X1: Diff two saved revisions")
async def diff_revisions_endpoint(
    case_id: str,
    document_id: str,
    request: Request,
    from_rev: str = Query(alias="from"),
    to_rev: str = Query(alias="to"),
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> DiffResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="document.diff",
    )
    return await service.diff_document_revisions(
        db,
        access=access,
        document_id=document_id,
        from_id=from_rev,
        to_id=to_rev,
    )


# ---------------------------------------------------------------------------
# V1 - V3: Create / List / Get Reviews
# ---------------------------------------------------------------------------


@merge_router.post("/reviews", status_code=201, summary="V1: Create review request")
async def create_review_endpoint(
    case_id: str,
    document_id: str,
    payload: CreateReviewRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="review.request",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="review.create",
    )
    key = require_idempotency_key(idempotency_key)
    body, status_code, is_replay = await service.create_review(
        db,
        access=access,
        document_id=document_id,
        payload=payload,
        idempotency_key=key,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"Idempotent-Replay": "true"} if is_replay else {}
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@merge_router.get("/reviews", response_model=ReviewListResponse, summary="V2: List reviews")
async def list_reviews_endpoint(
    case_id: str,
    document_id: str,
    request: Request,
    state: str | None = Query(default=None),
    branch_id: str | None = Query(default=None),
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> ReviewListResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="review.list",
    )
    return await service.list_reviews(
        db,
        access=access,
        document_id=document_id,
        state_filter=state,
        branch_id_filter=branch_id,
    )


@merge_router.get(
    "/reviews/{review_id}",
    response_model=ReviewDetailResponse,
    summary="V3: Get review detail and staleness",
)
async def get_review_endpoint(
    case_id: str,
    document_id: str,
    review_id: str,
    request: Request,
    response: Response,
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> ReviewDetailResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="review.read",
    )
    detail, state_version = await service.get_review_detail(
        db,
        access=access,
        document_id=document_id,
        review_id=review_id,
    )
    response.headers["ETag"] = f'"{state_version}"'
    return detail


# ---------------------------------------------------------------------------
# X2 - X4: Merge Preview & Resolutions
# ---------------------------------------------------------------------------


@merge_router.post(
    "/reviews/{review_id}/previews",
    summary="X2: Compute and store merge preview",
)
async def create_preview_endpoint(
    case_id: str,
    document_id: str,
    review_id: str,
    payload: CreatePreviewRequest,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="doc.edit",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="merge.preview",
    )
    result, status_code = await service.create_or_get_preview(
        db,
        access=access,
        document_id=document_id,
        review_id=review_id,
        payload=payload,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    return JSONResponse(status_code=status_code, content=result.model_dump(mode="json"))


@merge_router.get(
    "/reviews/{review_id}/previews/{preview_id}",
    response_model=GetPreviewResponse,
    summary="X3: Get merge preview",
)
async def get_preview_endpoint(
    case_id: str,
    document_id: str,
    review_id: str,
    preview_id: str,
    request: Request,
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> GetPreviewResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="merge.preview_read",
    )
    return await service.get_preview(
        db,
        access=access,
        document_id=document_id,
        review_id=review_id,
        preview_id=preview_id,
    )


@merge_router.put(
    "/reviews/{review_id}/previews/{preview_id}/resolutions",
    summary="X4: Save merge conflict resolutions",
)
async def update_resolutions_endpoint(
    case_id: str,
    document_id: str,
    review_id: str,
    preview_id: str,
    payload: UpdateResolutionsRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="doc.edit",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="merge.resolve",
    )
    key = require_idempotency_key(idempotency_key)
    body, status_code, is_replay = await service.update_preview_resolutions(
        db,
        access=access,
        document_id=document_id,
        review_id=review_id,
        preview_id=preview_id,
        payload=payload,
        idempotency_key=key,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"Idempotent-Replay": "true"} if is_replay else {}
    return JSONResponse(status_code=status_code, content=body, headers=headers)


# ---------------------------------------------------------------------------
# V4 - V9: Transitions, Approvals, Atomic Merge & History
# ---------------------------------------------------------------------------


@merge_router.post(
    "/reviews/{review_id}/submit",
    response_model=ReviewRequestResponse,
    summary="V4: Submit review for partner approval",
)
async def submit_review_endpoint(
    case_id: str,
    document_id: str,
    review_id: str,
    payload: SubmitReviewRequest,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> ReviewRequestResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="review.request",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="review.submit",
    )
    return await service.submit_review(
        db,
        access=access,
        document_id=document_id,
        review_id=review_id,
        payload=payload,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )


@merge_router.post(
    "/reviews/{review_id}/request-changes",
    response_model=ReviewRequestResponse,
    summary="V5: Request changes on review",
)
async def request_changes_endpoint(
    case_id: str,
    document_id: str,
    review_id: str,
    payload: RequestChangesRequest,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> ReviewRequestResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="review.request_changes",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="review.request_changes",
    )
    return await service.request_changes(
        db,
        access=access,
        document_id=document_id,
        review_id=review_id,
        payload=payload,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )


@merge_router.post(
    "/reviews/{review_id}/approvals",
    status_code=201,
    summary="V6: Partner approves exact preview",
)
async def create_approval_endpoint(
    case_id: str,
    document_id: str,
    review_id: str,
    payload: CreateApprovalRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="review.approve",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="review.approve",
    )
    key = require_idempotency_key(idempotency_key)
    body, status_code, is_replay = await service.create_approval(
        db,
        access=access,
        document_id=document_id,
        review_id=review_id,
        payload=payload,
        idempotency_key=key,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"Idempotent-Replay": "true"} if is_replay else {}
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@merge_router.post(
    "/reviews/{review_id}/approvals/{approval_id}/revoke",
    response_model=RevokeApprovalResponse,
    summary="V7: Partner revokes approval",
)
async def revoke_approval_endpoint(
    case_id: str,
    document_id: str,
    review_id: str,
    approval_id: str,
    payload: RevokeApprovalRequest,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> RevokeApprovalResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="review.approve",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="review.revoke_approval",
    )
    return await service.revoke_approval(
        db,
        access=access,
        document_id=document_id,
        review_id=review_id,
        approval_id=approval_id,
        payload=payload,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )


@merge_router.post(
    "/reviews/{review_id}/merge",
    summary="V8: Execute approved merge atomically",
)
async def execute_merge_endpoint(
    case_id: str,
    document_id: str,
    review_id: str,
    payload: ExecuteMergeRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="review.approve",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="merge.execute",
    )
    key = require_idempotency_key(idempotency_key)
    body, status_code, is_replay = await service.execute_merge(
        db,
        access=access,
        document_id=document_id,
        review_id=review_id,
        payload=payload,
        idempotency_key=key,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"Idempotent-Replay": "true"} if is_replay else {}
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@merge_router.get(
    "/reviews/{review_id}/history",
    response_model=ReviewHistoryResponse,
    summary="V9: Review state transition history",
)
async def review_history_endpoint(
    case_id: str,
    document_id: str,
    review_id: str,
    request: Request,
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> ReviewHistoryResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="review.history",
    )
    return await service.get_review_history(
        db,
        access=access,
        document_id=document_id,
        review_id=review_id,
    )
