"""Integration tests for POST /api/v1/auth/register and strict tenant isolation."""

from __future__ import annotations

import uuid

from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.modules.identity.models import CaseMembership, User
from app.modules.platform.models import AuditLog
from scripts.seed import CASE_UUIDS

STRONG_PW = "VaidhTest!2026"


async def test_register_creates_isolated_guest_and_can_login(
    api_client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    email = f"newuser-{uuid.uuid4().hex[:8]}@example.com"
    resp = await api_client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "Ananya Sharma",
            "email": f"  {email.upper()}  ",
            "password": STRONG_PW,
            "confirm_password": STRONG_PW,
        },
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["user"]["display_name"] == "Ananya Sharma"
    assert body["user"]["email"] == email
    assert body["firm"]["firm_role"] == "guest"
    assert body["activation_required"] is False
    # Must NOT auto-issue a session cookie on registration
    assert "vaidh_session" not in resp.cookies

    # DB check: Argon2id hash stored (never plaintext), guest role, zero memberships
    user = await db_session.scalar(select(User).where(User.email == email))
    assert user is not None
    assert user.password_hash.startswith("$argon2id$")
    assert STRONG_PW not in user.password_hash
    assert user.firm_role == "guest"
    assert user.auth_provider == "password"
    assert user.google_sub is None
    mems = (
        await db_session.scalars(select(CaseMembership).where(CaseMembership.user_id == user.id))
    ).all()
    assert mems == []

    # Audit log never stores password
    audit = await db_session.scalar(
        select(AuditLog)
        .where(AuditLog.action == "auth.register", AuditLog.actor_user_id == user.id)
        .order_by(AuditLog.id.desc())
    )
    assert audit is not None and audit.outcome == "success"
    assert STRONG_PW not in str(audit.details)

    # Duplicate email (case-insensitive) returns 409
    dup = await api_client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "Another Name",
            "email": email.upper(),
            "password": STRONG_PW,
            "confirm_password": STRONG_PW,
        },
    )
    assert dup.status_code == 409
    assert dup.json()["error"]["code"] == "email_already_registered"

    # Can log in with registered credentials using a fresh client
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as c:
        login = await c.post("/api/v1/auth/login", json={"email": email, "password": STRONG_PW})
        assert login.status_code == 200, login.text
        csrf = login.json()["csrf_token"]

        me = await c.get("/api/v1/auth/me")
        assert me.status_code == 200
        assert me.json()["firm"]["firm_role"] == "guest"
        assert me.json()["case_memberships"] == []

        cases = await c.get("/api/v1/cases")
        assert cases.status_code == 200
        assert cases.json()["items"] == []

        # Cannot create cases (partner-only -> 403)
        create_case = await c.post(
            "/api/v1/cases",
            headers={"X-CSRF-Token": csrf},
            json={
                "client_name": "Rogue Client",
                "external_ref": "ROGUE-001",
                "name": "Unauthorized Case",
                "restricted": False,
            },
        )
        assert create_case.status_code == 403

        # Cannot access Firm A or Firm B cases (uniform 404)
        for key in ("A-ACQ-001", "A-RESTRICTED-002", "B-MATTER-001"):
            r = await c.get(f"/api/v1/cases/{CASE_UUIDS[key]}")
            assert r.status_code == 404


async def test_register_validation_errors(api_client: AsyncClient) -> None:
    # Invalid email
    r1 = await api_client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "Test User",
            "email": "not-an-email",
            "password": STRONG_PW,
            "confirm_password": STRONG_PW,
        },
    )
    assert r1.status_code == 422

    # Weak password (missing uppercase/digit/too short)
    for weak in ("short1A", "alllowercase123", "ALLUPPERCASE123", "NoDigitsHereABC"):
        r2 = await api_client.post(
            "/api/v1/auth/register",
            json={
                "full_name": "Test User",
                "email": f"weak-{uuid.uuid4().hex[:6]}@example.com",
                "password": weak,
                "confirm_password": weak,
            },
        )
        assert r2.status_code == 422, f"Expected 422 for weak password {weak!r}"

    # Password mismatch
    r3 = await api_client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "Test User",
            "email": f"mismatch-{uuid.uuid4().hex[:6]}@example.com",
            "password": STRONG_PW,
            "confirm_password": STRONG_PW + "X",
        },
    )
    assert r3.status_code == 422
