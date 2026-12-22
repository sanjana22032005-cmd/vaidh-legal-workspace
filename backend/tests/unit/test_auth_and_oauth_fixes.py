"""Unit regression tests for rate-limiter failure counting and Google OAuth verification."""

from __future__ import annotations

import logging
from unittest.mock import patch

import pytest

from app.core.errors import AppError
from app.core.rate_limit import SlidingWindowRateLimiter
from app.core.security import hash_password, verify_password
from app.modules.identity import google_oauth


def test_argon2id_password_hash_and_verify() -> None:
    pw = "StrongTest!Password2026"
    digest = hash_password(pw)
    assert digest.startswith("$argon2id$")
    assert verify_password(digest, pw) is True
    assert verify_password(digest, "WrongPassword!123") is False


def test_failure_limit_only_counts_failed_attempts_and_enforces_retry_after() -> None:
    limiter = SlidingWindowRateLimiter()
    ip_fail_key = "login:fail:ip:127.0.0.1"

    # Simulate 25 successful logins from the same IP (localhost / office NAT):
    # total DoS window allows up to 60/min and failure bucket stays empty.
    for _ in range(25):
        limiter.check("login:ip:127.0.0.1", limit=60, window_seconds=60.0)
        limiter.check_failure_limit(ip_fail_key, limit=10, window_seconds=60.0)

    # Record 10 failed logins from the same IP -> 11th check MUST raise 429 with Retry-After.
    for _ in range(10):
        limiter.record_failure(ip_fail_key, window_seconds=60.0)
    with pytest.raises(AppError) as exc_info:
        limiter.check_failure_limit(ip_fail_key, limit=10, window_seconds=60.0)
    assert exc_info.value.status_code == 429
    assert exc_info.value.code == "rate_limited"
    assert int(exc_info.value.headers["Retry-After"]) >= 1


def test_email_lockout_clears_on_success_without_clearing_ip_failures() -> None:
    limiter = SlidingWindowRateLimiter()
    email_key = "login:email:user@example.com"
    ip_fail_key = "login:fail:ip:127.0.0.1"

    for _ in range(8):
        limiter.record_login_failure(
            email_key, threshold=8, window_seconds=300.0, lockout_seconds=60.0
        )
        limiter.record_failure(ip_fail_key, window_seconds=60.0)

    with pytest.raises(AppError) as exc_info:
        limiter.check_login_lock(email_key)
    assert exc_info.value.status_code == 423
    assert exc_info.value.code == "account_locked"

    # Successful login clears email lockout/failures, NOT the IP failure counter.
    limiter.clear_login_failures(email_key)
    limiter.check_login_lock(email_key)  # does not raise
    limiter.record_failure(ip_fail_key, window_seconds=60.0)
    limiter.record_failure(ip_fail_key, window_seconds=60.0)
    with pytest.raises(AppError) as ip_exc:
        limiter.check_failure_limit(ip_fail_key, limit=10, window_seconds=60.0)
    assert ip_exc.value.status_code == 429


def test_failure_window_expires_naturally(monkeypatch: pytest.MonkeyPatch) -> None:
    now = [1000.0]
    monkeypatch.setattr("app.core.rate_limit.time.monotonic", lambda: now[0])
    limiter = SlidingWindowRateLimiter()
    ip_fail_key = "login:fail:ip:127.0.0.1"

    for _ in range(10):
        limiter.record_failure(ip_fail_key, window_seconds=60.0)
    with pytest.raises(AppError):
        limiter.check_failure_limit(ip_fail_key, limit=10, window_seconds=60.0)

    # Advance past the 60s window -> login succeeds again.
    now[0] += 61.0
    limiter.check_failure_limit(ip_fail_key, limit=10, window_seconds=60.0)


def test_google_id_token_passes_clock_skew_and_strict_claims() -> None:
    valid_claims = {
        "iss": "https://accounts.google.com",
        "sub": "google-sub-123",
        "email": "lawyer@example.com",
        "email_verified": True,
        "nonce": "nonce-abc",
    }
    with patch.object(
        google_oauth.google_id_token, "verify_oauth2_token", return_value=valid_claims
    ) as m:
        out = google_oauth.verify_google_id_token_claims(
            "fake-jwt",
            client_id="client-id.apps.googleusercontent.com",
            expected_nonce="nonce-abc",
        )
    assert out["sub"] == "google-sub-123"
    assert m.call_args.kwargs["clock_skew_in_seconds"] == google_oauth.ID_TOKEN_CLOCK_SKEW_SECONDS
    assert google_oauth.ID_TOKEN_CLOCK_SKEW_SECONDS >= 30


def test_google_id_token_rejects_string_email_verified_and_bad_nonce() -> None:
    bad_verified = {
        "iss": "https://accounts.google.com",
        "sub": "google-sub-123",
        "email": "lawyer@example.com",
        "email_verified": "false",
        "nonce": "nonce-abc",
    }
    with patch.object(
        google_oauth.google_id_token, "verify_oauth2_token", return_value=bad_verified
    ):
        with pytest.raises(ValueError, match="email_not_verified"):
            google_oauth.verify_google_id_token_claims(
                "fake-jwt", client_id="cid", expected_nonce="nonce-abc"
            )

    bad_nonce = dict(bad_verified, email_verified=True, nonce="other-nonce")
    with patch.object(google_oauth.google_id_token, "verify_oauth2_token", return_value=bad_nonce):
        with pytest.raises(ValueError, match="nonce_mismatch"):
            google_oauth.verify_google_id_token_claims(
                "fake-jwt", client_id="cid", expected_nonce="nonce-abc"
            )


def test_google_oauth_state_rejects_tamper_and_mismatch() -> None:
    secret = "test-secret-key-at-least-32-chars-long"
    verifier, challenge = google_oauth.generate_pkce_pair()
    assert verifier and challenge
    cookie = google_oauth.sign_oauth_state(
        state="state-123",
        nonce="nonce-456",
        code_verifier=verifier,
        secret=secret,
        intent="login",
    )
    assert (
        google_oauth.verify_oauth_state(cookie, expected_state="state-123", secret=secret)
        is not None
    )
    assert google_oauth.verify_oauth_state(cookie, expected_state="wrong", secret=secret) is None
    assert (
        google_oauth.verify_oauth_state(cookie + "x", expected_state="state-123", secret=secret)
        is None
    )


@pytest.mark.asyncio
async def test_google_callback_logs_safe_stage_without_secrets(
    caplog: pytest.LogCaptureFixture,
) -> None:
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient

    from app.modules.identity.router import auth_router

    tapp = FastAPI()
    tapp.include_router(auth_router, prefix="/api/v1")

    verifier, _ = google_oauth.generate_pkce_pair()
    secret = "test-secret-key-at-least-32-chars-long"
    cookie = google_oauth.sign_oauth_state(
        state="st1", nonce="nn1", code_verifier=verifier, secret=secret, intent="login"
    )

    with (
        patch("app.modules.identity.router.get_settings") as gs,
        patch.object(google_oauth, "exchange_code_for_id_token", return_value="secret-jwt-value"),
        patch.object(
            google_oauth,
            "verify_google_id_token_claims",
            side_effect=ValueError("nonce_mismatch"),
        ),
        caplog.at_level(logging.WARNING, logger="app.modules.identity.router"),
    ):
        gs.return_value.google_oauth_configured = True
        gs.return_value.session_secret = secret
        gs.return_value.google_client_id = "cid"
        gs.return_value.google_client_secret = "super-secret-client-secret"
        gs.return_value.google_oauth_redirect_uri = "http://127.0.0.1:3000/api/v1/auth/google/callback"
        gs.return_value.frontend_origin = "http://127.0.0.1:3000"
        gs.return_value.cookie_secure = False
        gs.return_value.effective_cookie_samesite = "lax"

        async with AsyncClient(
            transport=ASGITransport(app=tapp), base_url="http://127.0.0.1:3000"
        ) as ac:
            ac.cookies.set(google_oauth.OAUTH_STATE_COOKIE, cookie, path="/api/v1/auth/google")
            resp = await ac.get(
                "/api/v1/auth/google/callback?state=st1&code=super-secret-code",
                follow_redirects=False,
            )

    assert resp.status_code == 302
    assert resp.headers["location"] == "http://127.0.0.1:3000/login?google_error=provider_error"
    joined = "\n".join(r.getMessage() for r in caplog.records)
    assert "stage=id_token_verify" in joined
    assert "reason=nonce_mismatch" in joined
    assert "super-secret-code" not in joined
    assert "super-secret-client-secret" not in joined
    assert "secret-jwt-value" not in joined


@pytest.mark.asyncio
async def test_google_callback_redirects_to_vercel_frontend_with_secure_cross_site_cookie() -> None:
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient

    from app.modules.identity.router import auth_router

    tapp = FastAPI()
    tapp.include_router(auth_router, prefix="/api/v1")

    verifier, _ = google_oauth.generate_pkce_pair()
    secret = "test-secret-key-at-least-32-chars-long"
    vercel_origin = "https://vaidh-legal-workspace.vercel.app"
    render_cb = "https://vaidh-legal-workspace.onrender.com/api/v1/auth/google/callback"
    login_cookie = google_oauth.sign_oauth_state(
        state="st-prod", nonce="nn-prod", code_verifier=verifier, secret=secret, intent="login"
    )
    reg_cookie = google_oauth.sign_oauth_state(
        state="st-reg", nonce="nn-reg", code_verifier=verifier, secret=secret, intent="register"
    )
    expired_cookie = google_oauth.sign_oauth_state(
        state="st-exp",
        nonce="nn-exp",
        code_verifier=verifier,
        secret=secret,
        intent="login",
        now_ts=1_000_000,
    )

    with (
        patch("app.modules.identity.router.get_settings") as gs,
        patch.object(google_oauth, "exchange_code_for_id_token", return_value="fake-id-token"),
        patch.object(
            google_oauth,
            "verify_google_id_token_claims",
            return_value={
                "sub": "google-sub-prod",
                "email": "user@example.com",
                "name": "Prod User",
                "email_verified": True,
                "nonce": "nn-prod",
            },
        ),
        patch(
            "app.modules.identity.router.service.handle_google_oauth_identity",
            return_value=("logged_in", "opaque-session-token-value"),
        ),
    ):
        gs.return_value.google_oauth_configured = True
        gs.return_value.session_secret = secret
        gs.return_value.session_cookie_name = "vaidh_session"
        gs.return_value.session_absolute_hours = 24
        gs.return_value.google_client_id = "cid"
        gs.return_value.google_client_secret = "csecret"
        gs.return_value.google_oauth_redirect_uri = render_cb
        gs.return_value.frontend_origin = vercel_origin
        gs.return_value.cookie_secure = True
        gs.return_value.effective_cookie_samesite = "none"

        async with AsyncClient(
            transport=ASGITransport(app=tapp),
            base_url="https://vaidh-legal-workspace.onrender.com",
        ) as ac:
            # 1. Success login redirects to Vercel /dashboard with HttpOnly; Secure; SameSite=none
            ac.cookies.set(
                google_oauth.OAUTH_STATE_COOKIE, login_cookie, path="/api/v1/auth/google"
            )
            ok = await ac.get(
                "/api/v1/auth/google/callback?state=st-prod&code=ok-code",
                follow_redirects=False,
            )
            assert ok.status_code == 302
            assert ok.headers["location"] == f"{vercel_origin}/dashboard"
            set_cookie_hdrs = ok.headers.get_list("set-cookie")
            session_hdr = next(h for h in set_cookie_hdrs if h.startswith("vaidh_session="))
            low = session_hdr.lower()
            assert "httponly" in low
            assert "secure" in low
            assert "samesite=none" in low
            assert "path=/" in low

            # 2. Expired OAuth state redirects to Vercel /login?google_error=unknown
            ac.cookies.set(
                google_oauth.OAUTH_STATE_COOKIE, expired_cookie, path="/api/v1/auth/google"
            )
            exp = await ac.get(
                "/api/v1/auth/google/callback?state=st-exp&code=ok-code",
                follow_redirects=False,
            )
            assert exp.status_code == 302
            assert exp.headers["location"] == f"{vercel_origin}/login?google_error=unknown"

            # 3. Cancelled register redirects to Vercel /register?google_error=cancelled
            ac.cookies.set(
                google_oauth.OAUTH_STATE_COOKIE, reg_cookie, path="/api/v1/auth/google"
            )
            can = await ac.get(
                "/api/v1/auth/google/callback?state=st-reg&error=access_denied",
                follow_redirects=False,
            )
            assert can.status_code == 302
            assert can.headers["location"] == f"{vercel_origin}/register?google_error=cancelled"

            # 4. Untrusted redirect query param is ignored completely
            ac.cookies.set(
                google_oauth.OAUTH_STATE_COOKIE, login_cookie, path="/api/v1/auth/google"
            )
            evil = await ac.get(
                "/api/v1/auth/google/callback?state=st-prod&code=ok-code"
                "&redirect_uri=https://evil.example&next=https://evil.example",
                follow_redirects=False,
            )
            assert evil.status_code == 302
            assert evil.headers["location"] == f"{vercel_origin}/dashboard"

    # 5. Invalid ID token redirects safely to Vercel /login?google_error=provider_error
    with (
        patch("app.modules.identity.router.get_settings") as gs,
        patch.object(google_oauth, "exchange_code_for_id_token", return_value="bad-jwt"),
        patch.object(
            google_oauth,
            "verify_google_id_token_claims",
            side_effect=ValueError("Wrong number of segments in token"),
        ),
    ):
        gs.return_value.google_oauth_configured = True
        gs.return_value.session_secret = secret
        gs.return_value.google_client_id = "cid"
        gs.return_value.google_client_secret = "csecret"
        gs.return_value.google_oauth_redirect_uri = render_cb
        gs.return_value.frontend_origin = vercel_origin
        gs.return_value.cookie_secure = True
        gs.return_value.effective_cookie_samesite = "none"

        async with AsyncClient(
            transport=ASGITransport(app=tapp),
            base_url="https://vaidh-legal-workspace.onrender.com",
        ) as ac:
            ac.cookies.set(
                google_oauth.OAUTH_STATE_COOKIE, login_cookie, path="/api/v1/auth/google"
            )
            bad = await ac.get(
                "/api/v1/auth/google/callback?state=st-prod&code=ok-code",
                follow_redirects=False,
            )
            assert bad.status_code == 302
            assert bad.headers["location"] == f"{vercel_origin}/login?google_error=provider_error"
