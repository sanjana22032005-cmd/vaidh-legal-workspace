"""Pydantic request/response schemas for AI1-AI12."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

AiActionType = Literal[
    "rewrite",
    "summarize",
    "explain",
    "draft",
    "suggest",
    "fix_grammar",
    "improve_clarity",
    "change_tone",
]
DemoScenario = Literal[
    "NORMAL",
    "DELAYED_RESULT",
    "DUPLICATE_RESULT",
    "CANCELLED",
    "RETRY_OLD_REPLY",
    "ACCESS_REMOVED",
    "CONTEXT_REMOVED",
    "FAILED",
]
AiRequestStatus = Literal[
    "queued", "running", "waiting_for_review", "completed", "failed", "cancelled"
]
ProposalStatus = Literal["pending_review", "accepted", "rejected", "stale"]
DemoAction = Literal["release", "redeliver_duplicate", "redeliver_old_attempt"]


class SelectionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    block_id: uuid.UUID
    start: int = Field(ge=0)
    end: int = Field(gt=0)
    text_hash: str = Field(min_length=64, max_length=64, pattern=r"^[0-9a-f]{64}$")

    @model_validator(mode="after")
    def validate_span(self) -> SelectionInput:
        if self.end <= self.start:
            raise ValueError("selection.end must be greater than selection.start")
        return self


class CreateAiRequestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    selection: SelectionInput
    instruction: str = Field(min_length=1, max_length=2000)
    action_type: AiActionType = "rewrite"
    context_item_ids: list[uuid.UUID] = Field(default_factory=list, max_length=20)
    demo_scenario: DemoScenario | None = None


class AcceptAiProposalBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    change_note: str | None = Field(default=None, max_length=500)


class RejectAiProposalBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str | None = Field(default=None, max_length=500)


class ContextSourceRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source_file_id: uuid.UUID
    block_ordinal: int = Field(ge=0)
    quote: str = Field(min_length=1, max_length=2000)


class CreateContextItemBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["instruction", "fact"]
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=4000)
    source: ContextSourceRef | None = None


class UpdateContextItemBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=200)
    body: str | None = Field(default=None, min_length=1, max_length=4000)


class DemoControlBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: DemoAction


class ContextItemResponse(BaseModel):
    id: uuid.UUID
    kind: str
    title: str
    body: str
    version: int
    source: ContextSourceRef | None = None
    updated_at: datetime


class ContextItemListResponse(BaseModel):
    items: list[ContextItemResponse]


class AiProposalResponse(BaseModel):
    id: uuid.UUID
    attempt_no: int
    provider_reply_id: str
    delivery_count: int
    disposition: str
    proposed_text: str | None = None
    source_refs: list[dict] = Field(default_factory=list)
    proposal_status: str | None = None
    stale_reason: str | None = None
    reject_reason: str | None = None
    applied_revision_id: uuid.UUID | None = None
    decided_at: datetime | None = None
    created_at: datetime


class AiRequestResponse(BaseModel):
    id: uuid.UUID
    case_id: uuid.UUID
    document_id: uuid.UUID
    branch_id: uuid.UUID
    requested_by: uuid.UUID
    input_revision_id: uuid.UUID
    input_working_version: int
    selection_block_id: uuid.UUID
    selection_start: int
    selection_end: int
    selection_text: str
    selection_text_hash: str
    instruction: str
    action_type: str
    provider_key: str
    model_name: str | None = None
    demo_scenario: str | None = None
    status: str
    progress: int
    attempt_no: int
    context_snapshot: list[dict] = Field(default_factory=list)
    failure_code: str | None = None
    failure_message: str | None = None
    proposal: AiProposalResponse | None = None
    created_at: datetime
    updated_at: datetime
    finished_at: datetime | None = None
    cancelled_at: datetime | None = None


class AiRequestListResponse(BaseModel):
    items: list[AiRequestResponse]


class AiStatusResponse(BaseModel):
    """Non-secret provider status for the UI (never exposes API keys)."""

    provider: str
    model: str | None = None
    configured: bool
    demo_mode: bool
    workflows: list[str]
    free_tier_privacy_notice: str | None = None


class DemoControlResponse(BaseModel):
    delivered: bool
