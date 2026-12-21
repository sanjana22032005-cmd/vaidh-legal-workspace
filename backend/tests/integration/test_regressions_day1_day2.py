"""Regression tests for bugs found during the Day 1 + Day 2 audit."""

from __future__ import annotations

import base64
import json
import uuid

from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.ids import uuid7
from app.main import app
from app.modules.identity.models import CaseMembership
from app.modules.platform.service import canonical_request_hash, store_idempotency_key
from scripts.seed import CASE_UUIDS, USER_UUIDS

SEED_PW = get_settings().seed_default_password


async def _login_client(email: str) -> tuple[AsyncClient, str]:
    client = AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")
    resp = await client.post("/api/v1/auth/login", json={"email": email, "password": SEED_PW})
    assert resp.status_code == 200
    return client, resp.json()["csrf_token"]


async def test_naive_timestamp_cursor_rejected_with_422() -> None:
    maya, _ = await _login_client("maya@mehtarao.example")
    try:
        naive_cursor = (
            base64.urlsafe_b64encode(
                json.dumps({"t": "2027-06-22T06:30:00", "id": str(uuid7())}).encode("utf-8")
            )
            .rstrip(b"=")
            .decode("ascii")
        )
        resp = await maya.get(f"/api/v1/cases?cursor={naive_cursor}")
        assert resp.status_code == 422
        assert resp.json()["error"]["code"] == "validation_error"
    finally:
        await maya.aclose()


async def test_whitespace_only_fields_return_422_json_envelope() -> None:
    maya, csrf = await _login_client("maya@mehtarao.example")
    try:
        bad_create = await maya.post(
            "/api/v1/cases",
            headers={"X-CSRF-Token": csrf},
            json={
                "client_name": "   ",
                "external_ref": "   ",
                "name": "   ",
                "restricted": False,
            },
        )
        assert bad_create.status_code == 422
        body = bad_create.json()
        assert body["error"]["code"] == "validation_error"
        assert isinstance(body["error"]["details"]["errors"], list)

        detail = await maya.get(f"/api/v1/cases/{CASE_UUIDS['A-ACQ-001']}")
        etag = detail.headers["etag"]
        bad_patch = await maya.patch(
            f"/api/v1/cases/{CASE_UUIDS['A-ACQ-001']}",
            headers={"X-CSRF-Token": csrf, "If-Match": etag},
            json={"name": "   "},
        )
        assert bad_patch.status_code == 422
        assert bad_patch.json()["error"]["code"] == "validation_error"

        bad_redeem = await maya.post(
            "/api/v1/invitations/redeem",
            json={
                "token": "x" * 32,
                "new_user": {"display_name": "   ", "password": "StrongPassword!2027"},
            },
        )
        assert bad_redeem.status_code == 422
        assert bad_redeem.json()["error"]["code"] == "validation_error"
    finally:
        await maya.aclose()


async def test_cross_firm_email_on_invitation_returns_uniform_404() -> None:
    maya, csrf = await _login_client("maya@mehtarao.example")
    try:
        r_cross = await maya.post(
            f"/api/v1/cases/{CASE_UUIDS['A-ACQ-001']}/invitations",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"cf-{uuid.uuid4().hex}"},
            json={
                "email": "leena@iyermenon.example",
                "case_role": "reviewer",
                "expires_in_hours": 48,
            },
        )
        assert r_cross.status_code == 404
        assert r_cross.json()["error"]["code"] == "not_found"
        assert r_cross.json()["error"]["message"] == "User not found."
    finally:
        await maya.aclose()


async def test_repeat_revoke_preserves_original_revocation_metadata(
    db_session: AsyncSession,
) -> None:
    maya, csrf = await _login_client("maya@mehtarao.example")
    try:
        created = await maya.post(
            "/api/v1/cases",
            headers={"X-CSRF-Token": csrf},
            json={
                "client_name": "Revoke Client",
                "external_ref": f"REV-{uuid.uuid4().hex[:6]}",
                "name": "Revoke Case",
                "restricted": False,
            },
        )
        case_id = created.json()["id"]
        granted = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": csrf},
            json={"user_email": "nisha@mehtarao.example", "role": "editor"},
        )
        mem_id = granted.json()["id"]

        r1 = await maya.delete(
            f"/api/v1/cases/{case_id}/members/{mem_id}",
            headers={"X-CSRF-Token": csrf, "If-Match": '"1"'},
        )
        assert r1.status_code == 204
        first = await db_session.scalar(
            select(CaseMembership).where(CaseMembership.id == uuid.UUID(mem_id))
        )
        assert first is not None
        original_revoked_at = first.revoked_at
        original_version = first.membership_version

        # Repeat revoke with current version must be a no-op preserving metadata.
        r2 = await maya.delete(
            f"/api/v1/cases/{case_id}/members/{mem_id}",
            headers={"X-CSRF-Token": csrf, "If-Match": f'"{original_version}"'},
        )
        assert r2.status_code == 204
        await db_session.refresh(first)
        assert first.revoked_at == original_revoked_at
        assert first.membership_version == original_version
    finally:
        await maya.aclose()


async def test_store_idempotency_key_returns_replay_on_duplicate(
    db_session: AsyncSession,
) -> None:
    user_id = USER_UUIDS["A-PARTNER"]
    case_id = CASE_UUIDS["A-ACQ-001"]
    scope = "test.concurrent_replay"
    idem_key = f"k-{uuid.uuid4().hex}"
    req_hash = canonical_request_hash({"a": 1})
    payload = {"ok": True}

    first = await store_idempotency_key(
        db_session,
        user_id=user_id,
        case_id=case_id,
        scope=scope,
        idempotency_key=idem_key,
        request_hash=req_hash,
        response_status=201,
        response_body=payload,
    )
    assert first is None

    second = await store_idempotency_key(
        db_session,
        user_id=user_id,
        case_id=case_id,
        scope=scope,
        idempotency_key=idem_key,
        request_hash=req_hash,
        response_status=201,
        response_body={"ok": False},
    )
    assert second == (201, payload)
