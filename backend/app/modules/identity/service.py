"""Identity service: authentication, sessions, cases, memberships, and invitations."""

from __future__ import annotations

import base64
import json
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import and_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.errors import AppError
from app.core.ids import uuid7
from app.core.rate_limit import rate_limiter
from app.core.security import (
    derive_csrf_token,
    generate_opaque_token,
    hash_password,
    hash_token,
    verify_password,
)
from app.modules.collaboration.hub import collaboration_hub
from app.modules.identity.models import Case, CaseMembership, Firm, Invitation, Session, User
from app.modules.identity.policy import CaseAccess, CasePolicy, permissions_for_role
from app.modules.identity.schemas import (
    CaseDetailResponse,
    CaseListItem,
    CaseListResponse,
    CreateCaseRequest,
    CreateCaseResponse,
    CreateInvitationRequest,
    CreateInvitationResponse,
    FirmRef,
    GrantMemberRequest,
    InvitationListItem,
    InvitationListResponse,
    LoginResponse,
    MemberItem,
    MemberListResponse,
    MeMembershipItem,
    MeResponse,
    RedeemCaseSummary,
    RedeemInvitationRequest,
    RedeemInvitationResponse,
    RegisterResponse,
    UpdateCaseRequest,
    UpdateMemberRequest,
    UserRef,
)
from app.modules.merge.models import Approval, ReviewRequest
from app.modules.platform.service import (
    canonical_request_hash,
    lookup_idempotency_key,
    store_idempotency_key,
    write_audit_event,
)

# Pre-computed dummy Argon2id hash so unknown-email login takes similar CPU time.
_DUMMY_PASSWORD_HASH = hash_password("vaidh-dummy-timing-equalizer-never-matches")


@dataclass(frozen=True, slots=True)
class AuthenticatedContext:
    """Verified server-side session + active user + firm."""

    session_row: Session
    user: User
    firm: Firm
    csrf_token: str


def case_weak_etag(updated_at: datetime) -> str:
    """Weak ETag matching API contract section 1.5: W/"<epoch-µs>"."""
    epoch_us = int(updated_at.astimezone(UTC).timestamp() * 1_000_000)
    return f'W/"{epoch_us}"'


def parse_case_if_match(raw_header: str | None) -> str:
    """Validate required If-Match weak ETag header for PATCH /cases/{case_id}."""
    if raw_header is None or not raw_header.strip():
        raise AppError(
            status_code=428,
            code="precondition_required",
            message="If-Match header is required.",
        )
    return raw_header.strip()


def parse_version_if_match(raw_header: str | None) -> int:
    """Validate required If-Match integer version header for membership mutations."""
    if raw_header is None or not raw_header.strip():
        raise AppError(
            status_code=428,
            code="precondition_required",
            message="If-Match header is required.",
        )
    cleaned = raw_header.strip()
    if cleaned.startswith("W/"):
        cleaned = cleaned[2:].strip()
    cleaned = cleaned.strip('"')
    try:
        version = int(cleaned)
    except ValueError as exc:
        raise AppError(
            status_code=412,
            code="precondition_failed",
            message="Precondition failed: invalid If-Match version.",
        ) from exc
    if version < 1:
        raise AppError(
            status_code=412,
            code="precondition_failed",
            message="Precondition failed: invalid If-Match version.",
        )
    return version


def _encode_case_cursor(created_at: datetime, case_id: uuid.UUID) -> str:
    payload = {"t": created_at.astimezone(UTC).isoformat(), "id": str(case_id)}
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _decode_case_cursor(cursor: str) -> tuple[datetime, uuid.UUID]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        dt = datetime.fromisoformat(data["t"])
        if dt.tzinfo is None:
            raise ValueError("Cursor timestamp must include timezone offset.")
        return dt.astimezone(UTC), uuid.UUID(data["id"])
    except Exception as exc:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="Invalid pagination cursor.",
        ) from exc


def _create_session_row(
    *,
    user_id: uuid.UUID,
    user_agent: str | None,
    ip: str | None,
) -> tuple[Session, str]:
    settings = get_settings()
    now = datetime.now(UTC)
    raw_token = generate_opaque_token(32)
    sess = Session(
        id=uuid7(),
        user_id=user_id,
        token_hash=hash_token(raw_token),
        created_at=now,
        last_seen_at=now,
        idle_expires_at=now + timedelta(minutes=settings.session_idle_minutes),
        absolute_expires_at=now + timedelta(hours=settings.session_absolute_hours),
        user_agent=user_agent[:512] if user_agent else None,
        ip=ip,
    )
    return sess, raw_token


async def register_user(
    session: AsyncSession,
    *,
    full_name: str,
    email: str,
    password: str,
    ip: str | None,
    request_id: str | None,
) -> RegisterResponse:
    """Create a standalone guest account in its own isolated personal workspace.

    Security invariants:
    - Always assigns firm_role='guest' with zero case memberships.
    - Never attaches a self-registered user to an existing firm or case.
    - Never logs or returns plaintext passwords or hashes.
    """
    if ip:
        rate_limiter.check(f"auth:register:ip:{ip}", limit=10, window_seconds=60.0)

    normalized_email = email.strip().lower()
    cleaned_name = full_name.strip()

    existing = await session.scalar(select(User.id).where(User.email == normalized_email))
    if existing is not None:
        await write_audit_event(
            session,
            action="auth.register",
            outcome="denied",
            entity_type="user",
            request_id=request_id,
            details={"reason": "email_already_registered"},
            ip=ip,
        )
        await session.commit()
        raise AppError(
            status_code=409,
            code="email_already_registered",
            message="An account with this email address already exists.",
        )

    user_id = uuid7()
    firm_id = uuid7()
    firm = Firm(
        id=firm_id,
        name=f"{cleaned_name}'s Workspace",
        slug=f"ws-{user_id.hex}",
    )
    user = User(
        id=user_id,
        firm_id=firm_id,
        firm_role="guest",
        email=normalized_email,
        display_name=cleaned_name,
        password_hash=hash_password(password),
        auth_provider="password",
        google_sub=None,
        status="active",
        password_changed_at=datetime.now(UTC),
    )
    session.add(firm)
    session.add(user)
    try:
        await session.flush()
    except IntegrityError as exc:
        await session.rollback()
        raise AppError(
            status_code=409,
            code="email_already_registered",
            message="An account with this email address already exists.",
        ) from exc

    await write_audit_event(
        session,
        action="auth.register",
        outcome="success",
        entity_type="user",
        actor_user_id=user.id,
        firm_id=firm.id,
        entity_id=user.id,
        request_id=request_id,
        details={"method": "password", "firm_role": "guest"},
        ip=ip,
    )
    await session.commit()
    return RegisterResponse(
        user=UserRef(id=user.id, display_name=user.display_name, email=user.email),
        firm=FirmRef(id=firm.id, name=firm.name, firm_role="guest"),
        activation_required=False,
        message="Your account has been created. You can now sign in with your email and password.",
    )


async def handle_google_oauth_identity(
    session: AsyncSession,
    *,
    google_sub: str,
    verified_email: str,
    display_name: str,
    intent: str,
    existing_cookie_token: str | None,
    user_agent: str | None,
    ip: str | None,
    request_id: str | None,
) -> tuple[str, str | None]:
    """Handle verified Google OAuth identity safely without unsafe automatic account linking.

    Returns (status, raw_session_token):
    - ("logged_in", token) for matching google_sub active account
    - ("registered", None) for brand-new account created with intent='register'
    - ("error", reason) where reason is one of:
      no_account | account_disabled | account_exists | account_exists_password | account_mismatch
    """
    normalized_email = verified_email.strip().lower()
    safe_intent = "register" if intent == "register" else "login"

    # 1. Exact Google subject match (never confuses reassigned emails or password accounts).
    by_sub = (
        await session.execute(
            select(User, Firm)
            .join(Firm, Firm.id == User.firm_id)
            .where(User.google_sub == google_sub)
        )
    ).first()
    if by_sub is not None:
        user, firm = by_sub
        if user.status != "active":
            await write_audit_event(
                session,
                action="auth.google_login",
                outcome="denied",
                entity_type="session",
                actor_user_id=user.id,
                firm_id=firm.id,
                request_id=request_id,
                details={"reason": "account_inactive"},
                ip=ip,
            )
            await session.commit()
            return ("error", "account_disabled")

        if safe_intent == "register":
            # Existing Google account: refuse duplicate registration safely; direct to Sign In.
            return ("error", "account_exists")

        if existing_cookie_token:
            old_hash = hash_token(existing_cookie_token)
            old_sess = await session.scalar(
                select(Session).where(Session.token_hash == old_hash, Session.revoked_at.is_(None))
            )
            if old_sess is not None:
                old_sess.revoked_at = datetime.now(UTC)
                old_sess.revoked_reason = "rotated"

        sess, raw_token = _create_session_row(user_id=user.id, user_agent=user_agent, ip=ip)
        session.add(sess)
        user.last_login_at = datetime.now(UTC)
        await session.flush()
        await write_audit_event(
            session,
            action="auth.google_login",
            outcome="success",
            entity_type="session",
            actor_user_id=user.id,
            firm_id=firm.id,
            entity_id=sess.id,
            request_id=request_id,
            details={"method": "google_oauth_pkce"},
            ip=ip,
        )
        await session.commit()
        return ("logged_in", raw_token)

    # 2. Check if an account already exists with this email (NO automatic linking!).
    existing_by_email = (
        await session.execute(
            select(User, Firm)
            .join(Firm, Firm.id == User.firm_id)
            .where(User.email == normalized_email)
        )
    ).first()
    if existing_by_email is not None:
        user, firm = existing_by_email
        reason = (
            "account_exists"
            if safe_intent == "register"
            else (
                "account_exists_password"
                if user.auth_provider == "password"
                else "account_mismatch"
            )
        )
        await write_audit_event(
            session,
            action="auth.google_register" if safe_intent == "register" else "auth.google_login",
            outcome="denied",
            entity_type="user",
            actor_user_id=user.id,
            firm_id=firm.id,
            request_id=request_id,
            details={"reason": "no_auto_link"},
            ip=ip,
        )
        await session.commit()
        return ("error", reason)

    # 3. Brand-new Google identity.
    if safe_intent != "register":
        await write_audit_event(
            session,
            action="auth.google_login",
            outcome="denied",
            entity_type="session",
            request_id=request_id,
            details={"reason": "no_account"},
            ip=ip,
        )
        await session.commit()
        return ("error", "no_account")

    cleaned_name = (display_name or normalized_email.split("@", 1)[0]).strip()[:200] or "User"
    user_id = uuid7()
    firm_id = uuid7()
    firm = Firm(
        id=firm_id,
        name=f"{cleaned_name}'s Workspace",
        slug=f"ws-{user_id.hex}",
    )
    user = User(
        id=user_id,
        firm_id=firm_id,
        firm_role="guest",
        email=normalized_email,
        display_name=cleaned_name,
        password_hash=hash_password(generate_opaque_token(48)),
        auth_provider="google",
        google_sub=google_sub,
        status="active",
        password_changed_at=datetime.now(UTC),
    )
    session.add(firm)
    session.add(user)
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
        return ("error", "account_exists")

    await write_audit_event(
        session,
        action="auth.google_register",
        outcome="success",
        entity_type="user",
        actor_user_id=user.id,
        firm_id=firm.id,
        entity_id=user.id,
        request_id=request_id,
        details={"method": "google_oauth_pkce", "firm_role": "guest"},
        ip=ip,
    )
    await session.commit()
    return ("registered", None)


async def login(
    session: AsyncSession,
    *,
    email: str,
    password: str,
    existing_cookie_token: str | None,
    user_agent: str | None,
    ip: str | None,
    request_id: str | None,
) -> tuple[LoginResponse, str]:
    """Authenticate credentials, rotate any prior session, and issue an opaque token."""
    normalized_email = email.strip().lower()
    email_key = f"login:email:{normalized_email}"
    ip_key = f"login:ip:{ip or 'unknown'}"
    ip_fail_key = f"login:fail:ip:{ip or 'unknown'}"

    # High ceiling for total request floods so shared IPs (localhost/NAT) can sign in normally,
    # while keeping strict brute-force caps on FAILED attempts and per-email lockout.
    rate_limiter.check(ip_key, limit=60, window_seconds=60.0)
    rate_limiter.check(email_key, limit=20, window_seconds=60.0)
    rate_limiter.check_failure_limit(ip_fail_key, limit=10, window_seconds=60.0)
    try:
        rate_limiter.check_login_lock(email_key)
    except AppError:
        rate_limiter.record_failure(ip_fail_key, window_seconds=60.0)
        raise

    row = (
        await session.execute(
            select(User, Firm)
            .join(Firm, Firm.id == User.firm_id)
            .where(User.email == normalized_email)
        )
    ).first()

    if row is None:
        verify_password(_DUMMY_PASSWORD_HASH, password)
        rate_limiter.record_login_failure(email_key)
        rate_limiter.record_failure(ip_fail_key, window_seconds=60.0)
        await write_audit_event(
            session,
            action="auth.login",
            outcome="denied",
            entity_type="session",
            request_id=request_id,
            details={"reason": "invalid_credentials"},
            ip=ip,
        )
        await session.commit()
        raise AppError(
            status_code=401,
            code="invalid_credentials",
            message="Invalid email or password.",
        )

    user, firm = row
    password_ok = verify_password(user.password_hash, password)
    if not password_ok or user.status != "active":
        rate_limiter.record_login_failure(email_key)
        rate_limiter.record_failure(ip_fail_key, window_seconds=60.0)
        await write_audit_event(
            session,
            action="auth.login",
            outcome="denied",
            entity_type="session",
            actor_user_id=user.id,
            firm_id=firm.id,
            request_id=request_id,
            details={"reason": "invalid_credentials"},
            ip=ip,
        )
        await session.commit()
        raise AppError(
            status_code=401,
            code="invalid_credentials",
            message="Invalid email or password.",
        )

    rate_limiter.clear_login_failures(email_key)
    now = datetime.now(UTC)

    # Rotate any prior session referenced by the incoming cookie.
    if existing_cookie_token:
        old_hash = hash_token(existing_cookie_token)
        await session.execute(
            update(Session)
            .where(Session.token_hash == old_hash, Session.revoked_at.is_(None))
            .values(revoked_at=now, revoked_reason="logout")
        )

    sess, raw_token = _create_session_row(user_id=user.id, user_agent=user_agent, ip=ip)
    session.add(sess)
    user.last_login_at = now
    await session.flush()

    await write_audit_event(
        session,
        action="auth.login",
        outcome="success",
        entity_type="session",
        actor_user_id=user.id,
        firm_id=firm.id,
        entity_id=sess.id,
        request_id=request_id,
        details={"session_id": str(sess.id)},
        ip=ip,
    )
    await session.commit()

    csrf_token = derive_csrf_token(sess.id, get_settings().session_secret)
    response = LoginResponse(
        user=UserRef(id=user.id, display_name=user.display_name, email=user.email),
        firm=FirmRef(id=firm.id, name=firm.name, firm_role=user.firm_role),  # type: ignore[arg-type]
        csrf_token=csrf_token,
    )
    return response, raw_token


async def resolve_session(
    session: AsyncSession,
    *,
    raw_token: str | None,
    touch: bool = True,
) -> AuthenticatedContext | None:
    """Resolve an active, unexpired session from an opaque cookie token."""
    if not raw_token:
        return None
    token_digest = hash_token(raw_token)
    now = datetime.now(UTC)

    row = (
        await session.execute(
            select(Session, User, Firm)
            .join(User, User.id == Session.user_id)
            .join(Firm, Firm.id == User.firm_id)
            .where(Session.token_hash == token_digest)
        )
    ).first()
    if row is None:
        return None

    sess, user, firm = row
    if sess.revoked_at is not None or user.status != "active":
        return None
    if sess.idle_expires_at <= now or sess.absolute_expires_at <= now:
        return None

    if touch:
        settings = get_settings()
        new_idle = min(
            now + timedelta(minutes=settings.session_idle_minutes),
            sess.absolute_expires_at,
        )
        sess.last_seen_at = now
        sess.idle_expires_at = new_idle
        await session.commit()

    csrf_token = derive_csrf_token(sess.id, get_settings().session_secret)
    return AuthenticatedContext(session_row=sess, user=user, firm=firm, csrf_token=csrf_token)


async def logout(
    session: AsyncSession,
    *,
    ctx: AuthenticatedContext,
    request_id: str | None,
    ip: str | None,
) -> None:
    """Revoke the caller's current server-side session."""
    now = datetime.now(UTC)
    await session.execute(
        update(Session)
        .where(Session.id == ctx.session_row.id, Session.revoked_at.is_(None))
        .values(revoked_at=now, revoked_reason="logout")
    )
    await write_audit_event(
        session,
        action="auth.logout",
        outcome="success",
        entity_type="session",
        actor_user_id=ctx.user.id,
        firm_id=ctx.firm.id,
        entity_id=ctx.session_row.id,
        request_id=request_id,
        details={"session_id": str(ctx.session_row.id)},
        ip=ip,
    )
    await session.commit()
    await collaboration_hub.revoke_session(ctx.session_row.id)


async def get_me(session: AsyncSession, *, ctx: AuthenticatedContext) -> MeResponse:
    """Return current user, firm, derived CSRF token, and active case memberships."""
    rows = (
        await session.execute(
            select(CaseMembership, Case)
            .join(
                Case,
                and_(Case.id == CaseMembership.case_id, Case.firm_id == CaseMembership.firm_id),
            )
            .where(
                CaseMembership.user_id == ctx.user.id,
                CaseMembership.firm_id == ctx.user.firm_id,
                CaseMembership.status == "active",
            )
            .order_by(Case.created_at.asc(), Case.id.asc())
        )
    ).all()

    memberships = [
        MeMembershipItem(
            id=m.id,
            case_id=c.id,
            case_name=c.name,
            external_ref=c.external_ref,
            role=m.role,  # type: ignore[arg-type]
            membership_version=m.membership_version,
        )
        for m, c in rows
    ]
    return MeResponse(
        user=UserRef(id=ctx.user.id, display_name=ctx.user.display_name, email=ctx.user.email),
        firm=FirmRef(id=ctx.firm.id, name=ctx.firm.name, firm_role=ctx.user.firm_role),  # type: ignore[arg-type]
        csrf_token=ctx.csrf_token,
        case_memberships=memberships,
    )


async def list_cases(
    session: AsyncSession,
    *,
    user: User,
    status_filter: str | None,
    limit: int,
    cursor: str | None,
) -> CaseListResponse:
    """List only cases where the caller holds an active membership in their firm."""
    query = (
        select(Case, CaseMembership)
        .join(
            CaseMembership,
            and_(
                CaseMembership.case_id == Case.id,
                CaseMembership.firm_id == Case.firm_id,
                CaseMembership.user_id == user.id,
                CaseMembership.status == "active",
            ),
        )
        .where(Case.firm_id == user.firm_id)
    )
    if status_filter is not None:
        if status_filter not in {"open", "closed"}:
            raise AppError(
                status_code=422,
                code="validation_error",
                message="Invalid status filter; expected 'open' or 'closed'.",
            )
        query = query.where(Case.status == status_filter)

    if cursor is not None:
        cursor_dt, cursor_id = _decode_case_cursor(cursor)
        query = query.where(
            (Case.created_at > cursor_dt)
            | ((Case.created_at == cursor_dt) & (Case.id > cursor_id))
        )

    query = query.order_by(Case.created_at.asc(), Case.id.asc()).limit(limit + 1)
    rows = (await session.execute(query)).all()

    has_more = len(rows) > limit
    page = rows[:limit]
    next_cursor = (
        _encode_case_cursor(page[-1][0].created_at, page[-1][0].id) if has_more and page else None
    )

    items = [
        CaseListItem(
            id=c.id,
            client_name=c.client_name,
            external_ref=c.external_ref,
            name=c.name,
            restricted=c.restricted,
            status=c.status,  # type: ignore[arg-type]
            my_role=m.role,  # type: ignore[arg-type]
        )
        for c, m in page
    ]
    return CaseListResponse(items=items, next_cursor=next_cursor)


async def create_case(
    session: AsyncSession,
    *,
    user: User,
    payload: CreateCaseRequest,
    request_id: str | None,
    ip: str | None,
) -> CreateCaseResponse:
    """Create a case in the caller's firm and make the caller its first case partner."""
    await CasePolicy.require_firm_partner(session, user=user, request_id=request_id, ip=ip)

    case_id = uuid7()
    membership_id = uuid7()
    ai_enabled = not payload.restricted

    case = Case(
        id=case_id,
        firm_id=user.firm_id,
        client_name=payload.client_name.strip(),
        external_ref=payload.external_ref.strip(),
        name=payload.name.strip(),
        restricted=payload.restricted,
        ai_enabled=ai_enabled,
        status="open",
        created_by=user.id,
    )
    membership = CaseMembership(
        id=membership_id,
        case_id=case_id,
        firm_id=user.firm_id,
        user_id=user.id,
        role="partner",
        status="active",
        membership_version=1,
        granted_by=user.id,
    )

    try:
        session.add(case)
        await session.flush()
        session.add(membership)
        await session.flush()
        await write_audit_event(
            session,
            action="case.created",
            outcome="success",
            entity_type="case",
            actor_user_id=user.id,
            firm_id=user.firm_id,
            case_id=case.id,
            entity_id=case.id,
            request_id=request_id,
            details={
                "external_ref": case.external_ref,
                "restricted": case.restricted,
                "ai_enabled": case.ai_enabled,
            },
            ip=ip,
        )
        await session.commit()
        await session.refresh(case)
    except IntegrityError as exc:
        await session.rollback()
        raise AppError(
            status_code=409,
            code="name_conflict",
            message="A case with this external_ref already exists in the firm.",
        ) from exc

    return CreateCaseResponse(
        id=case.id,
        client_name=case.client_name,
        external_ref=case.external_ref,
        name=case.name,
        restricted=case.restricted,
        ai_enabled=case.ai_enabled,
        status=case.status,  # type: ignore[arg-type]
        my_role="partner",
        membership_id=membership.id,
        updated_at=case.updated_at,
    )


def build_case_detail(access: CaseAccess) -> CaseDetailResponse:
    """Serialize CaseDetailResponse from a freshly verified CaseAccess object."""
    case = access.case
    return CaseDetailResponse(
        id=case.id,
        client_name=case.client_name,
        external_ref=case.external_ref,
        name=case.name,
        restricted=case.restricted,
        ai_enabled=case.ai_enabled,
        status=case.status,  # type: ignore[arg-type]
        my_role=access.membership.role,  # type: ignore[arg-type]
        membership_version=access.membership.membership_version,
        my_permissions=permissions_for_role(access.membership.role),
        updated_at=case.updated_at,
    )


async def update_case(
    session: AsyncSession,
    *,
    access: CaseAccess,
    payload: UpdateCaseRequest,
    if_match: str | None,
    request_id: str | None,
    ip: str | None,
) -> CaseDetailResponse:
    """Update case settings with weak ETag concurrency and restricted->ai_enabled guard."""
    expected_etag = parse_case_if_match(if_match)

    case = await session.scalar(
        select(Case)
        .where(Case.id == access.case.id, Case.firm_id == access.user.firm_id)
        .with_for_update()
    )
    if case is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")

    if case_weak_etag(case.updated_at) != expected_etag:
        raise AppError(
            status_code=412,
            code="precondition_failed",
            message="Case was modified by another request.",
            details={"current_etag": case_weak_etag(case.updated_at)},
        )

    new_restricted = payload.restricted if payload.restricted is not None else case.restricted
    if new_restricted and payload.ai_enabled is True:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="ai_enabled cannot be true on a restricted case.",
        )

    if payload.name is not None:
        case.name = payload.name.strip()
    if payload.status is not None:
        case.status = payload.status
    if payload.restricted is not None:
        case.restricted = payload.restricted
    if new_restricted:
        case.ai_enabled = False
    elif payload.ai_enabled is not None:
        case.ai_enabled = payload.ai_enabled

    await session.flush()
    await session.refresh(case)
    await write_audit_event(
        session,
        action="case.updated",
        outcome="success",
        entity_type="case",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=case.id,
        entity_id=case.id,
        request_id=request_id,
        details={
            "status": case.status,
            "restricted": case.restricted,
            "ai_enabled": case.ai_enabled,
        },
        ip=ip,
    )
    await session.commit()
    return build_case_detail(CaseAccess(user=access.user, case=case, membership=access.membership))


async def _supersede_user_active_approvals(
    session: AsyncSession,
    *,
    case_id: uuid.UUID,
    firm_id: uuid.UUID,
    target_user_id: uuid.UUID,
    reason: str,
    request_id: str | None,
) -> list[str]:
    """Supersede active approvals by a revoked/demoted partner and return reviews to in_review."""
    now = datetime.now(UTC)
    approvals = (
        await session.scalars(
            select(Approval)
            .where(
                Approval.case_id == case_id,
                Approval.approved_by == target_user_id,
                Approval.status == "active",
            )
            .with_for_update()
        )
    ).all()

    superseded_ids: list[str] = []
    for approval in approvals:
        approval.status = "superseded"
        approval.status_reason = reason
        approval.status_changed_at = now
        superseded_ids.append(str(approval.id))

        review = await session.scalar(
            select(ReviewRequest)
            .where(
                ReviewRequest.id == approval.review_request_id,
                ReviewRequest.case_id == case_id,
            )
            .with_for_update()
        )
        if review is not None and review.state == "approved":
            review.state = "in_review"
            review.state_version += 1
            await write_audit_event(
                session,
                action="review.state_changed",
                outcome="success",
                entity_type="review_request",
                actor_kind="system",
                actor_user_id=None,
                firm_id=firm_id,
                case_id=case_id,
                entity_id=review.id,
                document_id=review.document_id,
                request_id=request_id,
                details={"from": "approved", "to": "in_review", "cause": reason},
            )
    return superseded_ids


async def list_members(session: AsyncSession, *, access: CaseAccess) -> MemberListResponse:
    """List case members; email addresses are visible to partners only."""
    show_email = access.role == "partner"
    rows = (
        await session.execute(
            select(CaseMembership, User)
            .join(User, User.id == CaseMembership.user_id)
            .where(
                CaseMembership.case_id == access.case.id,
                CaseMembership.firm_id == access.user.firm_id,
            )
            .order_by(CaseMembership.created_at.asc(), CaseMembership.id.asc())
        )
    ).all()

    items = [
        MemberItem(
            id=m.id,
            user=UserRef(
                id=u.id,
                display_name=u.display_name,
                email=u.email if show_email else None,
            ),
            role=m.role,  # type: ignore[arg-type]
            status=m.status,  # type: ignore[arg-type]
            membership_version=m.membership_version,
            via_invitation=m.granted_via_invitation_id is not None,
        )
        for m, u in rows
    ]
    return MemberListResponse(items=items)


async def grant_member(
    session: AsyncSession,
    *,
    access: CaseAccess,
    payload: GrantMemberRequest,
    request_id: str | None,
    ip: str | None,
) -> MemberItem:
    """Grant an existing user of the SAME firm a role on this case."""
    target_email = payload.user_email.strip().lower()
    target_user = await session.scalar(
        select(User).where(
            User.email == target_email,
            User.firm_id == access.user.firm_id,
            User.status == "active",
        )
    )
    if target_user is None:
        # Uniform 404 prevents cross-firm enumeration and blocks cross-firm grants.
        raise AppError(status_code=404, code="not_found", message="User not found.")

    if payload.role == "partner" and target_user.firm_role != "partner":
        raise AppError(
            status_code=422,
            code="validation_error",
            message="Only users with firm_role 'partner' may hold the case partner role.",
        )
    if target_user.firm_role == "guest" and payload.role != "reviewer":
        raise AppError(
            status_code=422,
            code="validation_error",
            message="Guest users may only hold the 'reviewer' role.",
        )

    existing = await session.scalar(
        select(CaseMembership).where(
            CaseMembership.case_id == access.case.id,
            CaseMembership.user_id == target_user.id,
        )
    )
    if existing is not None:
        raise AppError(
            status_code=409,
            code="membership_exists",
            message="A membership record already exists for this user on this case.",
        )

    membership = CaseMembership(
        id=uuid7(),
        case_id=access.case.id,
        firm_id=access.user.firm_id,
        user_id=target_user.id,
        role=payload.role,
        status="active",
        membership_version=1,
        granted_by=access.user.id,
    )
    session.add(membership)
    await session.flush()
    await write_audit_event(
        session,
        action="access.member_granted",
        outcome="success",
        entity_type="case_membership",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=membership.id,
        request_id=request_id,
        details={"user_id": str(target_user.id), "role": membership.role, "version": 1},
        ip=ip,
    )
    if target_user.id != access.user.id:
        from app.modules.platform.service import create_notification

        await create_notification(
            session,
            firm_id=access.user.firm_id,
            user_id=target_user.id,
            case_id=access.case.id,
            kind="access",
            title=f"You were added to {access.case.name}",
            body=f"{access.user.display_name} granted you {membership.role} access.",
            target={"type": "case", "caseId": str(access.case.id)},
        )
    await session.commit()

    return MemberItem(
        id=membership.id,
        user=UserRef(
            id=target_user.id,
            display_name=target_user.display_name,
            email=target_user.email,
        ),
        role=membership.role,  # type: ignore[arg-type]
        status=membership.status,  # type: ignore[arg-type]
        membership_version=membership.membership_version,
        via_invitation=False,
    )


async def update_member(
    session: AsyncSession,
    *,
    access: CaseAccess,
    membership_id: str,
    payload: UpdateMemberRequest,
    if_match: str | None,
    request_id: str | None,
    ip: str | None,
) -> MemberItem:
    """Change a member's role or reinstate a revoked member with If-Match version guard."""
    expected_version = parse_version_if_match(if_match)
    parsed_id = CasePolicy.parse_uuid_or_404(membership_id)

    row = (
        await session.execute(
            select(CaseMembership, User)
            .join(User, User.id == CaseMembership.user_id)
            .where(
                CaseMembership.id == parsed_id,
                CaseMembership.case_id == access.case.id,
                CaseMembership.firm_id == access.user.firm_id,
            )
            .with_for_update()
        )
    ).first()
    if row is None:
        raise AppError(status_code=404, code="not_found", message="Membership not found.")

    membership, target_user = row
    if membership.membership_version != expected_version:
        raise AppError(
            status_code=412,
            code="precondition_failed",
            message="Membership version has changed.",
            details={"current_version": membership.membership_version},
        )

    new_role = payload.role if payload.role is not None else membership.role
    new_status = payload.status if payload.status is not None else membership.status

    if new_role == "partner" and target_user.firm_role != "partner":
        raise AppError(
            status_code=422,
            code="validation_error",
            message="Only users with firm_role 'partner' may hold the case partner role.",
        )
    if target_user.firm_role == "guest" and new_role != "reviewer":
        raise AppError(
            status_code=422,
            code="validation_error",
            message="Guest users may only hold the 'reviewer' role.",
        )

    demoted_from_partner = (
        membership.status == "active" and membership.role == "partner" and new_role != "partner"
    )
    if demoted_from_partner:
        other_partners = (
            await session.scalars(
                select(CaseMembership.id).where(
                    CaseMembership.case_id == access.case.id,
                    CaseMembership.id != membership.id,
                    CaseMembership.role == "partner",
                    CaseMembership.status == "active",
                )
            )
        ).all()
        if not other_partners:
            raise AppError(
                status_code=409,
                code="last_partner",
                message="Cannot demote the last active partner on this case.",
            )

    changed = (new_role != membership.role) or (new_status != membership.status)
    membership.role = new_role
    membership.status = new_status
    if new_status == "active":
        membership.revoked_at = None
        membership.revoked_by = None
    if changed:
        membership.membership_version += 1

    superseded: list[str] = []
    if demoted_from_partner:
        superseded = await _supersede_user_active_approvals(
            session,
            case_id=access.case.id,
            firm_id=access.user.firm_id,
            target_user_id=target_user.id,
            reason="role_changed",
            request_id=request_id,
        )

    await session.flush()
    await write_audit_event(
        session,
        action="access.member_updated",
        outcome="success",
        entity_type="case_membership",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=membership.id,
        request_id=request_id,
        details={
            "user_id": str(target_user.id),
            "role": membership.role,
            "status": membership.status,
            "version": membership.membership_version,
            "superseded_approval_ids": superseded,
        },
        ip=ip,
    )
    await session.commit()
    if membership.status == "active":
        await collaboration_hub.notify_role_changed(
            access.case.id,
            target_user.id,
            new_role=membership.role,
            membership_version=membership.membership_version,
        )

    return MemberItem(
        id=membership.id,
        user=UserRef(
            id=target_user.id,
            display_name=target_user.display_name,
            email=target_user.email,
        ),
        role=membership.role,  # type: ignore[arg-type]
        status=membership.status,  # type: ignore[arg-type]
        membership_version=membership.membership_version,
        via_invitation=membership.granted_via_invitation_id is not None,
    )


async def revoke_member(
    session: AsyncSession,
    *,
    access: CaseAccess,
    membership_id: str,
    if_match: str | None,
    request_id: str | None,
    ip: str | None,
) -> None:
    """Soft-revoke a case membership, bump version, and supersede active approvals."""
    expected_version = parse_version_if_match(if_match)
    parsed_id = CasePolicy.parse_uuid_or_404(membership_id)

    membership = await session.scalar(
        select(CaseMembership)
        .where(
            CaseMembership.id == parsed_id,
            CaseMembership.case_id == access.case.id,
            CaseMembership.firm_id == access.user.firm_id,
        )
        .with_for_update()
    )
    if membership is None:
        raise AppError(status_code=404, code="not_found", message="Membership not found.")

    if membership.membership_version != expected_version:
        raise AppError(
            status_code=412,
            code="precondition_failed",
            message="Membership version has changed.",
            details={"current_version": membership.membership_version},
        )

    if membership.status == "active" and membership.role == "partner":
        other_partners = (
            await session.scalars(
                select(CaseMembership.id).where(
                    CaseMembership.case_id == access.case.id,
                    CaseMembership.id != membership.id,
                    CaseMembership.role == "partner",
                    CaseMembership.status == "active",
                )
            )
        ).all()
        if not other_partners:
            raise AppError(
                status_code=409,
                code="last_partner",
                message="Cannot revoke the last active partner on this case.",
            )

    now = datetime.now(UTC)
    if membership.status == "revoked":
        return

    membership.status = "revoked"
    membership.revoked_at = now
    membership.revoked_by = access.user.id
    membership.membership_version += 1

    superseded = await _supersede_user_active_approvals(
        session,
        case_id=access.case.id,
        firm_id=access.user.firm_id,
        target_user_id=membership.user_id,
        reason="access_revoked",
        request_id=request_id,
    )
    await session.flush()
    await write_audit_event(
        session,
        action="access.member_revoked",
        outcome="success",
        entity_type="case_membership",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=membership.id,
        request_id=request_id,
        details={
            "user_id": str(membership.user_id),
            "version": membership.membership_version,
            "superseded_approval_ids": superseded,
        },
        ip=ip,
    )
    await session.commit()
    await collaboration_hub.revoke_user_case_access(access.case.id, membership.user_id)


async def create_invitation(
    session: AsyncSession,
    *,
    access: CaseAccess,
    payload: CreateInvitationRequest,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    """Create a single-use expiring case invitation (token shown once, hash stored)."""
    scope = f"case.{access.case.id}.invitation.create"
    req_hash = canonical_request_hash(payload.model_dump())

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

    normalized_email = payload.email.strip().lower()

    # Reject if user already has an active membership on this case.
    existing_member = await session.scalar(
        select(CaseMembership.id)
        .join(User, User.id == CaseMembership.user_id)
        .where(
            CaseMembership.case_id == access.case.id,
            CaseMembership.status == "active",
            User.email == normalized_email,
        )
    )
    if existing_member is not None:
        raise AppError(
            status_code=409,
            code="membership_exists",
            message="This user already has an active membership on the case.",
        )

    # Check if an open invitation already exists for this email on this case.
    existing_open = await session.scalar(
        select(Invitation.id).where(
            Invitation.case_id == access.case.id,
            Invitation.invited_email == normalized_email,
            Invitation.accepted_at.is_(None),
            Invitation.revoked_at.is_(None),
        )
    )
    if existing_open is not None:
        raise AppError(
            status_code=409,
            code="invitation_open",
            message="An open invitation already exists for this email.",
        )

    # Schema rule: new external guests may only hold the 'reviewer' role.
    existing_user = await session.scalar(select(User).where(User.email == normalized_email))
    if existing_user is None and payload.case_role != "reviewer":
        raise AppError(
            status_code=422,
            code="validation_error",
            message="New external guests may only be invited with case_role 'reviewer'.",
        )
    if existing_user is not None and existing_user.firm_id != access.user.firm_id:
        # Uniform 404 prevents leaking whether an email exists in another firm.
        raise AppError(
            status_code=404,
            code="not_found",
            message="User not found.",
        )
    if (
        existing_user is not None
        and existing_user.firm_role == "guest"
        and payload.case_role != "reviewer"
    ):
        raise AppError(
            status_code=422,
            code="validation_error",
            message="Guest users may only hold case_role 'reviewer'.",
        )

    now = datetime.now(UTC)
    expires_at = now + timedelta(hours=payload.expires_in_hours)
    raw_token = generate_opaque_token(32)
    inv = Invitation(
        id=uuid7(),
        case_id=access.case.id,
        firm_id=access.user.firm_id,
        invited_email=normalized_email,
        case_role=payload.case_role,
        token_hash=hash_token(raw_token),
        created_by=access.user.id,
        created_at=now,
        expires_at=expires_at,
    )
    session.add(inv)
    await session.flush()

    response_model = CreateInvitationResponse(
        id=inv.id,
        invited_email=inv.invited_email,
        case_role=inv.case_role,  # type: ignore[arg-type]
        expires_at=inv.expires_at,
        token=raw_token,
    )
    body = response_model.model_dump(mode="json")
    await write_audit_event(
        session,
        action="invitation.created",
        outcome="success",
        entity_type="invitation",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=inv.id,
        request_id=request_id,
        details={"case_role": inv.case_role, "expires_at": inv.expires_at.isoformat()},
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
        replay_status, replay_body = concurrent_replay
        return replay_body, replay_status, True
    await session.commit()
    return body, 201, False


async def list_invitations(
    session: AsyncSession, *, access: CaseAccess
) -> InvitationListResponse:
    """List case invitations with derived status; token hashes/tokens are never returned."""
    now = datetime.now(UTC)
    rows = (
        await session.scalars(
            select(Invitation)
            .where(
                Invitation.case_id == access.case.id,
                Invitation.firm_id == access.user.firm_id,
            )
            .order_by(Invitation.created_at.desc(), Invitation.id.desc())
        )
    ).all()

    items: list[InvitationListItem] = []
    for inv in rows:
        if inv.accepted_at is not None:
            status = "accepted"
        elif inv.revoked_at is not None:
            status = "revoked"
        elif inv.expires_at <= now:
            status = "expired"
        else:
            status = "pending"
        items.append(
            InvitationListItem(
                id=inv.id,
                invited_email=inv.invited_email,
                case_role=inv.case_role,  # type: ignore[arg-type]
                status=status,  # type: ignore[arg-type]
                expires_at=inv.expires_at,
                accepted_at=inv.accepted_at,
                revoked_at=inv.revoked_at,
            )
        )
    return InvitationListResponse(items=items)


async def revoke_invitation(
    session: AsyncSession,
    *,
    access: CaseAccess,
    invitation_id: str,
    request_id: str | None,
    ip: str | None,
) -> None:
    """Revoke a pending invitation resolved strictly through case_id."""
    parsed_id = CasePolicy.parse_uuid_or_404(invitation_id)
    inv = await session.scalar(
        select(Invitation)
        .where(
            Invitation.id == parsed_id,
            Invitation.case_id == access.case.id,
            Invitation.firm_id == access.user.firm_id,
        )
        .with_for_update()
    )
    if inv is None:
        raise AppError(status_code=404, code="not_found", message="Invitation not found.")
    if inv.accepted_at is not None:
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="Accepted invitations cannot be revoked.",
        )
    if inv.revoked_at is not None:
        return

    inv.revoked_at = datetime.now(UTC)
    inv.revoked_by = access.user.id
    await write_audit_event(
        session,
        action="invitation.revoked",
        outcome="success",
        entity_type="invitation",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=inv.id,
        request_id=request_id,
        details={},
        ip=ip,
    )
    await session.commit()


async def redeem_invitation(
    session: AsyncSession,
    *,
    payload: RedeemInvitationRequest,
    current_ctx: AuthenticatedContext | None,
    user_agent: str | None,
    ip: str | None,
    request_id: str | None,
) -> tuple[RedeemInvitationResponse, str | None]:
    """Redeem a single-use invitation token atomically under concurrency."""
    rate_limiter.check(f"invite:ip:{ip or 'unknown'}", limit=10, window_seconds=60.0)
    token_digest = hash_token(payload.token)
    now = datetime.now(UTC)

    # Row-lock only if open and unexpired (uniform 410 for unknown/used/expired/revoked).
    inv = await session.scalar(
        select(Invitation)
        .where(
            Invitation.token_hash == token_digest,
            Invitation.accepted_at.is_(None),
            Invitation.revoked_at.is_(None),
            Invitation.expires_at > now,
        )
        .with_for_update()
    )
    if inv is None:
        raise AppError(
            status_code=410,
            code="invitation_unavailable",
            message="Invitation is unavailable or has expired.",
        )

    created_session_token: str | None = None
    created_csrf_token: str | None = None

    if current_ctx is not None:
        if (
            current_ctx.user.email.lower() != inv.invited_email.lower()
            or current_ctx.user.firm_id != inv.firm_id
        ):
            raise AppError(
                status_code=403,
                code="email_mismatch",
                message="Invitation email does not match the signed-in account.",
            )
        redeemer = current_ctx.user
    else:
        existing_user = await session.scalar(
            select(User).where(User.email == inv.invited_email.lower())
        )
        if existing_user is not None:
            raise AppError(
                status_code=409,
                code="login_required",
                message=(
                    "An account already exists for this email. "
                    "Sign in to accept the invitation."
                ),
            )
        if payload.new_user is None:
            raise AppError(
                status_code=422,
                code="validation_error",
                message="new_user details are required when redeeming without an active session.",
            )
        if inv.case_role != "reviewer":
            raise AppError(
                status_code=422,
                code="validation_error",
                message="New guest accounts may only hold the 'reviewer' role.",
            )
        redeemer = User(
            id=uuid7(),
            firm_id=inv.firm_id,
            firm_role="guest",
            email=inv.invited_email.lower(),
            display_name=payload.new_user.display_name.strip(),
            password_hash=hash_password(payload.new_user.password),
            status="active",
            password_changed_at=now,
        )
        session.add(redeemer)
        await session.flush()

        sess, created_session_token = _create_session_row(
            user_id=redeemer.id,
            user_agent=user_agent,
            ip=ip,
        )
        session.add(sess)
        await session.flush()
        created_csrf_token = derive_csrf_token(sess.id, get_settings().session_secret)

    # Single conditional UPDATE guarantees single-use under concurrency.
    update_result = await session.execute(
        update(Invitation)
        .where(
            Invitation.id == inv.id,
            Invitation.accepted_at.is_(None),
            Invitation.revoked_at.is_(None),
            Invitation.expires_at > now,
        )
        .values(accepted_at=now, accepted_by=redeemer.id)
    )
    if update_result.rowcount != 1:
        await session.rollback()
        raise AppError(
            status_code=410,
            code="invitation_unavailable",
            message="Invitation is unavailable or has expired.",
        )

    existing_membership = await session.scalar(
        select(CaseMembership).where(
            CaseMembership.case_id == inv.case_id,
            CaseMembership.user_id == redeemer.id,
        )
    )
    if existing_membership is not None:
        if existing_membership.status == "active":
            await session.rollback()
            raise AppError(
                status_code=409,
                code="membership_exists",
                message="User already has an active membership on this case.",
            )
        existing_membership.role = inv.case_role
        existing_membership.status = "active"
        existing_membership.revoked_at = None
        existing_membership.revoked_by = None
        existing_membership.granted_via_invitation_id = inv.id
        existing_membership.membership_version += 1
        membership = existing_membership
    else:
        membership = CaseMembership(
            id=uuid7(),
            case_id=inv.case_id,
            firm_id=inv.firm_id,
            user_id=redeemer.id,
            role=inv.case_role,
            status="active",
            membership_version=1,
            granted_by=inv.created_by,
            granted_via_invitation_id=inv.id,
        )
        session.add(membership)
        await session.flush()

    case = await session.get(Case, inv.case_id)
    assert case is not None

    await write_audit_event(
        session,
        action="invitation.redeemed",
        outcome="success",
        entity_type="invitation",
        actor_user_id=redeemer.id,
        firm_id=inv.firm_id,
        case_id=inv.case_id,
        entity_id=inv.id,
        request_id=request_id,
        details={"membership_id": str(membership.id), "role": membership.role},
        ip=ip,
    )
    await session.commit()

    response = RedeemInvitationResponse(
        case=RedeemCaseSummary(id=case.id, name=case.name),
        role=membership.role,  # type: ignore[arg-type]
        membership_id=membership.id,
        csrf_token=created_csrf_token,
    )
    return response, created_session_token
