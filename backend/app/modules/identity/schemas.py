"""Pydantic v2 request and response schemas for identity, cases, members, and invitations."""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

_EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


def _require_non_blank(value: str) -> str:
    stripped = value.strip()
    if not stripped:
        raise ValueError("Field must not be empty or whitespace-only.")
    return stripped


def _optional_non_blank(value: str | None) -> str | None:
    if value is None:
        return None
    return _require_non_blank(value)


class StrictRequestModel(BaseModel):
    """Base model forbidding unexpected fields per API contract section 1.1."""

    model_config = ConfigDict(extra="forbid")


class UserRef(BaseModel):
    id: uuid.UUID
    display_name: str
    email: str | None = None


class FirmRef(BaseModel):
    id: uuid.UUID
    name: str
    firm_role: Literal["partner", "member", "guest"]


class LoginRequest(StrictRequestModel):
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=512)


class LoginResponse(BaseModel):
    user: UserRef
    firm: FirmRef
    csrf_token: str


class RegisterRequest(StrictRequestModel):
    full_name: str = Field(min_length=1, max_length=200)
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=10, max_length=512)
    confirm_password: str = Field(min_length=1, max_length=512)

    @field_validator("full_name")
    @classmethod
    def validate_full_name(cls, value: str) -> str:
        return _require_non_blank(value)

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        cleaned = value.strip().lower()
        if not _EMAIL_RE.match(cleaned):
            raise ValueError("Enter a valid email address.")
        return cleaned

    @field_validator("password")
    @classmethod
    def validate_password_strength(cls, value: str) -> str:
        if not re.search(r"[a-z]", value):
            raise ValueError("Password must contain at least one lowercase letter.")
        if not re.search(r"[A-Z]", value):
            raise ValueError("Password must contain at least one uppercase letter.")
        if not re.search(r"\d", value):
            raise ValueError("Password must contain at least one number.")
        return value

    @model_validator(mode="after")
    def validate_passwords_match(self) -> RegisterRequest:
        if self.password != self.confirm_password:
            raise ValueError("Passwords do not match.")
        return self


class RegisterResponse(BaseModel):
    user: UserRef
    firm: FirmRef
    activation_required: bool = False
    message: str


class MeMembershipItem(BaseModel):
    id: uuid.UUID
    case_id: uuid.UUID
    case_name: str
    external_ref: str
    role: Literal["partner", "editor", "reviewer"]
    membership_version: int


class MeResponse(BaseModel):
    user: UserRef
    firm: FirmRef
    csrf_token: str
    case_memberships: list[MeMembershipItem]


class CaseListItem(BaseModel):
    id: uuid.UUID
    client_name: str
    external_ref: str
    name: str
    restricted: bool
    status: Literal["open", "closed"]
    my_role: Literal["partner", "editor", "reviewer"]


class CaseListResponse(BaseModel):
    items: list[CaseListItem]
    next_cursor: str | None = None


class CreateCaseRequest(StrictRequestModel):
    client_name: str = Field(min_length=1, max_length=300)
    external_ref: str = Field(min_length=1, max_length=100)
    name: str = Field(min_length=1, max_length=300)
    restricted: bool = False

    @field_validator("client_name", "external_ref", "name")
    @classmethod
    def validate_non_blank(cls, value: str) -> str:
        return _require_non_blank(value)


class CreateCaseResponse(BaseModel):
    id: uuid.UUID
    client_name: str
    external_ref: str
    name: str
    restricted: bool
    ai_enabled: bool
    status: Literal["open", "closed"]
    my_role: Literal["partner"]
    membership_id: uuid.UUID
    updated_at: datetime


class CaseDetailResponse(BaseModel):
    id: uuid.UUID
    client_name: str
    external_ref: str
    name: str
    restricted: bool
    ai_enabled: bool
    status: Literal["open", "closed"]
    my_role: Literal["partner", "editor", "reviewer"]
    membership_version: int
    my_permissions: list[str]
    updated_at: datetime


class UpdateCaseRequest(StrictRequestModel):
    name: str | None = Field(default=None, min_length=1, max_length=300)
    status: Literal["open", "closed"] | None = None
    restricted: bool | None = None
    ai_enabled: bool | None = None

    @field_validator("name")
    @classmethod
    def validate_name_non_blank(cls, value: str | None) -> str | None:
        return _optional_non_blank(value)


class MemberItem(BaseModel):
    id: uuid.UUID
    user: UserRef
    role: Literal["partner", "editor", "reviewer"]
    status: Literal["active", "revoked"]
    membership_version: int
    via_invitation: bool


class MemberListResponse(BaseModel):
    items: list[MemberItem]


class GrantMemberRequest(StrictRequestModel):
    user_email: str = Field(min_length=3, max_length=320)
    role: Literal["partner", "editor", "reviewer"]


class UpdateMemberRequest(StrictRequestModel):
    role: Literal["partner", "editor", "reviewer"] | None = None
    status: Literal["active"] | None = None


class CreateInvitationRequest(StrictRequestModel):
    email: str = Field(min_length=3, max_length=320)
    case_role: Literal["editor", "reviewer"]
    expires_in_hours: int = Field(default=48, ge=1, le=336)


class CreateInvitationResponse(BaseModel):
    id: uuid.UUID
    invited_email: str
    case_role: Literal["editor", "reviewer"]
    expires_at: datetime
    token: str


class InvitationListItem(BaseModel):
    id: uuid.UUID
    invited_email: str
    case_role: Literal["editor", "reviewer"]
    status: Literal["pending", "accepted", "expired", "revoked"]
    expires_at: datetime
    accepted_at: datetime | None = None
    revoked_at: datetime | None = None


class InvitationListResponse(BaseModel):
    items: list[InvitationListItem]


class RedeemNewUserPayload(StrictRequestModel):
    display_name: str = Field(min_length=1, max_length=200)
    password: str = Field(min_length=10, max_length=512)

    @field_validator("display_name")
    @classmethod
    def validate_display_name(cls, value: str) -> str:
        return _require_non_blank(value)


class RedeemInvitationRequest(StrictRequestModel):
    token: str = Field(min_length=16, max_length=256)
    new_user: RedeemNewUserPayload | None = None


class RedeemCaseSummary(BaseModel):
    id: uuid.UUID
    name: str


class RedeemInvitationResponse(BaseModel):
    case: RedeemCaseSummary
    role: Literal["editor", "reviewer"]
    membership_id: uuid.UUID
    csrf_token: str | None = None
