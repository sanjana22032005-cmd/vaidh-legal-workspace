"""Integration tests for AU1 GET /api/v1/cases/{case_id}/audit."""

from __future__ import annotations

import uuid

from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.main import app
from app.modules.platform.service import write_audit_event
from scripts.seed import CASE_UUIDS, FIRM_UUIDS, USER_UUIDS

SEED_PW = get_settings().seed_default_password
CASE_ACQ = str(CASE_UUIDS["A-ACQ-001"])


async def _login(email: str) -> tuple[AsyncClient, str]:
    c = AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")
    r = await c.post("/api/v1/auth/login", json={"email": email, "password": SEED_PW})
    assert r.status_code == 200, r.text
    return c, r.json()["csrf_token"]


async def test_audit_log_rbac_isolation_filters_pagination_and_redaction(
    db_session: AsyncSession,
) -> None:
    maya, maya_csrf = await _login("maya@mehtarao.example")
    arjun, _ = await _login("arjun@mehtarao.example")
    kabir, _ = await _login("kabir@reviewer.example")
    leena, _ = await _login("leena@iyermenon.example")
    try:
        # Create an isolated case so pagination counts are deterministic.
        uid = uuid.uuid4().hex[:6]
        c_resp = await maya.post(
            "/api/v1/cases",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"audc-{uid}"},
            json={
                "client_name": "Audit Client",
                "external_ref": f"AUD-{uid}",
                "name": f"Audit Case {uid}",
                "restricted": False,
            },
        )
        assert c_resp.status_code == 201, c_resp.text
        case_id = c_resp.json()["id"]
        case_uuid = uuid.UUID(case_id)

        for email, role in (
            ("arjun@mehtarao.example", "editor"),
            ("kabir@reviewer.example", "reviewer"),
        ):
            m = await maya.post(
                f"/api/v1/cases/{case_id}/members",
                headers={"X-CSRF-Token": maya_csrf},
                json={"user_email": email, "role": role},
            )
            assert m.status_code == 201

        # Insert an audit row containing sensitive keys to confirm defensive redaction.
        await write_audit_event(
            db_session,
            action="source.uploaded",
            outcome="success",
            entity_type="source_file",
            actor_user_id=USER_UUIDS["A-PARTNER"],
            firm_id=FIRM_UUIDS["FIRM-A"],
            case_id=case_uuid,
            details={
                "media_type": "application/pdf",
                "secret": "MUST_NOT_LEAK",
                "original_filename": "secret.pdf",
                "plain_text": "confidential clause text",
                "dek": "raw-dek-bytes",
            },
        )
        await db_session.commit()

        # Editor and Reviewer lack audit.read -> 403.
        assert (await arjun.get(f"/api/v1/cases/{case_id}/audit")).status_code == 403
        assert (await kabir.get(f"/api/v1/cases/{case_id}/audit")).status_code == 403

        # Cross-firm user gets uniform 404.
        assert (await leena.get(f"/api/v1/cases/{case_id}/audit")).status_code == 404

        # Partner reads with prefix filter, outcome filter, and verifies redaction.
        filtered = await maya.get(
            f"/api/v1/cases/{case_id}/audit?action=source.&outcome=success"
        )
        assert filtered.status_code == 200, filtered.text
        items = filtered.json()["items"]
        assert len(items) == 1
        assert items[0]["actor"]["kind"] == "user"
        assert items[0]["actor"]["user"]["display_name"] == "Maya Sen"
        det = items[0]["details"]
        assert det["media_type"] == "application/pdf"
        assert "secret" not in det
        assert "original_filename" not in det
        assert "plain_text" not in det
        assert "dek" not in det

        # Stable keyset cursor pagination across all rows.
        p1 = await maya.get(f"/api/v1/cases/{case_id}/audit?limit=2")
        assert p1.status_code == 200
        b1 = p1.json()
        assert len(b1["items"]) == 2
        assert b1["next_cursor"] is not None

        p2 = await maya.get(
            f"/api/v1/cases/{case_id}/audit?limit=2&cursor={b1['next_cursor']}"
        )
        assert p2.status_code == 200
        b2 = p2.json()
        ids1 = {i["id"] for i in b1["items"]}
        ids2 = {i["id"] for i in b2["items"]}
        assert ids1.isdisjoint(ids2)

        # Invalid cursor and naive timestamp rejected with 422.
        assert (
            await maya.get(f"/api/v1/cases/{case_id}/audit?cursor=not-valid")
        ).status_code == 422
        assert (
            await maya.get(f"/api/v1/cases/{case_id}/audit?from=2026-12-20T00:00:00")
        ).status_code == 422
        assert (
            await maya.get(f"/api/v1/cases/{case_id}/audit?outcome=bogus")
        ).status_code == 422
    finally:
        for c in (maya, arjun, kabir, leena):
            await c.aclose()
