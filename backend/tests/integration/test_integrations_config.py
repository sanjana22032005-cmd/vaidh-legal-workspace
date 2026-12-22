"""Integration tests for Google OAuth (PKCE/state/nonce/no-autolink) and Sentry scrubbing."""

from __future__ import annotations

import uuid
from urllib.parse import parse_qs, urlparse

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.monitoring import init_sentry, scrub_event_data
from app.modules.identity import google_oauth
from app.modules.identity.models import CaseMembership, User
from scripts.seed import CASE_UUIDS


def test_sentry_disabled_without_dsn_and_scrubs_secrets() -> None:
    assert init_sentry(dsn="", environment="test") is False
    dirty = {
        "headers": {"Authorization": "Bearer secret", "X-CSRF-Token": "tok", "Accept": "text/json"},
        "extra": {
            "GEMINI_API_KEY": "AIzaFake",
            "password": "pw",
            "code_verifier": "pkce-secret",
            "google_sub": "1234567890",
            "selection_text": "Confidential contract sentence",
            "request_id": "abc-123",
            "note": (
                "Leak check: AIzaFakeKey1234567890123456 "
                "https://abcdef1234567890abcdef1234567890@o123.ingest.de.sentry.io/456 "
                "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature "
                "$argon2id$v=19$m=65536,t=3,p=4$salt$hash "
                "user@example.com"
            ),
        },
    }
    clean = scrub_event_data(dirty)
    assert clean["headers"]["Authorization"] == "[Filtered]"
    assert clean["headers"]["X-CSRF-Token"] == "[Filtered]"
    assert clean["headers"]["Accept"] == "text/json"
    assert clean["extra"]["GEMINI_API_KEY"] == "[Filtered]"
    assert clean["extra"]["password"] == "[Filtered]"
    assert clean["extra"]["code_verifier"] == "[Filtered]"
    assert clean["extra"]["google_sub"] == "[Filtered]"
    assert clean["extra"]["selection_text"] == "[Filtered]"
    assert clean["extra"]["request_id"] == "abc-123"
    note = clean["extra"]["note"]
    for leaked in ("AIzaFake", "ingest.de.sentry.io", "eyJhbGci", "$argon2id$", "user@example.com"):
        assert leaked not in note


async def test_fastapi_exception_handlers_capture_only_unexpected_and_5xx(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient

    from app.core import errors as errors_mod
    from app.core.errors import AppError, register_exception_handlers

    captured: list[tuple[str, str | None]] = []
    monkeypatch.setattr(
        errors_mod,
        "capture_backend_exception",
        lambda exc, *, request_id=None, tags=None: captured.append((type(exc).__name__, request_id))
        or "evt-1",
    )

    test_app = FastAPI()
    register_exception_handlers(test_app)

    @test_app.get("/t400")
    async def _t400() -> None:
        raise AppError(404, "not_found", "Missing")

    @test_app.get("/t503")
    async def _t503() -> None:
        raise AppError(503, "service_unavailable", "Down")

    @test_app.get("/tboom")
    async def _tboom() -> None:
        raise RuntimeError("boom")

    async with AsyncClient(
        transport=ASGITransport(app=test_app, raise_app_exceptions=False),
        base_url="http://testserver",
    ) as c:
        r4 = await c.get("/t400")
        assert r4.status_code == 404
        assert captured == []

        r5 = await c.get("/t503")
        assert r5.status_code == 503
        assert len(captured) == 1 and captured[0][0] == "AppError"

        rb = await c.get("/tboom")
        assert rb.status_code == 500
        assert len(captured) == 2 and captured[1][0] == "RuntimeError"


def test_oauth_state_hmac_and_pkce() -> None:
    verifier, challenge = google_oauth.generate_pkce_pair()
    assert verifier and challenge and verifier != challenge
    signed = google_oauth.sign_oauth_state(
        state="st-123",
        nonce="nn-456",
        code_verifier=verifier,
        secret="test-secret",
        intent="register",
    )
    ok = google_oauth.verify_oauth_state(signed, expected_state="st-123", secret="test-secret")
    assert ok is not None and ok["n"] == "nn-456" and ok["v"] == verifier and ok["i"] == "register"
    assert (
        google_oauth.verify_oauth_state(signed, expected_state="wrong", secret="test-secret")
        is None
    )
    assert (
        google_oauth.verify_oauth_state(signed + "x", expected_state="st-123", secret="test-secret")
        is None
    )
    expired = google_oauth.sign_oauth_state(
        state="st-123",
        nonce="nn-456",
        code_verifier=verifier,
        secret="test-secret",
        now_ts=1_000_000,
    )
    assert (
        google_oauth.verify_oauth_state(expired, expected_state="st-123", secret="test-secret")
        is None
    )


async def test_google_oauth_unconfigured_endpoints(
    api_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "google_client_id", "")
    monkeypatch.setattr(settings, "google_client_secret", "")
    st = await api_client.get("/api/v1/auth/google/status")
    assert st.status_code == 200
    assert st.json() == {"configured": False}
    for path in ("/api/v1/auth/google", "/api/v1/auth/google/start"):
        start = await api_client.get(path, follow_redirects=False)
        assert start.status_code == 503
        assert start.json()["error"]["code"] == "google_oauth_not_configured"


async def test_google_oauth_login_register_and_no_autolink(
    api_client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = get_settings()
    fe_origin = "https://vaidh-legal-workspace.vercel.app"
    monkeypatch.setattr(settings, "frontend_url", fe_origin)
    monkeypatch.setattr(settings, "google_client_id", "fake-client-id.apps.googleusercontent.com")
    monkeypatch.setattr(settings, "google_client_secret", "fake-client-secret")
    monkeypatch.setattr(
        settings,
        "google_oauth_redirect_uri",
        "https://vaidh-legal-workspace.onrender.com/api/v1/auth/google/callback",
    )

    st = await api_client.get("/api/v1/auth/google/status")
    assert st.json() == {"configured": True}

    start = await api_client.get("/api/v1/auth/google?intent=login", follow_redirects=False)
    assert start.status_code == 302
    loc = start.headers["location"]
    qs = parse_qs(urlparse(loc).query)
    assert qs["code_challenge_method"] == ["S256"]
    assert qs["redirect_uri"] == [
        "https://vaidh-legal-workspace.onrender.com/api/v1/auth/google/callback"
    ]
    login_state = qs["state"][0]
    login_cookie = start.cookies.get(google_oauth.OAUTH_STATE_COOKIE)
    assert login_cookie is not None

    # Cancelled by user -> redirects to Vercel frontend
    api_client.cookies.set(google_oauth.OAUTH_STATE_COOKIE, login_cookie)
    cancel = await api_client.get(
        f"/api/v1/auth/google/callback?error=access_denied&state={login_state}",
        follow_redirects=False,
    )
    assert cancel.status_code == 302
    assert cancel.headers["location"] == f"{fe_origin}/login?google_error=cancelled"

    async def _fake_exchange(**_kw):
        return "fake-id-token"

    monkeypatch.setattr(google_oauth, "exchange_code_for_id_token", _fake_exchange)

    # Unknown Google account on LOGIN intent must NOT auto-create user
    unique = uuid.uuid4().hex[:8]
    new_email = f"gsignup-{unique}@example.com"
    new_sub = f"google-sub-{unique}"
    monkeypatch.setattr(
        google_oauth,
        "verify_google_id_token_claims",
        lambda *_a, **_kw: {
            "sub": new_sub,
            "email": new_email,
            "name": "Google Newbie",
            "email_verified": True,
        },
    )
    api_client.cookies.set(google_oauth.OAUTH_STATE_COOKIE, login_cookie)
    unknown = await api_client.get(
        f"/api/v1/auth/google/callback?code=abc&state={login_state}",
        follow_redirects=False,
    )
    assert unknown.status_code == 302
    assert unknown.headers["location"] == f"{fe_origin}/login?google_error=no_account"

    # Existing password user MUST NOT be auto-linked via Google OAuth
    monkeypatch.setattr(
        google_oauth,
        "verify_google_id_token_claims",
        lambda *_a, **_kw: {
            "sub": f"attacker-sub-{unique}",
            "email": "maya@mehtarao.example",
            "name": "Maya Spoof",
            "email_verified": True,
        },
    )
    api_client.cookies.set(google_oauth.OAUTH_STATE_COOKIE, login_cookie)
    no_autolink = await api_client.get(
        f"/api/v1/auth/google/callback?code=abc&state={login_state}",
        follow_redirects=False,
    )
    assert no_autolink.status_code == 302
    assert (
        no_autolink.headers["location"]
        == f"{fe_origin}/login?google_error=account_exists_password"
    )
    assert no_autolink.cookies.get(settings.session_cookie_name) is None

    # Register flow via GET /api/v1/auth/google?intent=register creates isolated guest user
    reg_start = await api_client.get("/api/v1/auth/google?intent=register", follow_redirects=False)
    assert reg_start.status_code == 302
    reg_state = parse_qs(urlparse(reg_start.headers["location"]).query)["state"][0]
    reg_cookie = reg_start.cookies.get(google_oauth.OAUTH_STATE_COOKIE)
    assert reg_cookie is not None

    monkeypatch.setattr(
        google_oauth,
        "verify_google_id_token_claims",
        lambda *_a, **_kw: {
            "sub": new_sub,
            "email": new_email,
            "name": "Google Newbie",
            "email_verified": True,
        },
    )
    api_client.cookies.set(google_oauth.OAUTH_STATE_COOKIE, reg_cookie)
    reg_ok = await api_client.get(
        f"/api/v1/auth/google/callback?code=abc&state={reg_state}",
        follow_redirects=False,
    )
    assert reg_ok.status_code == 302
    assert reg_ok.headers["location"] == f"{fe_origin}/register?google_registered=1"
    assert reg_ok.cookies.get(settings.session_cookie_name) is None

    # Confirm DB record is isolated guest with 0 memberships
    created_user = await db_session.scalar(select(User).where(User.email == new_email))
    assert created_user is not None
    assert created_user.firm_role == "guest"
    assert created_user.auth_provider == "google"
    assert created_user.google_sub == new_sub
    mems = (
        await db_session.scalars(
            select(CaseMembership).where(CaseMembership.user_id == created_user.id)
        )
    ).all()
    assert mems == []

    # Duplicate Google registration rejected safely
    api_client.cookies.set(google_oauth.OAUTH_STATE_COOKIE, reg_cookie)
    reg_dup = await api_client.get(
        f"/api/v1/auth/google/callback?code=abc&state={reg_state}",
        follow_redirects=False,
    )
    assert reg_dup.status_code == 302
    assert reg_dup.headers["location"] == f"{fe_origin}/register?google_error=account_exists"

    # Disabled Google-linked account is refused cleanly
    created_user.status = "disabled"
    await db_session.commit()
    api_client.cookies.set(google_oauth.OAUTH_STATE_COOKIE, login_cookie)
    disabled_login = await api_client.get(
        f"/api/v1/auth/google/callback?code=abc&state={login_state}",
        follow_redirects=False,
    )
    assert disabled_login.status_code == 302
    assert (
        disabled_login.headers["location"] == f"{fe_origin}/login?google_error=account_disabled"
    )
    assert disabled_login.cookies.get(settings.session_cookie_name) is None
    created_user.status = "active"
    await db_session.commit()

    # Subsequent Google LOGIN with matching google_sub signs in cleanly with NO case access
    api_client.cookies.set(google_oauth.OAUTH_STATE_COOKIE, login_cookie)
    ok_login = await api_client.get(
        f"/api/v1/auth/google/callback?code=abc&state={login_state}",
        follow_redirects=False,
    )
    assert ok_login.status_code == 302
    assert ok_login.headers["location"] == f"{fe_origin}/dashboard"
    sess_tok = ok_login.cookies.get(settings.session_cookie_name)
    assert sess_tok is not None

    api_client.cookies.set(settings.session_cookie_name, sess_tok)
    me = await api_client.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert me.json()["firm"]["firm_role"] == "guest"
    assert me.json()["case_memberships"] == []
    denied = await api_client.get(f"/api/v1/cases/{CASE_UUIDS['A-ACQ-001']}")
    assert denied.status_code == 404
