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
