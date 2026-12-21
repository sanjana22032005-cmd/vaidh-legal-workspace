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
