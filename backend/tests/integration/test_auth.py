"""Integration tests for A1-A3 authentication, cookies, rotation, CSRF, and rate limiting."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.security import hash_token
from app.main import app
from app.modules.identity.models import Session as DbSession
from app.modules.platform.models import AuditLog

SEED_PW = get_settings().seed_default_password
COOKIE_NAME = get_settings().session_cookie_name


async def _login_client(email: str, password: str = SEED_PW) -> tuple[AsyncClient, str]:
    client = AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")
    resp = await client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    csrf = resp.json()["csrf_token"]
    return client, csrf


async def test_login_sets_httponly_samesite_cookie_and_audits(
    api_client: AsyncClient, db_session: AsyncSession
) -> None:
    resp = await api_client.post(
        "/api/v1/auth/login",
        json={"email": "maya@mehtarao.example", "password": SEED_PW},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["user"]["email"] == "maya@mehtarao.example"
    assert body["firm"]["firm_role"] == "partner"
    assert body["csrf_token"]

    set_cookie = resp.headers["set-cookie"].lower()
    assert f"{COOKIE_NAME}=" in set_cookie
    assert "httponly" in set_cookie
    assert "samesite=lax" in set_cookie

    audit = await db_session.scalar(
        select(AuditLog)
        .where(AuditLog.action == "auth.login", AuditLog.outcome == "success")
        .order_by(AuditLog.occurred_at.desc())
        .limit(1)
    )
    assert audit is not None


async def test_login_unknown_email_and_wrong_password_identical_401(
    api_client: AsyncClient,
) -> None:
    r1 = await api_client.post(
        "/api/v1/auth/login",
        json={"email": "nonexistent@example.com", "password": "wrong"},
    )
    r2 = await api_client.post(
        "/api/v1/auth/login",
        json={"email": "maya@mehtarao.example", "password": "wrong"},
    )
    assert r1.status_code == 401
    assert r2.status_code == 401
    assert r1.json()["error"]["code"] == "invalid_credentials"
    assert r2.json()["error"]["code"] == "invalid_credentials"
    assert r1.json()["error"]["message"] == r2.json()["error"]["message"]


async def test_login_extra_field_rejected(api_client: AsyncClient) -> None:
    resp = await api_client.post(
        "/api/v1/auth/login",
        json={"email": "maya@mehtarao.example", "password": SEED_PW, "unexpected": 1},
    )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "validation_error"


async def test_auth_me_requires_session_and_returns_exact_memberships(
    api_client: AsyncClient,
) -> None:
    unauth = await api_client.get("/api/v1/auth/me")
    assert unauth.status_code == 401
    assert unauth.json()["error"]["code"] == "unauthenticated"

    nisha_client, _ = await _login_client("nisha@mehtarao.example")
    try:
        me = await nisha_client.get("/api/v1/auth/me")
        assert me.status_code == 200
        refs = {m["external_ref"] for m in me.json()["case_memberships"]}
        assert refs == {"A-ACQ-001"}
    finally:
        await nisha_client.aclose()

    leena_client, _ = await _login_client("leena@iyermenon.example")
    try:
        me = await leena_client.get("/api/v1/auth/me")
        assert me.status_code == 200
        refs = {m["external_ref"] for m in me.json()["case_memberships"]}
        assert refs == {"B-MATTER-001"}
    finally:
        await leena_client.aclose()


async def test_session_rotation_revokes_previous_session() -> None:
    client, _ = await _login_client("arjun@mehtarao.example")
    try:
        old_cookie = client.cookies.get(COOKIE_NAME)
        assert old_cookie is not None

        # Re-login on same client rotates session.
        r2 = await client.post(
            "/api/v1/auth/login",
            json={"email": "arjun@mehtarao.example", "password": SEED_PW},
        )
        assert r2.status_code == 200
        new_cookie = client.cookies.get(COOKIE_NAME)
        assert new_cookie != old_cookie

        # Old cookie must now be rejected.
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://testserver",
            cookies={COOKIE_NAME: old_cookie},
        ) as old_client:
            stale = await old_client.get("/api/v1/auth/me")
            assert stale.status_code == 401
    finally:
        await client.aclose()


async def test_csrf_enforced_and_logout_revokes_session() -> None:
    client, csrf = await _login_client("kabir@reviewer.example")
    try:
        no_csrf = await client.post("/api/v1/auth/logout")
        assert no_csrf.status_code == 403
        assert no_csrf.json()["error"]["code"] == "csrf_invalid"

        bad_csrf = await client.post("/api/v1/auth/logout", headers={"X-CSRF-Token": "wrong"})
        assert bad_csrf.status_code == 403
        assert bad_csrf.json()["error"]["code"] == "csrf_invalid"

        ok_logout = await client.post("/api/v1/auth/logout", headers={"X-CSRF-Token": csrf})
        assert ok_logout.status_code == 204

        after = await client.get("/api/v1/auth/me")
        assert after.status_code == 401
    finally:
        await client.aclose()


async def test_expired_session_rejected(db_session: AsyncSession) -> None:
    client, _ = await _login_client("kabir@reviewer.example")
    try:
        raw_token = client.cookies.get(COOKIE_NAME)
        assert raw_token is not None
        digest = hash_token(raw_token)
        await db_session.execute(
            update(DbSession)
            .where(DbSession.token_hash == digest)
            .values(idle_expires_at=datetime.now(UTC) - timedelta(seconds=10))
        )
        await db_session.commit()

        resp = await client.get("/api/v1/auth/me")
        assert resp.status_code == 401
        assert resp.json()["error"]["code"] == "unauthenticated"
    finally:
        await client.aclose()


async def test_login_rate_limit_returns_429_with_retry_after(api_client: AsyncClient) -> None:
    for _ in range(10):
        resp = await api_client.post(
            "/api/v1/auth/login",
            json={"email": "ratelimit-test@example.com", "password": "bad"},
        )
        assert resp.status_code in {401, 423}

    limited = await api_client.post(
        "/api/v1/auth/login",
        json={"email": "ratelimit-test@example.com", "password": "bad"},
    )
    assert limited.status_code == 429
    assert limited.json()["error"]["code"] == "rate_limited"
    assert int(limited.headers["retry-after"]) >= 1
