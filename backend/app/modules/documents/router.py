"""FastAPI router for documents (D1-D5), branches/ops (B1-B8), restore (RS1), comments (CM1-CM3)."""

from __future__ import annotations

import ipaddress
from urllib.parse import quote

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_db
from app.core.errors import AppError
from app.modules.documents import service
from app.modules.documents.schemas import (
    BranchDetailResponse,
    BranchListResponse,
    CommentListResponse,
    CommentResponse,
    CreateBranchRequest,
    CreateCommentRequest,
    CreateDocumentRequest,
    DocumentDetailResponse,
    EditConflictListResponse,
    ResolveEditConflictRequest,
    ResolveEditConflictResponse,
    RestoreRevisionRequest,
    RevisionResponse,
    SaveVersionRequest,
    SubmitOpRequest,
    SubmitOpResponse,
    UpdateCommentStatusRequest,
    VersionTimelineResponse,
    WorkingCopyResponse,
)
from app.modules.identity.policy import CasePolicy
from app.modules.identity.router import get_current_auth, require_csrf
from app.modules.identity.service import AuthenticatedContext
from app.modules.platform.service import require_idempotency_key, write_audit_event

documents_router = APIRouter(prefix="/cases/{case_id}/documents", tags=["documents"])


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
# D1 - D5: Documents & Versions
# ---------------------------------------------------------------------------


@documents_router.post("", status_code=201, summary="D1: Create or import document")
async def create_document_endpoint(
    case_id: str,
    payload: CreateDocumentRequest,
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
        audit_action="document.create",
    )
    key = require_idempotency_key(idempotency_key)
    body, status_code, is_replay = await service.create_document(
        db,
        access=access,
        payload=payload,
        idempotency_key=key,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"Idempotent-Replay": "true"} if is_replay else {}
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@documents_router.get(
    "/{document_id}", response_model=DocumentDetailResponse, summary="D2: Get doc"
)
async def get_document_endpoint(
    case_id: str,
    document_id: str,
    request: Request,
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> DocumentDetailResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="document.read",
    )
    return await service.get_document(db, access=access, document_id=document_id)


@documents_router.get(
    "/{document_id}/versions",
    response_model=VersionTimelineResponse,
    summary="D3: Version timeline",
)
async def list_versions_endpoint(
    case_id: str,
    document_id: str,
    request: Request,
    branch_id: str | None = Query(default=None),
    kind: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    cursor: str | None = Query(default=None),
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> VersionTimelineResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="document.versions",
    )
    return await service.list_versions(
        db,
        access=access,
        document_id=document_id,
        branch_id=branch_id,
        kind=kind,
        limit=limit,
        cursor=cursor,
    )


@documents_router.get(
    "/{document_id}/revisions/{revision_id}",
    response_model=RevisionResponse,
    summary="D4: Get immutable revision",
)
async def get_revision_endpoint(
    case_id: str,
    document_id: str,
    revision_id: str,
    request: Request,
    response: Response,
    if_none_match: str | None = Header(default=None, alias="If-None-Match"),
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> Response | RevisionResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="revision.read",
    )
    rev, content_hash = await service.get_revision(
        db,
        access=access,
        document_id=document_id,
        revision_id=revision_id,
    )
    etag = f'"{content_hash}"'
    if if_none_match and if_none_match.strip().strip('"') == content_hash:
        return Response(status_code=304, headers={"ETag": etag})
    response.headers["ETag"] = etag
    return rev


@documents_router.get(
    "/{document_id}/revisions/{revision_id}/export",
    summary="D5: Export immutable revision as DOCX",
)
async def export_revision_endpoint(
    case_id: str,
    document_id: str,
    revision_id: str,
    request: Request,
    format: str = Query(default="docx"),
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> Response:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="document.export",
    )
    docx_bytes, content_hash, filename = await service.export_revision_docx(
        db,
        access=access,
        document_id=document_id,
        revision_id=revision_id,
        export_format=format,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    return Response(
        content=docx_bytes,
        status_code=200,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={
            "Content-Disposition": (
                f"attachment; filename=\"{filename}\"; filename*=UTF-8''{quote(filename)}"
            ),
            "X-Revision-Hash": content_hash,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


# ---------------------------------------------------------------------------
# B1 - B8: Branches & Live Editing
# ---------------------------------------------------------------------------


@documents_router.get(
    "/{document_id}/branches",
    response_model=BranchListResponse,
    summary="B1: List branches",
)
async def list_branches_endpoint(
    case_id: str,
    document_id: str,
    request: Request,
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> BranchListResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="branch.list",
    )
    return await service.list_branches(db, access=access, document_id=document_id)


@documents_router.post(
    "/{document_id}/branches",
    status_code=201,
    summary="B2: Create branch from saved revision",
)
async def create_branch_endpoint(
    case_id: str,
    document_id: str,
    payload: CreateBranchRequest,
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
        audit_action="branch.create",
    )
    key = require_idempotency_key(idempotency_key)
    body, status_code, is_replay = await service.create_branch(
        db,
        access=access,
        document_id=document_id,
        payload=payload,
        idempotency_key=key,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"ETag": f'"{body["head_version"]}"'}
    if is_replay:
        headers["Idempotent-Replay"] = "true"
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@documents_router.get(
    "/{document_id}/branches/{branch_id}",
    response_model=BranchDetailResponse,
    summary="B3: Get branch detail",
)
async def get_branch_endpoint(
    case_id: str,
    document_id: str,
    branch_id: str,
    request: Request,
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> BranchDetailResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="branch.read",
    )
    return await service.get_branch_detail(
        db, access=access, document_id=document_id, branch_id=branch_id
    )


@documents_router.post(
    "/{document_id}/branches/{branch_id}/revisions",
    summary="B4: Save version (checkpoint)",
)
async def save_version_endpoint(
    case_id: str,
    document_id: str,
    branch_id: str,
    payload: SaveVersionRequest,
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
        audit_action="revision.save",
    )
    key = require_idempotency_key(idempotency_key)
    body, status_code, is_replay = await service.save_version(
        db,
        access=access,
        document_id=document_id,
        branch_id=branch_id,
        payload=payload,
        idempotency_key=key,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"Idempotent-Replay": "true"} if is_replay else {}
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@documents_router.get(
    "/{document_id}/branches/{branch_id}/working-copy",
    response_model=WorkingCopyResponse,
    summary="B5: Get live working copy",
)
async def get_working_copy_endpoint(
    case_id: str,
    document_id: str,
    branch_id: str,
    request: Request,
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> WorkingCopyResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="branch.working_copy",
    )
    return await service.get_working_copy(
        db, access=access, document_id=document_id, branch_id=branch_id
    )


@documents_router.post(
    "/{document_id}/branches/{branch_id}/ops",
    response_model=SubmitOpResponse,
    summary="B6: Submit block-level edit operation",
)
async def submit_op_endpoint(
    case_id: str,
    document_id: str,
    branch_id: str,
    payload: SubmitOpRequest,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> SubmitOpResponse:
    raw_body = await request.body()
    try:
        access = await CasePolicy.require(
            db,
            user=ctx.user,
            case_id=case_id,
            permission="doc.edit",
            request_id=_request_id(request),
            ip=_client_ip(request),
            audit_action="edit.rejected",
        )
    except AppError as exc:
        if exc.status_code == 404:
            # Also record edit.rejected metadata without storing any op content.
            await write_audit_event(
                db,
                action="edit.rejected",
                outcome="rejected",
                entity_type="edit_op",
                actor_user_id=ctx.user.id,
                firm_id=ctx.user.firm_id,
                request_id=_request_id(request),
                details={"op_id": str(payload.op_id), "reason": "no_membership"},
                ip=_client_ip(request),
            )
            await db.commit()
        raise
    return await service.submit_edit_op(
        db,
        access=access,
        document_id=document_id,
        branch_id=branch_id,
        payload=payload,
        raw_body_len=len(raw_body),
        request_id=_request_id(request),
        ip=_client_ip(request),
    )


@documents_router.get(
    "/{document_id}/branches/{branch_id}/edit-conflicts",
    response_model=EditConflictListResponse,
    summary="B7: List edit conflicts",
)
async def list_edit_conflicts_endpoint(
    case_id: str,
    document_id: str,
    branch_id: str,
    request: Request,
    status: str = Query(default="conflicted"),
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> EditConflictListResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="edit.conflicts",
    )
    return await service.list_edit_conflicts(
        db,
        access=access,
        document_id=document_id,
        branch_id=branch_id,
        status_filter=status,
    )


@documents_router.post(
    "/{document_id}/branches/{branch_id}/edit-conflicts/{op_id}/resolve",
    response_model=ResolveEditConflictResponse,
    summary="B8: Resolve edit conflict",
)
async def resolve_edit_conflict_endpoint(
    case_id: str,
    document_id: str,
    branch_id: str,
    op_id: str,
    payload: ResolveEditConflictRequest,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> ResolveEditConflictResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="doc.edit",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="edit.resolve_conflict",
    )
    return await service.resolve_edit_conflict(
        db,
        access=access,
        document_id=document_id,
        branch_id=branch_id,
        op_id=op_id,
        payload=payload,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )


# ---------------------------------------------------------------------------
# RS1: Restore Previous Revision
# ---------------------------------------------------------------------------


@documents_router.post(
    "/{document_id}/branches/{branch_id}/restore",
    status_code=201,
    summary="RS1: Restore earlier revision as new head",
)
async def restore_revision_endpoint(
    case_id: str,
    document_id: str,
    branch_id: str,
    payload: RestoreRevisionRequest,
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
        audit_action="revision.restore",
    )
    key = require_idempotency_key(idempotency_key)
    body, status_code, is_replay = await service.restore_revision(
        db,
        access=access,
        document_id=document_id,
        branch_id=branch_id,
        payload=payload,
        idempotency_key=key,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"Idempotent-Replay": "true"} if is_replay else {}
    return JSONResponse(status_code=status_code, content=body, headers=headers)


# ---------------------------------------------------------------------------
# CM1 - CM3: Comments
# ---------------------------------------------------------------------------


@documents_router.get(
    "/{document_id}/branches/{branch_id}/comments",
    response_model=CommentListResponse,
    summary="CM1: List branch comments",
)
async def list_comments_endpoint(
    case_id: str,
    document_id: str,
    branch_id: str,
    request: Request,
    status: str | None = Query(default=None),
    block_id: str | None = Query(default=None),
    anchor_status: str | None = Query(default=None),
    review_request_id: str | None = Query(default=None),
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> CommentListResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="comment.list",
    )
    return await service.list_comments(
        db,
        access=access,
        document_id=document_id,
        branch_id=branch_id,
        status_filter=status,
        block_id=block_id,
        anchor_status=anchor_status,
        review_request_id=review_request_id,
    )


@documents_router.post(
    "/{document_id}/branches/{branch_id}/comments",
    status_code=201,
    summary="CM2: Create block/passage comment or reply",
)
async def create_comment_endpoint(
    case_id: str,
    document_id: str,
    branch_id: str,
    payload: CreateCommentRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="doc.comment",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="comment.create",
    )
    key = require_idempotency_key(idempotency_key)
    body, status_code, is_replay = await service.create_comment(
        db,
        access=access,
        document_id=document_id,
        branch_id=branch_id,
        payload=payload,
        idempotency_key=key,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"Idempotent-Replay": "true"} if is_replay else {}
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@documents_router.patch(
    "/{document_id}/branches/{branch_id}/comments/{comment_id}",
    response_model=CommentResponse,
    summary="CM3: Resolve or reopen comment",
)
async def update_comment_status_endpoint(
    case_id: str,
    document_id: str,
    branch_id: str,
    comment_id: str,
    payload: UpdateCommentStatusRequest,
    request: Request,
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> CommentResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="doc.comment",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="comment.update",
    )
    return await service.update_comment_status(
        db,
        access=access,
        document_id=document_id,
        branch_id=branch_id,
        comment_id=comment_id,
        payload=payload,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
