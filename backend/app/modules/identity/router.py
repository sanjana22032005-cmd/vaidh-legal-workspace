"""FastAPI routers for Auth (A1-A3), Cases (C1-C4), Members (M1-M4), and Invitations (I1-I4)."""

from __future__ import annotations

import asyncio
import ipaddress
import logging
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.db import get_db
from app.core.errors import AppError
from app.core.rate_limit import rate_limiter
from app.core.security import generate_opaque_token, verify_csrf_token
from app.modules.identity import google_oauth, service
from app.modules.identity.policy import CasePolicy
from app.modules.identity.schemas import (
    CaseDetailResponse,
    CaseListResponse,
    CreateCaseRequest,
    CreateCaseResponse,
    CreateInvitationRequest,
    GrantMemberRequest,
    InvitationListResponse,
    LoginRequest,
    LoginResponse,
    MemberItem,
    MemberListResponse,
    MeResponse,
    RedeemInvitationRequest,
    RedeemInvitationResponse,
    RegisterRequest,
    RegisterResponse,
    UpdateCaseRequest,
    UpdateMemberRequest,
)
from app.modules.platform.service import require_idempotency_key

logger = logging.getLogger(__name__)
auth_router = APIRouter(prefix="/auth", tags=["auth"])
cases_router = APIRouter(prefix="/cases", tags=["cases"])
invitations_router = APIRouter(prefix="/invitations", tags=["invitations"])

_ALLOWED_GOOGLE_ERROR_CODES = frozenset(
    {
        "not_configured",
        "cancelled",
        "provider_error",
        "unknown",
        "no_account",
        "account_disabled",
        "account_exists",
        "account_exists_password",
        "account_mismatch",
    }
)


def _frontend_redirect_url(path: str, **params: str) -> str:
    """Build a safe absolute redirect URL anchored strictly to validated FRONTEND_URL."""
    base = get_settings().frontend_origin
    safe_path = path if path in {"/dashboard", "/login", "/register"} else "/login"
    if params:
        return f"{base}{safe_path}?{urlencode(params)}"
    return f"{base}{safe_path}"


def _client_ip(request: Request) -> str | None:
    if request.client is None or not request.client.host:
        return None
    try:
        return str(ipaddress.ip_address(request.client.host))
    except ValueError:
        return None


def _request_id(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


def _set_session_cookie(response: Response, token: str) -> None:
    settings = get_settings()
    response.set_cookie(
        key=settings.session_cookie_name,
        value=token,
        httponly=True,
        samesite=settings.effective_cookie_samesite,
        secure=settings.cookie_secure,
        path="/",
        max_age=settings.session_absolute_hours * 3600,
    )


def _clear_session_cookie(response: Response) -> None:
    settings = get_settings()
    response.delete_cookie(
        key=settings.session_cookie_name,
        httponly=True,
        samesite=settings.effective_cookie_samesite,
        secure=settings.cookie_secure,
        path="/",
    )


async def get_current_auth(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> service.AuthenticatedContext:
    """Authenticate caller from opaque HttpOnly session cookie (no caching)."""
    raw_token = request.cookies.get(get_settings().session_cookie_name)
    ctx = await service.resolve_session(db, raw_token=raw_token, touch=True)
    if ctx is None:
        raise AppError(
            status_code=401,
            code="unauthenticated",
            message="Authentication required.",
        )
    rate_limiter.check(f"api:user:{ctx.user.id}", limit=300, window_seconds=60.0)
    return ctx


async def require_csrf(
    request: Request,
    ctx: service.AuthenticatedContext = Depends(get_current_auth),
) -> service.AuthenticatedContext:
    """Enforce derived HMAC CSRF token on every authenticated state-changing request."""
    candidate = request.headers.get("X-CSRF-Token")
    if not candidate or not verify_csrf_token(
        ctx.session_row.id,
        candidate,
        get_settings().session_secret,
    ):
        raise AppError(
            status_code=403,
            code="csrf_invalid",
            message="Invalid or missing CSRF token.",
        )
    return ctx


# ---------------------------------------------------------------------------
# 4.1 Authentication (A1 - A3)
# ---------------------------------------------------------------------------


@auth_router.post("/login", response_model=LoginResponse, summary="A1: Login and start session")
async def login_endpoint(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> LoginResponse:
    settings = get_settings()
    existing_token = request.cookies.get(settings.session_cookie_name)
    login_resp, raw_token = await service.login(
        db,
        email=payload.email,
        password=payload.password,
        existing_cookie_token=existing_token,
        user_agent=request.headers.get("User-Agent"),
        ip=_client_ip(request),
        request_id=_request_id(request),
    )
    _set_session_cookie(response, raw_token)
    return login_resp


@auth_router.post("/logout", status_code=204, summary="A2: Revoke current session")
async def logout_endpoint(
    request: Request,
    ctx: service.AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> Response:
    await service.logout(
        db,
        ctx=ctx,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    resp = Response(status_code=204)
    _clear_session_cookie(resp)
    return resp


@auth_router.get(
    "/me",
    response_model=MeResponse,
    summary="A3: Current user, firm, and active memberships",
)
async def me_endpoint(
    ctx: service.AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> MeResponse:
    return await service.get_me(db, ctx=ctx)


@auth_router.post(
    "/register",
    response_model=RegisterResponse,
    status_code=201,
    summary="Register a new standalone guest account (no firm or case access granted)",
)
async def register_endpoint(
    payload: RegisterRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> RegisterResponse:
    return await service.register_user(
        db,
        full_name=payload.full_name,
        email=payload.email,
        password=payload.password,
        ip=_client_ip(request),
        request_id=_request_id(request),
    )


@auth_router.get(
    "/google/status",
    summary="Non-secret Google OAuth configuration status",
)
async def google_oauth_status_endpoint() -> dict[str, bool]:
    settings = get_settings()
    return {"configured": settings.google_oauth_configured}


def _start_google_oauth_response(intent: str) -> Response:
    settings = get_settings()
    if not settings.google_oauth_configured:
        raise AppError(
            status_code=503,
            code="google_oauth_not_configured",
            message="Google OAuth is not configured on the backend.",
        )
    safe_intent = "register" if intent == "register" else "login"
    state = generate_opaque_token(24)
    nonce = generate_opaque_token(24)
    verifier, challenge = google_oauth.generate_pkce_pair()
    signed = google_oauth.sign_oauth_state(
        state=state,
        nonce=nonce,
        code_verifier=verifier,
        secret=settings.session_secret,
        intent=safe_intent,
    )
    auth_url = google_oauth.build_google_auth_url(
        client_id=settings.google_client_id.strip(),
        redirect_uri=settings.google_oauth_redirect_uri.strip(),
        state=state,
        nonce=nonce,
        code_challenge=challenge,
    )
    resp = RedirectResponse(url=auth_url, status_code=302)
    resp.set_cookie(
        key=google_oauth.OAUTH_STATE_COOKIE,
        value=signed,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        path="/api/v1/auth/google",
        max_age=google_oauth.OAUTH_STATE_TTL_SECONDS,
    )
    return resp


@auth_router.get(
    "/google",
    summary="Start Google OAuth 2.0 Authorization Code + PKCE flow",
)
async def google_oauth_root_endpoint(
    intent: str = Query(default="login"),
) -> Response:
    return _start_google_oauth_response(intent)


@auth_router.get(
    "/google/start",
    summary="Start Google OAuth 2.0 Authorization Code + PKCE flow (alias)",
)
async def google_oauth_start_endpoint(
    intent: str = Query(default="login"),
) -> Response:
    return _start_google_oauth_response(intent)


@auth_router.get(
    "/google/callback",
    summary="Google OAuth callback validating state, PKCE, nonce, and ID token",
)
async def google_oauth_callback_endpoint(
    request: Request,
    code: str | None = Query(default=None),
    state: str | None = Query(default=None),
    error: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
) -> Response:
    settings = get_settings()

    def _clear_oauth_cookie(r: RedirectResponse) -> RedirectResponse:
        r.delete_cookie(
            key=google_oauth.OAUTH_STATE_COOKIE,
            httponly=True,
            samesite="lax",
            secure=settings.cookie_secure,
            path="/api/v1/auth/google",
        )
        return r

    def _redirect_error(reason: str, target_path: str = "/login") -> RedirectResponse:
        safe_reason = reason if reason in _ALLOWED_GOOGLE_ERROR_CODES else "unknown"
        return _clear_oauth_cookie(
            RedirectResponse(
                url=_frontend_redirect_url(target_path, google_error=safe_reason),
                status_code=302,
            )
        )

    if not settings.google_oauth_configured:
        return _redirect_error("not_configured")
    cookie_val = request.cookies.get(google_oauth.OAUTH_STATE_COOKIE)
    state_payload = (
        google_oauth.verify_oauth_state(
            cookie_val, expected_state=state, secret=settings.session_secret
        )
        if state
        else None
    )
    target_path = (
        "/register" if state_payload and state_payload.get("i") == "register" else "/login"
    )

    if error:
        return _redirect_error(
            "cancelled" if error == "access_denied" else "provider_error", target_path
        )
    if not code or not state or state_payload is None:
        return _redirect_error("unknown", target_path)

    intent = "register" if state_payload.get("i") == "register" else "login"

    stage = "token_exchange"
    try:
        raw_id_token = await google_oauth.exchange_code_for_id_token(
            code=code,
            client_id=settings.google_client_id.strip(),
            client_secret=settings.google_client_secret.strip(),
            redirect_uri=settings.google_oauth_redirect_uri.strip(),
            code_verifier=str(state_payload["v"]),
        )
        stage = "id_token_verify"
        claims = await asyncio.to_thread(
            google_oauth.verify_google_id_token_claims,
            raw_id_token,
            client_id=settings.google_client_id.strip(),
            expected_nonce=str(state_payload["n"]),
        )
    except Exception as exc:
        safe_reason = (
            str(exc)
            if isinstance(exc, ValueError) and str(exc) in google_oauth.SAFE_OAUTH_ERROR_CODES
            else "unexpected"
        )
        logger.warning(
            "Google OAuth callback failed stage=%s error_type=%s reason=%s request_id=%s",
            stage,
            type(exc).__name__,
            safe_reason,
            _request_id(request),
        )
        return _redirect_error("provider_error", target_path)

    outcome, payload_val = await service.handle_google_oauth_identity(
        db,
        google_sub=str(claims["sub"]),
        verified_email=str(claims["email"]),
        display_name=str(claims.get("name") or ""),
        intent=intent,
        existing_cookie_token=request.cookies.get(settings.session_cookie_name),
        user_agent=request.headers.get("User-Agent"),
        ip=_client_ip(request),
        request_id=_request_id(request),
    )
    if outcome == "error":
        return _redirect_error(payload_val or "unknown", target_path)
    if outcome == "registered":
        return _clear_oauth_cookie(
            RedirectResponse(
                url=_frontend_redirect_url("/register", google_registered="1"),
                status_code=302,
            )
        )

    assert payload_val is not None
    resp = _clear_oauth_cookie(
        RedirectResponse(url=_frontend_redirect_url("/dashboard"), status_code=302)
    )
    _set_session_cookie(resp, payload_val)
    return resp


# ---------------------------------------------------------------------------
# 4.2 Cases (C1 - C4)
# ---------------------------------------------------------------------------


@cases_router.get("", response_model=CaseListResponse, summary="C1: List accessible cases")
async def list_cases_endpoint(
    status: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    cursor: str | None = Query(default=None),
    ctx: service.AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> CaseListResponse:
    return await service.list_cases(
        db,
        user=ctx.user,
        status_filter=status,
        limit=limit,
        cursor=cursor,
    )


@cases_router.post(
    "",
    response_model=CreateCaseResponse,
    status_code=201,
    summary="C2: Create a case (firm.partner)",
)
async def create_case_endpoint(
    payload: CreateCaseRequest,
    request: Request,
    ctx: service.AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> CreateCaseResponse:
    return await service.create_case(
        db,
        user=ctx.user,
        payload=payload,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )


@cases_router.get("/{case_id}", response_model=CaseDetailResponse, summary="C3: Get case detail")
async def get_case_endpoint(
    case_id: str,
    request: Request,
    response: Response,
    ctx: service.AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> CaseDetailResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="case.read",
    )
    response.headers["ETag"] = service.case_weak_etag(access.case.updated_at)
    return service.build_case_detail(access)


@cases_router.patch("/{case_id}", response_model=CaseDetailResponse, summary="C4: Update case")
async def update_case_endpoint(
    case_id: str,
    payload: UpdateCaseRequest,
    request: Request,
    response: Response,
    if_match: str | None = Header(default=None, alias="If-Match"),
    ctx: service.AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> CaseDetailResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="members.manage",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="case.update",
    )
    updated = await service.update_case(
        db,
        access=access,
        payload=payload,
        if_match=if_match,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    response.headers["ETag"] = service.case_weak_etag(updated.updated_at)
    return updated


# ---------------------------------------------------------------------------
# 4.3 Members and Invitations (M1 - M4, I1 - I4)
# ---------------------------------------------------------------------------


@cases_router.get(
    "/{case_id}/members",
    response_model=MemberListResponse,
    summary="M1: List case members",
)
async def list_members_endpoint(
    case_id: str,
    request: Request,
    ctx: service.AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> MemberListResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="case.read",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="members.list",
    )
    return await service.list_members(db, access=access)


@cases_router.post(
    "/{case_id}/members",
    response_model=MemberItem,
    status_code=201,
    summary="M2: Grant same-firm user a case role",
)
async def grant_member_endpoint(
    case_id: str,
    payload: GrantMemberRequest,
    request: Request,
    ctx: service.AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> MemberItem:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="members.manage",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="members.grant",
    )
    return await service.grant_member(
        db,
        access=access,
        payload=payload,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )


@cases_router.patch(
    "/{case_id}/members/{membership_id}",
    response_model=MemberItem,
    summary="M3: Update member role or reinstate",
)
async def update_member_endpoint(
    case_id: str,
    membership_id: str,
    payload: UpdateMemberRequest,
    request: Request,
    if_match: str | None = Header(default=None, alias="If-Match"),
    ctx: service.AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> MemberItem:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="members.manage",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="members.update",
    )
    return await service.update_member(
        db,
        access=access,
        membership_id=membership_id,
        payload=payload,
        if_match=if_match,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )


@cases_router.delete(
    "/{case_id}/members/{membership_id}",
    status_code=204,
    summary="M4: Revoke case membership",
)
async def revoke_member_endpoint(
    case_id: str,
    membership_id: str,
    request: Request,
    if_match: str | None = Header(default=None, alias="If-Match"),
    ctx: service.AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> Response:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="members.manage",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="members.revoke",
    )
    await service.revoke_member(
        db,
        access=access,
        membership_id=membership_id,
        if_match=if_match,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    return Response(status_code=204)


@cases_router.post(
    "/{case_id}/invitations",
    status_code=201,
    summary="I1: Create single-use invitation",
)
async def create_invitation_endpoint(
    case_id: str,
    payload: CreateInvitationRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: service.AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="members.manage",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="invitations.create",
    )
    key = require_idempotency_key(idempotency_key)
    body, status_code, is_replay = await service.create_invitation(
        db,
        access=access,
        payload=payload,
        idempotency_key=key,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    headers = {"Idempotent-Replay": "true"} if is_replay else {}
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@cases_router.get(
    "/{case_id}/invitations",
    response_model=InvitationListResponse,
    summary="I2: List invitations",
)
async def list_invitations_endpoint(
    case_id: str,
    request: Request,
    ctx: service.AuthenticatedContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> InvitationListResponse:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="members.manage",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="invitations.list",
    )
    return await service.list_invitations(db, access=access)


@cases_router.delete(
    "/{case_id}/invitations/{invitation_id}",
    status_code=204,
    summary="I3: Revoke pending invitation",
)
async def revoke_invitation_endpoint(
    case_id: str,
    invitation_id: str,
    request: Request,
    ctx: service.AuthenticatedContext = Depends(require_csrf),
    db: AsyncSession = Depends(get_db),
) -> Response:
    access = await CasePolicy.require(
        db,
        user=ctx.user,
        case_id=case_id,
        permission="members.manage",
        request_id=_request_id(request),
        ip=_client_ip(request),
        audit_action="invitations.revoke",
    )
    await service.revoke_invitation(
        db,
        access=access,
        invitation_id=invitation_id,
        request_id=_request_id(request),
        ip=_client_ip(request),
    )
    return Response(status_code=204)


@invitations_router.post(
    "/redeem",
    response_model=RedeemInvitationResponse,
    summary="I4: Redeem invitation token",
)
async def redeem_invitation_endpoint(
    payload: RedeemInvitationRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> RedeemInvitationResponse:
    # Public endpoint (token is credential); reuse active session if present.
    raw_token = request.cookies.get(get_settings().session_cookie_name)
    current_ctx = await service.resolve_session(db, raw_token=raw_token, touch=False)
    redeem_resp, new_session_token = await service.redeem_invitation(
        db,
        payload=payload,
        current_ctx=current_ctx,
        user_agent=request.headers.get("User-Agent"),
        ip=_client_ip(request),
        request_id=_request_id(request),
    )
    if new_session_token is not None:
        _set_session_cookie(response, new_session_token)
    return redeem_resp
