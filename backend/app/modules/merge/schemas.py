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
