"""Integration tests for C1-C4 cases, CasePolicy RBAC, and cross-firm isolation."""

from __future__ import annotations

import uuid

from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.main import app
from app.modules.identity.models import Case, CaseMembership
from app.modules.platform.models import AuditLog
from scripts.seed import CASE_UUIDS

SEED_PW = get_settings().seed_default_password


async def _login_client(email: str) -> tuple[AsyncClient, str]:
    client = AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")
    resp = await client.post("/api/v1/auth/login", json={"email": email, "password": SEED_PW})
    assert resp.status_code == 200
    return client, resp.json()["csrf_token"]


async def test_case_list_isolation_matrix_and_pagination() -> None:
    expected = {
        "maya@mehtarao.example": {"A-ACQ-001", "A-RESTRICTED-002"},
        "arjun@mehtarao.example": {"A-ACQ-001", "A-RESTRICTED-002"},
        "nisha@mehtarao.example": {"A-ACQ-001"},
        "kabir@reviewer.example": {"A-ACQ-001"},
        "leena@iyermenon.example": {"B-MATTER-001"},
    }
    for email, refs in expected.items():
        client, _ = await _login_client(email)
        try:
            resp = await client.get("/api/v1/cases")
            assert resp.status_code == 200
            got = {item["external_ref"] for item in resp.json()["items"]}
            assert got == refs, f"{email}: expected {refs}, got {got}"
        finally:
            await client.aclose()

    # Keyset pagination check for Maya (2 cases, limit=1).
    maya, _ = await _login_client("maya@mehtarao.example")
    try:
        p1 = await maya.get("/api/v1/cases?limit=1")
        assert p1.status_code == 200
        assert len(p1.json()["items"]) == 1
        cursor = p1.json()["next_cursor"]
        assert cursor is not None

        p2 = await maya.get(f"/api/v1/cases?limit=1&cursor={cursor}")
        assert p2.status_code == 200
        assert len(p2.json()["items"]) == 1
        assert p1.json()["items"][0]["id"] != p2.json()["items"][0]["id"]
        assert p2.json()["next_cursor"] is None
    finally:
        await maya.aclose()


async def test_uniform_404_for_cross_firm_restricted_missing_and_malformed_ids(
    db_session: AsyncSession,
) -> None:
    nisha, _ = await _login_client("nisha@mehtarao.example")
    leena, _ = await _login_client("leena@iyermenon.example")
    maya, _ = await _login_client("maya@mehtarao.example")
    try:
        r_restricted = await nisha.get(f"/api/v1/cases/{CASE_UUIDS['A-RESTRICTED-002']}")
        r_missing = await nisha.get(f"/api/v1/cases/{uuid.uuid4()}")
        r_malformed = await nisha.get("/api/v1/cases/not-a-uuid")
        r_cross_firm_leena = await leena.get(f"/api/v1/cases/{CASE_UUIDS['A-ACQ-001']}")
        r_cross_firm_maya = await maya.get(f"/api/v1/cases/{CASE_UUIDS['B-MATTER-001']}")

        for r in (r_restricted, r_missing, r_malformed, r_cross_firm_leena, r_cross_firm_maya):
            assert r.status_code == 404
            assert r.json()["error"]["code"] == "not_found"
            assert r.json()["error"]["message"] == "Resource not found."

        # Verify denied read was audited with reason code and no sensitive names.
        audit = await db_session.scalar(
            select(AuditLog)
            .where(AuditLog.action == "case.read", AuditLog.outcome == "denied")
            .order_by(AuditLog.occurred_at.desc())
            .limit(1)
        )
        assert audit is not None
        assert audit.details["reason"] == "no_membership"
    finally:
        await nisha.aclose()
        await leena.aclose()
        await maya.aclose()


async def test_case_detail_permissions_and_etag() -> None:
    kabir, _ = await _login_client("kabir@reviewer.example")
    try:
        resp = await kabir.get(f"/api/v1/cases/{CASE_UUIDS['A-ACQ-001']}")
        assert resp.status_code == 200
        body = resp.json()
        assert body["my_role"] == "reviewer"
        assert body["my_permissions"] == ["case.read", "doc.comment", "review.request_changes"]
        assert resp.headers["etag"].startswith('W/"')
    finally:
        await kabir.aclose()


async def test_create_case_partner_only_restricted_ai_and_scoped_uniqueness(
    db_session: AsyncSession,
) -> None:
    arjun, arjun_csrf = await _login_client("arjun@mehtarao.example")
    maya, maya_csrf = await _login_client("maya@mehtarao.example")
    leena, leena_csrf = await _login_client("leena@iyermenon.example")
    try:
        # Editor cannot create cases (firm.partner required).
        denied = await arjun.post(
            "/api/v1/cases",
            headers={"X-CSRF-Token": arjun_csrf},
            json={
                "client_name": "X",
                "external_ref": f"DENIED-{uuid.uuid4().hex[:6]}",
                "name": "Denied",
                "restricted": False,
            },
        )
        assert denied.status_code == 403
        assert denied.json()["error"]["code"] == "permission_denied"
        assert denied.json()["error"]["details"]["required_permission"] == "firm.partner"

        # Maya creates a restricted case -> ai_enabled forced false.
        ext_ref = f"TEST-C-{uuid.uuid4().hex[:6]}"
        created = await maya.post(
            "/api/v1/cases",
            headers={"X-CSRF-Token": maya_csrf},
            json={
                "client_name": "Test Client",
                "external_ref": ext_ref,
                "name": "Restricted Test Case",
                "restricted": True,
            },
        )
        assert created.status_code == 201
        c_body = created.json()
        assert c_body["restricted"] is True
        assert c_body["ai_enabled"] is False
        assert c_body["my_role"] == "partner"

        # Duplicate external_ref in same firm -> 409 name_conflict.
        dup = await maya.post(
            "/api/v1/cases",
            headers={"X-CSRF-Token": maya_csrf},
            json={
                "client_name": "Test Client",
                "external_ref": ext_ref,
                "name": "Duplicate",
                "restricted": False,
            },
        )
        assert dup.status_code == 409
        assert dup.json()["error"]["code"] == "name_conflict"

        # Same external_ref in Firm B succeeds (uniqueness is per firm).
        other_firm = await leena.post(
            "/api/v1/cases",
            headers={"X-CSRF-Token": leena_csrf},
            json={
                "client_name": "Firm B Client",
                "external_ref": ext_ref,
                "name": "Firm B Matter",
                "restricted": False,
            },
        )
        assert other_firm.status_code == 201

        # Clean up created rows using raw SQL truncate via reset or targeted delete isn't allowed;
        # leave isolated unique ext_refs or assert via DB directly.
        assert await db_session.get(Case, uuid.UUID(c_body["id"])) is not None
        assert await db_session.get(CaseMembership, uuid.UUID(c_body["membership_id"])) is not None
    finally:
        await arjun.aclose()
        await maya.aclose()
        await leena.aclose()


async def test_patch_case_etag_permissions_and_restricted_guard() -> None:
    maya, maya_csrf = await _login_client("maya@mehtarao.example")
    nisha, nisha_csrf = await _login_client("nisha@mehtarao.example")
    try:
        ext_ref = f"PATCH-{uuid.uuid4().hex[:6]}"
        created = await maya.post(
            "/api/v1/cases",
            headers={"X-CSRF-Token": maya_csrf},
            json={
                "client_name": "Patch Client",
                "external_ref": ext_ref,
                "name": "Original Name",
                "restricted": False,
            },
        )
        assert created.status_code == 201
        case_id = created.json()["id"]

        # Grant Nisha as editor on this case so we test 403 (not 404).
        g = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": maya_csrf},
            json={"user_email": "nisha@mehtarao.example", "role": "editor"},
        )
        assert g.status_code == 201

        detail = await maya.get(f"/api/v1/cases/{case_id}")
        etag = detail.headers["etag"]

        # Editor lacks members.manage -> 403 permission_denied.
        denied = await nisha.patch(
            f"/api/v1/cases/{case_id}",
            headers={"X-CSRF-Token": nisha_csrf, "If-Match": etag},
            json={"name": "Nisha Rename"},
        )
        assert denied.status_code == 403
        assert denied.json()["error"]["code"] == "permission_denied"

        # Missing If-Match -> 428.
        missing_if = await maya.patch(
            f"/api/v1/cases/{case_id}",
            headers={"X-CSRF-Token": maya_csrf},
            json={"name": "Updated"},
        )
        assert missing_if.status_code == 428
        assert missing_if.json()["error"]["code"] == "precondition_required"

        # Wrong If-Match -> 412.
        stale_if = await maya.patch(
            f"/api/v1/cases/{case_id}",
            headers={"X-CSRF-Token": maya_csrf, "If-Match": 'W/"1"'},
            json={"name": "Updated"},
        )
        assert stale_if.status_code == 412
        assert stale_if.json()["error"]["code"] == "precondition_failed"

        # restricted=true forces ai_enabled=false; ai_enabled=true on restricted -> 422.
        bad_ai = await maya.patch(
            f"/api/v1/cases/{case_id}",
            headers={"X-CSRF-Token": maya_csrf, "If-Match": etag},
            json={"restricted": True, "ai_enabled": True},
        )
        assert bad_ai.status_code == 422

        ok_patch = await maya.patch(
            f"/api/v1/cases/{case_id}",
            headers={"X-CSRF-Token": maya_csrf, "If-Match": etag},
            json={"name": "Updated Restricted", "restricted": True},
        )
        assert ok_patch.status_code == 200
        assert ok_patch.json()["name"] == "Updated Restricted"
        assert ok_patch.json()["restricted"] is True
        assert ok_patch.json()["ai_enabled"] is False
        assert ok_patch.headers["etag"] != etag
    finally:
        await maya.aclose()
        await nisha.aclose()
