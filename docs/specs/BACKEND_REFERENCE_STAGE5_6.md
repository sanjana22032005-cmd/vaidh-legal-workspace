# VAIDH backend source reference — Stage 5 & 6

Extracted from the user's Candidate_Pack ZIP (backend/). Read-only reference for evidence (E1–E5), review/merge, diff, WebSocket protocol and error codes. Config, .env and seed credentials deliberately excluded.

## backend/app/core/errors.py

```python
"""Standard API error envelope and FastAPI exception handlers."""

from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger(__name__)


class AppError(Exception):
    """Domain/HTTP error rendered using the standard VAIDH error envelope."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details or {}
        self.headers = headers or {}


def _request_id(request: Request) -> str:
    return getattr(request.state, "request_id", "unknown")


def _error_response(
    request: Request,
    status_code: int,
    code: str,
    message: str,
    details: dict[str, Any] | None = None,
    extra_headers: dict[str, str] | None = None,
) -> JSONResponse:
    headers = {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": _request_id(request),
    }
    if extra_headers:
        headers.update(extra_headers)
    return JSONResponse(
        status_code=status_code,
        content={
            "error": {
                "code": code,
                "message": message,
                "request_id": _request_id(request),
                "details": details or {},
            }
        },
        headers=headers,
    )


def register_exception_handlers(app: FastAPI) -> None:
    """Attach standard error handlers matching VAIDH_API_CONTRACTS_FINAL.md."""

    @app.exception_handler(AppError)
    async def handle_app_error(request: Request, exc: AppError) -> JSONResponse:
        return _error_response(
            request,
            exc.status_code,
            exc.code,
            exc.message,
            exc.details,
            extra_headers=exc.headers,
        )

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_exception(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code_map = {
            400: "bad_request",
            401: "unauthenticated",
            403: "permission_denied",
            404: "not_found",
            405: "bad_request",
            429: "rate_limited",
            503: "service_unavailable",
        }
        fallback = "internal_error" if exc.status_code >= 500 else "bad_request"
        code = code_map.get(exc.status_code, fallback)
        message = str(exc.detail) if exc.status_code < 500 else "An unexpected error occurred."
        return _error_response(request, exc.status_code, code, message)

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        return _error_response(
            request,
            422,
            "validation_error",
            "Request validation failed.",
            details={"errors": jsonable_encoder(exc.errors())},
        )

    @app.exception_handler(Exception)
    async def handle_unexpected_error(request: Request, exc: Exception) -> JSONResponse:
        logger.exception("Unhandled error request_id=%s", _request_id(request), exc_info=exc)
        return _error_response(
            request,
            500,
            "internal_error",
            "An internal server error occurred.",
        )
```

## backend/app/modules/identity/policy.py

```python
"""CasePolicy — single authorisation chokepoint matching VAIDH_API_CONTRACTS_FINAL.md."""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.modules.identity.models import Case, CaseMembership, User
from app.modules.platform.service import write_audit_event

# Exact permission matrix from VAIDH_API_CONTRACTS_FINAL.md section 2.
ROLE_PERMISSIONS: dict[str, frozenset[str]] = {
    "partner": frozenset(
        {
            "case.read",
            "case.upload",
            "doc.edit",
            "doc.comment",
            "review.request",
            "review.request_changes",
            "review.approve",
            "evidence.correct",
            "evidence.approve",
            "ai.use",
            "members.manage",
            "audit.read",
        }
    ),
    "editor": frozenset(
        {
            "case.read",
            "case.upload",
            "doc.edit",
            "doc.comment",
            "review.request",
            "review.request_changes",
            "evidence.correct",
            "ai.use",
        }
    ),
    "reviewer": frozenset(
        {
            "case.read",
            "doc.comment",
            "review.request_changes",
        }
    ),
}


def permissions_for_role(role: str) -> list[str]:
    """Return sorted permission codes granted to a case role."""
    return sorted(ROLE_PERMISSIONS.get(role, frozenset()))


@dataclass(frozen=True, slots=True)
class CaseAccess:
    """Freshly verified case access context read directly from PostgreSQL."""

    user: User
    case: Case
    membership: CaseMembership

    @property
    def role(self) -> str:
        return self.membership.role

    @property
    def permissions(self) -> list[str]:
        return permissions_for_role(self.membership.role)

    def has(self, permission: str) -> bool:
        return permission in ROLE_PERMISSIONS.get(self.membership.role, frozenset())


class CasePolicy:
    """Two-level authorisation guard: same firm + active case membership + permission.

    Never caches decisions; always queries PostgreSQL.
    Non-members, missing cases, other firms, and malformed IDs return the exact same 404.
    Active members lacking the required permission receive 403 naming the code.
    """

    @staticmethod
    def parse_uuid_or_404(raw_id: str) -> uuid.UUID:
        try:
            return uuid.UUID(raw_id)
        except (ValueError, TypeError) as exc:
            raise AppError(
                status_code=404,
                code="not_found",
                message="Resource not found.",
            ) from exc

    @staticmethod
    async def require_firm_partner(
        session: AsyncSession,
        *,
        user: User,
        request_id: str | None = None,
        ip: str | None = None,
    ) -> None:
        """Require firm-level partner role (used only for POST /cases)."""
        if user.firm_role != "partner":
            await write_audit_event(
                session,
                action="case.create",
                outcome="denied",
                entity_type="case",
                actor_user_id=user.id,
                firm_id=user.firm_id,
                request_id=request_id,
                details={"reason": "firm_partner_required"},
                ip=ip,
            )
            await session.commit()
            raise AppError(
                status_code=403,
                code="permission_denied",
                message="Permission denied.",
                details={"required_permission": "firm.partner"},
            )

    @staticmethod
    async def require(
        session: AsyncSession,
        *,
        user: User,
        case_id: str | uuid.UUID,
        permission: str,
        request_id: str | None = None,
        ip: str | None = None,
        audit_action: str = "case.access",
    ) -> CaseAccess:
        """Enforce firm isolation, active case membership, and required permission."""
        parsed_case_id = (
            case_id if isinstance(case_id, uuid.UUID) else CasePolicy.parse_uuid_or_404(case_id)
        )

        # Two-level DB lookup every request: case must belong to user's firm AND
        # user must hold an active case_memberships row on that case.
        row = (
            await session.execute(
                select(Case, CaseMembership)
                .join(
                    CaseMembership,
                    (CaseMembership.case_id == Case.id)
                    & (CaseMembership.firm_id == Case.firm_id)
                    & (CaseMembership.user_id == user.id)
                    & (CaseMembership.status == "active"),
                )
                .where(
                    Case.id == parsed_case_id,
                    Case.firm_id == user.firm_id,
                )
            )
        ).first()

        if row is None:
            # Uniform 404 (no resource metadata leaked). Audit with ID + reason code only.
            await write_audit_event(
                session,
                action=audit_action,
                outcome="denied",
                entity_type="case",
                actor_user_id=user.id,
                firm_id=user.firm_id,
                case_id=None,  # Never attach another firm's/unknown case_id FK that may not exist.
                entity_id=parsed_case_id,
                request_id=request_id,
                details={"reason": "no_membership", "requested_case_id": str(parsed_case_id)},
                ip=ip,
            )
            await session.commit()
            raise AppError(
                status_code=404,
                code="not_found",
                message="Resource not found.",
            )

        case, membership = row
        access = CaseAccess(user=user, case=case, membership=membership)
        if not access.has(permission):
            await write_audit_event(
                session,
                action=audit_action,
                outcome="denied",
                entity_type="case",
                actor_user_id=user.id,
                firm_id=user.firm_id,
                case_id=case.id,
                entity_id=case.id,
                request_id=request_id,
                details={"reason": "permission_denied", "required_permission": permission},
                ip=ip,
            )
            await session.commit()
            raise AppError(
                status_code=403,
                code="permission_denied",
                message="You do not have permission to perform this action.",
                details={"required_permission": permission},
            )

        return access
```

## backend/app/modules/files/schemas.py

```python
"""Pydantic v2 schemas for sources (S1-S6), workspace (W1), and search (W2)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.modules.files.extractors import normalize_folder_path
from app.modules.identity.schemas import UserRef


class StrictRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SourceUploadMetadata(StrictRequestModel):
    folder_path: str = ""
    display_name: str = Field(min_length=1, max_length=300)
    source_key: str | None = Field(default=None, max_length=100)

    @field_validator("folder_path")
    @classmethod
    def validate_folder_path(cls, value: str) -> str:
        return normalize_folder_path(value)

    @field_validator("display_name")
    @classmethod
    def validate_display_name(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("display_name must not be empty or whitespace-only.")
        return stripped

    @field_validator("source_key")
    @classmethod
    def validate_source_key(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        return stripped or None


class SourceRevisionMetadata(StrictRequestModel):
    replaces_file_id: uuid.UUID


class SourceFileResponse(BaseModel):
    id: uuid.UUID
    case_id: uuid.UUID
    source_group_id: uuid.UUID
    source_key: str | None = None
    revision_no: int
    replaces_file_id: uuid.UUID | None = None
    is_latest: bool
    label: str | None = None
    display_name: str
    folder_path: str
    original_filename: str
    media_type: str
    size_bytes: int
    sha256: str
    uploaded_by: UserRef
    created_at: datetime


class WorkspaceSourceFileItem(SourceFileResponse):
    revision_count: int


class DocumentSummaryItem(BaseModel):
    id: uuid.UUID
    case_id: uuid.UUID
    folder_path: str
    title: str
    origin_source_file_id: uuid.UUID | None = None
    created_by: UserRef
    created_at: datetime


class ParseSummary(BaseModel):
    blocks: int
    pages: int | None = None


class UploadSourceResponse(BaseModel):
    source_file: SourceFileResponse
    parse: ParseSummary


class UploadRevisionResponse(BaseModel):
    source_file: SourceFileResponse
    previous: SourceFileResponse
    reference_check_href: str


class SourceGroupVersionsResponse(BaseModel):
    source_group_id: uuid.UUID
    versions: list[SourceFileResponse]


class SourceBlockItem(BaseModel):
    ordinal: int
    page: int | None = None
    heading_path: str | None = None
    text: str


class SourceBlocksResponse(BaseModel):
    items: list[SourceBlockItem]


class ReferenceMappingItem(BaseModel):
    from_ordinal: int
    from_heading: str | None = None
    to_ordinal: int
    to_heading: str | None = None
    match: Literal["exact", "similar"]
    similarity: float
    verdict: Literal["valid", "needs_review"]


class UnmatchedBlockItem(BaseModel):
    ordinal: int
    heading: str | None = None


class ReferenceImpact(BaseModel):
    entries_to_review: list[uuid.UUID]


class ReferenceCheckResponse(BaseModel):
    from_file: SourceFileResponse
    to_file: SourceFileResponse
    mappings: list[ReferenceMappingItem]
    unmatched_new: list[UnmatchedBlockItem]
    impact: ReferenceImpact


class WorkspaceResponse(BaseModel):
    sources: list[WorkspaceSourceFileItem]
    documents: list[DocumentSummaryItem]


class SearchResultItem(BaseModel):
    kind: Literal["source", "document"]
    source_file_id: uuid.UUID | None = None
    document_id: uuid.UUID | None = None
    title: str
    block_ordinal: int | None = None
    page: int | None = None
    snippet: str
    highlights: list[list[int]]
    label: str | None = None


class SearchResponse(BaseModel):
    items: list[SearchResultItem]
    next_cursor: str | None = None
```

## backend/app/modules/files/router.py

```python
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
```

## backend/app/modules/files/models.py

```python
"""SQLAlchemy 2.0 models for files and evidence (2 core tables)."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import (
    CHAR,
    BigInteger,
    CheckConstraint,
    Computed,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    LargeBinary,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import CITEXT, JSONB, TSVECTOR, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.ids import uuid7


class SourceFile(Base):
    """One immutable row per uploaded file version (ciphertext + parsed blocks)."""

    __tablename__ = "source_files"
    __table_args__ = (
        ForeignKeyConstraint(
            ["source_group_id"],
            ["source_files.id"],
            ondelete="RESTRICT",
            name="fk_source_files_group",
        ),
        ForeignKeyConstraint(
            ["replaces_file_id", "source_group_id"],
            ["source_files.id", "source_files.source_group_id"],
            ondelete="RESTRICT",
            name="fk_source_files_replaces",
        ),
        CheckConstraint("revision_no >= 1", name="revision_no_pos"),
        CheckConstraint(
            "(revision_no = 1) = (replaces_file_id IS NULL)",
            name="rev1_replaces_null",
        ),
        CheckConstraint(
            "revision_no <> 1 OR source_group_id = id",
            name="rev1_group_eq_id",
        ),
        CheckConstraint(
            "folder_path = '' OR ("
            "left(folder_path, 1) <> '/' "
            "AND right(folder_path, 1) <> '/' "
            "AND folder_path !~ '(^|/)\\.\\.(/|$)' "
            "AND folder_path !~ '//'"
            ")",
            name="folder_path_safe",
        ),
        CheckConstraint(
            "media_type IN ("
            "'application/pdf',"
            "'application/vnd.openxmlformats-officedocument.wordprocessingml.document'"
            ")",
            name="media_type",
        ),
        CheckConstraint("size_bytes > 0 AND size_bytes <= 20971520", name="size_bytes"),
        CheckConstraint("sha256 ~ '^[0-9a-f]{64}$'", name="sha256_hex"),
        CheckConstraint("octet_length(nonce) = 12", name="nonce_len"),
        CheckConstraint("jsonb_typeof(blocks) = 'array'", name="blocks_array"),
        UniqueConstraint("source_group_id", "revision_no", name="uq_source_files_group_rev"),
        UniqueConstraint(
            "source_group_id",
            "replaces_file_id",
            name="uq_source_files_group_replaces",
        ),
        UniqueConstraint("id", "case_id", name="uq_source_files_id_case_id"),
        UniqueConstraint("id", "source_group_id", name="uq_source_files_id_group_id"),
        Index(
            "uq_source_files_case_source_key_rev1",
            "case_id",
            "source_key",
            unique=True,
            postgresql_where=text("revision_no = 1 AND source_key IS NOT NULL"),
        ),
        Index(
            "uq_source_files_case_folder_name_rev1",
            "case_id",
            "folder_path",
            "display_name",
            unique=True,
            postgresql_where=text("revision_no = 1"),
        ),
        Index(
            "ix_source_files_group_rev_desc",
            "source_group_id",
            text("revision_no DESC"),
        ),
        Index("ix_source_files_case_folder", "case_id", "folder_path"),
        Index(
            "ix_source_files_case_tsv_gin",
            "case_id",
            "tsv",
            postgresql_using="gin",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid7,
        server_default=text("gen_random_uuid()"),
    )
    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("cases.id", ondelete="RESTRICT"),
        nullable=False,
    )
    source_group_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    source_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    revision_no: Mapped[int] = mapped_column(Integer, nullable=False)
    replaces_file_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    display_name: Mapped[str] = mapped_column(CITEXT, nullable=False)
    folder_path: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("''"))
    original_filename: Mapped[str] = mapped_column(Text, nullable=False)
    media_type: Mapped[str] = mapped_column(Text, nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    sha256: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    ciphertext: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    nonce: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    wrapped_dek: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    kek_id: Mapped[str] = mapped_column(Text, nullable=False)
    blocks: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
    search_text: Mapped[str] = mapped_column(Text, nullable=False)
    tsv: Mapped[str] = mapped_column(
        TSVECTOR,
        Computed("to_tsvector('simple', search_text)", persisted=True),
        nullable=False,
    )
    parser_version: Mapped[str] = mapped_column(Text, nullable=False)
    uploaded_by: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class EvidenceEntry(Base):
    """Extracted evidence values, lawyer corrections, and partner approval flags."""

    __tablename__ = "evidence_entries"
    __table_args__ = (
        ForeignKeyConstraint(
            ["source_file_id", "case_id"],
            ["source_files.id", "source_files.case_id"],
            ondelete="RESTRICT",
            name="fk_evidence_entries_source_case",
        ),
        ForeignKeyConstraint(
            ["supersedes_entry_id", "case_id", "field_key"],
            [
                "evidence_entries.id",
                "evidence_entries.case_id",
                "evidence_entries.field_key",
            ],
            ondelete="RESTRICT",
            name="fk_evidence_entries_supersedes",
        ),
        CheckConstraint(
            "field_key IN ('effective_date','liability_cap','notice_period')",
            name="field_key",
        ),
        CheckConstraint("kind IN ('extracted','correction')", name="kind"),
        CheckConstraint("value_state IN ('value','unknown')", name="value_state"),
        CheckConstraint("value_days IS NULL OR value_days >= 0", name="value_days_nonneg"),
        CheckConstraint(
            "unknown_reason IS NULL OR unknown_reason IN ('clause_absent','stated_undecided')",
            name="unknown_reason",
        ),
        CheckConstraint(
            "qualifier IS NULL OR qualifier IN ('stated','proposed')",
            name="qualifier",
        ),
        CheckConstraint("method IN ('rule','demo_ai','manual')", name="method"),
        CheckConstraint(
            "block_ordinal IS NULL OR block_ordinal >= 0",
            name="block_ordinal_nonneg",
        ),
        CheckConstraint(
            "quote_start IS NULL OR quote_start >= 0",
            name="quote_start_nonneg",
        ),
        CheckConstraint(
            "quote_end IS NULL OR quote_end >= 0",
            name="quote_end_nonneg",
        ),
        CheckConstraint(
            "("
            "value_state = 'unknown' AND unknown_reason IS NOT NULL "
            "AND value_date IS NULL AND value_amount_minor IS NULL "
            "AND value_currency IS NULL AND value_days IS NULL"
            ") OR ("
            "value_state = 'value' AND unknown_reason IS NULL AND ("
            "  (field_key = 'effective_date' AND value_date IS NOT NULL "
            "   AND value_amount_minor IS NULL AND value_currency IS NULL AND value_days IS NULL)"
            "  OR (field_key = 'liability_cap' AND value_amount_minor IS NOT NULL "
            "      AND value_currency IS NOT NULL AND value_date IS NULL AND value_days IS NULL)"
            "  OR (field_key = 'notice_period' AND value_days IS NOT NULL "
            "      AND value_date IS NULL AND value_amount_minor IS NULL"
            "      AND value_currency IS NULL)"
            ")"
            ")",
            name="typed_value_shape",
        ),
        CheckConstraint(
            "("
            "kind = 'extracted' AND source_file_id IS NOT NULL "
            "AND qualifier IS NOT NULL AND extractor_version IS NOT NULL "
            "AND supersedes_entry_id IS NULL "
            "AND (block_ordinal IS NOT NULL OR value_state = 'unknown')"
            ") OR ("
            "kind = 'correction' AND note IS NOT NULL AND btrim(note) <> '' "
            "AND source_file_id IS NULL AND qualifier IS NULL AND method = 'manual'"
            ")",
            name="kind_requirements",
        ),
        CheckConstraint(
            "(quote IS NULL) = (quote_start IS NULL) "
            "AND (quote IS NULL) = (quote_end IS NULL) "
            "AND (quote_start IS NULL OR quote_end > quote_start)",
            name="quote_all_or_none",
        ),
        CheckConstraint("(approved_by IS NULL) = (approved_at IS NULL)", name="approval_pair"),
        CheckConstraint(
            "(approval_revoked_at IS NULL) = (approval_revoked_by IS NULL)",
            name="revoked_pair",
        ),
        CheckConstraint(
            "approval_revoked_at IS NULL OR approved_at IS NOT NULL",
            name="revoke_requires_approval",
        ),
        UniqueConstraint(
            "id",
            "case_id",
            "field_key",
            name="uq_evidence_entries_id_case_field",
        ),
        Index(
            "uq_evidence_entries_extracted_locator",
            "source_file_id",
            "field_key",
            "extractor_version",
            "block_ordinal",
            "quote_start",
            unique=True,
            postgresql_nulls_not_distinct=True,
            postgresql_where=text("kind = 'extracted'"),
        ),
        Index(
            "uq_evidence_entries_supersedes",
            "supersedes_entry_id",
            unique=True,
            postgresql_where=text("supersedes_entry_id IS NOT NULL"),
        ),
        Index("ix_evidence_entries_case_field", "case_id", "field_key"),
        Index("ix_evidence_entries_source_file_id", "source_file_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid7,
        server_default=text("gen_random_uuid()"),
    )
    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("cases.id", ondelete="RESTRICT"),
        nullable=False,
    )
    field_key: Mapped[str] = mapped_column(Text, nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    value_state: Mapped[str] = mapped_column(Text, nullable=False)
    value_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    value_amount_minor: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    value_currency: Mapped[str | None] = mapped_column(CHAR(3), nullable=True)
    value_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    unknown_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    display_text: Mapped[str] = mapped_column(Text, nullable=False)
    qualifier: Mapped[str | None] = mapped_column(Text, nullable=True)
    source_file_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    block_ordinal: Mapped[int | None] = mapped_column(Integer, nullable=True)
    quote: Mapped[str | None] = mapped_column(Text, nullable=True)
    quote_start: Mapped[int | None] = mapped_column(Integer, nullable=True)
    quote_end: Mapped[int | None] = mapped_column(Integer, nullable=True)
    method: Mapped[str] = mapped_column(Text, nullable=False)
    extractor_version: Mapped[str | None] = mapped_column(Text, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    supersedes_entry_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    approved_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=True,
    )
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    approval_revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    approval_revoked_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
```

## backend/app/modules/files/evidence_service.py

```python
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
```

## backend/app/modules/files/evidence_extractor.py

```python
"""Deterministic rule-based evidence extractors (effective_date, liability_cap, notice_period)."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

EXTRACTOR_VERSION = "1.0.0"

_MONTHS = {
    "january": 1,
    "february": 2,
    "march": 3,
    "april": 4,
    "may": 5,
    "june": 6,
    "july": 7,
    "august": 8,
    "september": 9,
    "october": 10,
    "november": 11,
    "december": 12,
}

_DATE_RE = re.compile(
    r"\b(\d{1,2})\s+(" + "|".join(_MONTHS.keys()) + r")\s+(\d{4})\b",
    re.IGNORECASE,
)
_INR_RE = re.compile(r"\bINR\s+([\d,]+(?:\.\d{1,2})?)\b", re.IGNORECASE)
_DAYS_RE = re.compile(r"\b(\d+)\s+(?:calendar\s+)?days?\b", re.IGNORECASE)
_UNDECIDED_NOTICE_RE = re.compile(
    r"no\s+notice\s+period\s+has\s+been\s+agreed"
    r"|notice\s+period\s+(?:is\s+)?(?:not\s+agreed|undecided|to\s+be\s+determined)",
    re.IGNORECASE,
)


@dataclass(frozen=True, slots=True)
class ExtractedCandidate:
    field_key: str
    value_state: str  # 'value' | 'unknown'
    display_text: str
    qualifier: str  # 'stated' | 'proposed'
    value_date: date | None = None
    value_amount_minor: int | None = None
    value_currency: str | None = None
    value_days: int | None = None
    unknown_reason: str | None = None
    block_ordinal: int | None = None
    quote: str | None = None
    quote_start: int | None = None
    quote_end: int | None = None


def _detect_qualifier(text: str, heading: str | None) -> str:
    combined = f"{heading or ''} {text}".lower()
    if "propos" in combined:
        return "proposed"
    return "stated"


def extract_evidence_from_blocks(blocks: list[dict[str, Any]]) -> list[ExtractedCandidate]:
    """Deterministically extract dates, INR liability caps, and notice periods from blocks."""
    candidates: list[ExtractedCandidate] = []
    found_notice = False

    for block in blocks:
        ordinal = int(block["ordinal"])
        text = str(block.get("text", ""))
        heading = block.get("heading_path")
        low = text.lower()
        qualifier = _detect_qualifier(text, heading)

        # Skip header/metadata lines like "Source issued: ..." or "Prepared by ... on ..."
        is_meta_date = (
            "source issued" in low
            or "prepared by" in low
            or "replacement source issued" in low
        )

        # 1. Effective date
        if (
            not is_meta_date
            and ("effective date" in low or "takes effect" in low)
        ):
            for match in _DATE_RE.finditer(text):
                day = int(match.group(1))
                month = _MONTHS[match.group(2).lower()]
                year = int(match.group(3))
                try:
                    parsed_date = date(year, month, day)
                except ValueError:
                    continue
                quote = text[match.start() : match.end()]
                candidates.append(
                    ExtractedCandidate(
                        field_key="effective_date",
                        value_state="value",
                        value_date=parsed_date,
                        display_text=quote,
                        qualifier=qualifier,
                        block_ordinal=ordinal,
                        quote=quote,
                        quote_start=match.start(),
                        quote_end=match.end(),
                    )
                )

        # 2. Liability cap (INR -> integer minor units / paise)
        if "liability" in low or "aggregate liability" in low:
            for match in _INR_RE.finditer(text):
                raw_num = match.group(1).replace(",", "")
                try:
                    amount_minor = int((Decimal(raw_num) * 100).to_integral_exact())
                except Exception:
                    continue
                quote = text[match.start() : match.end()]
                candidates.append(
                    ExtractedCandidate(
                        field_key="liability_cap",
                        value_state="value",
                        value_amount_minor=amount_minor,
                        value_currency="INR",
                        display_text=f"INR {match.group(1)}",
                        qualifier=qualifier,
                        block_ordinal=ordinal,
                        quote=quote,
                        quote_start=match.start(),
                        quote_end=match.end(),
                    )
                )

        # 3. Notice period (never store unknown as 0!)
        undecided_match = _UNDECIDED_NOTICE_RE.search(text)
        if undecided_match:
            found_notice = True
            quote = text[undecided_match.start() : undecided_match.end()]
            candidates.append(
                ExtractedCandidate(
                    field_key="notice_period",
                    value_state="unknown",
                    unknown_reason="stated_undecided",
                    display_text="Unknown (not agreed)",
                    qualifier="stated",
                    block_ordinal=ordinal,
                    quote=quote,
                    quote_start=undecided_match.start(),
                    quote_end=undecided_match.end(),
                )
            )
        elif "notice" in low:
            for match in _DAYS_RE.finditer(text):
                found_notice = True
                days = int(match.group(1))
                quote = text[match.start() : match.end()]
                candidates.append(
                    ExtractedCandidate(
                        field_key="notice_period",
                        value_state="value",
                        value_days=days,
                        display_text=f"{days} days",
                        qualifier=qualifier,
                        block_ordinal=ordinal,
                        quote=quote,
                        quote_start=match.start(),
                        quote_end=match.end(),
                    )
                )

    if not found_notice:
        candidates.append(
            ExtractedCandidate(
                field_key="notice_period",
                value_state="unknown",
                unknown_reason="clause_absent",
                display_text="Unknown (clause absent)",
                qualifier="stated",
                block_ordinal=None,
                quote=None,
                quote_start=None,
                quote_end=None,
            )
        )

    return candidates
```

## backend/app/modules/merge/schemas.py

```python
"""Pydantic v2 schemas for diff/merge previews (X1-X4) and reviews/approvals (V1-V9)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.modules.documents.schemas import BranchResponse, RevisionSummary
from app.modules.identity.schemas import UserRef


class StrictRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _non_blank(value: str, field_name: str) -> str:
    stripped = value.strip()
    if not stripped:
        raise ValueError(f"{field_name} must not be empty or whitespace-only.")
    return stripped


# ---------------------------------------------------------------------------
# X1 - X4: Diff & Merge Previews
# ---------------------------------------------------------------------------


class DiffSummaryCounts(BaseModel):
    added: int
    deleted: int
    modified: int
    moved: int
    unchanged: int


class WordDiffOp(BaseModel):
    op: Literal["equal", "delete", "insert"]
    text: str


class MoveInfo(BaseModel):
    from_index: int
    to_index: int


class DiffChangeItem(BaseModel):
    block_id: uuid.UUID
    change: Literal["added", "deleted", "modified", "moved"]
    clause_heading: str | None = None
    before: dict[str, Any] | None = None
    after: dict[str, Any] | None = None
    word_diff: list[WordDiffOp] | None = None
    moved: MoveInfo | None = None


class DiffResponse(BaseModel):
    from_revision: RevisionSummary = Field(serialization_alias="from")
    to_revision: RevisionSummary = Field(serialization_alias="to")
    summary: DiffSummaryCounts
    changes: list[DiffChangeItem]


class CreatePreviewRequest(StrictRequestModel):
    expected_target_head_version: int | None = Field(default=None, ge=1)
    expected_source_head_version: int | None = Field(default=None, ge=1)


class PreviewWarning(BaseModel):
    code: str
    message: str


class MergePreviewResponse(BaseModel):
    id: uuid.UUID
    review_request_id: uuid.UUID
    document_id: uuid.UUID
    left_revision_id: uuid.UUID
    right_revision_id: uuid.UUID
    base_revision_id: uuid.UUID
    engine_version: str
    inputs_hash: str
    conflicts: list[dict[str, Any]]
    auto_merged: list[dict[str, Any]]
    resolutions: dict[str, Any]
    resolution_version: int
    is_complete: bool
    result_hash: str | None = None
    created_by: UserRef
    created_at: datetime


class CreatePreviewResponse(BaseModel):
    preview: MergePreviewResponse
    warnings: list[PreviewWarning]


class PreviewResultPayload(BaseModel):
    is_complete: bool
    result_hash: str | None = None
    content: list[dict[str, Any]] | None = None


class GetPreviewResponse(BaseModel):
    preview: MergePreviewResponse
    result: PreviewResultPayload


class ConflictResolutionInput(StrictRequestModel):
    conflict_id: uuid.UUID
    choice: Literal["take_left", "take_right", "custom", "delete"]
    chosen_block: dict[str, Any] | None = None
    reason: str = ""


class UpdateResolutionsRequest(StrictRequestModel):
    expected_resolution_version: int = Field(ge=0)
    resolutions: list[ConflictResolutionInput] = Field(min_length=1)


class ReviewStateRef(BaseModel):
    state: Literal["draft", "in_review", "changes_requested", "approved", "merged"]
    state_version: int


class UpdateResolutionsResponse(BaseModel):
    preview: MergePreviewResponse
    retained_comment_ids: list[uuid.UUID]
    invalidated_approval_id: uuid.UUID | None = None
    review: ReviewStateRef


# ---------------------------------------------------------------------------
# V1 - V9: Reviews & Partner Approvals
# ---------------------------------------------------------------------------


class CreateReviewRequest(StrictRequestModel):
    title: str = Field(min_length=1, max_length=300)
    description: str = Field(default="", max_length=4000)
    target_branch_id: uuid.UUID
    source_branch_id: uuid.UUID

    @field_validator("title")
    @classmethod
    def validate_title(cls, v: str) -> str:
        return _non_blank(v, "title")


class ReviewRequestResponse(BaseModel):
    id: uuid.UUID
    case_id: uuid.UUID
    document_id: uuid.UUID
    target_branch_id: uuid.UUID
    source_branch_id: uuid.UUID
    title: str
    description: str
    state: Literal["draft", "in_review", "changes_requested", "approved", "merged"]
    state_version: int
    requested_by: UserRef
    merged_at: datetime | None = None
    merged_by: UserRef | None = None
    merge_revision_id: uuid.UUID | None = None
    created_at: datetime
    updated_at: datetime


class ReviewListResponse(BaseModel):
    items: list[ReviewRequestResponse]


class ApprovalResponse(BaseModel):
    id: uuid.UUID
    review_request_id: uuid.UUID
    preview_id: uuid.UUID
    resolution_version: int
    left_revision_id: uuid.UUID
    right_revision_id: uuid.UUID
    base_revision_id: uuid.UUID
    result_hash: str
    approved_by: UserRef
    status: Literal["active", "superseded", "consumed", "revoked"]
    status_reason: str | None = None
    status_changed_at: datetime | None = None
    merge_revision_id: uuid.UUID | None = None
    stale: bool
    stale_mismatches: list[str]
    created_at: datetime


class ReviewDetailResponse(BaseModel):
    review: ReviewRequestResponse
    approvals: list[ApprovalResponse]
    current_preview_id: uuid.UUID | None = None


class SubmitReviewRequest(StrictRequestModel):
    expected_state_version: int = Field(ge=1)
    note: str = Field(default="", max_length=2000)


class RequestChangesRequest(StrictRequestModel):
    expected_state_version: int = Field(ge=1)
    reason: str = ""


class CreateApprovalRequest(StrictRequestModel):
    expected_state_version: int = Field(ge=1)
    preview_id: uuid.UUID
    resolution_version: int = Field(ge=0)
    left_revision_id: uuid.UUID
    right_revision_id: uuid.UUID
    base_revision_id: uuid.UUID
    result_hash: str = Field(min_length=64, max_length=64)
    comment: str = Field(default="", max_length=2000)


class CreateApprovalResponse(BaseModel):
    approval: ApprovalResponse
    review: ReviewStateRef


class RevokeApprovalRequest(StrictRequestModel):
    expected_state_version: int = Field(ge=1)
    reason: str = Field(default="", max_length=2000)


class RevokeApprovalResponse(BaseModel):
    approval: ApprovalResponse
    review: ReviewRequestResponse


class ExecuteMergeRequest(StrictRequestModel):
    approval_id: uuid.UUID
    expected_state_version: int = Field(ge=1)
    expected_target_head_version: int = Field(ge=1)
    expected_source_head_version: int = Field(ge=1)


class MergedReviewSummary(BaseModel):
    state: Literal["merged"]
    state_version: int
    merged_at: datetime
    merged_by: UserRef


class ExecuteMergeResponse(BaseModel):
    review: MergedReviewSummary
    approval: ApprovalResponse
    merge_revision: RevisionSummary
    target_branch: BranchResponse
    carried_comment_ids: list[uuid.UUID]


class HistoryActor(BaseModel):
    kind: Literal["user", "system"]
    user: UserRef | None = None


class ReviewHistoryItem(BaseModel):
    at: datetime
    from_state: str | None = Field(default=None, serialization_alias="from")
    to_state: str | None = Field(default=None, serialization_alias="to")
    actor: HistoryActor
    reason: str | None = None
    cause: str | None = None


class ReviewHistoryResponse(BaseModel):
    items: list[ReviewHistoryItem]
```

## backend/app/modules/merge/router.py

```python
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
```

## backend/app/modules/merge/models.py

```python
"""SQLAlchemy 2.0 models for review, merge preview, and approvals (3 core tables)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    CHAR,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.ids import uuid7


class ReviewRequest(Base):
    """Review workflow merging a source branch ('right') into a target branch ('left')."""

    __tablename__ = "review_requests"
    __table_args__ = (
        ForeignKeyConstraint(
            ["document_id", "case_id"],
            ["documents.id", "documents.case_id"],
            ondelete="RESTRICT",
            name="fk_review_requests_document_case",
        ),
        ForeignKeyConstraint(
            ["target_branch_id", "document_id"],
            ["branches.id", "branches.document_id"],
            ondelete="RESTRICT",
            name="fk_review_requests_target_branch",
        ),
        ForeignKeyConstraint(
            ["source_branch_id", "document_id"],
            ["branches.id", "branches.document_id"],
            ondelete="RESTRICT",
            name="fk_review_requests_source_branch",
        ),
        ForeignKeyConstraint(
            ["merge_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            ondelete="RESTRICT",
            name="fk_review_requests_merge_revision",
        ),
        CheckConstraint("target_branch_id <> source_branch_id", name="distinct_branches"),
        CheckConstraint(
            "state IN ('draft','in_review','changes_requested','approved','merged')",
            name="state",
        ),
        CheckConstraint("state_version >= 1", name="state_version_pos"),
        CheckConstraint(
            "(state = 'merged') = ("
            "merged_at IS NOT NULL AND merged_by IS NOT NULL AND merge_revision_id IS NOT NULL"
            ")",
            name="merged_fields",
        ),
        UniqueConstraint("id", "case_id", name="uq_review_requests_id_case_id"),
        UniqueConstraint("id", "document_id", name="uq_review_requests_id_document_id"),
        Index(
            "uq_review_requests_open_pair",
            "target_branch_id",
            "source_branch_id",
            unique=True,
            postgresql_where=text("state <> 'merged'"),
        ),
        Index("ix_review_requests_case_state", "case_id", "state"),
        Index("ix_review_requests_target_branch_id", "target_branch_id"),
        Index("ix_review_requests_source_branch_id", "source_branch_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid7,
        server_default=text("gen_random_uuid()"),
    )
    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("cases.id", ondelete="RESTRICT"),
        nullable=False,
    )
    document_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    target_branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    source_branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("''"))
    state: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("'draft'"))
    state_version: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("1")
    )
    requested_by: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    merged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    merged_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=True,
    )
    merge_revision_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class MergePreview(Base):
    """Computed three-way merge snapshot and mutable conflict resolutions."""

    __tablename__ = "merge_previews"
    __table_args__ = (
        ForeignKeyConstraint(
            ["review_request_id", "document_id"],
            ["review_requests.id", "review_requests.document_id"],
            ondelete="RESTRICT",
            name="fk_merge_previews_review_doc",
        ),
        ForeignKeyConstraint(
            ["review_request_id", "case_id"],
            ["review_requests.id", "review_requests.case_id"],
            ondelete="RESTRICT",
            name="fk_merge_previews_review_case",
        ),
        ForeignKeyConstraint(
            ["left_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            ondelete="RESTRICT",
            name="fk_merge_previews_left_rev",
        ),
        ForeignKeyConstraint(
            ["right_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            ondelete="RESTRICT",
            name="fk_merge_previews_right_rev",
        ),
        ForeignKeyConstraint(
            ["base_revision_id", "document_id"],
            ["revisions.id", "revisions.document_id"],
            ondelete="RESTRICT",
            name="fk_merge_previews_base_rev",
        ),
        CheckConstraint("left_revision_id <> right_revision_id", name="distinct_sides"),
        CheckConstraint("inputs_hash ~ '^[0-9a-f]{64}$'", name="inputs_hash_hex"),
        CheckConstraint("jsonb_typeof(conflicts) = 'array'", name="conflicts_array"),
        CheckConstraint("jsonb_typeof(auto_merged) = 'array'", name="auto_merged_array"),
        CheckConstraint("jsonb_typeof(resolutions) = 'object'", name="resolutions_object"),
        CheckConstraint("resolution_version >= 0", name="resolution_version_nonneg"),
        CheckConstraint(
            "result_content IS NULL OR jsonb_typeof(result_content) = 'array'",
            name="result_content_array",
        ),
        CheckConstraint(
            "result_hash IS NULL OR result_hash ~ '^[0-9a-f]{64}$'",
            name="result_hash_hex",
        ),
        CheckConstraint(
            "is_complete = (result_hash IS NOT NULL AND result_content IS NOT NULL)",
            name="complete_requires_result",
        ),
        UniqueConstraint(
            "review_request_id",
            "inputs_hash",
            name="uq_merge_previews_review_inputs",
        ),
        UniqueConstraint("id", "review_request_id", name="uq_merge_previews_id_review"),
        UniqueConstraint(
            "id",
            "left_revision_id",
            "right_revision_id",
            "base_revision_id",
            name="uq_merge_previews_id_revisions",
        ),
        Index(
            "ix_merge_previews_review_created_desc",
            "review_request_id",
            text("created_at DESC"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid7,
        server_default=text("gen_random_uuid()"),
    )
    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("cases.id", ondelete="RESTRICT"),
        nullable=False,
    )
    document_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    review_request_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    left_revision_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    right_revision_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    base_revision_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    engine_version: Mapped[str] = mapped_column(Text, nullable=False)
    inputs_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    conflicts: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
    auto_merged: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
    resolutions: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    resolution_version: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("0")
    )
    result_content: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB, nullable=True)
    result_hash: Mapped[str | None] = mapped_column(CHAR(64), nullable=True)
    is_complete: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    created_by: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class Approval(Base):
    """Partner approval bound to exact revisions and content hash, plus merge record."""

    __tablename__ = "approvals"
    __table_args__ = (
        ForeignKeyConstraint(
            ["review_request_id", "document_id"],
            ["review_requests.id", "review_requests.document_id"],
            ondelete="RESTRICT",
            name="fk_approvals_review_doc",
        ),
        ForeignKeyConstraint(
            ["review_request_id", "case_id"],
            ["review_requests.id", "review_requests.case_id"],
            ondelete="RESTRICT",
            name="fk_approvals_review_case",
        ),
        ForeignKeyConstraint(
            ["preview_id", "review_request_id"],
            ["merge_previews.id", "merge_previews.review_request_id"],
            ondelete="RESTRICT",
            name="fk_approvals_preview_review",
        ),
        ForeignKeyConstraint(
            ["preview_id", "left_revision_id", "right_revision_id", "base_revision_id"],
            [
                "merge_previews.id",
                "merge_previews.left_revision_id",
                "merge_previews.right_revision_id",
                "merge_previews.base_revision_id",
            ],
            ondelete="RESTRICT",
            name="fk_approvals_preview_revisions",
        ),
        ForeignKeyConstraint(
            ["merge_revision_id", "result_hash"],
            ["revisions.id", "revisions.content_hash"],
            ondelete="RESTRICT",
            name="fk_approvals_merge_rev_hash",
        ),
        ForeignKeyConstraint(
            ["merge_revision_id", "left_revision_id", "right_revision_id"],
            [
                "revisions.id",
                "revisions.parent_revision_id",
                "revisions.merge_parent_revision_id",
            ],
            ondelete="RESTRICT",
            name="fk_approvals_merge_rev_parents",
        ),
        CheckConstraint("result_hash ~ '^[0-9a-f]{64}$'", name="result_hash_hex"),
        CheckConstraint(
            "status IN ('active','superseded','consumed','revoked')",
            name="status",
        ),
        CheckConstraint(
            "status_reason IS NULL OR status_reason IN ("
            "'left_head_changed','right_head_changed','result_changed',"
            "'access_revoked','role_changed','manual_revoke','merged'"
            ")",
            name="status_reason",
        ),
        CheckConstraint(
            "(status = 'consumed') = (merge_revision_id IS NOT NULL)",
            name="consumed_requires_merge_rev",
        ),
        UniqueConstraint(
            "preview_id",
            "resolution_version",
            "approved_by",
            name="uq_approvals_preview_res_approver",
        ),
        Index(
            "uq_approvals_review_active",
            "review_request_id",
            unique=True,
            postgresql_where=text("status = 'active'"),
        ),
        Index(
            "uq_approvals_review_consumed",
            "review_request_id",
            unique=True,
            postgresql_where=text("status = 'consumed'"),
        ),
        Index(
            "ix_approvals_review_created_desc",
            "review_request_id",
            text("created_at DESC"),
        ),
        Index("ix_approvals_status", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid7,
        server_default=text("gen_random_uuid()"),
    )
    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("cases.id", ondelete="RESTRICT"),
        nullable=False,
    )
    document_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    review_request_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    preview_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    resolution_version: Mapped[int] = mapped_column(Integer, nullable=False)
    left_revision_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    right_revision_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    base_revision_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    result_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    approved_by: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    status: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("'active'"))
    status_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    status_changed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    merge_revision_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
```

## backend/app/modules/merge/engine.py

```python
"""Pure deterministic diff, LCA lookup, and block-level three-way merge engine."""

from __future__ import annotations

import copy
import difflib
import hashlib
import json
import re
import uuid
from dataclasses import dataclass
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.documents.blocks import (
    block_plain_text,
    blocks_equal,
    canonicalize_block,
    compute_content_hash,
    strip_rev,
)

ENGINE_VERSION = "vaidh-merge-v1"
_WORD_TOKEN_RE = re.compile(r"\S+|\s+")
_CONFLICT_NS = uuid.UUID("a4b9c1f0-5a2d-4c8f-9e12-3f71d08e2001")


def compute_inputs_hash(
    left_revision_id: uuid.UUID,
    right_revision_id: uuid.UUID,
    base_revision_id: uuid.UUID,
    engine_version: str = ENGINE_VERSION,
) -> str:
    payload = json.dumps(
        {
            "left": str(left_revision_id),
            "right": str(right_revision_id),
            "base": str(base_revision_id),
            "engine": engine_version,
        },
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _deterministic_conflict_id(
    block_id: str, conflict_type: str, base_id: uuid.UUID, left_id: uuid.UUID, right_id: uuid.UUID
) -> str:
    key = f"{base_id}:{left_id}:{right_id}:{block_id}:{conflict_type}"
    return str(uuid.uuid5(_CONFLICT_NS, key))


def _heading_map(blocks: list[dict[str, Any]]) -> dict[str, str | None]:
    """Map each block_id to its nearest preceding heading text (clause label)."""
    result: dict[str, str | None] = {}
    current: str | None = None
    for b in blocks:
        bid = b["block_id"]
        if b.get("type") == "heading":
            current = block_plain_text(b).strip() or None
            result[bid] = current
        else:
            result[bid] = current
    return result


def compute_word_diff(before_text: str, after_text: str) -> list[dict[str, str]]:
    """Compute word-level equal/delete/insert operations preserving whitespace."""
    a_tokens = _WORD_TOKEN_RE.findall(before_text)
    b_tokens = _WORD_TOKEN_RE.findall(after_text)
    matcher = difflib.SequenceMatcher(a=a_tokens, b=b_tokens, autojunk=False)
    ops: list[dict[str, str]] = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            ops.append({"op": "equal", "text": "".join(a_tokens[i1:i2])})
        elif tag == "delete":
            ops.append({"op": "delete", "text": "".join(a_tokens[i1:i2])})
        elif tag == "insert":
            ops.append({"op": "insert", "text": "".join(b_tokens[j1:j2])})
        elif tag == "replace":
            ops.append({"op": "delete", "text": "".join(a_tokens[i1:i2])})
            ops.append({"op": "insert", "text": "".join(b_tokens[j1:j2])})
    return ops


def _moved_block_ids(base_order: list[str], side_order: list[str]) -> set[str]:
    """Identify shared block IDs whose relative order changed (outside the LCS)."""
    base_set = set(base_order)
    side_set = set(side_order)
    common_base = [bid for bid in base_order if bid in side_set]
    common_side = [bid for bid in side_order if bid in base_set]
    if common_base == common_side:
        return set()
    matcher = difflib.SequenceMatcher(a=common_base, b=common_side, autojunk=False)
    stable: set[str] = set()
    for block in matcher.get_matching_blocks():
        for k in range(block.size):
            stable.add(common_base[block.a + k])
    return set(common_base) - stable


def _relative_move_signature(order: list[str], bid: str, shared: set[str]) -> str | None:
    """Return the nearest preceding shared block_id (or None if at start)."""
    try:
        idx = order.index(bid)
    except ValueError:
        return None
    for j in range(idx - 1, -1, -1):
        if order[j] in shared:
            return order[j]
    return "__START__"


def diff_revisions(
    from_blocks_raw: list[dict[str, Any]],
    to_blocks_raw: list[dict[str, Any]],
) -> tuple[dict[str, int], list[dict[str, Any]]]:
    """Two-way block- and word-level diff matched by stable block_id (X1)."""
    from_blocks = strip_rev(from_blocks_raw)
    to_blocks = strip_rev(to_blocks_raw)
    from_map = {b["block_id"]: (i, b) for i, b in enumerate(from_blocks)}
    to_map = {b["block_id"]: (i, b) for i, b in enumerate(to_blocks)}
    from_headings = _heading_map(from_blocks)
    to_headings = _heading_map(to_blocks)
    moved_ids = _moved_block_ids(
        [b["block_id"] for b in from_blocks],
        [b["block_id"] for b in to_blocks],
    )

    summary = {"added": 0, "deleted": 0, "modified": 0, "moved": 0, "unchanged": 0}
    changes: list[dict[str, Any]] = []

    # Process deletions in `from` order.
    for _idx, b in enumerate(from_blocks):
        bid = b["block_id"]
        if bid not in to_map:
            summary["deleted"] += 1
            changes.append(
                {
                    "block_id": bid,
                    "change": "deleted",
                    "clause_heading": from_headings.get(bid),
                    "before": b,
                    "after": None,
                    "word_diff": None,
                    "moved": None,
                }
            )

    # Process `to` order for added, modified, moved, unchanged.
    for to_idx, b in enumerate(to_blocks):
        bid = b["block_id"]
        if bid not in from_map:
            summary["added"] += 1
            changes.append(
                {
                    "block_id": bid,
                    "change": "added",
                    "clause_heading": to_headings.get(bid),
                    "before": None,
                    "after": b,
                    "word_diff": None,
                    "moved": None,
                }
            )
            continue

        from_idx, before_b = from_map[bid]
        is_mod = not blocks_equal(before_b, b)
        is_moved = bid in moved_ids
        if is_mod:
            summary["modified"] += 1
            changes.append(
                {
                    "block_id": bid,
                    "change": "modified",
                    "clause_heading": to_headings.get(bid) or from_headings.get(bid),
                    "before": before_b,
                    "after": b,
                    "word_diff": compute_word_diff(block_plain_text(before_b), block_plain_text(b)),
                    "moved": (
                        {"from_index": from_idx, "to_index": to_idx} if is_moved else None
                    ),
                }
            )
        elif is_moved:
            summary["moved"] += 1
            changes.append(
                {
                    "block_id": bid,
                    "change": "moved",
                    "clause_heading": to_headings.get(bid) or from_headings.get(bid),
                    "before": before_b,
                    "after": b,
                    "word_diff": None,
                    "moved": {"from_index": from_idx, "to_index": to_idx},
                }
            )
        else:
            summary["unchanged"] += 1

    return summary, changes


async def find_unique_lca(
    session: AsyncSession,
    *,
    case_id: uuid.UUID,
    document_id: uuid.UUID,
    left_revision_id: uuid.UUID,
    right_revision_id: uuid.UUID,
) -> tuple[uuid.UUID | None, list[uuid.UUID]]:
    """Find the unique lowest common ancestor over parent_revision_id and merge_parent_revision_id.

    Returns:
      - (lca_id, []) when a unique LCA exists.
      - (None, []) when no common ancestor exists (merge_base_not_found).
      - (None, [cand1, cand2, ...]) when multiple maximal common ancestors exist (criss-cross).
    """
    sql = text(
        """
        WITH RECURSIVE
        left_anc(id) AS (
            SELECT id FROM revisions
            WHERE id = :left_id AND case_id = :case_id AND document_id = :doc_id
            UNION
            SELECT p.parent_id
            FROM left_anc la
            JOIN revisions r
              ON r.id = la.id AND r.case_id = :case_id AND r.document_id = :doc_id
            CROSS JOIN LATERAL (
                VALUES (r.parent_revision_id), (r.merge_parent_revision_id)
            ) AS p(parent_id)
            WHERE p.parent_id IS NOT NULL
        ),
        right_anc(id) AS (
            SELECT id FROM revisions
            WHERE id = :right_id AND case_id = :case_id AND document_id = :doc_id
            UNION
            SELECT p.parent_id
            FROM right_anc ra
            JOIN revisions r
              ON r.id = ra.id AND r.case_id = :case_id AND r.document_id = :doc_id
            CROSS JOIN LATERAL (
                VALUES (r.parent_revision_id), (r.merge_parent_revision_id)
            ) AS p(parent_id)
            WHERE p.parent_id IS NOT NULL
        ),
        common(id) AS (
            SELECT id FROM left_anc
            INTERSECT
            SELECT id FROM right_anc
        ),
        -- Reachable strict ancestors of any common node
        strict_anc_of_common(id, origin) AS (
            SELECT p.parent_id, c.id
            FROM common c
            JOIN revisions r
              ON r.id = c.id AND r.case_id = :case_id AND r.document_id = :doc_id
            CROSS JOIN LATERAL (
                VALUES (r.parent_revision_id), (r.merge_parent_revision_id)
            ) AS p(parent_id)
            WHERE p.parent_id IS NOT NULL
            UNION
            SELECT p.parent_id, s.origin
            FROM strict_anc_of_common s
            JOIN revisions r
              ON r.id = s.id AND r.case_id = :case_id AND r.document_id = :doc_id
            CROSS JOIN LATERAL (
                VALUES (r.parent_revision_id), (r.merge_parent_revision_id)
            ) AS p(parent_id)
            WHERE p.parent_id IS NOT NULL
        )
        SELECT c.id
        FROM common c
        WHERE NOT EXISTS (
            SELECT 1 FROM strict_anc_of_common s
            JOIN common c2 ON c2.id = s.origin
            WHERE s.id = c.id AND s.origin <> c.id
        )
        ORDER BY c.id
        """
    )
    rows = (
        await session.execute(
            sql,
            {
                "case_id": case_id,
                "doc_id": document_id,
                "left_id": left_revision_id,
                "right_id": right_revision_id,
            },
        )
    ).all()
    candidates = [r.id for r in rows]
    if len(candidates) == 1:
        return candidates[0], []
    return None, candidates


@dataclass(frozen=True, slots=True)
class MergeComputation:
    """Deterministic output of the three-way merge engine."""

    merged_blocks: list[dict[str, Any]]
    conflicts: list[dict[str, Any]]
    auto_merged: list[dict[str, Any]]


def _insert_after(
    order: list[str],
    anchor: str | None,
    block_id: str,
) -> None:
    if block_id in order:
        return
    if anchor is None:
        order.insert(0, block_id)
        return
    try:
        idx = order.index(anchor)
        order.insert(idx + 1, block_id)
    except ValueError:
        order.append(block_id)


def _find_prev_present(side_order: list[str], bid: str, present: set[str]) -> str | None:
    try:
        idx = side_order.index(bid)
    except ValueError:
        return None
    for j in range(idx - 1, -1, -1):
        if side_order[j] in present:
            return side_order[j]
    return None


def three_way_merge(
    *,
    base_revision_id: uuid.UUID,
    left_revision_id: uuid.UUID,
    right_revision_id: uuid.UUID,
    base_blocks_raw: list[dict[str, Any]],
    left_blocks_raw: list[dict[str, Any]],
    right_blocks_raw: list[dict[str, Any]],
) -> MergeComputation:
    """Pure deterministic block-level three-way merge matched by stable block_id."""
    base_blocks = strip_rev(base_blocks_raw)
    left_blocks = strip_rev(left_blocks_raw)
    right_blocks = strip_rev(right_blocks_raw)

    base_map = {b["block_id"]: b for b in base_blocks}
    left_map = {b["block_id"]: b for b in left_blocks}
    right_map = {b["block_id"]: b for b in right_blocks}

    base_order = [b["block_id"] for b in base_blocks]
    left_order = [b["block_id"] for b in left_blocks]
    right_order = [b["block_id"] for b in right_blocks]

    headings_left = _heading_map(left_blocks)
    headings_right = _heading_map(right_blocks)
    headings_base = _heading_map(base_blocks)

    left_moved = _moved_block_ids(base_order, left_order)
    right_moved = _moved_block_ids(base_order, right_order)
    shared_all = set(base_order) & set(left_order) & set(right_order)

    resolved_content: dict[str, dict[str, Any]] = {}
    deleted_ids: set[str] = set()
    conflicts: list[dict[str, Any]] = []
    auto_merged: list[dict[str, Any]] = []
    conflict_content_ids: set[str] = set()
    move_winner: dict[str, str] = {}  # block_id -> 'left' | 'right'

    # 1. Inspect every block that existed in base.
    for bid in base_order:
        b_blk = base_map[bid]
        l_blk = left_map.get(bid)
        r_blk = right_map.get(bid)
        heading = headings_left.get(bid) or headings_right.get(bid) or headings_base.get(bid)

        l_del = l_blk is None
        r_del = r_blk is None
        l_mod = (not l_del) and (not blocks_equal(b_blk, l_blk))
        r_mod = (not r_del) and (not blocks_equal(b_blk, r_blk))
        l_mov = (not l_del) and (bid in left_moved)
        r_mov = (not r_del) and (bid in right_moved)

        # Delete cases
        if l_del and r_del:
            deleted_ids.add(bid)
            auto_merged.append(
                {"block_id": bid, "kind": "both_deleted", "clause_heading": heading}
            )
            continue
        if l_del and r_mod:
            conflict_content_ids.add(bid)
            resolved_content[bid] = copy.deepcopy(r_blk)  # placeholder until resolved
            conflicts.append(
                {
                    "conflict_id": _deterministic_conflict_id(
                        bid, "delete_modify", base_revision_id, left_revision_id, right_revision_id
                    ),
                    "block_id": bid,
                    "type": "delete_modify",
                    "clause_heading": heading,
                    "base": b_blk,
                    "left": None,
                    "right": r_blk,
                }
            )
            continue
        if r_del and l_mod:
            conflict_content_ids.add(bid)
            resolved_content[bid] = copy.deepcopy(l_blk)
            conflicts.append(
                {
                    "conflict_id": _deterministic_conflict_id(
                        bid, "modify_delete", base_revision_id, left_revision_id, right_revision_id
                    ),
                    "block_id": bid,
                    "type": "modify_delete",
                    "clause_heading": heading,
                    "base": b_blk,
                    "left": l_blk,
                    "right": None,
                }
            )
            continue
        if l_del:
            deleted_ids.add(bid)
            auto_merged.append(
                {"block_id": bid, "kind": "left_deleted", "clause_heading": heading}
            )
            continue
        if r_del:
            deleted_ids.add(bid)
            auto_merged.append(
                {"block_id": bid, "kind": "right_deleted", "clause_heading": heading}
            )
            continue

        # Both exist: resolve content.
        assert l_blk is not None and r_blk is not None
        if l_mod and r_mod:
            if blocks_equal(l_blk, r_blk):
                resolved_content[bid] = copy.deepcopy(l_blk)
                auto_merged.append(
                    {"block_id": bid, "kind": "identical_edit", "clause_heading": heading}
                )
            else:
                conflict_content_ids.add(bid)
                resolved_content[bid] = copy.deepcopy(l_blk)
                conflicts.append(
                    {
                        "conflict_id": _deterministic_conflict_id(
                            bid,
                            "modify_modify",
                            base_revision_id,
                            left_revision_id,
                            right_revision_id,
                        ),
                        "block_id": bid,
                        "type": "modify_modify",
                        "clause_heading": heading,
                        "base": b_blk,
                        "left": l_blk,
                        "right": r_blk,
                    }
                )
        elif l_mod:
            resolved_content[bid] = copy.deepcopy(l_blk)
            auto_merged.append(
                {"block_id": bid, "kind": "left_modified", "clause_heading": heading}
            )
        elif r_mod:
            resolved_content[bid] = copy.deepcopy(r_blk)
            auto_merged.append(
                {"block_id": bid, "kind": "right_modified", "clause_heading": heading}
            )
        else:
            resolved_content[bid] = copy.deepcopy(b_blk)

        # Resolve move separately so one side moving + other side editing both apply cleanly!
        if l_mov and r_mov:
            l_sig = _relative_move_signature(left_order, bid, shared_all)
            r_sig = _relative_move_signature(right_order, bid, shared_all)
            if l_sig == r_sig:
                move_winner[bid] = "left"
                auto_merged.append(
                    {"block_id": bid, "kind": "identical_move", "clause_heading": heading}
                )
            else:
                conflicts.append(
                    {
                        "conflict_id": _deterministic_conflict_id(
                            bid, "move_move", base_revision_id, left_revision_id, right_revision_id
                        ),
                        "block_id": bid,
                        "type": "move_move",
                        "clause_heading": heading,
                        "base": b_blk,
                        "left": l_blk,
                        "right": r_blk,
                        "left_after": None if l_sig == "__START__" else l_sig,
                        "right_after": None if r_sig == "__START__" else r_sig,
                    }
                )
                move_winner[bid] = "left"
        elif l_mov:
            move_winner[bid] = "left"
            auto_merged.append(
                {"block_id": bid, "kind": "left_moved", "clause_heading": heading}
            )
        elif r_mov:
            move_winner[bid] = "right"
            auto_merged.append(
                {"block_id": bid, "kind": "right_moved", "clause_heading": heading}
            )

    # 2. Compute merged block ordering starting from non-deleted base blocks.
    merged_order = [bid for bid in base_order if bid not in deleted_ids]

    # Apply moves deterministically.
    for bid, side in move_winner.items():
        if bid not in merged_order:
            continue
        side_order = left_order if side == "left" else right_order
        merged_order.remove(bid)
        anchor = _find_prev_present(side_order, bid, set(merged_order))
        _insert_after(merged_order, anchor, bid)

    # 3. Insert newly added blocks from left, then right (identical new IDs deduped).
    new_left = [bid for bid in left_order if bid not in base_map]
    new_right = [bid for bid in right_order if bid not in base_map]

    for bid in new_left:
        l_blk = left_map[bid]
        r_blk = right_map.get(bid)
        heading = headings_left.get(bid)
        if r_blk is not None and not blocks_equal(l_blk, r_blk):
            conflict_content_ids.add(bid)
            conflicts.append(
                {
                    "conflict_id": _deterministic_conflict_id(
                        bid, "modify_modify", base_revision_id, left_revision_id, right_revision_id
                    ),
                    "block_id": bid,
                    "type": "modify_modify",
                    "clause_heading": heading,
                    "base": None,
                    "left": l_blk,
                    "right": r_blk,
                }
            )
        else:
            auto_merged.append(
                {"block_id": bid, "kind": "left_added", "clause_heading": heading}
            )
        resolved_content[bid] = copy.deepcopy(l_blk)
        anchor = _find_prev_present(left_order, bid, set(merged_order))
        _insert_after(merged_order, anchor, bid)

    for bid in new_right:
        if bid in left_map:
            continue
        r_blk = right_map[bid]
        heading = headings_right.get(bid)
        resolved_content[bid] = copy.deepcopy(r_blk)
        auto_merged.append(
            {"block_id": bid, "kind": "right_added", "clause_heading": heading}
        )
        anchor = _find_prev_present(right_order, bid, set(merged_order))
        _insert_after(merged_order, anchor, bid)

    merged_blocks = [resolved_content[bid] for bid in merged_order if bid in resolved_content]
    return MergeComputation(
        merged_blocks=merged_blocks,
        conflicts=conflicts,
        auto_merged=auto_merged,
    )


def apply_resolutions(
    computation: MergeComputation,
    resolutions: dict[str, dict[str, Any]],
) -> tuple[bool, list[dict[str, Any]] | None, str | None]:
    """Apply conflict resolutions to a MergeComputation.

    Returns (is_complete, result_content, result_hash).
    Only populates content & hash when EVERY conflict has a valid resolution.
    """
    if not computation.conflicts:
        content = strip_rev(computation.merged_blocks)
        return True, content, compute_content_hash(content)

    for conflict in computation.conflicts:
        cid = conflict["conflict_id"]
        if cid not in resolutions:
            return False, None, None

    result = copy.deepcopy(computation.merged_blocks)
    by_id = {b["block_id"]: b for b in result}
    order = [b["block_id"] for b in result]

    for conflict in computation.conflicts:
        cid = conflict["conflict_id"]
        res = resolutions[cid]
        choice = res["choice"]
        bid = conflict["block_id"]
        ctype = conflict["type"]

        if ctype == "move_move":
            if choice == "take_left":
                anchor = conflict.get("left_after")
                if bid in order:
                    order.remove(bid)
                    _insert_after(order, anchor, bid)
            elif choice == "take_right":
                anchor = conflict.get("right_after")
                if bid in order:
                    order.remove(bid)
                    _insert_after(order, anchor, bid)
            elif choice == "delete":
                if bid in order:
                    order.remove(bid)
                by_id.pop(bid, None)
            elif choice == "custom":
                chosen = canonicalize_block(res["chosen_block"], keep_rev=False)
                by_id[chosen["block_id"]] = chosen
                if chosen["block_id"] != bid and bid in order:
                    idx = order.index(bid)
                    order[idx] = chosen["block_id"]
                    by_id.pop(bid, None)
            continue

        if choice == "delete":
            if bid in order:
                order.remove(bid)
            by_id.pop(bid, None)
        elif choice == "take_left":
            chosen = conflict.get("left")
            if chosen is None:
                if bid in order:
                    order.remove(bid)
                by_id.pop(bid, None)
            else:
                by_id[bid] = canonicalize_block(chosen, keep_rev=False)
                if bid not in order:
                    order.append(bid)
        elif choice == "take_right":
            chosen = conflict.get("right")
            if chosen is None:
                if bid in order:
                    order.remove(bid)
                by_id.pop(bid, None)
            else:
                by_id[bid] = canonicalize_block(chosen, keep_rev=False)
                if bid not in order:
                    order.append(bid)
        elif choice == "custom":
            chosen = canonicalize_block(res["chosen_block"], keep_rev=False)
            by_id[bid] = chosen
            if bid not in order:
                order.append(bid)

    final_blocks = strip_rev([by_id[bid] for bid in order if bid in by_id])
    return True, final_blocks, compute_content_hash(final_blocks)
```

## backend/app/modules/merge/service.py

```python
"""Transactional services for diffs (X1), merge previews (X2-X4), and reviews/merges (V1-V9)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import null, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.ids import uuid7
from app.modules.collaboration.hub import collaboration_hub
from app.modules.documents.blocks import (
    blocks_plain_text,
    canonicalize_block,
    compute_content_hash,
    extract_block_ids,
    seed_working_content,
    strip_rev,
)
from app.modules.documents.models import Branch, Comment, Document, Revision
from app.modules.documents.schemas import BranchResponse
from app.modules.documents.service import _branch_response, _next_revision_no, _rev_summary
from app.modules.identity.models import CaseMembership, User
from app.modules.identity.policy import CaseAccess, CasePolicy
from app.modules.identity.schemas import UserRef
from app.modules.merge.engine import (
    ENGINE_VERSION,
    apply_resolutions,
    compute_inputs_hash,
    diff_revisions,
    find_unique_lca,
    three_way_merge,
)
from app.modules.merge.models import Approval, MergePreview, ReviewRequest
from app.modules.merge.schemas import (
    ApprovalResponse,
    CreateApprovalRequest,
    CreateApprovalResponse,
    CreatePreviewRequest,
    CreatePreviewResponse,
    CreateReviewRequest,
    DiffChangeItem,
    DiffResponse,
    DiffSummaryCounts,
    ExecuteMergeRequest,
    ExecuteMergeResponse,
    GetPreviewResponse,
    HistoryActor,
    MergedReviewSummary,
    MergePreviewResponse,
    MoveInfo,
    PreviewResultPayload,
    PreviewWarning,
    RequestChangesRequest,
    ReviewDetailResponse,
    ReviewHistoryItem,
    ReviewHistoryResponse,
    ReviewListResponse,
    ReviewRequestResponse,
    ReviewStateRef,
    RevokeApprovalRequest,
    RevokeApprovalResponse,
    SubmitReviewRequest,
    UpdateResolutionsRequest,
    UpdateResolutionsResponse,
    WordDiffOp,
)
from app.modules.platform.models import AuditLog
from app.modules.platform.service import (
    canonical_request_hash,
    lookup_idempotency_key,
    store_idempotency_key,
    write_audit_event,
)


def _user_ref(user: User, *, show_email: bool) -> UserRef:
    return UserRef(
        id=user.id,
        display_name=user.display_name,
        email=user.email if show_email else None,
    )


async def _load_document(
    session: AsyncSession, *, case_id: uuid.UUID, document_id: str | uuid.UUID
) -> Document:
    doc_uuid = (
        document_id
        if isinstance(document_id, uuid.UUID)
        else CasePolicy.parse_uuid_or_404(document_id)
    )
    doc = await session.scalar(
        select(Document).where(Document.id == doc_uuid, Document.case_id == case_id)
    )
    if doc is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    return doc


async def _load_review(
    session: AsyncSession,
    *,
    case_id: uuid.UUID,
    document_id: uuid.UUID,
    review_id: str | uuid.UUID,
    for_update: bool = False,
) -> ReviewRequest:
    rv_uuid = (
        review_id
        if isinstance(review_id, uuid.UUID)
        else CasePolicy.parse_uuid_or_404(review_id)
    )
    stmt = select(ReviewRequest).where(
        ReviewRequest.id == rv_uuid,
        ReviewRequest.case_id == case_id,
        ReviewRequest.document_id == document_id,
    )
    if for_update:
        stmt = stmt.with_for_update()
    review = await session.scalar(stmt)
    if review is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    return review


async def _load_revision(
    session: AsyncSession,
    *,
    case_id: uuid.UUID,
    document_id: uuid.UUID,
    revision_id: uuid.UUID,
) -> Revision:
    rev = await session.scalar(
        select(Revision).where(
            Revision.id == revision_id,
            Revision.case_id == case_id,
            Revision.document_id == document_id,
        )
    )
    if rev is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    return rev


async def _lock_branch_pair(
    session: AsyncSession,
    *,
    case_id: uuid.UUID,
    document_id: uuid.UUID,
    target_branch_id: uuid.UUID,
    source_branch_id: uuid.UUID,
) -> tuple[Branch, Branch]:
    """Lock both branches in ascending UUID order to prevent deadlocks."""
    ordered = sorted([target_branch_id, source_branch_id])
    rows = (
        await session.scalars(
            select(Branch)
            .where(
                Branch.id.in_(ordered),
                Branch.case_id == case_id,
                Branch.document_id == document_id,
            )
            .order_by(Branch.id.asc())
            .with_for_update()
        )
    ).all()
    by_id = {b.id: b for b in rows}
    target = by_id.get(target_branch_id)
    source = by_id.get(source_branch_id)
    if target is None or source is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    return target, source


async def _review_response(
    session: AsyncSession,
    review: ReviewRequest,
    *,
    show_email: bool,
) -> ReviewRequestResponse:
    uids = {review.requested_by}
    if review.merged_by is not None:
        uids.add(review.merged_by)
    users = {
        u.id: u
        for u in (await session.scalars(select(User).where(User.id.in_(uids)))).all()
    }
    return ReviewRequestResponse(
        id=review.id,
        case_id=review.case_id,
        document_id=review.document_id,
        target_branch_id=review.target_branch_id,
        source_branch_id=review.source_branch_id,
        title=review.title,
        description=review.description,
        state=review.state,  # type: ignore[arg-type]
        state_version=review.state_version,
        requested_by=_user_ref(users[review.requested_by], show_email=show_email),
        merged_at=review.merged_at,
        merged_by=(
            _user_ref(users[review.merged_by], show_email=show_email)
            if review.merged_by is not None
            else None
        ),
        merge_revision_id=review.merge_revision_id,
        created_at=review.created_at,
        updated_at=review.updated_at,
    )


def _evaluate_staleness(
    approval: Approval,
    *,
    target_branch: Branch,
    source_branch: Branch,
    latest_preview: MergePreview | None,
) -> list[str]:
    """Compare approval against current branch heads and current preview hash."""
    mismatches: list[str] = []
    if approval.left_revision_id != target_branch.head_revision_id:
        mismatches.append("left_head_changed")
    if approval.right_revision_id != source_branch.head_revision_id:
        mismatches.append("right_head_changed")
    if latest_preview is None or latest_preview.id != approval.preview_id:
        mismatches.append("preview_changed")
    else:
        if latest_preview.resolution_version != approval.resolution_version:
            mismatches.append("resolution_version_changed")
        if latest_preview.result_hash != approval.result_hash:
            mismatches.append("result_changed")
    return mismatches


def _approval_response(
    approval: Approval,
    *,
    approver: User,
    show_email: bool,
    target_branch: Branch,
    source_branch: Branch,
    latest_preview: MergePreview | None,
) -> ApprovalResponse:
    mismatches: list[str] = []
    if approval.status == "active":
        mismatches = _evaluate_staleness(
            approval,
            target_branch=target_branch,
            source_branch=source_branch,
            latest_preview=latest_preview,
        )
    return ApprovalResponse(
        id=approval.id,
        review_request_id=approval.review_request_id,
        preview_id=approval.preview_id,
        resolution_version=approval.resolution_version,
        left_revision_id=approval.left_revision_id,
        right_revision_id=approval.right_revision_id,
        base_revision_id=approval.base_revision_id,
        result_hash=approval.result_hash,
        approved_by=_user_ref(approver, show_email=show_email),
        status=approval.status,  # type: ignore[arg-type]
        status_reason=approval.status_reason,
        status_changed_at=approval.status_changed_at,
        merge_revision_id=approval.merge_revision_id,
        stale=bool(mismatches),
        stale_mismatches=mismatches,
        created_at=approval.created_at,
    )


def _preview_response(
    preview: MergePreview, *, creator: User, show_email: bool
) -> MergePreviewResponse:
    return MergePreviewResponse(
        id=preview.id,
        review_request_id=preview.review_request_id,
        document_id=preview.document_id,
        left_revision_id=preview.left_revision_id,
        right_revision_id=preview.right_revision_id,
        base_revision_id=preview.base_revision_id,
        engine_version=preview.engine_version,
        inputs_hash=preview.inputs_hash,
        conflicts=preview.conflicts,
        auto_merged=preview.auto_merged,
        resolutions=preview.resolutions,
        resolution_version=preview.resolution_version,
        is_complete=preview.is_complete,
        result_hash=preview.result_hash,
        created_by=_user_ref(creator, show_email=show_email),
        created_at=preview.created_at,
    )


async def _get_latest_preview(
    session: AsyncSession, *, review_request_id: uuid.UUID, case_id: uuid.UUID
) -> MergePreview | None:
    return await session.scalar(
        select(MergePreview)
        .where(
            MergePreview.review_request_id == review_request_id,
            MergePreview.case_id == case_id,
        )
        .order_by(MergePreview.created_at.desc(), MergePreview.id.desc())
        .limit(1)
    )


async def _supersede_active_approval(
    session: AsyncSession,
    *,
    review: ReviewRequest,
    reason: str,
    firm_id: uuid.UUID,
    request_id: str | None,
    ip: str | None,
) -> uuid.UUID | None:
    active = await session.scalar(
        select(Approval)
        .where(
            Approval.review_request_id == review.id,
            Approval.case_id == review.case_id,
            Approval.status == "active",
        )
        .with_for_update()
    )
    if active is None:
        return None
    now = datetime.now(UTC)
    active.status = "superseded"
    active.status_reason = reason
    active.status_changed_at = now
    if review.state == "approved":
        review.state = "in_review"
        review.state_version += 1
    await write_audit_event(
        session,
        action="review.approval_superseded",
        outcome="success",
        entity_type="approval",
        actor_kind="system",
        actor_user_id=None,
        firm_id=firm_id,
        case_id=review.case_id,
        document_id=review.document_id,
        entity_id=active.id,
        request_id=request_id,
        details={
            "review_request_id": str(review.id),
            "from": "approved",
            "to": review.state,
            "cause": reason,
        },
        ip=ip,
    )
    return active.id


# ---------------------------------------------------------------------------
# X1: Diff two saved revisions
# ---------------------------------------------------------------------------


async def diff_document_revisions(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    from_id: str,
    to_id: str,
) -> DiffResponse:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    from_uuid = CasePolicy.parse_uuid_or_404(from_id)
    to_uuid = CasePolicy.parse_uuid_or_404(to_id)
    if from_uuid == to_uuid:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="from and to revision IDs must be different.",
        )
    rev_from = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=from_uuid
    )
    rev_to = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=to_uuid
    )
    author_ids = {rev_from.author_id, rev_to.author_id}
    authors = {
        u.id: u
        for u in (await session.scalars(select(User).where(User.id.in_(author_ids)))).all()
    }
    show_email = access.role == "partner"
    summary_dict, raw_changes = diff_revisions(rev_from.content, rev_to.content)
    changes = [
        DiffChangeItem(
            block_id=uuid.UUID(c["block_id"]),
            change=c["change"],
            clause_heading=c["clause_heading"],
            before=c["before"],
            after=c["after"],
            word_diff=(
                [WordDiffOp(**op) for op in c["word_diff"]] if c["word_diff"] is not None else None
            ),
            moved=MoveInfo(**c["moved"]) if c["moved"] is not None else None,
        )
        for c in raw_changes
    ]
    return DiffResponse(
        from_revision=_rev_summary(rev_from, authors[rev_from.author_id], show_email=show_email),
        to_revision=_rev_summary(rev_to, authors[rev_to.author_id], show_email=show_email),
        summary=DiffSummaryCounts(**summary_dict),
        changes=changes,
    )


# ---------------------------------------------------------------------------
# V1 - V3: Create / List / Detail Reviews
# ---------------------------------------------------------------------------


async def create_review(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    payload: CreateReviewRequest,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    scope = f"doc.{doc.id}.reviews.create"
    req_hash = canonical_request_hash(payload.model_dump(mode="json"))

    replay = await lookup_idempotency_key(
        session,
        user_id=access.user.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
    )
    if replay is not None:
        return replay[1], replay[0], True

    if payload.target_branch_id == payload.source_branch_id:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="target_branch_id and source_branch_id must be different branches.",
        )

    await _lock_branch_pair(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=payload.target_branch_id,
        source_branch_id=payload.source_branch_id,
    )

    existing_open = await session.scalar(
        select(ReviewRequest.id).where(
            ReviewRequest.target_branch_id == payload.target_branch_id,
            ReviewRequest.source_branch_id == payload.source_branch_id,
            ReviewRequest.state != "merged",
        )
    )
    if existing_open is not None:
        raise AppError(
            status_code=409,
            code="review_already_open",
            message="An open review already exists for this branch pair.",
            details={"review_id": str(existing_open)},
        )

    review = ReviewRequest(
        id=uuid7(),
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=payload.target_branch_id,
        source_branch_id=payload.source_branch_id,
        title=payload.title,
        description=payload.description,
        state="draft",
        state_version=1,
        requested_by=access.user.id,
    )
    session.add(review)
    await session.flush()

    await write_audit_event(
        session,
        action="review.created",
        outcome="success",
        entity_type="review_request",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=review.id,
        request_id=request_id,
        details={
            "from": None,
            "to": "draft",
            "target_branch_id": str(review.target_branch_id),
            "source_branch_id": str(review.source_branch_id),
        },
        ip=ip,
    )
    body = (
        await _review_response(session, review, show_email=access.role == "partner")
    ).model_dump(mode="json")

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
        return concurrent_replay[1], concurrent_replay[0], True

    await session.commit()
    return body, 201, False


async def list_reviews(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    state_filter: str | None,
    branch_id_filter: str | None,
) -> ReviewListResponse:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    stmt = select(ReviewRequest).where(
        ReviewRequest.case_id == access.case.id,
        ReviewRequest.document_id == doc.id,
    )
    if state_filter:
        if state_filter not in {"draft", "in_review", "changes_requested", "approved", "merged"}:
            raise AppError(
                status_code=422, code="validation_error", message="Invalid review state filter."
            )
        stmt = stmt.where(ReviewRequest.state == state_filter)
    if branch_id_filter:
        b_uuid = CasePolicy.parse_uuid_or_404(branch_id_filter)
        stmt = stmt.where(
            (ReviewRequest.target_branch_id == b_uuid)
            | (ReviewRequest.source_branch_id == b_uuid)
        )
    stmt = stmt.order_by(ReviewRequest.created_at.desc(), ReviewRequest.id.desc())
    reviews = list((await session.scalars(stmt)).all())
    show_email = access.role == "partner"
    items = [await _review_response(session, r, show_email=show_email) for r in reviews]
    return ReviewListResponse(items=items)


async def get_review_detail(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
) -> tuple[ReviewDetailResponse, int]:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id
    )
    target_branch, source_branch = await _lock_branch_pair(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=review.target_branch_id,
        source_branch_id=review.source_branch_id,
    )
    latest_preview = await _get_latest_preview(
        session, review_request_id=review.id, case_id=access.case.id
    )
    approvals = list(
        (
            await session.scalars(
                select(Approval)
                .where(
                    Approval.review_request_id == review.id,
                    Approval.case_id == access.case.id,
                )
                .order_by(Approval.created_at.desc(), Approval.id.desc())
            )
        ).all()
    )
    approver_ids = {a.approved_by for a in approvals}
    approvers = (
        {
            u.id: u
            for u in (await session.scalars(select(User).where(User.id.in_(approver_ids)))).all()
        }
        if approver_ids
        else {}
    )
    show_email = access.role == "partner"
    resp = ReviewDetailResponse(
        review=await _review_response(session, review, show_email=show_email),
        approvals=[
            _approval_response(
                a,
                approver=approvers[a.approved_by],
                show_email=show_email,
                target_branch=target_branch,
                source_branch=source_branch,
                latest_preview=latest_preview,
            )
            for a in approvals
        ],
        current_preview_id=latest_preview.id if latest_preview else None,
    )
    return resp, review.state_version


# ---------------------------------------------------------------------------
# X2 - X4: Merge Preview & Conflict Resolution
# ---------------------------------------------------------------------------


async def create_or_get_preview(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    payload: CreatePreviewRequest,
    request_id: str | None,
    ip: str | None,
) -> tuple[CreatePreviewResponse, int]:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id, for_update=True
    )
    if review.state == "merged":
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="Cannot create a merge preview for an already merged review.",
        )

    target_branch, source_branch = await _lock_branch_pair(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=review.target_branch_id,
        source_branch_id=review.source_branch_id,
    )

    if (
        payload.expected_target_head_version is not None
        and target_branch.head_version != payload.expected_target_head_version
    ):
        raise AppError(
            status_code=409,
            code="head_version_mismatch",
            message="Target branch head version has changed.",
            details={"current_head_version": target_branch.head_version},
        )
    if (
        payload.expected_source_head_version is not None
        and source_branch.head_version != payload.expected_source_head_version
    ):
        raise AppError(
            status_code=409,
            code="head_version_mismatch",
            message="Source branch head version has changed.",
            details={"current_head_version": source_branch.head_version},
        )

    left_rev_id = target_branch.head_revision_id
    right_rev_id = source_branch.head_revision_id
    if left_rev_id == right_rev_id:
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="Target and source branches point to the same revision.",
        )

    warnings: list[PreviewWarning] = []
    if target_branch.working_version > target_branch.saved_version:
        warnings.append(
            PreviewWarning(
                code="target_working_copy_dirty",
                message=(
                    "Unsaved edits on the target branch are not included; "
                    "save a version before merging."
                ),
            )
        )
    if source_branch.working_version > source_branch.saved_version:
        warnings.append(
            PreviewWarning(
                code="source_working_copy_dirty",
                message=(
                    "Unsaved edits on the source branch are not included; "
                    "save a version before merging."
                ),
            )
        )

    lca_id, candidates = await find_unique_lca(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        left_revision_id=left_rev_id,
        right_revision_id=right_rev_id,
    )
    if lca_id is None:
        code = "merge_base_ambiguous" if len(candidates) > 1 else "merge_base_not_found"
        await write_audit_event(
            session,
            action="merge.preview_failed",
            outcome="rejected",
            entity_type="review_request",
            actor_user_id=access.user.id,
            firm_id=access.user.firm_id,
            case_id=access.case.id,
            document_id=doc.id,
            entity_id=review.id,
            request_id=request_id,
            details={"reason": code, "candidates": [str(c) for c in candidates]},
            ip=ip,
        )
        await session.commit()
        raise AppError(
            status_code=409,
            code=code,
            message=(
                "Multiple candidate merge bases found; cannot guess a merge base."
                if code == "merge_base_ambiguous"
                else "No common ancestor revision found for these branches."
            ),
            details={"candidate_revision_ids": [str(c) for c in candidates]},
        )

    inputs_hash = compute_inputs_hash(left_rev_id, right_rev_id, lca_id, ENGINE_VERSION)
    existing = await session.scalar(
        select(MergePreview).where(
            MergePreview.review_request_id == review.id,
            MergePreview.inputs_hash == inputs_hash,
        )
    )
    if existing is not None:
        creator = await session.get(User, existing.created_by)
        assert creator is not None
        return (
            CreatePreviewResponse(
                preview=_preview_response(
                    existing, creator=creator, show_email=access.role == "partner"
                ),
                warnings=warnings,
            ),
            200,
        )

    base_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=lca_id
    )
    left_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=left_rev_id
    )
    right_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=right_rev_id
    )

    comp = three_way_merge(
        base_revision_id=lca_id,
        left_revision_id=left_rev_id,
        right_revision_id=right_rev_id,
        base_blocks_raw=base_rev.content,
        left_blocks_raw=left_rev.content,
        right_blocks_raw=right_rev.content,
    )
    is_complete, result_content, result_hash = apply_resolutions(comp, {})

    preview = MergePreview(
        id=uuid7(),
        case_id=access.case.id,
        document_id=doc.id,
        review_request_id=review.id,
        left_revision_id=left_rev_id,
        right_revision_id=right_rev_id,
        base_revision_id=lca_id,
        engine_version=ENGINE_VERSION,
        inputs_hash=inputs_hash,
        conflicts=comp.conflicts,
        auto_merged=comp.auto_merged,
        resolutions={},
        resolution_version=0,
        result_content=result_content if is_complete else null(),
        result_hash=result_hash if is_complete else None,
        is_complete=is_complete,
        created_by=access.user.id,
    )
    session.add(preview)
    await session.flush()

    await write_audit_event(
        session,
        action="merge.preview_created",
        outcome="success",
        entity_type="merge_preview",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=preview.id,
        request_id=request_id,
        details={
            "review_request_id": str(review.id),
            "conflict_count": len(comp.conflicts),
            "is_complete": is_complete,
        },
        ip=ip,
    )
    await session.commit()

    return (
        CreatePreviewResponse(
            preview=_preview_response(
                preview, creator=access.user, show_email=access.role == "partner"
            ),
            warnings=warnings,
        ),
        201,
    )


async def get_preview(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    preview_id: str,
) -> GetPreviewResponse:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id
    )
    pv_uuid = CasePolicy.parse_uuid_or_404(preview_id)
    preview = await session.scalar(
        select(MergePreview).where(
            MergePreview.id == pv_uuid,
            MergePreview.review_request_id == review.id,
            MergePreview.case_id == access.case.id,
        )
    )
    if preview is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    creator = await session.get(User, preview.created_by)
    assert creator is not None
    return GetPreviewResponse(
        preview=_preview_response(preview, creator=creator, show_email=access.role == "partner"),
        result=PreviewResultPayload(
            is_complete=preview.is_complete,
            result_hash=preview.result_hash if preview.is_complete else None,
            content=preview.result_content if preview.is_complete else None,
        ),
    )


async def update_preview_resolutions(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    preview_id: str,
    payload: UpdateResolutionsRequest,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    scope = f"preview.{preview_id}.resolutions"
    req_hash = canonical_request_hash(payload.model_dump(mode="json"))

    replay = await lookup_idempotency_key(
        session,
        user_id=access.user.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
    )
    if replay is not None:
        return replay[1], replay[0], True

    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id, for_update=True
    )
    if review.state == "merged":
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="Cannot update resolutions on an already merged review.",
        )

    target_branch, source_branch = await _lock_branch_pair(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=review.target_branch_id,
        source_branch_id=review.source_branch_id,
    )

    pv_uuid = CasePolicy.parse_uuid_or_404(preview_id)
    preview = await session.scalar(
        select(MergePreview)
        .where(
            MergePreview.id == pv_uuid,
            MergePreview.review_request_id == review.id,
            MergePreview.case_id == access.case.id,
        )
        .with_for_update()
    )
    if preview is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")

    if (
        preview.left_revision_id != target_branch.head_revision_id
        or preview.right_revision_id != source_branch.head_revision_id
    ):
        raise AppError(
            status_code=409,
            code="preview_outdated",
            message="Branch heads have moved; create a new merge preview.",
        )

    if preview.resolution_version != payload.expected_resolution_version:
        raise AppError(
            status_code=409,
            code="resolution_version_stale",
            message="Another resolution edit occurred first; reload the preview.",
            details={"current_resolution_version": preview.resolution_version},
        )

    conflict_by_id = {c["conflict_id"]: c for c in preview.conflicts}
    updated_resolutions = dict(preview.resolutions or {})
    resolved_block_ids: list[uuid.UUID] = []

    for item in payload.resolutions:
        cid = str(item.conflict_id)
        conflict = conflict_by_id.get(cid)
        if conflict is None:
            raise AppError(
                status_code=404,
                code="not_found",
                message="Conflict not found in this preview.",
            )
        reason = item.reason.strip()
        if not reason:
            raise AppError(
                status_code=422,
                code="reason_required",
                message="A non-empty reason is required for every conflict resolution.",
            )

        chosen_block = None
        if item.choice == "custom":
            if item.chosen_block is None:
                raise AppError(
                    status_code=422,
                    code="validation_error",
                    message="chosen_block is required when choice is 'custom'.",
                )
            chosen_block = canonicalize_block(item.chosen_block, keep_rev=False)
        elif item.choice == "take_left":
            chosen_block = conflict.get("left")
        elif item.choice == "take_right":
            chosen_block = conflict.get("right")

        bid = uuid.UUID(conflict["block_id"])
        resolved_block_ids.append(bid)
        open_comment_ids = list(
            (
                await session.scalars(
                    select(Comment.id).where(
                        Comment.case_id == access.case.id,
                        Comment.document_id == doc.id,
                        Comment.branch_id.in_([target_branch.id, source_branch.id]),
                        Comment.block_id == bid,
                        Comment.status == "open",
                    )
                )
            ).all()
        )
        updated_resolutions[cid] = {
            "choice": item.choice,
            "chosen_block": chosen_block,
            "reason": reason,
            "resolved_by": str(access.user.id),
            "retained_comment_ids": [str(c) for c in open_comment_ids],
        }

    # Recompute deterministic merge from base/left/right and apply resolutions.
    base_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=preview.base_revision_id
    )
    left_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=preview.left_revision_id
    )
    right_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=preview.right_revision_id
    )
    comp = three_way_merge(
        base_revision_id=preview.base_revision_id,
        left_revision_id=preview.left_revision_id,
        right_revision_id=preview.right_revision_id,
        base_blocks_raw=base_rev.content,
        left_blocks_raw=left_rev.content,
        right_blocks_raw=right_rev.content,
    )
    is_complete, result_content, result_hash = apply_resolutions(comp, updated_resolutions)

    preview.resolutions = updated_resolutions
    preview.resolution_version += 1
    preview.is_complete = is_complete
    preview.result_content = result_content if is_complete else null()
    preview.result_hash = result_hash if is_complete else None

    invalidated_id = await _supersede_active_approval(
        session,
        review=review,
        reason="result_changed",
        firm_id=access.user.firm_id,
        request_id=request_id,
        ip=ip,
    )
    await session.flush()

    retained_all: list[uuid.UUID] = []
    seen_c: set[str] = set()
    for rval in updated_resolutions.values():
        for cid_str in rval.get("retained_comment_ids", []):
            if cid_str not in seen_c:
                seen_c.add(cid_str)
                retained_all.append(uuid.UUID(cid_str))

    creator = await session.get(User, preview.created_by)
    assert creator is not None
    body = UpdateResolutionsResponse(
        preview=_preview_response(preview, creator=creator, show_email=access.role == "partner"),
        retained_comment_ids=retained_all,
        invalidated_approval_id=invalidated_id,
        review=ReviewStateRef(state=review.state, state_version=review.state_version),  # type: ignore[arg-type]
    ).model_dump(mode="json")

    await write_audit_event(
        session,
        action="merge.resolutions_updated",
        outcome="success",
        entity_type="merge_preview",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=preview.id,
        request_id=request_id,
        details={
            "review_request_id": str(review.id),
            "resolution_version": preview.resolution_version,
            "is_complete": is_complete,
            "invalidated_approval_id": str(invalidated_id) if invalidated_id else None,
        },
        ip=ip,
    )
    concurrent_replay = await store_idempotency_key(
        session,
        user_id=access.user.id,
        case_id=access.case.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
        response_status=200,
        response_body=body,
    )
    if concurrent_replay is not None:
        await session.rollback()
        return concurrent_replay[1], concurrent_replay[0], True

    await session.commit()
    return body, 200, False


# ---------------------------------------------------------------------------
# V4 - V5: Submit & Request Changes
# ---------------------------------------------------------------------------


async def submit_review(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    payload: SubmitReviewRequest,
    request_id: str | None,
    ip: str | None,
) -> ReviewRequestResponse:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id, for_update=True
    )
    if review.state_version != payload.expected_state_version:
        raise AppError(
            status_code=409,
            code="state_version_mismatch",
            message="Review state version has changed.",
            details={"current_state_version": review.state_version},
        )
    if review.state not in {"draft", "changes_requested"}:
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message=f"Cannot submit a review in state '{review.state}'.",
        )
    prev_state = review.state
    review.state = "in_review"
    review.state_version += 1
    await session.flush()

    await write_audit_event(
        session,
        action="review.submitted",
        outcome="success",
        entity_type="review_request",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=review.id,
        request_id=request_id,
        details={"from": prev_state, "to": "in_review", "reason": payload.note.strip() or None},
        ip=ip,
    )
    await session.commit()
    return await _review_response(session, review, show_email=access.role == "partner")


async def request_changes(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    payload: RequestChangesRequest,
    request_id: str | None,
    ip: str | None,
) -> ReviewRequestResponse:
    reason = payload.reason.strip()
    if not reason:
        raise AppError(
            status_code=422,
            code="reason_required",
            message="A non-empty reason is required when requesting changes.",
        )
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id, for_update=True
    )
    if access.role == "editor" and review.requested_by == access.user.id:
        raise AppError(
            status_code=403,
            code="permission_denied",
            message="Editors cannot request changes on their own review request.",
        )
    if review.state_version != payload.expected_state_version:
        raise AppError(
            status_code=409,
            code="state_version_mismatch",
            message="Review state version has changed.",
            details={"current_state_version": review.state_version},
        )
    if review.state != "in_review":
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message=f"Cannot request changes when review is in state '{review.state}'.",
        )
    review.state = "changes_requested"
    review.state_version += 1
    await session.flush()

    await write_audit_event(
        session,
        action="review.changes_requested",
        outcome="success",
        entity_type="review_request",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=review.id,
        request_id=request_id,
        details={"from": "in_review", "to": "changes_requested", "reason": reason},
        ip=ip,
    )
    await session.commit()
    return await _review_response(session, review, show_email=access.role == "partner")


# ---------------------------------------------------------------------------
# V6 - V7: Partner Approval & Revocation
# ---------------------------------------------------------------------------


async def create_approval(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    payload: CreateApprovalRequest,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    scope = f"review.{review_id}.approvals.create"
    req_hash = canonical_request_hash(payload.model_dump(mode="json"))

    replay = await lookup_idempotency_key(
        session,
        user_id=access.user.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
    )
    if replay is not None:
        return replay[1], replay[0], True

    # (1) Lock review & check state + state_version.
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id, for_update=True
    )
    if review.state_version != payload.expected_state_version:
        raise AppError(
            status_code=409,
            code="state_version_mismatch",
            message="Review state version has changed.",
            details={"current_state_version": review.state_version},
        )
    if review.state != "in_review":
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message=f"Review must be in 'in_review' to approve (currently '{review.state}').",
        )

    # (2) Lock branches in ascending ID order & check heads + current preview.
    target_branch, source_branch = await _lock_branch_pair(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=review.target_branch_id,
        source_branch_id=review.source_branch_id,
    )
    latest_preview = await _get_latest_preview(
        session, review_request_id=review.id, case_id=access.case.id
    )
    if latest_preview is None:
        raise AppError(
            status_code=409,
            code="stale_approval",
            message="No merge preview exists for this review.",
            details={"mismatches": ["preview_missing"]},
        )

    mismatches: list[str] = []
    if payload.left_revision_id != target_branch.head_revision_id:
        mismatches.append("left_head_changed")
    if payload.right_revision_id != source_branch.head_revision_id:
        mismatches.append("right_head_changed")
    if payload.preview_id != latest_preview.id:
        mismatches.append("preview_changed")
    if payload.base_revision_id != latest_preview.base_revision_id:
        mismatches.append("base_changed")
    if mismatches:
        raise AppError(
            status_code=409,
            code="stale_approval",
            message="The reviewed content no longer matches the branches.",
            details={
                "mismatches": mismatches,
                "current": {
                    "left_revision_id": str(target_branch.head_revision_id),
                    "right_revision_id": str(source_branch.head_revision_id),
                    "preview_id": str(latest_preview.id),
                    "resolution_version": latest_preview.resolution_version,
                    "result_hash": latest_preview.result_hash,
                },
            },
        )

    # (3) Require preview complete and matching resolution_version + result_hash.
    if not latest_preview.is_complete or latest_preview.result_hash is None:
        raise AppError(
            status_code=409,
            code="conflicts_unresolved",
            message="Every merge conflict must be resolved before approving.",
        )
    if (
        payload.resolution_version != latest_preview.resolution_version
        or payload.result_hash != latest_preview.result_hash
    ):
        raise AppError(
            status_code=409,
            code="stale_approval",
            message="The reviewed combined text no longer matches the preview.",
            details={
                "mismatches": ["result_changed"],
                "current": {
                    "left_revision_id": str(target_branch.head_revision_id),
                    "right_revision_id": str(source_branch.head_revision_id),
                    "preview_id": str(latest_preview.id),
                    "resolution_version": latest_preview.resolution_version,
                    "result_hash": latest_preview.result_hash,
                },
            },
        )

    # (4) Re-read caller partner membership right now inside this transaction.
    partner_check = await session.scalar(
        select(CaseMembership.id).where(
            CaseMembership.case_id == access.case.id,
            CaseMembership.firm_id == access.user.firm_id,
            CaseMembership.user_id == access.user.id,
            CaseMembership.role == "partner",
            CaseMembership.status == "active",
        )
    )
    if partner_check is None:
        raise AppError(
            status_code=403,
            code="permission_denied",
            message="Only an active case partner may approve a review.",
        )

    # (5) Ensure no other active approval exists.
    existing_active = await session.scalar(
        select(Approval.id).where(
            Approval.review_request_id == review.id, Approval.status == "active"
        )
    )
    if existing_active is not None:
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="An active approval already exists for this review.",
        )

    approval = Approval(
        id=uuid7(),
        case_id=access.case.id,
        document_id=doc.id,
        review_request_id=review.id,
        preview_id=latest_preview.id,
        resolution_version=latest_preview.resolution_version,
        left_revision_id=latest_preview.left_revision_id,
        right_revision_id=latest_preview.right_revision_id,
        base_revision_id=latest_preview.base_revision_id,
        result_hash=latest_preview.result_hash,
        approved_by=access.user.id,
        status="active",
    )
    session.add(approval)
    review.state = "approved"
    review.state_version += 1
    try:
        await session.flush()
    except IntegrityError as exc:
        await session.rollback()
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="Approval conflicted with an existing active approval.",
        ) from exc

    await write_audit_event(
        session,
        action="review.approved",
        outcome="success",
        entity_type="approval",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=approval.id,
        request_id=request_id,
        details={
            "review_request_id": str(review.id),
            "from": "in_review",
            "to": "approved",
            "result_hash": approval.result_hash,
            "reason": payload.comment.strip() or None,
        },
        ip=ip,
    )
    body = CreateApprovalResponse(
        approval=_approval_response(
            approval,
            approver=access.user,
            show_email=True,
            target_branch=target_branch,
            source_branch=source_branch,
            latest_preview=latest_preview,
        ),
        review=ReviewStateRef(state="approved", state_version=review.state_version),
    ).model_dump(mode="json")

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
        return concurrent_replay[1], concurrent_replay[0], True

    await session.commit()
    return body, 201, False


async def revoke_approval(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    approval_id: str,
    payload: RevokeApprovalRequest,
    request_id: str | None,
    ip: str | None,
) -> RevokeApprovalResponse:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id, for_update=True
    )
    if review.state_version != payload.expected_state_version:
        raise AppError(
            status_code=409,
            code="state_version_mismatch",
            message="Review state version has changed.",
            details={"current_state_version": review.state_version},
        )
    app_uuid = CasePolicy.parse_uuid_or_404(approval_id)
    approval = await session.scalar(
        select(Approval)
        .where(
            Approval.id == app_uuid,
            Approval.review_request_id == review.id,
            Approval.case_id == access.case.id,
        )
        .with_for_update()
    )
    if approval is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    if approval.status != "active":
        raise AppError(
            status_code=409,
            code="approval_not_active",
            message="Only an active approval can be revoked.",
        )
    target_branch, source_branch = await _lock_branch_pair(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=review.target_branch_id,
        source_branch_id=review.source_branch_id,
    )
    latest_preview = await _get_latest_preview(
        session, review_request_id=review.id, case_id=access.case.id
    )

    approval.status = "revoked"
    approval.status_reason = "manual_revoke"
    approval.status_changed_at = datetime.now(UTC)
    if review.state == "approved":
        review.state = "in_review"
        review.state_version += 1
    await session.flush()

    await write_audit_event(
        session,
        action="review.approval_revoked",
        outcome="success",
        entity_type="approval",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=approval.id,
        request_id=request_id,
        details={
            "review_request_id": str(review.id),
            "from": "approved",
            "to": review.state,
            "reason": payload.reason.strip() or None,
            "cause": "manual_revoke",
        },
        ip=ip,
    )
    await session.commit()
    approver = await session.get(User, approval.approved_by)
    assert approver is not None
    return RevokeApprovalResponse(
        approval=_approval_response(
            approval,
            approver=approver,
            show_email=True,
            target_branch=target_branch,
            source_branch=source_branch,
            latest_preview=latest_preview,
        ),
        review=await _review_response(session, review, show_email=True),
    )


# ---------------------------------------------------------------------------
# V8: Atomic Merge Execution
# ---------------------------------------------------------------------------


async def execute_merge(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    payload: ExecuteMergeRequest,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    scope = f"review.{review_id}.merge"
    req_hash = canonical_request_hash(payload.model_dump(mode="json"))

    replay = await lookup_idempotency_key(
        session,
        user_id=access.user.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
    )
    if replay is not None:
        return replay[1], 200, True

    # Lock review, then lock both branches in ascending UUID order.
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id, for_update=True
    )
    if review.state == "merged":
        raise AppError(
            status_code=409,
            code="already_merged",
            message="This review has already been merged.",
            details={"merge_revision_id": str(review.merge_revision_id)},
        )
    if review.state_version != payload.expected_state_version:
        raise AppError(
            status_code=409,
            code="state_version_mismatch",
            message="Review state version has changed.",
            details={"current_state_version": review.state_version},
        )
    if review.state != "approved":
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message=f"Review must be 'approved' to merge (currently '{review.state}').",
        )

    target_branch, source_branch = await _lock_branch_pair(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=review.target_branch_id,
        source_branch_id=review.source_branch_id,
    )

    if target_branch.head_version != payload.expected_target_head_version:
        raise AppError(
            status_code=409,
            code="head_version_mismatch",
            message="Target branch head version has changed.",
            details={"current_head_version": target_branch.head_version},
        )
    if source_branch.head_version != payload.expected_source_head_version:
        raise AppError(
            status_code=409,
            code="head_version_mismatch",
            message="Source branch head version has changed.",
            details={"current_head_version": source_branch.head_version},
        )

    approval = await session.scalar(
        select(Approval)
        .where(
            Approval.id == payload.approval_id,
            Approval.review_request_id == review.id,
            Approval.case_id == access.case.id,
        )
        .with_for_update()
    )
    if approval is None:
        raise AppError(status_code=404, code="not_found", message="Approval not found.")
    if approval.status != "active":
        raise AppError(
            status_code=409,
            code="approval_not_active",
            message=f"Approval is not active (status: '{approval.status}').",
        )

    preview = await session.scalar(
        select(MergePreview)
        .where(
            MergePreview.id == approval.preview_id,
            MergePreview.review_request_id == review.id,
            MergePreview.case_id == access.case.id,
        )
        .with_for_update()
    )
    if preview is None:
        raise AppError(status_code=409, code="stale_approval", message="Preview not found.")

    # Verify heads and resolution version match approval. If moved, supersede and commit!
    stale_reason: str | None = None
    mismatches: list[str] = []
    if approval.left_revision_id != target_branch.head_revision_id:
        stale_reason = "left_head_changed"
        mismatches.append("left_head_changed")
    if approval.right_revision_id != source_branch.head_revision_id:
        stale_reason = stale_reason or "right_head_changed"
        mismatches.append("right_head_changed")
    if preview.resolution_version != approval.resolution_version:
        stale_reason = stale_reason or "result_changed"
        mismatches.append("result_changed")

    # Recompute the merge deterministically from stored base/left/right + resolutions.
    base_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=approval.base_revision_id
    )
    left_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=approval.left_revision_id
    )
    right_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=approval.right_revision_id
    )
    comp = three_way_merge(
        base_revision_id=approval.base_revision_id,
        left_revision_id=approval.left_revision_id,
        right_revision_id=approval.right_revision_id,
        base_blocks_raw=base_rev.content,
        left_blocks_raw=left_rev.content,
        right_blocks_raw=right_rev.content,
    )
    is_complete, recomputed_content, recomputed_hash = apply_resolutions(
        comp, preview.resolutions or {}
    )
    if not is_complete or recomputed_content is None or recomputed_hash is None:
        raise AppError(
            status_code=409,
            code="conflicts_unresolved",
            message="Unresolved conflicts remain on this merge preview.",
        )
    if recomputed_hash != approval.result_hash:
        stale_reason = stale_reason or "result_changed"
        mismatches.append("result_changed")

    if stale_reason is not None:
        await _supersede_active_approval(
            session,
            review=review,
            reason=stale_reason,
            firm_id=access.user.firm_id,
            request_id=request_id,
            ip=ip,
        )
        await session.commit()
        rv_resp = (await _review_response(session, review, show_email=True)).model_dump(mode="json")
        raise AppError(
            status_code=409,
            code="stale_approval",
            message="Approval is stale because branch heads or merged text changed.",
            details={"mismatches": mismatches, "review": rv_resp},
        )

    # Re-check approver still holds active partner membership right now.
    approver_still_partner = await session.scalar(
        select(CaseMembership.id).where(
            CaseMembership.case_id == access.case.id,
            CaseMembership.firm_id == access.user.firm_id,
            CaseMembership.user_id == approval.approved_by,
            CaseMembership.role == "partner",
            CaseMembership.status == "active",
        )
    )
    if approver_still_partner is None:
        await _supersede_active_approval(
            session,
            review=review,
            reason="access_revoked",
            firm_id=access.user.firm_id,
            request_id=request_id,
            ip=ip,
        )
        await session.commit()
        raise AppError(
            status_code=403,
            code="permission_denied",
            message="The approving partner no longer holds partner access on this case.",
        )

    # Require target branch clean before resetting its working copy.
    if target_branch.working_version > target_branch.saved_version:
        raise AppError(
            status_code=409,
            code="working_copy_dirty",
            message="Target branch has unsaved edits; save a version before merging.",
            details={
                "branch_id": str(target_branch.id),
                "working_version": target_branch.working_version,
                "saved_version": target_branch.saved_version,
            },
        )

    now = datetime.now(UTC)
    clean_blocks = strip_rev(recomputed_content)
    final_hash = compute_content_hash(clean_blocks)
    assert final_hash == approval.result_hash

    rev_no = await _next_revision_no(session, case_id=access.case.id, document_id=doc.id)
    merge_rev = Revision(
        id=uuid7(),
        case_id=access.case.id,
        document_id=doc.id,
        revision_no=rev_no,
        kind="merge",
        parent_revision_id=approval.left_revision_id,
        merge_parent_revision_id=approval.right_revision_id,
        content=clean_blocks,
        block_ids=extract_block_ids(clean_blocks),
        content_hash=final_hash,
        plain_text=blocks_plain_text(clean_blocks),
        author_id=access.user.id,
        change_note=f"Merge '{source_branch.name}' into '{target_branch.name}'",
        branch_name=target_branch.name,
        working_version=None,
    )
    session.add(merge_rev)
    await session.flush()

    # Move target branch head (CAS) & reset working copy cleanly.
    new_wv = target_branch.working_version + 1
    new_wc = seed_working_content(clean_blocks, rev=new_wv)
    target_branch.head_revision_id = merge_rev.id
    target_branch.head_version += 1
    target_branch.working_content = new_wc
    target_branch.working_version = new_wv
    target_branch.saved_version = new_wv

    # Consume approval and mark review merged.
    approval.status = "consumed"
    approval.status_reason = "merged"
    approval.status_changed_at = now
    approval.merge_revision_id = merge_rev.id

    review.state = "merged"
    review.state_version += 1
    review.merged_at = now
    review.merged_by = access.user.id
    review.merge_revision_id = merge_rev.id
    await session.flush()

    # Copy open comments from source branch to target branch (roots first, then replies).
    open_src_comments = list(
        (
            await session.scalars(
                select(Comment)
                .where(
                    Comment.case_id == access.case.id,
                    Comment.document_id == doc.id,
                    Comment.branch_id == source_branch.id,
                    Comment.status == "open",
                )
                .order_by(Comment.created_at.asc(), Comment.id.asc())
            )
        ).all()
    )
    id_map: dict[uuid.UUID, uuid.UUID] = {}
    carried_ids: list[uuid.UUID] = []
    merged_block_ids = set(extract_block_ids(clean_blocks))

    def _copy_comment(orig: Comment, new_parent: uuid.UUID | None) -> Comment:
        new_id = uuid7()
        id_map[orig.id] = new_id
        block_present = orig.block_id in merged_block_ids
        anchor_status = orig.anchor_status if block_present else "block_unresolved"
        unresolved_rev = (
            orig.unresolved_since_revision_id
            if orig.anchor_status != "attached"
            else (None if block_present else merge_rev.id)
        )
        return Comment(
            id=new_id,
            case_id=orig.case_id,
            document_id=orig.document_id,
            branch_id=target_branch.id,
            anchor_revision_id=orig.anchor_revision_id,
            block_id=orig.block_id,
            quote=orig.quote,
            quote_start=orig.quote_start,
            quote_end=orig.quote_end,
            quote_prefix=orig.quote_prefix,
            quote_suffix=orig.quote_suffix,
            parent_comment_id=new_parent,
            body=orig.body,
            status="open",
            anchor_status=anchor_status,
            unresolved_since_revision_id=unresolved_rev,
            carried_from_comment_id=orig.id,
            review_request_id=review.id,
            author_id=orig.author_id,
        )

    for orig in open_src_comments:
        if orig.parent_comment_id is None:
            copied = _copy_comment(orig, None)
            session.add(copied)
            carried_ids.append(copied.id)
    await session.flush()

    for orig in open_src_comments:
        if orig.parent_comment_id is not None:
            mapped_parent = id_map.get(orig.parent_comment_id)
            copied = _copy_comment(orig, mapped_parent)
            session.add(copied)
            carried_ids.append(copied.id)
    await session.flush()

    approver = await session.get(User, approval.approved_by)
    assert approver is not None

    body = ExecuteMergeResponse(
        review=MergedReviewSummary(
            state="merged",
            state_version=review.state_version,
            merged_at=now,
            merged_by=_user_ref(access.user, show_email=True),
        ),
        approval=_approval_response(
            approval,
            approver=approver,
            show_email=True,
            target_branch=target_branch,
            source_branch=source_branch,
            latest_preview=preview,
        ),
        merge_revision=_rev_summary(merge_rev, access.user, show_email=True),
        target_branch=BranchResponse(
            **_branch_response(target_branch, access.user, show_email=True).model_dump()
        ),
        carried_comment_ids=carried_ids,
    ).model_dump(mode="json")

    await write_audit_event(
        session,
        action="merge.executed",
        outcome="success",
        entity_type="review_request",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=review.id,
        revision_id=merge_rev.id,
        request_id=request_id,
        details={
            "from": "approved",
            "to": "merged",
            "approval_id": str(approval.id),
            "merge_revision_id": str(merge_rev.id),
            "carried_comments": len(carried_ids),
        },
        ip=ip,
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
        return concurrent_replay[1], 200, True

    await session.commit()

    # Post-commit real-time room notifications.
    await collaboration_hub.notify_branch_head_moved(
        target_branch.id,
        head_revision_id=merge_rev.id,
        head_version=target_branch.head_version,
        saved_version=target_branch.saved_version,
        working_version=target_branch.working_version,
    )
    await collaboration_hub.notify_working_copy_reset(
        target_branch.id,
        head_revision_id=merge_rev.id,
        head_version=target_branch.head_version,
        working_version=target_branch.working_version,
        saved_version=target_branch.saved_version,
        blocks=new_wc,
        reason="merge",
    )
    return body, 201, False


# ---------------------------------------------------------------------------
# V9: Review State History (from audit_log)
# ---------------------------------------------------------------------------


async def get_review_history(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
) -> ReviewHistoryResponse:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id
    )
    actions = (
        "review.created",
        "review.submitted",
        "review.changes_requested",
        "review.approved",
        "review.approval_revoked",
        "review.approval_superseded",
        "merge.executed",
    )
    rows = list(
        (
            await session.scalars(
                select(AuditLog)
                .where(
                    AuditLog.case_id == access.case.id,
                    AuditLog.document_id == doc.id,
                    AuditLog.action.in_(actions),
                    (AuditLog.entity_id == review.id)
                    | (AuditLog.details["review_request_id"].astext == str(review.id)),
                )
                .order_by(AuditLog.occurred_at.asc(), AuditLog.id.asc())
            )
        ).all()
    )
    actor_ids = {r.actor_user_id for r in rows if r.actor_user_id is not None}
    users = (
        {
            u.id: u
            for u in (await session.scalars(select(User).where(User.id.in_(actor_ids)))).all()
        }
        if actor_ids
        else {}
    )
    show_email = access.role == "partner"
    items: list[ReviewHistoryItem] = []
    for r in rows:
        det = r.details or {}
        if r.actor_kind == "user" and r.actor_user_id in users:
            actor = HistoryActor(
                kind="user",
                user=_user_ref(users[r.actor_user_id], show_email=show_email),
            )
        else:
            actor = HistoryActor(kind="system", user=None)
        items.append(
            ReviewHistoryItem(
                at=r.occurred_at,
                from_state=det.get("from"),
                to_state=det.get("to"),
                actor=actor,
                reason=det.get("reason"),
                cause=det.get("cause"),
            )
        )
    return ReviewHistoryResponse(items=items)
```

## backend/app/modules/documents/schemas.py

```python
"""Pydantic v2 schemas for documents (D1-D5), comments (CM1-CM3), branches/ops (B1-B8), RS1."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.modules.files.extractors import normalize_folder_path
from app.modules.files.schemas import SourceFileResponse
from app.modules.identity.schemas import UserRef


class StrictRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _non_blank(value: str, field_name: str) -> str:
    stripped = value.strip()
    if not stripped:
        raise ValueError(f"{field_name} must not be empty or whitespace-only.")
    return stripped


# ---------------------------------------------------------------------------
# D1 - D5: Documents & Revisions
# ---------------------------------------------------------------------------


class CreateDocumentRequest(StrictRequestModel):
    mode: Literal["import", "blank"]
    source_file_id: uuid.UUID | None = None
    title: str = Field(min_length=1, max_length=300)
    folder_path: str = ""

    @field_validator("title")
    @classmethod
    def validate_title(cls, v: str) -> str:
        return _non_blank(v, "title")

    @field_validator("folder_path")
    @classmethod
    def validate_folder_path(cls, v: str) -> str:
        return normalize_folder_path(v)


class DocumentResponse(BaseModel):
    id: uuid.UUID
    case_id: uuid.UUID
    folder_path: str
    title: str
    origin_source_file_id: uuid.UUID | None = None
    created_by: UserRef
    created_at: datetime


class RevisionSummary(BaseModel):
    id: uuid.UUID
    document_id: uuid.UUID
    revision_no: int
    kind: Literal["import", "checkpoint", "restore", "merge", "ai_accept"]
    branch_name: str
    author: UserRef
    change_note: str
    content_hash: str
    parent_revision_id: uuid.UUID | None = None
    merge_parent_revision_id: uuid.UUID | None = None
    restored_from_revision_id: uuid.UUID | None = None
    created_at: datetime


class RevisionResponse(RevisionSummary):
    content: list[dict[str, Any]]
    tiptap: dict[str, Any] | None = None


class BranchResponse(BaseModel):
    id: uuid.UUID
    document_id: uuid.UUID
    name: str
    is_default: bool
    created_from_revision_id: uuid.UUID
    head_revision_id: uuid.UUID
    head_version: int
    working_version: int
    saved_version: int
    dirty: bool
    created_by: UserRef
    created_at: datetime


class BranchDetailResponse(BranchResponse):
    open_edit_conflicts: int
    open_reviews: list[uuid.UUID]


class CreateDocumentResponse(BaseModel):
    document: DocumentResponse
    main_branch: BranchResponse
    initial_revision: RevisionSummary


class DocumentDetailResponse(BaseModel):
    document: DocumentResponse
    branches: list[BranchResponse]
    origin: SourceFileResponse | None = None


class VersionTimelineItem(BaseModel):
    revision: RevisionSummary
    is_head_of: list[uuid.UUID]


class VersionTimelineResponse(BaseModel):
    items: list[VersionTimelineItem]
    next_cursor: str | None = None


# ---------------------------------------------------------------------------
# B1 - B8: Branches & Live Editing Ops
# ---------------------------------------------------------------------------


class BranchListResponse(BaseModel):
    items: list[BranchResponse]


class CreateBranchRequest(StrictRequestModel):
    name: str = Field(min_length=1, max_length=120)
    from_revision_id: uuid.UUID

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        s = _non_blank(v, "name")
        if any(ch.isspace() for ch in s) or "/" in s or "\\" in s:
            raise ValueError("Branch name must not contain whitespace or slashes.")
        return s


class SaveVersionRequest(StrictRequestModel):
    change_note: str = Field(default="", max_length=500)
    expected_head_version: int = Field(ge=1)


class SaveVersionResponse(BaseModel):
    unchanged: bool
    revision: RevisionSummary
    branch: BranchResponse
    superseded_approval_ids: list[uuid.UUID]


class WorkingCopyResponse(BaseModel):
    branch: BranchResponse
    blocks: list[dict[str, Any]]
    tiptap: dict[str, Any]
    working_version: int
    saved_version: int
    head_revision_id: uuid.UUID
    mode: Literal["edit", "read"]
    role: Literal["partner", "editor", "reviewer"]
    membership_version: int


class EditChangeItem(StrictRequestModel):
    block_id: uuid.UUID
    action: Literal["insert", "update", "delete", "move"]
    base_rev: int = Field(ge=0)
    after_block_id: uuid.UUID | None = None
    block: dict[str, Any] | None = None


class SubmitOpRequest(StrictRequestModel):
    client_id: uuid.UUID
    op_id: uuid.UUID
    base_version: int = Field(ge=1)
    changes: list[EditChangeItem] = Field(min_length=1, max_length=200)


class SubmitOpResponse(BaseModel):
    status: Literal["applied", "conflicted"]
    duplicate: bool
    applied_version: int | None = None
    working_version: int
    applied_block_ids: list[uuid.UUID]
    conflicts: list[dict[str, Any]]


class EditConflictItem(BaseModel):
    op_id: uuid.UUID
    author: UserRef
    created_at: datetime
    status: Literal["conflicted", "resolved"]
    conflicts: list[dict[str, Any]]
    resolution: str | None = None


class EditConflictListResponse(BaseModel):
    items: list[EditConflictItem]


class ResolveBlockChoice(StrictRequestModel):
    block_id: uuid.UUID
    choice: Literal["theirs", "yours", "custom"]
    block: dict[str, Any] | None = None


class ResolveEditConflictRequest(StrictRequestModel):
    resolutions: list[ResolveBlockChoice] = Field(min_length=1)


class ResolveEditConflictResponse(BaseModel):
    op_id: uuid.UUID
    status: Literal["resolved"]
    resolution: Literal["kept_theirs", "kept_yours", "custom"]
    applied_version: int
    working_version: int


# ---------------------------------------------------------------------------
# RS1: Restore
# ---------------------------------------------------------------------------


class RestoreRevisionRequest(StrictRequestModel):
    source_revision_id: uuid.UUID
    expected_head_version: int = Field(ge=1)
    change_note: str = Field(default="", max_length=500)


class RestoreRevisionResponse(BaseModel):
    revision: RevisionSummary
    branch: BranchResponse
    restored_from_revision_id: uuid.UUID
    superseded_approval_ids: list[uuid.UUID]


# ---------------------------------------------------------------------------
# CM1 - CM3: Comments
# ---------------------------------------------------------------------------


class CommentQuotePayload(StrictRequestModel):
    text: str
    start: int = Field(ge=0)
    end: int = Field(gt=0)
    prefix: str = ""
    suffix: str = ""


class CreateCommentRequest(StrictRequestModel):
    anchor_revision_id: uuid.UUID
    block_id: uuid.UUID
    quote: CommentQuotePayload | None = None
    parent_comment_id: uuid.UUID | None = None
    review_request_id: uuid.UUID | None = None
    body: str = Field(min_length=1, max_length=10000)

    @field_validator("body")
    @classmethod
    def validate_body(cls, v: str) -> str:
        return _non_blank(v, "body")


class UpdateCommentStatusRequest(StrictRequestModel):
    status: Literal["open", "resolved"]


class CommentQuoteResponse(BaseModel):
    text: str
    start: int
    end: int
    prefix: str
    suffix: str


class CommentResponse(BaseModel):
    id: uuid.UUID
    document_id: uuid.UUID
    branch_id: uuid.UUID
    anchor_revision_id: uuid.UUID
    block_id: uuid.UUID
    quote: CommentQuoteResponse | None = None
    parent_comment_id: uuid.UUID | None = None
    body: str
    status: Literal["open", "resolved"]
    anchor_status: Literal["attached", "passage_unresolved", "block_unresolved"]
    unresolved_since_revision_id: uuid.UUID | None = None
    carried_from_comment_id: uuid.UUID | None = None
    review_request_id: uuid.UUID | None = None
    author: UserRef
    resolved_by: UserRef | None = None
    resolved_at: datetime | None = None
    created_at: datetime


class CommentListResponse(BaseModel):
    items: list[CommentResponse]
```

## backend/app/modules/documents/router.py

```python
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
```

## backend/app/modules/collaboration/hub.py

```python
"""In-process native FastAPI WebSocket collaboration hub (ephemeral presence, no Yjs)."""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass
from typing import Any

from fastapi import WebSocket


@dataclass
class ConnectedClient:
    """Single active WebSocket connection tracked in memory (never persisted)."""

    websocket: WebSocket
    connection_id: uuid.UUID
    session_id: uuid.UUID
    user_id: uuid.UUID
    display_name: str
    case_id: uuid.UUID
    document_id: uuid.UUID
    branch_id: uuid.UUID
    role: str
    membership_version: int
    active_block_id: str | None = None

    def presence_payload(self) -> dict[str, Any]:
        return {
            "user_id": str(self.user_id),
            "display_name": self.display_name,
            "role": self.role,
            "active_block_id": self.active_block_id,
        }


class CollaborationHub:
    """Manages branch WebSocket rooms, broadcasts committed edits, and handles revocations."""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._rooms: dict[uuid.UUID, dict[uuid.UUID, ConnectedClient]] = {}

    async def connect(self, client: ConnectedClient) -> list[dict[str, Any]]:
        """Register an already-accepted client and return current room presence."""
        async with self._lock:
            room = self._rooms.setdefault(client.branch_id, {})
            room[client.connection_id] = client
            presence = [c.presence_payload() for c in room.values()]
        await self.broadcast(
            client.branch_id,
            {"type": "presence.updated", "users": presence},
            exclude_connection_id=client.connection_id,
        )
        return presence

    async def disconnect(self, client: ConnectedClient) -> None:
        """Remove a client from its branch room and notify remaining participants."""
        remaining_presence: list[dict[str, Any]] | None = None
        async with self._lock:
            room = self._rooms.get(client.branch_id)
            if room is not None and client.connection_id in room:
                del room[client.connection_id]
                if not room:
                    del self._rooms[client.branch_id]
                else:
                    remaining_presence = [c.presence_payload() for c in room.values()]
        if remaining_presence is not None:
            await self.broadcast(
                client.branch_id,
                {"type": "presence.updated", "users": remaining_presence},
            )

    async def room_presence(self, branch_id: uuid.UUID) -> list[dict[str, Any]]:
        async with self._lock:
            room = self._rooms.get(branch_id, {})
            return [c.presence_payload() for c in room.values()]

    async def update_cursor(
        self, client: ConnectedClient, active_block_id: str | None
    ) -> None:
        async with self._lock:
            room = self._rooms.get(client.branch_id)
            if room is None or client.connection_id not in room:
                return
            room[client.connection_id].active_block_id = active_block_id
            presence = [c.presence_payload() for c in room.values()]
        await self.broadcast(
            client.branch_id,
            {"type": "presence.updated", "users": presence},
            exclude_connection_id=client.connection_id,
        )

    async def broadcast(
        self,
        branch_id: uuid.UUID,
        message: dict[str, Any],
        *,
        exclude_connection_id: uuid.UUID | None = None,
    ) -> None:
        """Send JSON event to sockets in a branch room; drop dead connections silently."""
        async with self._lock:
            targets = [
                c
                for c in self._rooms.get(branch_id, {}).values()
                if c.connection_id != exclude_connection_id
            ]
        dead: list[ConnectedClient] = []
        for target in targets:
            try:
                await target.websocket.send_json(message)
            except Exception:
                dead.append(target)
        for d in dead:
            await self.disconnect(d)

    async def notify_ops_applied(
        self,
        branch_id: uuid.UUID,
        *,
        author_id: uuid.UUID,
        author_display_name: str,
        op_id: uuid.UUID,
        working_version: int,
        applied_block_ids: list[uuid.UUID],
        changes: list[dict[str, Any]],
        exclude_connection_id: uuid.UUID | None = None,
    ) -> None:
        if not applied_block_ids:
            return
        await self.broadcast(
            branch_id,
            {
                "type": "ops.applied",
                "branch_id": str(branch_id),
                "op_id": str(op_id),
                "author": {
                    "id": str(author_id),
                    "display_name": author_display_name,
                },
                "working_version": working_version,
                "applied_block_ids": [str(bid) for bid in applied_block_ids],
                "changes": changes,
            },
            exclude_connection_id=exclude_connection_id,
        )

    async def notify_branch_head_moved(
        self,
        branch_id: uuid.UUID,
        *,
        head_revision_id: uuid.UUID,
        head_version: int,
        saved_version: int,
        working_version: int,
    ) -> None:
        await self.broadcast(
            branch_id,
            {
                "type": "branch.head_moved",
                "branch_id": str(branch_id),
                "head_revision_id": str(head_revision_id),
                "head_version": head_version,
                "saved_version": saved_version,
                "working_version": working_version,
            },
        )

    async def notify_working_copy_reset(
        self,
        branch_id: uuid.UUID,
        *,
        head_revision_id: uuid.UUID,
        head_version: int,
        working_version: int,
        saved_version: int,
        blocks: list[dict[str, Any]],
        reason: str,
    ) -> None:
        await self.broadcast(
            branch_id,
            {
                "type": "working_copy.reset",
                "branch_id": str(branch_id),
                "head_revision_id": str(head_revision_id),
                "head_version": head_version,
                "working_version": working_version,
                "saved_version": saved_version,
                "blocks": blocks,
                "reason": reason,
            },
        )

    async def notify_role_changed(
        self,
        case_id: uuid.UUID,
        user_id: uuid.UUID,
        *,
        new_role: str,
        membership_version: int,
    ) -> None:
        """Update cached role on active sockets and push role.changed immediately."""
        mode = "edit" if new_role in {"partner", "editor"} else "read"
        async with self._lock:
            targets = [
                c
                for room in self._rooms.values()
                for c in room.values()
                if c.case_id == case_id and c.user_id == user_id
            ]
            for c in targets:
                c.role = new_role
                c.membership_version = membership_version
        for target in targets:
            try:
                await target.websocket.send_json(
                    {
                        "type": "role.changed",
                        "case_id": str(case_id),
                        "role": new_role,
                        "mode": mode,
                        "membership_version": membership_version,
                    }
                )
            except Exception:
                await self.disconnect(target)

    async def revoke_user_case_access(
        self,
        case_id: uuid.UUID,
        user_id: uuid.UUID,
    ) -> None:
        """Send access.revoked and close all sockets for (case_id, user_id) with code 4403."""
        async with self._lock:
            targets = [
                c
                for room in self._rooms.values()
                for c in room.values()
                if c.case_id == case_id and c.user_id == user_id
            ]
        for target in targets:
            await self.disconnect(target)
            try:
                await target.websocket.send_json(
                    {
                        "type": "access.revoked",
                        "case_id": str(case_id),
                        "reason": "access_revoked",
                    }
                )
            except Exception:
                pass
            try:
                await target.websocket.close(code=4403, reason="access_revoked")
            except Exception:
                pass

    async def revoke_session(self, session_id: uuid.UUID) -> None:
        """Close all sockets bound to a revoked session with code 4401."""
        async with self._lock:
            targets = [
                c
                for room in self._rooms.values()
                for c in room.values()
                if c.session_id == session_id
            ]
        for target in targets:
            await self.disconnect(target)
            try:
                await target.websocket.send_json(
                    {
                        "type": "session.revoked",
                        "reason": "session_invalid",
                    }
                )
            except Exception:
                pass
            try:
                await target.websocket.close(code=4401, reason="session_invalid")
            except Exception:
                pass

    async def reset_all(self) -> None:
        """Clear in-memory rooms (for test isolation)."""
        async with self._lock:
            self._rooms.clear()


collaboration_hub = CollaborationHub()
```

## backend/app/modules/collaboration/router.py

```python
"""Native FastAPI WebSocket endpoint for live collaborative editing and offline recovery."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.db import get_session_factory
from app.core.errors import AppError
from app.modules.collaboration.hub import ConnectedClient, collaboration_hub
from app.modules.documents.models import Branch, Document
from app.modules.documents.schemas import SubmitOpRequest
from app.modules.documents.service import submit_edit_op
from app.modules.identity.models import Case, CaseMembership, Firm, User
from app.modules.identity.models import Session as DbSession
from app.modules.identity.policy import ROLE_PERMISSIONS, CaseAccess
from app.modules.identity.service import resolve_session

collab_router = APIRouter(tags=["collaboration"])


async def _authenticate_ws_session(
    session: AsyncSession, raw_token: str | None
) -> tuple[DbSession, User, Firm] | None:
    """Validate session cookie strictly against PostgreSQL (reuses identity.resolve_session)."""
    ctx = await resolve_session(session, raw_token=raw_token, touch=False)
    if ctx is None:
        return None
    return ctx.session_row, ctx.user, ctx.firm


async def _authorize_ws_branch(
    session: AsyncSession,
    *,
    user: User,
    case_id_str: str,
    doc_id_str: str,
    branch_id_str: str,
) -> tuple[CaseAccess, Document, Branch] | None:
    """Uniform authorization check for WebSocket room entry (same firm + active member)."""
    try:
        case_uuid = uuid.UUID(case_id_str)
        doc_uuid = uuid.UUID(doc_id_str)
        branch_uuid = uuid.UUID(branch_id_str)
    except (ValueError, TypeError):
        return None

    case_row = await session.scalar(
        select(Case).where(Case.id == case_uuid, Case.firm_id == user.firm_id)
    )
    if case_row is None:
        return None
    membership = await session.scalar(
        select(CaseMembership).where(
            CaseMembership.case_id == case_uuid,
            CaseMembership.firm_id == user.firm_id,
            CaseMembership.user_id == user.id,
            CaseMembership.status == "active",
        )
    )
    if membership is None:
        return None
    doc = await session.scalar(
        select(Document).where(Document.id == doc_uuid, Document.case_id == case_uuid)
    )
    if doc is None:
        return None
    branch = await session.scalar(
        select(Branch).where(
            Branch.id == branch_uuid,
            Branch.document_id == doc_uuid,
            Branch.case_id == case_uuid,
        )
    )
    if branch is None:
        return None
    return CaseAccess(user=user, case=case_row, membership=membership), doc, branch


def _ready_payload(
    *,
    branch: Branch,
    role: str,
    membership_version: int,
    presence: list[dict[str, Any]],
) -> dict[str, Any]:
    mode = "edit" if role in {"partner", "editor"} else "read"
    return {
        "type": "ready",
        "branch_id": str(branch.id),
        "document_id": str(branch.document_id),
        "head_revision_id": str(branch.head_revision_id),
        "head_version": branch.head_version,
        "working_version": branch.working_version,
        "saved_version": branch.saved_version,
        "dirty": branch.working_version > branch.saved_version,
        "role": role,
        "mode": mode,
        "membership_version": membership_version,
        "blocks": branch.working_content,
        "presence": presence,
    }


@collab_router.websocket(
    "/ws/cases/{case_id}/documents/{document_id}/branches/{branch_id}"
)
async def branch_collab_ws(
    websocket: WebSocket,
    case_id: str,
    document_id: str,
    branch_id: str,
) -> None:
    """Native FastAPI WebSocket endpoint for branch editing, presence, and offline recovery."""
    settings = get_settings()
    raw_token = websocket.cookies.get(settings.session_cookie_name)
    factory = get_session_factory()

    async with factory() as session:
        auth = await _authenticate_ws_session(session, raw_token)
        if auth is None:
            await websocket.close(code=4401, reason="unauthenticated")
            return
        sess_row, user, _firm = auth
        authz = await _authorize_ws_branch(
            session,
            user=user,
            case_id_str=case_id,
            doc_id_str=document_id,
            branch_id_str=branch_id,
        )
        if authz is None:
            await websocket.close(code=4404, reason="not_found")
            return
        access, doc, branch = authz
        initial_branch = branch
        initial_role = access.role
        initial_mv = access.membership.membership_version

    await websocket.accept()

    client = ConnectedClient(
        websocket=websocket,
        connection_id=uuid.uuid4(),
        session_id=sess_row.id,
        user_id=user.id,
        display_name=user.display_name,
        case_id=access.case.id,
        document_id=doc.id,
        branch_id=initial_branch.id,
        role=initial_role,
        membership_version=initial_mv,
    )
    presence = await collaboration_hub.connect(client)
    try:
        # Send initial ready snapshot immediately so reconnecting clients can rebase at once.
        await websocket.send_json(
            _ready_payload(
                branch=initial_branch,
                role=initial_role,
                membership_version=initial_mv,
                presence=presence,
            )
        )

        while True:
            msg = await websocket.receive_json()
            if not isinstance(msg, dict):
                await websocket.send_json(
                    {"type": "error", "code": "bad_request", "message": "Expected JSON object."}
                )
                continue

            msg_type = msg.get("type")
            if msg_type == "ping":
                await websocket.send_json({"type": "pong"})
                continue

            if msg_type == "presence.cursor":
                raw_bid = msg.get("block_id")
                block_id = str(raw_bid) if raw_bid is not None else None
                await collaboration_hub.update_cursor(client, block_id)
                continue

            if msg_type == "hello":
                async with factory() as session:
                    reauth = await _authenticate_ws_session(session, raw_token)
                    if reauth is None:
                        await websocket.close(code=4401, reason="session_invalid")
                        return
                    reauthz = await _authorize_ws_branch(
                        session,
                        user=reauth[1],
                        case_id_str=case_id,
                        doc_id_str=document_id,
                        branch_id_str=branch_id,
                    )
                    if reauthz is None:
                        await websocket.send_json(
                            {"type": "access.revoked", "reason": "access_revoked"}
                        )
                        await websocket.close(code=4403, reason="access_revoked")
                        return
                    fresh_access, _doc, fresh_branch = reauthz
                client.role = fresh_access.role
                client.membership_version = fresh_access.membership.membership_version
                cur_presence = await collaboration_hub.room_presence(client.branch_id)
                await websocket.send_json(
                    _ready_payload(
                        branch=fresh_branch,
                        role=fresh_access.role,
                        membership_version=fresh_access.membership.membership_version,
                        presence=cur_presence,
                    )
                )
                continue

            if msg_type == "ops.submit":
                raw_op_id = msg.get("op_id")
                op_body = {
                    k: v
                    for k, v in msg.items()
                    if k in {"client_id", "op_id", "base_version", "changes"}
                }
                async with factory() as session:
                    # Re-check session validity on every op!
                    reauth = await _authenticate_ws_session(session, raw_token)
                    if reauth is None:
                        await websocket.send_json(
                            {
                                "type": "nack",
                                "op_id": str(raw_op_id) if raw_op_id else None,
                                "code": "session_invalid",
                                "message": "Session is no longer valid.",
                            }
                        )
                        await websocket.close(code=4401, reason="session_invalid")
                        return

                    # Re-check current case membership & role directly from PostgreSQL!
                    reauthz = await _authorize_ws_branch(
                        session,
                        user=reauth[1],
                        case_id_str=case_id,
                        doc_id_str=document_id,
                        branch_id_str=branch_id,
                    )
                    if reauthz is None:
                        await websocket.send_json(
                            {
                                "type": "nack",
                                "op_id": str(raw_op_id) if raw_op_id else None,
                                "code": "access_revoked",
                                "message": "Access to this case has been revoked.",
                            }
                        )
                        await websocket.send_json(
                            {"type": "access.revoked", "reason": "access_revoked"}
                        )
                        await websocket.close(code=4403, reason="access_revoked")
                        return

                    fresh_access, _doc, _branch = reauthz
                    client.role = fresh_access.role
                    client.membership_version = fresh_access.membership.membership_version

                    if "doc.edit" not in ROLE_PERMISSIONS.get(fresh_access.role, frozenset()):
                        await websocket.send_json(
                            {
                                "type": "nack",
                                "op_id": str(raw_op_id) if raw_op_id else None,
                                "code": "read_only",
                                "message": "Current role does not permit editing.",
                            }
                        )
                        continue

                    try:
                        payload = SubmitOpRequest.model_validate(op_body)
                    except ValidationError as exc:
                        await websocket.send_json(
                            {
                                "type": "nack",
                                "op_id": str(raw_op_id) if raw_op_id else None,
                                "code": "validation_error",
                                "message": "Invalid edit operation payload.",
                                "errors": exc.errors(include_url=False),
                            }
                        )
                        continue

                    try:
                        res = await submit_edit_op(
                            session,
                            access=fresh_access,
                            document_id=document_id,
                            branch_id=branch_id,
                            payload=payload,
                            raw_body_len=len(str(op_body).encode("utf-8")),
                            request_id=None,
                            ip=websocket.client.host if websocket.client else None,
                            exclude_ws_connection_id=client.connection_id,
                        )
                    except AppError as exc:
                        await websocket.send_json(
                            {
                                "type": "nack",
                                "op_id": str(payload.op_id),
                                "code": exc.code,
                                "message": exc.message,
                            }
                        )
                        continue

                # Ack ONLY after PostgreSQL commit inside submit_edit_op completed!
                await websocket.send_json(
                    {
                        "type": "ack",
                        "op_id": str(payload.op_id),
                        "status": res.status,
                        "duplicate": res.duplicate,
                        "applied_version": res.applied_version,
                        "working_version": res.working_version,
                        "applied_block_ids": [str(bid) for bid in res.applied_block_ids],
                        "conflicts": res.conflicts,
                    }
                )
                continue

            await websocket.send_json(
                {
                    "type": "error",
                    "code": "bad_request",
                    "message": f"Unknown message type: {msg_type}",
                }
            )
    except WebSocketDisconnect:
        pass
    finally:
        await collaboration_hub.disconnect(client)
```

## backend/tests/integration/test_comments_and_evidence.py

```python
"""Integration tests for comments (CM1-CM3), evidence (E1-E5), trigger T7, and isolation."""

from __future__ import annotations

import json
import uuid

from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.main import app
from app.modules.files.extractors import DOCX_MEDIA_TYPE, PDF_MEDIA_TYPE
from app.modules.platform.models import AuditLog
from scripts.seed import CASE_UUIDS

SEED_PW = get_settings().seed_default_password
SAMPLE_SOURCES = get_settings().resolved_sample_data_dir / "sources"
CASE_ACQ = str(CASE_UUIDS["A-ACQ-001"])


async def _login_client(email: str) -> tuple[AsyncClient, str]:
    client = AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")
    resp = await client.post("/api/v1/auth/login", json={"email": email, "password": SEED_PW})
    assert resp.status_code == 200, resp.text
    return client, resp.json()["csrf_token"]


async def _create_isolated_case(maya: AsyncClient, csrf: str, tag: str) -> str:
    resp = await maya.post(
        "/api/v1/cases",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"case-{tag}"},
        json={
            "client_name": "Day4 Evidence Client",
            "external_ref": f"D4E-{tag}",
            "name": f"Day4 Evidence Case {tag}",
            "restricted": False,
        },
    )
    assert resp.status_code == 201, resp.text
    case_id = resp.json()["id"]
    for email, role in (
        ("arjun@mehtarao.example", "editor"),
        ("kabir@reviewer.example", "reviewer"),
    ):
        m = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": csrf},
            json={"user_email": email, "role": role},
        )
        assert m.status_code == 201, m.text
    return case_id


async def _upload_source(
    client: AsyncClient,
    csrf: str,
    case_id: str,
    filename: str,
    content_type: str,
    display_name: str,
    source_key: str | None = None,
    replaces_file_id: str | None = None,
) -> str:
    raw = (SAMPLE_SOURCES / filename).read_bytes()
    if replaces_file_id:
        resp = await client.post(
            f"/api/v1/cases/{case_id}/sources/{replaces_file_id}/revisions",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"srev-{uuid.uuid4().hex}"},
            files={"file": (filename, raw, content_type)},
            data={"metadata": json.dumps({"replaces_file_id": replaces_file_id})},
        )
    else:
        meta = {"folder_path": "Sources", "display_name": display_name}
        if source_key:
            meta["source_key"] = source_key
        resp = await client.post(
            f"/api/v1/cases/{case_id}/sources",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"src-{uuid.uuid4().hex}"},
            files={"file": (filename, raw, content_type)},
            data={"metadata": json.dumps(meta)},
        )
    assert resp.status_code == 201, resp.text
    return resp.json()["source_file"]["id"]


async def test_comments_quote_reply_resolve_and_block_unresolved(
    db_session: AsyncSession,
) -> None:
    maya, maya_csrf = await _login_client("maya@mehtarao.example")
    kabir, kabir_csrf = await _login_client("kabir@reviewer.example")
    leena, _ = await _login_client("leena@iyermenon.example")
    try:
        uid = uuid.uuid4().hex[:6]
        created = (
            await maya.post(
                f"/api/v1/cases/{CASE_ACQ}/documents",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"cd-{uid}"},
                json={"mode": "blank", "title": f"CommentDoc {uid}", "folder_path": "Drafts"},
            )
        ).json()
        doc_id = created["document"]["id"]
        branch_id = created["main_branch"]["id"]
        wc = (
            await maya.get(
                f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/working-copy"
            )
        ).json()
        b0_id = wc["blocks"][0]["block_id"]

        # Add a clause with real text and save checkpoint.
        op = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/ops",
            headers={"X-CSRF-Token": maya_csrf},
            json={
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": 1,
                "changes": [
                    {
                        "block_id": b0_id,
                        "action": "update",
                        "base_rev": wc["blocks"][0]["rev"],
                        "block": {
                            "block_id": b0_id,
                            "type": "paragraph",
                            "level": None,
                            "list": None,
                            "lang": "en",
                            "runs": [
                                {
                                    "text": "Governing law shall be Indian law.",
                                    "bold": False,
                                    "italic": False,
                                }
                            ],
                        },
                    }
                ],
            },
        )
        assert op.status_code == 200
        save1 = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/revisions",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"cs1-{uid}"},
            json={"change_note": "Add governing law", "expected_head_version": 1},
        )
        assert save1.status_code == 201
        rev1_id = save1.json()["revision"]["id"]

        # Invalid quote offset -> 422.
        bad_q = await kabir.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/comments",
            headers={"X-CSRF-Token": kabir_csrf, "Idempotency-Key": f"badq-{uid}"},
            json={
                "anchor_revision_id": rev1_id,
                "block_id": b0_id,
                "quote": {"text": "wrong text", "start": 0, "end": 10},
                "body": "Bad anchor",
            },
        )
        assert bad_q.status_code == 422

        # Reviewer (Kabir) can create anchored comment.
        cm_resp = await kabir.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/comments",
            headers={"X-CSRF-Token": kabir_csrf, "Idempotency-Key": f"cm1-{uid}"},
            json={
                "anchor_revision_id": rev1_id,
                "block_id": b0_id,
                "quote": {
                    "text": "Indian law",
                    "start": 23,
                    "end": 33,
                    "prefix": "shall be ",
                    "suffix": ".",
                },
                "body": "Confirm jurisdiction.",
            },
        )
        assert cm_resp.status_code == 201, cm_resp.text
        cm_id = cm_resp.json()["id"]
        assert cm_resp.json()["anchor_status"] == "attached"

        # Reply anchored to parent.
        reply_resp = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/comments",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"cm2-{uid}"},
            json={
                "anchor_revision_id": rev1_id,
                "block_id": b0_id,
                "parent_comment_id": cm_id,
                "body": "Confirmed Indian law.",
            },
        )
        assert reply_resp.status_code == 201, reply_resp.text

        # Resolve + reopen.
        res = await maya.patch(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/comments/{cm_id}",
            headers={"X-CSRF-Token": maya_csrf},
            json={"status": "resolved"},
        )
        assert res.status_code == 200
        assert res.json()["status"] == "resolved"
        assert res.json()["resolved_at"] is not None

        reopen = await maya.patch(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/comments/{cm_id}",
            headers={"X-CSRF-Token": maya_csrf},
            json={"status": "open"},
        )
        assert reopen.status_code == 200
        assert reopen.json()["status"] == "open"
        assert reopen.json()["resolved_at"] is None

        # Delete the block and save -> comment flips to block_unresolved.
        wc2 = (
            await maya.get(
                f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/working-copy"
            )
        ).json()
        await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/ops",
            headers={"X-CSRF-Token": maya_csrf},
            json={
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": wc2["working_version"],
                "changes": [
                    {"block_id": b0_id, "action": "delete", "base_rev": wc2["blocks"][0]["rev"]}
                ],
            },
        )
        save2 = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/revisions",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"cs2-{uid}"},
            json={"change_note": "Remove governing law block", "expected_head_version": 2},
        )
        assert save2.status_code == 201
        rev2_id = save2.json()["revision"]["id"]

        cm_list = await maya.get(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/comments"
            "?anchor_status=block_unresolved"
        )
        assert cm_list.status_code == 200
        unresolved = [c for c in cm_list.json()["items"] if c["id"] == cm_id]
        assert len(unresolved) == 1
        assert unresolved[0]["unresolved_since_revision_id"] == rev2_id
        assert unresolved[0]["quote"]["text"] == "Indian law"

        # Cross-firm user gets 404.
        assert (
            await leena.get(
                f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/comments"
            )
        ).status_code == 404

        audit = await db_session.scalar(
            select(AuditLog).where(
                AuditLog.action == "comment.created",
                AuditLog.entity_id == uuid.UUID(cm_id),
            )
        )
        assert audit is not None
    finally:
        await maya.aclose()
        await kabir.aclose()
        await leena.aclose()


async def test_evidence_extraction_conflict_correction_and_partner_approval() -> None:
    maya, maya_csrf = await _login_client("maya@mehtarao.example")
    arjun, arjun_csrf = await _login_client("arjun@mehtarao.example")
    leena, _ = await _login_client("leena@iyermenon.example")
    try:
        uid = uuid.uuid4().hex[:6]
        case_id = await _create_isolated_case(maya, maya_csrf, f"ev-{uid}")
        v1_id = await _upload_source(
            maya,
            maya_csrf,
            case_id,
            "01_acquisition_agreement_v1.docx",
            DOCX_MEDIA_TYPE,
            f"Acq Agreement {uid}",
            source_key=f"SRC-ACQ-{uid}",
        )
        terms_id = await _upload_source(
            maya,
            maya_csrf,
            case_id,
            "02_commercial_terms.pdf",
            PDF_MEDIA_TYPE,
            f"Commercial Terms {uid}",
            source_key=f"SRC-TERMS-{uid}",
        )

        # E2: Extract v1.
        ex1 = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/extract",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"source_file_id": v1_id},
        )
        assert ex1.status_code == 200, ex1.text
        assert len(ex1.json()["created"]) == 3

        # Idempotent re-run reports already_present = 3.
        ex1_again = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/extract",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"source_file_id": v1_id},
        )
        assert ex1_again.status_code == 200
        assert len(ex1_again.json()["created"]) == 0
        assert ex1_again.json()["already_present"] == 3

        # E2: Extract commercial terms PDF.
        ex_terms = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/extract",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"source_file_id": terms_id},
        )
        assert ex_terms.status_code == 200, ex_terms.text
        assert len(ex_terms.json()["created"]) == 3

        # E1: Conflicts on effective_date & liability_cap; notice_period is unknown (never 0).
        table1 = await maya.get(f"/api/v1/cases/{case_id}/evidence")
        assert table1.status_code == 200
        fields = {f["field_key"]: f for f in table1.json()["fields"]}
        assert fields["effective_date"]["status"] == "conflict"
        assert fields["liability_cap"]["status"] == "conflict"
        assert fields["notice_period"]["status"] == "unknown"
        assert all(
            e["value"]["state"] == "unknown" and "days" not in e["value"]
            for e in fields["notice_period"]["entries"]
        )

        # Upload v2 replacing v1 and extract -> v1 entries labeled "Older version".
        v2_id = await _upload_source(
            maya,
            maya_csrf,
            case_id,
            "07_acquisition_agreement_v2.docx",
            DOCX_MEDIA_TYPE,
            f"Acq Agreement v2 {uid}",
            replaces_file_id=v1_id,
        )
        ex2 = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/extract",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"source_file_id": v2_id},
        )
        assert ex2.status_code == 200, ex2.text
        table2 = await maya.get(f"/api/v1/cases/{case_id}/evidence")
        eff_entries = next(
            f["entries"] for f in table2.json()["fields"] if f["field_key"] == "effective_date"
        )
        v1_eff = next(
            e for e in eff_entries if e["source"] and e["source"]["source_file_id"] == v1_id
        )
        assert v1_eff["source"]["label"] == "Older version"
        assert v1_eff["source"]["is_latest"] is False

        # E3: Editor adds lawyer correction (separate row, approval=null).
        corr_resp = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/corrections",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"corr-{uid}"},
            json={
                "field_key": "notice_period",
                "value": {"state": "value", "days": 45},
                "display_text": "45 calendar days (agreed by counsel)",
                "note": "Client email confirmation dated 2027-06-21.",
                "supersedes_entry_id": None,
            },
        )
        assert corr_resp.status_code == 201, corr_resp.text
        corr_id = corr_resp.json()["id"]
        assert corr_resp.json()["kind"] == "correction"
        assert corr_resp.json()["approval"] is None

        # Double supersede -> 409 name_conflict.
        sup1 = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/corrections",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"sup1-{uid}"},
            json={
                "field_key": "notice_period",
                "value": {"state": "value", "days": 60},
                "display_text": "60 days",
                "note": "Updated confirmation.",
                "supersedes_entry_id": corr_id,
            },
        )
        assert sup1.status_code == 201
        sup2 = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/corrections",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"sup2-{uid}"},
            json={
                "field_key": "notice_period",
                "value": {"state": "value", "days": 90},
                "display_text": "90 days",
                "note": "Conflicting supersede.",
                "supersedes_entry_id": corr_id,
            },
        )
        assert sup2.status_code == 409
        assert sup2.json()["error"]["code"] == "name_conflict"

        # E4: Editor cannot approve (403); Partner (Maya) can approve & revoke (E5).
        target_id = sup1.json()["id"]
        ed_app = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/entries/{target_id}/approve",
            headers={"X-CSRF-Token": arjun_csrf},
        )
        assert ed_app.status_code == 403

        pa_app = await maya.post(
            f"/api/v1/cases/{case_id}/evidence/entries/{target_id}/approve",
            headers={"X-CSRF-Token": maya_csrf},
        )
        assert pa_app.status_code == 200, pa_app.text
        assert pa_app.json()["approval"] is not None

        pa_rev = await maya.post(
            f"/api/v1/cases/{case_id}/evidence/entries/{target_id}/revoke-approval",
            headers={"X-CSRF-Token": maya_csrf},
        )
        assert pa_rev.status_code == 200, pa_rev.text
        assert pa_rev.json()["approval"] is None

        # Cross-firm gets 404.
        assert (await leena.get(f"/api/v1/cases/{case_id}/evidence")).status_code == 404
    finally:
        await maya.aclose()
        await arjun.aclose()
        await leena.aclose()
```

## backend/tests/integration/test_merge_and_review.py

```python
"""Integration tests for X1-X4, V1-V9, LCA, stale approval, concurrency, and rollback."""

from __future__ import annotations

import asyncio
import uuid
from unittest.mock import patch

from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.db import get_session_factory
from app.main import app
from app.modules.documents.models import Revision
from app.modules.merge.models import Approval, ReviewRequest
from scripts.seed import CASE_UUIDS

SEED_PW = get_settings().seed_default_password
CASE_FIRM_B = str(CASE_UUIDS["B-MATTER-001"])


async def _login(email: str) -> tuple[AsyncClient, str]:
    c = AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")
    r = await c.post("/api/v1/auth/login", json={"email": email, "password": SEED_PW})
    assert r.status_code == 200, r.text
    return c, r.json()["csrf_token"]


async def _create_case(maya: AsyncClient, csrf: str, tag: str) -> str:
    r = await maya.post(
        "/api/v1/cases",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"mc-{tag}"},
        json={
            "client_name": "Merge Client",
            "external_ref": f"MRG-{tag}",
            "name": f"Merge Case {tag}",
            "restricted": False,
        },
    )
    assert r.status_code == 201, r.text
    case_id = r.json()["id"]
    for email, role in (
        ("arjun@mehtarao.example", "editor"),
        ("nisha@mehtarao.example", "editor"),
        ("kabir@reviewer.example", "reviewer"),
    ):
        m = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": csrf},
            json={"user_email": email, "role": role},
        )
        assert m.status_code == 201, m.text
    return case_id


def _para(bid: str, text: str) -> dict:
    return {
        "block_id": bid,
        "type": "paragraph",
        "level": None,
        "list": None,
        "lang": "en",
        "runs": [{"text": text, "bold": False, "italic": False}],
    }


async def _edit_and_save(
    client: AsyncClient,
    csrf: str,
    case_id: str,
    doc_id: str,
    branch_id: str,
    changes: list[dict],
    note: str,
) -> dict:
    wc = (
        await client.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{branch_id}/working-copy"
        )
    ).json()
    op = await client.post(
        f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{branch_id}/ops",
        headers={"X-CSRF-Token": csrf},
        json={
            "client_id": str(uuid.uuid4()),
            "op_id": str(uuid.uuid4()),
            "base_version": wc["working_version"],
            "changes": changes,
        },
    )
    assert op.status_code == 200, op.text
    assert op.json()["status"] == "applied", op.text
    save = await client.post(
        f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{branch_id}/revisions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"sv-{uuid.uuid4().hex}"},
        json={"change_note": note, "expected_head_version": wc["branch"]["head_version"]},
    )
    assert save.status_code == 201, save.text
    return save.json()


async def _setup_conflicting_branches(
    maya: AsyncClient, maya_csrf: str, arjun: AsyncClient, arjun_csrf: str, case_id: str
) -> dict:
    uid = uuid.uuid4().hex[:6]
    doc = (
        await maya.post(
            f"/api/v1/cases/{case_id}/documents",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"d-{uid}"},
            json={"mode": "blank", "title": f"MergeDoc {uid}", "folder_path": "Drafts"},
        )
    ).json()
    doc_id = doc["document"]["id"]
    main_id = doc["main_branch"]["id"]
    wc = (
        await maya.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{main_id}/working-copy"
        )
    ).json()
    b0_id = wc["blocks"][0]["block_id"]
    b1_id = str(uuid.uuid4())
    # Save base revision with two blocks.
    base_save = await _edit_and_save(
        maya,
        maya_csrf,
        case_id,
        doc_id,
        main_id,
        [
            {
                "block_id": b0_id,
                "action": "update",
                "base_rev": wc["blocks"][0]["rev"],
                "block": _para(b0_id, "Liability cap INR 3,000,000."),
            },
            {
                "block_id": b1_id,
                "action": "insert",
                "base_rev": 0,
                "after_block_id": b0_id,
                "block": _para(b1_id, "Notice period undecided."),
            },
        ],
        "Base clauses",
    )
    base_rev_id = base_save["revision"]["id"]
    base_hash = base_save["revision"]["content_hash"]

    # Create source branch from base.
    src_br = (
        await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"br-{uid}"},
            json={"name": f"proposal-{uid}", "from_revision_id": base_rev_id},
        )
    ).json()
    src_id = src_br["id"]

    # Edit b0 on main (left) and b0+b1 on proposal (right) -> conflict on b0!
    wc_l = (
        await maya.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{main_id}/working-copy"
        )
    ).json()
    b0_l = next(b for b in wc_l["blocks"] if b["block_id"] == b0_id)
    left_save = await _edit_and_save(
        maya,
        maya_csrf,
        case_id,
        doc_id,
        main_id,
        [
            {
                "block_id": b0_id,
                "action": "update",
                "base_rev": b0_l["rev"],
                "block": _para(b0_id, "Liability cap INR 4,000,000."),
            }
        ],
        "Target cap update",
    )

    wc_r = (
        await arjun.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{src_id}/working-copy"
        )
    ).json()
    b0_r = next(b for b in wc_r["blocks"] if b["block_id"] == b0_id)
    b1_r = next(b for b in wc_r["blocks"] if b["block_id"] == b1_id)
    right_save = await _edit_and_save(
        arjun,
        arjun_csrf,
        case_id,
        doc_id,
        src_id,
        [
            {
                "block_id": b0_id,
                "action": "update",
                "base_rev": b0_r["rev"],
                "block": _para(b0_id, "Liability cap INR 5,000,000."),
            },
            {
                "block_id": b1_id,
                "action": "update",
                "base_rev": b1_r["rev"],
                "block": _para(b1_id, "Notice period 30 calendar days."),
            },
        ],
        "Source proposal",
    )

    return {
        "doc_id": doc_id,
        "main_id": main_id,
        "src_id": src_id,
        "b0_id": b0_id,
        "b1_id": b1_id,
        "base_rev_id": base_rev_id,
        "base_hash": base_hash,
        "left_save": left_save,
        "right_save": right_save,
    }


async def test_full_review_merge_comments_history_and_isolation(
    db_session: AsyncSession,
) -> None:
    maya, maya_csrf = await _login("maya@mehtarao.example")
    arjun, arjun_csrf = await _login("arjun@mehtarao.example")
    nisha, nisha_csrf = await _login("nisha@mehtarao.example")
    kabir, kabir_csrf = await _login("kabir@reviewer.example")
    leena, _ = await _login("leena@iyermenon.example")
    try:
        uid = uuid.uuid4().hex[:6]
        case_id = await _create_case(maya, maya_csrf, f"full-{uid}")
        s = await _setup_conflicting_branches(maya, maya_csrf, arjun, arjun_csrf, case_id)
        doc_id, main_id, src_id = s["doc_id"], s["main_id"], s["src_id"]
        left_rev_id = s["left_save"]["revision"]["id"]
        right_rev_id = s["right_save"]["revision"]["id"]

        # X1: Diff works; from==to -> 422.
        assert (
            await maya.get(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/diff?from={left_rev_id}&to={left_rev_id}"
            )
        ).status_code == 422
        diff = await maya.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/diff?from={s['base_rev_id']}&to={right_rev_id}"
        )
        assert diff.status_code == 200
        assert diff.json()["summary"]["modified"] == 2

        # Add an open comment on source branch to verify carry-over on merge.
        cm = await kabir.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{src_id}/comments",
            headers={"X-CSRF-Token": kabir_csrf, "Idempotency-Key": f"cm-{uid}"},
            json={
                "anchor_revision_id": right_rev_id,
                "block_id": s["b0_id"],
                "body": "Please confirm INR cap with client.",
            },
        )
        assert cm.status_code == 201, cm.text
        src_cm_id = cm.json()["id"]

        # V1: Create review request (Arjun); duplicate returns 409 review_already_open.
        rv_create = await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"rv-{uid}"},
            json={
                "title": "Liability cap merge",
                "description": "Compare proposal with main",
                "target_branch_id": main_id,
                "source_branch_id": src_id,
            },
        )
        assert rv_create.status_code == 201, rv_create.text
        rv_id = rv_create.json()["id"]

        rv_dup = await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"rvdup-{uid}"},
            json={
                "title": "Dup",
                "target_branch_id": main_id,
                "source_branch_id": src_id,
            },
        )
        assert rv_dup.status_code == 409
        assert rv_dup.json()["error"]["code"] == "review_already_open"

        # V4: Submit review (draft -> in_review).
        sub = await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/submit",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"expected_state_version": 1, "note": "Ready for review"},
        )
        assert sub.status_code == 200 and sub.json()["state"] == "in_review"

        # V5: Arjun (own request) cannot request changes -> 403; Nisha can -> changes_requested.
        self_rc = await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/request-changes",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"expected_state_version": 2, "reason": "Self reject"},
        )
        assert self_rc.status_code == 403

        rc = await nisha.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/request-changes",
            headers={"X-CSRF-Token": nisha_csrf},
            json={"expected_state_version": 2, "reason": "Verify cap figure"},
        )
        assert rc.status_code == 200 and rc.json()["state"] == "changes_requested"

        resub = await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/submit",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"expected_state_version": 3, "note": "Verified"},
        )
        assert resub.status_code == 200 and resub.json()["state"] == "in_review"

        # X2: Create merge preview (returns 201, repeat returns 200 same row).
        pv1 = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews",
            headers={"X-CSRF-Token": maya_csrf},
            json={},
        )
        assert pv1.status_code == 201, pv1.text
        pv_id = pv1.json()["preview"]["id"]
        assert pv1.json()["preview"]["is_complete"] is False
        assert len(pv1.json()["preview"]["conflicts"]) == 1
        conflict_id = pv1.json()["preview"]["conflicts"][0]["conflict_id"]

        pv_same = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews",
            headers={"X-CSRF-Token": maya_csrf},
            json={},
        )
        assert pv_same.status_code == 200
        assert pv_same.json()["preview"]["id"] == pv_id

        # V6: Unresolved conflict prevents approval -> 409 conflicts_unresolved.
        unres_app = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"appu-{uid}"},
            json={
                "expected_state_version": 4,
                "preview_id": pv_id,
                "resolution_version": 0,
                "left_revision_id": left_rev_id,
                "right_revision_id": right_rev_id,
                "base_revision_id": s["base_rev_id"],
                "result_hash": "0" * 64,
            },
        )
        assert unres_app.status_code == 409
        assert unres_app.json()["error"]["code"] == "conflicts_unresolved"

        # X4: Empty reason rejected (422); valid custom resolution records retained comment.
        bad_res = await arjun.put(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews/{pv_id}/resolutions",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"rb-{uid}"},
            json={
                "expected_resolution_version": 0,
                "resolutions": [
                    {"conflict_id": conflict_id, "choice": "take_left", "reason": "   "}
                ],
            },
        )
        assert bad_res.status_code == 422

        ok_res = await arjun.put(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews/{pv_id}/resolutions",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"ro-{uid}"},
            json={
                "expected_resolution_version": 0,
                "resolutions": [
                    {
                        "conflict_id": conflict_id,
                        "choice": "custom",
                        "chosen_block": _para(s["b0_id"], "Liability cap INR 4,500,000."),
                        "reason": "Compromise agreed by counsel.",
                    }
                ],
            },
        )
        assert ok_res.status_code == 200, ok_res.text
        assert src_cm_id in ok_res.json()["retained_comment_ids"]
        assert ok_res.json()["preview"]["is_complete"] is True
        result_hash = ok_res.json()["preview"]["result_hash"]

        # V6: Editor & Reviewer cannot approve (403).
        for bad_c, bad_csrf in ((arjun, arjun_csrf), (kabir, kabir_csrf)):
            r_forb = await bad_c.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals",
                headers={"X-CSRF-Token": bad_csrf, "Idempotency-Key": f"fb-{uuid.uuid4().hex}"},
                json={
                    "expected_state_version": 4,
                    "preview_id": pv_id,
                    "resolution_version": 1,
                    "left_revision_id": left_rev_id,
                    "right_revision_id": right_rev_id,
                    "base_revision_id": s["base_rev_id"],
                    "result_hash": result_hash,
                },
            )
            assert r_forb.status_code == 403

        # V6: Partner approves exact preview -> approved.
        app_ok = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"app1-{uid}"},
            json={
                "expected_state_version": 4,
                "preview_id": pv_id,
                "resolution_version": 1,
                "left_revision_id": left_rev_id,
                "right_revision_id": right_rev_id,
                "base_revision_id": s["base_rev_id"],
                "result_hash": result_hash,
                "comment": "Looks good.",
            },
        )
        assert app_ok.status_code == 201, app_ok.text
        approval1_id = app_ok.json()["approval"]["id"]
        assert app_ok.json()["review"]["state"] == "approved"

        # Editing resolution supersedes active approval and returns review to in_review!
        re_res = await arjun.put(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews/{pv_id}/resolutions",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"ro2-{uid}"},
            json={
                "expected_resolution_version": 1,
                "resolutions": [
                    {
                        "conflict_id": conflict_id,
                        "choice": "custom",
                        "chosen_block": _para(s["b0_id"], "Liability cap INR 4,250,000."),
                        "reason": "Final agreed amount.",
                    }
                ],
            },
        )
        assert re_res.status_code == 200
        assert re_res.json()["invalidated_approval_id"] == approval1_id
        assert re_res.json()["review"]["state"] == "in_review"
        final_hash = re_res.json()["preview"]["result_hash"]

        # Re-approve with updated resolution_version=2, then revoke (V7), then re-approve.
        app2 = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"app2-{uid}"},
            json={
                "expected_state_version": 6,
                "preview_id": pv_id,
                "resolution_version": 2,
                "left_revision_id": left_rev_id,
                "right_revision_id": right_rev_id,
                "base_revision_id": s["base_rev_id"],
                "result_hash": final_hash,
            },
        )
        assert app2.status_code == 201, app2.text
        app2_id = app2.json()["approval"]["id"]

        rev_app = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals/{app2_id}/revoke",
            headers={"X-CSRF-Token": maya_csrf},
            json={"expected_state_version": 7, "reason": "Double-checking"},
        )
        assert rev_app.status_code == 200
        assert rev_app.json()["approval"]["status"] == "revoked"
        assert rev_app.json()["review"]["state"] == "in_review"

        # Save a new resolution version (v3) before re-approving
        # (UNIQUE (preview_id, resolution_version, approved_by) prevents duplicate approval rows).
        res_v3 = await maya.put(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}"
            f"/previews/{pv_id}/resolutions",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"ro3-{uid}"},
            json={
                "expected_resolution_version": 2,
                "resolutions": [
                    {
                        "conflict_id": conflict_id,
                        "choice": "custom",
                        "chosen_block": _para(s["b0_id"], "Liability cap INR 4,250,000."),
                        "reason": "Confirmed after double-check.",
                    }
                ],
            },
        )
        assert res_v3.status_code == 200
        final_hash = res_v3.json()["preview"]["result_hash"]

        app3 = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"app3-{uid}"},
            json={
                "expected_state_version": 8,
                "preview_id": pv_id,
                "resolution_version": 3,
                "left_revision_id": left_rev_id,
                "right_revision_id": right_rev_id,
                "base_revision_id": s["base_rev_id"],
                "result_hash": final_hash,
            },
        )
        assert app3.status_code == 201, app3.text
        app3_id = app3.json()["approval"]["id"]

        # V8: Atomic merge execution + exact replay.
        m_key = f"merge-{uid}"
        merge_resp = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/merge",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": m_key},
            json={
                "approval_id": app3_id,
                "expected_state_version": 9,
                "expected_target_head_version": s["left_save"]["branch"]["head_version"],
                "expected_source_head_version": s["right_save"]["branch"]["head_version"],
            },
        )
        assert merge_resp.status_code == 201, merge_resp.text
        m_data = merge_resp.json()
        assert m_data["review"]["state"] == "merged"
        assert m_data["merge_revision"]["content_hash"] == final_hash
        assert len(m_data["carried_comment_ids"]) == 1

        # Exact replay returns 200 Idempotent-Replay: true.
        m_replay = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/merge",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": m_key},
            json={
                "approval_id": app3_id,
                "expected_state_version": 9,
                "expected_target_head_version": s["left_save"]["branch"]["head_version"],
                "expected_source_head_version": s["right_save"]["branch"]["head_version"],
            },
        )
        assert m_replay.status_code == 200
        assert m_replay.headers.get("Idempotent-Replay") == "true"

        # Different key on merged review returns 409 already_merged.
        m_dup = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/merge",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"mdup-{uid}"},
            json={
                "approval_id": app3_id,
                "expected_state_version": 9,
                "expected_target_head_version": s["left_save"]["branch"]["head_version"],
                "expected_source_head_version": s["right_save"]["branch"]["head_version"],
            },
        )
        assert m_dup.status_code == 409
        assert m_dup.json()["error"]["code"] == "already_merged"

        # Base revision hash unchanged (immutable!).
        orig_base = await maya.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/revisions/{s['base_rev_id']}"
        )
        assert orig_base.json()["content_hash"] == s["base_hash"]

        # V9: History includes user + system transitions.
        hist = await maya.get(f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/history")
        assert hist.status_code == 200
        assert any(
            i["actor"]["kind"] == "system" and i["cause"] == "result_changed"
            for i in hist.json()["items"]
        )

        # Cross-firm gets uniform 404.
        assert (
            await leena.get(f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}")
        ).status_code == 404
    finally:
        for c in (maya, arjun, nisha, kabir, leena):
            await c.aclose()


async def test_stale_approval_on_head_move_and_concurrent_merge_and_rollback(
    db_session: AsyncSession,
) -> None:
    maya, maya_csrf = await _login("maya@mehtarao.example")
    arjun, arjun_csrf = await _login("arjun@mehtarao.example")
    try:
        uid = uuid.uuid4().hex[:6]
        case_id = await _create_case(maya, maya_csrf, f"conc-{uid}")
        s = await _setup_conflicting_branches(maya, maya_csrf, arjun, arjun_csrf, case_id)
        doc_id, main_id, src_id = s["doc_id"], s["main_id"], s["src_id"]
        left_rev_id = s["left_save"]["revision"]["id"]
        right_rev_id = s["right_save"]["revision"]["id"]

        # Create review, submit, preview, resolve, approve.
        rv = (
            await arjun.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews",
                headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"rv-{uid}"},
                json={
                    "title": "Race test",
                    "target_branch_id": main_id,
                    "source_branch_id": src_id,
                },
            )
        ).json()
        rv_id = rv["id"]
        await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/submit",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"expected_state_version": 1},
        )
        pv = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews",
                headers={"X-CSRF-Token": maya_csrf},
                json={},
            )
        ).json()["preview"]
        cid = pv["conflicts"][0]["conflict_id"]
        res = (
            await maya.put(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews/{pv['id']}/resolutions",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"res-{uid}"},
                json={
                    "expected_resolution_version": 0,
                    "resolutions": [
                        {"conflict_id": cid, "choice": "take_right", "reason": "Accept proposal"}
                    ],
                },
            )
        ).json()
        rhash = res["preview"]["result_hash"]
        app_resp = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"ap-{uid}"},
                json={
                    "expected_state_version": 2,
                    "preview_id": pv["id"],
                    "resolution_version": 1,
                    "left_revision_id": left_rev_id,
                    "right_revision_id": right_rev_id,
                    "base_revision_id": s["base_rev_id"],
                    "result_hash": rhash,
                },
            )
        ).json()
        approval_id = app_resp["approval"]["id"]

        # Inject a failure during merge write -> full rollback, branch & review untouched!
        with patch("app.modules.merge.service.write_audit_event", side_effect=RuntimeError("boom")):
            try:
                await maya.post(
                    f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/merge",
                    headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"rbk-{uid}"},
                    json={
                        "approval_id": approval_id,
                        "expected_state_version": 3,
                        "expected_target_head_version": s["left_save"]["branch"]["head_version"],
                        "expected_source_head_version": s["right_save"]["branch"]["head_version"],
                    },
                )
            except RuntimeError:
                pass

        async with get_session_factory()() as check_sess:
            rv_row = await check_sess.get(ReviewRequest, uuid.UUID(rv_id))
            ap_row = await check_sess.get(Approval, uuid.UUID(approval_id))
            assert rv_row is not None and rv_row.state == "approved"
            assert ap_row is not None and ap_row.status == "active"

        # Two concurrent merge requests with different keys -> only ONE wins!
        merge_payload = {
            "approval_id": approval_id,
            "expected_state_version": 3,
            "expected_target_head_version": s["left_save"]["branch"]["head_version"],
            "expected_source_head_version": s["right_save"]["branch"]["head_version"],
        }
        r1, r2 = await asyncio.gather(
            maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/merge",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"c1-{uid}"},
                json=merge_payload,
            ),
            maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/merge",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"c2-{uid}"},
                json=merge_payload,
            ),
        )
        statuses = sorted([r1.status_code, r2.status_code])
        assert statuses == [201, 409], (r1.text, r2.text)

        async with get_session_factory()() as check_sess:
            merge_revs = (
                await check_sess.scalars(
                    select(Revision).where(
                        Revision.document_id == uuid.UUID(doc_id),
                        Revision.kind == "merge",
                    )
                )
            ).all()
            assert len(merge_revs) == 1
    finally:
        await maya.aclose()
        await arjun.aclose()


async def test_merge_base_ambiguous_crisscross_stopped_without_preview() -> None:
    """Criss-cross DAG with two common ancestors must return 409 merge_base_ambiguous."""
    maya, maya_csrf = await _login("maya@mehtarao.example")
    arjun, arjun_csrf = await _login("arjun@mehtarao.example")
    try:
        uid = uuid.uuid4().hex[:6]
        case_id = await _create_case(maya, maya_csrf, f"cc-{uid}")
        doc = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"d-{uid}"},
                json={"mode": "blank", "title": f"CrissCross {uid}", "folder_path": "Drafts"},
            )
        ).json()
        doc_id = doc["document"]["id"]
        main_id = doc["main_branch"]["id"]
        init_rev_id = doc["initial_revision"]["id"]
        wc = (
            await maya.get(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{main_id}/working-copy"
            )
        ).json()
        b0_id = wc["blocks"][0]["block_id"]

        # Branch B from init.
        br_b = (
            await arjun.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/branches",
                headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"bb-{uid}"},
                json={"name": f"branch-b-{uid}", "from_revision_id": init_rev_id},
            )
        ).json()
        br_b_id = br_b["id"]

        # Commit A1 on main, B1 on branch-b.
        a1 = await _edit_and_save(
            maya,
            maya_csrf,
            case_id,
            doc_id,
            main_id,
            [
                {
                    "block_id": b0_id,
                    "action": "update",
                    "base_rev": wc["blocks"][0]["rev"],
                    "block": _para(b0_id, "A1 text"),
                }
            ],
            "A1",
        )
        b_add = str(uuid.uuid4())
        b1 = await _edit_and_save(
            arjun,
            arjun_csrf,
            case_id,
            doc_id,
            br_b_id,
            [
                {
                    "block_id": b_add,
                    "action": "insert",
                    "base_rev": 0,
                    "after_block_id": b0_id,
                    "block": _para(b_add, "B1 text"),
                }
            ],
            "B1",
        )

        # Create temp branch B2 from A1 and merge B1 into B2 (so B2 descends from both A1 & B1)
        # while creating A2 from B1 and merging A1 into A2 -> classic criss-cross!
        # Simpler: directly insert two merge revisions in DB? No, verify via real DAG insert
        # Using revisions API: merge B1 -> main gives M_AB; branch from B1 & merge A1 -> M_BA.
        rv1 = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"rv1-{uid}"},
                json={"title": "M_AB", "target_branch_id": main_id, "source_branch_id": br_b_id},
            )
        ).json()
        await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv1['id']}/submit",
            headers={"X-CSRF-Token": maya_csrf},
            json={"expected_state_version": 1},
        )
        pv1 = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv1['id']}/previews",
                headers={"X-CSRF-Token": maya_csrf},
                json={},
            )
        ).json()["preview"]
        ap1 = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv1['id']}/approvals",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"ap1-{uid}"},
                json={
                    "expected_state_version": 2,
                    "preview_id": pv1["id"],
                    "resolution_version": 0,
                    "left_revision_id": a1["revision"]["id"],
                    "right_revision_id": b1["revision"]["id"],
                    "base_revision_id": init_rev_id,
                    "result_hash": pv1["result_hash"],
                },
            )
        ).json()
        await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv1['id']}/merge",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"mg1-{uid}"},
            json={
                "approval_id": ap1["approval"]["id"],
                "expected_state_version": 3,
                "expected_target_head_version": a1["branch"]["head_version"],
                "expected_source_head_version": b1["branch"]["head_version"],
            },
        )

        # Now branch br_c from A1, and merge B1 -> br_c? No, A1 and B1 already merged into main;
        # branch br_c from B1 and review br_c <- br_a1 (branched from A1) to create M_BA!
        br_a1 = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/branches",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"ba1-{uid}"},
                json={"name": f"branch-a1-{uid}", "from_revision_id": a1["revision"]["id"]},
            )
        ).json()
        rv2 = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"rv2-{uid}"},
                json={
                    "title": "M_BA",
                    "target_branch_id": br_b_id,
                    "source_branch_id": br_a1["id"],
                },
            )
        ).json()
        await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv2['id']}/submit",
            headers={"X-CSRF-Token": maya_csrf},
            json={"expected_state_version": 1},
        )
        pv2 = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv2['id']}/previews",
                headers={"X-CSRF-Token": maya_csrf},
                json={},
            )
        ).json()["preview"]
        ap2 = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv2['id']}/approvals",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"ap2-{uid}"},
                json={
                    "expected_state_version": 2,
                    "preview_id": pv2["id"],
                    "resolution_version": 0,
                    "left_revision_id": b1["revision"]["id"],
                    "right_revision_id": a1["revision"]["id"],
                    "base_revision_id": init_rev_id,
                    "result_hash": pv2["result_hash"],
                },
            )
        ).json()
        await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv2['id']}/merge",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"mg2-{uid}"},
            json={
                "approval_id": ap2["approval"]["id"],
                "expected_state_version": 3,
                "expected_target_head_version": b1["branch"]["head_version"],
                "expected_source_head_version": br_a1["head_version"],
            },
        )

        # Wait: M_AB and M_BA both have parents {A1, B1}.
        # Merge preview between main (M_AB) and br_b (M_BA) must stop with merge_base_ambiguous!
        rv_cc = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"rvcc-{uid}"},
                json={
                    "title": "CrissCross",
                    "target_branch_id": main_id,
                    "source_branch_id": br_b_id,
                },
            )
        ).json()
        pv_cc = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_cc['id']}/previews",
            headers={"X-CSRF-Token": maya_csrf},
            json={},
        )
        assert pv_cc.status_code == 409, pv_cc.text
        assert pv_cc.json()["error"]["code"] == "merge_base_ambiguous"
        assert set(pv_cc.json()["error"]["details"]["candidate_revision_ids"]) == {
            a1["revision"]["id"],
            b1["revision"]["id"],
        }
    finally:
        await maya.aclose()
        await arjun.aclose()


async def test_stale_approval_rejected_after_source_branch_head_moves() -> None:
    maya, maya_csrf = await _login("maya@mehtarao.example")
    arjun, arjun_csrf = await _login("arjun@mehtarao.example")
    try:
        uid = uuid.uuid4().hex[:6]
        case_id = await _create_case(maya, maya_csrf, f"st-{uid}")
        s = await _setup_conflicting_branches(maya, maya_csrf, arjun, arjun_csrf, case_id)
        doc_id, main_id, src_id = s["doc_id"], s["main_id"], s["src_id"]
        left_rev_id = s["left_save"]["revision"]["id"]
        right_rev_id = s["right_save"]["revision"]["id"]

        rv = (
            await arjun.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews",
                headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"rvst-{uid}"},
                json={
                    "title": "Stale head test",
                    "target_branch_id": main_id,
                    "source_branch_id": src_id,
                },
            )
        ).json()
        rv_id = rv["id"]
        await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/submit",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"expected_state_version": 1},
        )
        pv = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews",
                headers={"X-CSRF-Token": maya_csrf},
                json={},
            )
        ).json()["preview"]
        cid = pv["conflicts"][0]["conflict_id"]
        res = (
            await maya.put(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}"
                f"/previews/{pv['id']}/resolutions",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"rsst-{uid}"},
                json={
                    "expected_resolution_version": 0,
                    "resolutions": [
                        {
                            "conflict_id": cid,
                            "choice": "take_left",
                            "reason": "Keep target cap",
                        }
                    ],
                },
            )
        ).json()
        rhash = res["preview"]["result_hash"]

        # Move source branch head AFTER preview was computed.
        wc_r = (
            await arjun.get(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{src_id}/working-copy"
            )
        ).json()
        b1_r = next(b for b in wc_r["blocks"] if b["block_id"] == s["b1_id"])
        await _edit_and_save(
            arjun,
            arjun_csrf,
            case_id,
            doc_id,
            src_id,
            [
                {
                    "block_id": s["b1_id"],
                    "action": "update",
                    "base_rev": b1_r["rev"],
                    "block": _para(s["b1_id"], "Notice period 60 calendar days."),
                }
            ],
            "Late edit on source",
        )

        # V6 must reject stale approval naming right_head_changed!
        stale_app = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"aps-{uid}"},
            json={
                "expected_state_version": 2,
                "preview_id": pv["id"],
                "resolution_version": 1,
                "left_revision_id": left_rev_id,
                "right_revision_id": right_rev_id,
                "base_revision_id": s["base_rev_id"],
                "result_hash": rhash,
            },
        )
        assert stale_app.status_code == 409, stale_app.text
        assert stale_app.json()["error"]["code"] == "stale_approval"
        assert "right_head_changed" in stale_app.json()["error"]["details"]["mismatches"]
    finally:
        await maya.aclose()
        await arjun.aclose()
```

## backend/tests/integration/test_collaboration_ws.py

```python
"""Integration tests for native FastAPI WebSocket collaboration and revocation."""

from __future__ import annotations

import asyncio
import json
import uuid
from typing import Any

from httpx import ASGITransport, AsyncClient
from starlette.websockets import WebSocketDisconnect

from app.config import get_settings
from app.main import app
from app.modules.collaboration.hub import collaboration_hub
from scripts.seed import CASE_UUIDS

SEED_PW = get_settings().seed_default_password
COOKIE_NAME = get_settings().session_cookie_name
CASE_FIRM_B = str(CASE_UUIDS["B-MATTER-001"])


class _AsgiWsSession:
    """Minimal in-loop ASGI WebSocket harness (avoids cross-loop asyncpg issues)."""

    def __init__(self, path: str, cookie_value: str | None) -> None:
        self.in_q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.out_q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        headers = []
        if cookie_value is not None:
            headers.append((b"cookie", f"{COOKIE_NAME}={cookie_value}".encode("latin-1")))
        scope = {
            "type": "websocket",
            "asgi": {"version": "3.0", "spec_version": "2.3"},
            "http_version": "1.1",
            "scheme": "ws",
            "path": path,
            "raw_path": path.encode("ascii"),
            "query_string": b"",
            "headers": headers,
            "client": ("127.0.0.1", 50000),
            "server": ("testserver", 80),
            "subprotocols": [],
        }
        self._task = asyncio.create_task(app(scope, self._receive, self._send))

    async def _receive(self) -> dict[str, Any]:
        return await self.in_q.get()

    async def _send(self, message: dict[str, Any]) -> None:
        await self.out_q.put(message)

    async def start(self) -> dict[str, Any]:
        await self.in_q.put({"type": "websocket.connect"})
        return await asyncio.wait_for(self.out_q.get(), timeout=5.0)

    async def send_json(self, data: dict[str, Any]) -> None:
        await self.in_q.put({"type": "websocket.receive", "text": json.dumps(data)})

    async def recv_event(self, timeout: float = 5.0) -> dict[str, Any]:
        msg = await asyncio.wait_for(self.out_q.get(), timeout=timeout)
        if msg["type"] == "websocket.close":
            raise WebSocketDisconnect(code=msg.get("code", 1000))
        return json.loads(msg["text"])

    async def recv_until(self, event_type: str, timeout: float = 5.0) -> dict[str, Any]:
        deadline = asyncio.get_event_loop().time() + timeout
        while True:
            rem = max(0.05, deadline - asyncio.get_event_loop().time())
            ev = await self.recv_event(timeout=rem)
            if ev.get("type") == event_type:
                return ev

    async def close(self) -> None:
        await self.in_q.put({"type": "websocket.disconnect", "code": 1000})
        try:
            await asyncio.wait_for(self._task, timeout=3.0)
        except (TimeoutError, asyncio.CancelledError):
            self._task.cancel()


async def _login(email: str) -> tuple[AsyncClient, str, str]:
    c = AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")
    r = await c.post("/api/v1/auth/login", json={"email": email, "password": SEED_PW})
    assert r.status_code == 200, r.text
    cookie = c.cookies.get(COOKIE_NAME)
    assert cookie is not None
    return c, r.json()["csrf_token"], cookie


def _para(bid: str, text: str) -> dict[str, Any]:
    return {
        "block_id": bid,
        "type": "paragraph",
        "level": None,
        "list": None,
        "lang": "en",
        "runs": [{"text": text, "bold": False, "italic": False}],
    }


async def test_ws_auth_isolation_collab_dedupe_offline_and_revocation() -> None:
    await collaboration_hub.reset_all()
    maya, maya_csrf, maya_cookie = await _login("maya@mehtarao.example")
    arjun, arjun_csrf, arjun_cookie = await _login("arjun@mehtarao.example")
    kabir, _, kabir_cookie = await _login("kabir@reviewer.example")
    leena, _, leena_cookie = await _login("leena@iyermenon.example")
    try:
        uid = uuid.uuid4().hex[:6]
        case_resp = await maya.post(
            "/api/v1/cases",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"wc-{uid}"},
            json={
                "client_name": "WS Client",
                "external_ref": f"WS-{uid}",
                "name": f"WS Case {uid}",
                "restricted": False,
            },
        )
        assert case_resp.status_code == 201
        case_id = case_resp.json()["id"]

        m_arjun = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": maya_csrf},
            json={"user_email": "arjun@mehtarao.example", "role": "editor"},
        )
        assert m_arjun.status_code == 201
        arjun_membership_id = m_arjun.json()["id"]
        arjun_mv = m_arjun.json()["membership_version"]

        m_kabir = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": maya_csrf},
            json={"user_email": "kabir@reviewer.example", "role": "reviewer"},
        )
        assert m_kabir.status_code == 201

        doc = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"wd-{uid}"},
                json={"mode": "blank", "title": f"WS Doc {uid}", "folder_path": "Drafts"},
            )
        ).json()
        doc_id = doc["document"]["id"]
        br_id = doc["main_branch"]["id"]
        ws_path = f"/api/v1/ws/cases/{case_id}/documents/{doc_id}/branches/{br_id}"

        # 1. Invalid/missing cookie -> close 4401.
        ws_bad = _AsgiWsSession(ws_path, None)
        first = await ws_bad.start()
        assert first["type"] == "websocket.close" and first["code"] == 4401
        await ws_bad.close()

        # 2. Cross-firm user -> close 4404.
        ws_cross = _AsgiWsSession(ws_path, leena_cookie)
        first_cross = await ws_cross.start()
        assert first_cross["type"] == "websocket.close" and first_cross["code"] == 4404
        await ws_cross.close()

        # 3. Connect Maya, Arjun (editor), and Kabir (reviewer).
        ws_maya = _AsgiWsSession(ws_path, maya_cookie)
        ws_arjun = _AsgiWsSession(ws_path, arjun_cookie)
        ws_kabir = _AsgiWsSession(ws_path, kabir_cookie)
        assert (await ws_maya.start())["type"] == "websocket.accept"
        ready_maya = await ws_maya.recv_until("ready")
        assert ready_maya["mode"] == "edit"
        b0_id = ready_maya["blocks"][0]["block_id"]
        b0_rev = ready_maya["blocks"][0]["rev"]

        assert (await ws_arjun.start())["type"] == "websocket.accept"
        ready_arjun = await ws_arjun.recv_until("ready")
        assert ready_arjun["mode"] == "edit"

        assert (await ws_kabir.start())["type"] == "websocket.accept"
        ready_kabir = await ws_kabir.recv_until("ready")
        assert ready_kabir["mode"] == "read"

        # Reviewer cannot submit edits -> nack(read_only).
        await ws_kabir.send_json(
            {
                "type": "ops.submit",
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": 1,
                "changes": [
                    {
                        "block_id": b0_id,
                        "action": "update",
                        "base_rev": b0_rev,
                        "block": _para(b0_id, "No"),
                    }
                ],
            }
        )
        nack_k = await ws_kabir.recv_until("nack")
        assert nack_k["code"] == "read_only"

        # 4. Two users edit separate blocks live -> both receive ack + other gets ops.applied.
        b1_id = str(uuid.uuid4())
        op_maya_id = str(uuid.uuid4())
        client_maya = str(uuid.uuid4())
        maya_op_msg = {
            "type": "ops.submit",
            "client_id": client_maya,
            "op_id": op_maya_id,
            "base_version": 1,
            "changes": [
                {
                    "block_id": b0_id,
                    "action": "update",
                    "base_rev": b0_rev,
                    "block": _para(b0_id, "Maya block 0"),
                }
            ],
        }
        await ws_maya.send_json(maya_op_msg)
        ack_m = await ws_maya.recv_until("ack")
        assert ack_m["status"] == "applied" and ack_m["duplicate"] is False
        pushed_a = await ws_arjun.recv_until("ops.applied")
        assert pushed_a["op_id"] == op_maya_id

        # Duplicate op_id -> ack duplicate=True, no re-apply.
        await ws_maya.send_json(maya_op_msg)
        ack_dup = await ws_maya.recv_until("ack")
        assert ack_dup["duplicate"] is True
        assert ack_dup["applied_version"] == ack_m["applied_version"]

        # Arjun inserts a separate block cleanly.
        op_arjun_id = str(uuid.uuid4())
        await ws_arjun.send_json(
            {
                "type": "ops.submit",
                "client_id": str(uuid.uuid4()),
                "op_id": op_arjun_id,
                "base_version": 1,
                "changes": [
                    {
                        "block_id": b1_id,
                        "action": "insert",
                        "base_rev": 0,
                        "after_block_id": b0_id,
                        "block": _para(b1_id, "Arjun separate block"),
                    }
                ],
            }
        )
        ack_a = await ws_arjun.recv_until("ack")
        assert ack_a["status"] == "applied"
        pushed_m = await ws_maya.recv_until("ops.applied")
        assert pushed_m["op_id"] == op_arjun_id

        # 5. Offline recovery: disconnect Maya, Arjun edits via REST, Maya reconnects & rebases.
        await ws_maya.close()
        rest_edit = await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{br_id}/ops",
            headers={"X-CSRF-Token": arjun_csrf},
            json={
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": ack_a["working_version"],
                "changes": [
                    {
                        "block_id": b0_id,
                        "action": "update",
                        "base_rev": ack_m["applied_version"],
                        "block": _para(b0_id, "Arjun REST edit while Maya offline"),
                    }
                ],
            },
        )
        assert rest_edit.status_code == 200

        ws_maya2 = _AsgiWsSession(ws_path, maya_cookie)
        assert (await ws_maya2.start())["type"] == "websocket.accept"
        ready_m2 = await ws_maya2.recv_until("ready")
        assert ready_m2["working_version"] == rest_edit.json()["working_version"]

        # Maya sends stale offline op against b0 -> ack conflicted retaining both versions!
        await ws_maya2.send_json(
            {
                "type": "ops.submit",
                "client_id": client_maya,
                "op_id": str(uuid.uuid4()),
                "base_version": ack_m["working_version"],
                "changes": [
                    {
                        "block_id": b0_id,
                        "action": "update",
                        "base_rev": ack_m["applied_version"],  # stale!
                        "block": _para(b0_id, "Maya offline edit"),
                    }
                ],
            }
        )
        ack_conf = await ws_maya2.recv_until("ack")
        assert ack_conf["status"] == "conflicted"
        assert (
            ack_conf["conflicts"][0]["theirs"]["runs"][0]["text"]
            == "Arjun REST edit while Maya offline"
        )
        assert ack_conf["conflicts"][0]["yours"]["runs"][0]["text"] == "Maya offline edit"

        # 6. Role downgrade (editor -> reviewer) during active WS pushes role.changed(mode="read")
        #    and rejects subsequent edits with nack(read_only).
        downgrade = await maya.patch(
            f"/api/v1/cases/{case_id}/members/{arjun_membership_id}",
            headers={"X-CSRF-Token": maya_csrf, "If-Match": f'"{arjun_mv}"'},
            json={"role": "reviewer"},
        )
        assert downgrade.status_code == 200
        arjun_mv = downgrade.json()["membership_version"]
        ev_role = await ws_arjun.recv_until("role.changed")
        assert ev_role["role"] == "reviewer" and ev_role["mode"] == "read"
        await ws_arjun.send_json(
            {
                "type": "ops.submit",
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": 1,
                "changes": [
                    {
                        "block_id": b0_id,
                        "action": "update",
                        "base_rev": b0_rev,
                        "block": _para(b0_id, "Denied after downgrade"),
                    }
                ],
            }
        )
        nack_down = await ws_arjun.recv_until("nack")
        assert nack_down["code"] == "read_only"

        # 7. Access revocation during active WS session -> receives access.revoked & closes 4403!
        rev_resp = await maya.delete(
            f"/api/v1/cases/{case_id}/members/{arjun_membership_id}",
            headers={"X-CSRF-Token": maya_csrf, "If-Match": f'"{arjun_mv}"'},
        )
        assert rev_resp.status_code == 204
        ev_rev = await ws_arjun.recv_until("access.revoked")
        assert ev_rev["type"] == "access.revoked"
        closed_4403 = False
        try:
            await ws_arjun.recv_event(timeout=2.0)
        except WebSocketDisconnect as exc:
            closed_4403 = exc.code == 4403
        assert closed_4403 is True

        # 7. Logout closes Maya's active WS with 4401.
        lo = await maya.post("/api/v1/auth/logout", headers={"X-CSRF-Token": maya_csrf})
        assert lo.status_code == 204
        ev_lo = await ws_maya2.recv_until("session.revoked")
        assert ev_lo["type"] == "session.revoked"
        closed_4401 = False
        try:
            await ws_maya2.recv_event(timeout=2.0)
        except WebSocketDisconnect as exc:
            closed_4401 = exc.code == 4401
        assert closed_4401 is True

        await ws_maya2.close()
        await ws_arjun.close()
        await ws_kabir.close()
    finally:
        await collaboration_hub.reset_all()
        for c in (maya, arjun, kabir, leena):
            await c.aclose()
```
