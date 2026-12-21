"""FastAPI routers for sources (S1-S6), workspace (W1), and search (W2)."""

from __future__ import annotations

import ipaddress
import json

from fastapi import APIRouter, Depends, File, Form, Header, Query, Request, Response, UploadFile
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_db
from app.core.errors import AppError
from app.modules.files import service
from app.modules.files.extractors import MAX_FILE_BYTES
from app.modules.files.schemas import (
    ReferenceCheckResponse,
    SearchResponse,
    SourceBlocksResponse,
    SourceGroupVersionsResponse,
    SourceRevisionMetadata,
    SourceUploadMetadata,
    WorkspaceResponse,
)
from app.modules.identity.policy import CasePolicy
from app.modules.identity.router import get_current_auth, require_csrf
from app.modules.identity.service import AuthenticatedContext
from app.modules.platform.service import require_idempotency_key

files_router = APIRouter(prefix="/cases/{case_id}", tags=["files"])


def _client_ip(request: Request) -> str | None:
    if request.client is None or not request.client.host:
        return None
    try:
        return str(ipaddress.ip_address(request.client.host))
    except ValueError:
        return None


def _request_id(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


async def _read_bounded_upload(file: UploadFile) -> bytes:
    """Read upload stream up to MAX_FILE_BYTES + 1 and immediately close any spool temp file."""
    chunks: list[bytes] = []
    total = 0
    limit = MAX_FILE_BYTES + 1
    try:
        while True:
            chunk = await file.read(1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total >= limit:
                raise AppError(
                    status_code=413,
                    code="payload_too_large",
                    message="Uploaded file exceeds the 20 MiB limit.",
                )
            chunks.append(chunk)
        return b"".join(chunks)
    finally:
        await file.close()


def _parse_metadata_json(raw: str, model_cls):
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="metadata must be valid JSON.",
        ) from exc
    try:
        return model_cls.model_validate(parsed)
    except ValidationError as exc:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="metadata validation failed.",
        ) from exc


# ---------------------------------------------------------------------------
# 4.4 Workspace and Search (W1 - W2)
# ---------------------------------------------------------------------------


@files_router.get("/workspace", response_model=WorkspaceResponse, summary="W1: List case workspace")
async def workspace_endpoint(
    case_id: str,
    request: Request,
    folder_path: str | None = Query(default=None),
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="workspace.list",
    )
    return await service.get_workspace(db, access=access, folder_path=folder_path)


@files_router.get("/search", response_model=SearchResponse, summary="W2: Case-scoped search")
async def search_endpoint(
    case_id: str,
    request: Request,
    q: str = Query(..., min_length=2, max_length=200),
    scope: str = Query(default="all"),
    limit: int = Query(default=50, ge=1, le=200),
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> SearchResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="case.search",
    )
    return await service.search_case(
        db,
        access=access,
        query=q,
        scope=scope,
        limit=limit,
    )


# ---------------------------------------------------------------------------
# 4.5 Sources (S1 - S6)
# ---------------------------------------------------------------------------


@files_router.post("/sources", status_code=201, summary="S1: Upload new source file (rev 1)")
async def upload_source_endpoint(
    case_id: str,
    request: Request,
    file: UploadFile = File(...),
    metadata: str = Form(...),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.upload",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="source.upload",
    )
    key = require_idempotency_key(idempotency_key)
    meta = _parse_metadata_json(metadata, SourceUploadMetadata)
    data = await _read_bounded_upload(file)
    body, status_code, is_replay = await service.upload_source_file(
        db,
        access=access,
        filename=file.filename,
        content_type=file.content_type,
        data=data,
        metadata=meta,
        idempotency_key=key,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"Idempotent-Replay": "true"} if is_replay else {}
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@files_router.post(
    "/sources/{source_group_id}/revisions",
    status_code=201,
    summary="S2: Upload replacement source version",
)
async def upload_source_revision_endpoint(
    case_id: str,
    source_group_id: str,
    request: Request,
    file: UploadFile = File(...),
    metadata: str = Form(...),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.upload",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="source.upload_revision",
    )
    key = require_idempotency_key(idempotency_key)
    meta = _parse_metadata_json(metadata, SourceRevisionMetadata)
    data = await _read_bounded_upload(file)
    body, status_code, is_replay = await service.upload_source_revision(
        db,
        access=access,
        source_group_id=source_group_id,
        filename=file.filename,
        content_type=file.content_type,
        data=data,
        metadata=meta,
        idempotency_key=key,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"Idempotent-Replay": "true"} if is_replay else {}
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@files_router.get(
    "/sources/{source_group_id}",
    response_model=SourceGroupVersionsResponse,
    summary="S3: List all versions of one source file",
)
async def get_source_group_endpoint(
    case_id: str,
    source_group_id: str,
    request: Request,
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> SourceGroupVersionsResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="source.list_versions",
    )
    return await service.get_source_group_versions(
        db,
        access=access,
        source_group_id=source_group_id,
    )


@files_router.get(
    "/source-files/{file_id}/content",
    summary="S4: Download or inline-preview decrypted source file",
)
async def download_source_content_endpoint(
    case_id: str,
    file_id: str,
    request: Request,
    disposition: str = Query(default="attachment"),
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
        audit_action="source.downloaded",
    )
    payload = await service.get_source_file_content(
        db,
        access=access,
        file_id=file_id,
        disposition=disposition,
        range_header=request.headers.get("Range"),
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {
        "Content-Disposition": payload.content_disposition,
        "Accept-Ranges": "bytes",
        "X-Content-SHA256": payload.sha256,
        "Cache-Control": "no-store, private",
        "X-Content-Type-Options": "nosniff",
    }
    if payload.content_range is not None:
        headers["Content-Range"] = payload.content_range
    return Response(
        content=payload.content,
        status_code=payload.status_code,
        media_type=payload.media_type,
        headers=headers,
    )


@files_router.get(
    "/source-files/{file_id}/blocks",
    response_model=SourceBlocksResponse,
    summary="S5: Get parsed text blocks for a source file",
)
async def get_source_blocks_endpoint(
    case_id: str,
    file_id: str,
    request: Request,
    page: int | None = Query(default=None, ge=1),
    from_ordinal: int | None = Query(default=None, ge=0),
    limit: int = Query(default=200, ge=1, le=500),
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> SourceBlocksResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="source.read_blocks",
    )
    return await service.get_source_file_blocks(
        db,
        access=access,
        file_id=file_id,
        page=page,
        from_ordinal=from_ordinal,
        limit=limit,
    )


@files_router.get(
    "/source-files/{file_id}/reference-check",
    response_model=ReferenceCheckResponse,
    summary="S6: On-demand reference check between two versions",
)
async def reference_check_endpoint(
    case_id: str,
    file_id: str,
    request: Request,
    against: str = Query(...),
    ctx: AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> ReferenceCheckResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="source.reference_check",
    )
    return await service.get_reference_check(
        db,
        access=access,
        file_id=file_id,
        against_file_id=against,
    )
