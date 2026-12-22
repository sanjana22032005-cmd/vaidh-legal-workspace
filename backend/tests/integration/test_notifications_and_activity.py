"""Integration tests for persistent notifications and cross-case Recent Activity."""

from __future__ import annotations

import uuid

from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.main import app
from app.modules.platform.service import create_notification, write_audit_event
from scripts.seed import CASE_UUIDS, FIRM_UUIDS, USER_UUIDS

SEED_PW = get_settings().seed_default_password
CASE_ACQ = str(CASE_UUIDS["A-ACQ-001"])
CASE_RESTRICTED = str(CASE_UUIDS["A-RESTRICTED-002"])


async def _login(email: str) -> tuple[AsyncClient, str]:
    c = AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")
    r = await c.post("/api/v1/auth/login", json={"email": email, "password": SEED_PW})
    assert r.status_code == 200, r.text
    return c, r.json()["csrf_token"]


async def test_notifications_lifecycle_isolation_and_revocation(
    db_session: AsyncSession,
) -> None:
    maya, maya_csrf = await _login("maya@mehtarao.example")
    nisha, nisha_csrf = await _login("nisha@mehtarao.example")
    leena, leena_csrf = await _login("leena@iyermenon.example")
    try:
        # Seed a notification on A-ACQ-001 for Nisha and one on B-MATTER-001 for Leena.
        n1 = await create_notification(
            db_session,
            firm_id=FIRM_UUIDS["FIRM-A"],
            user_id=USER_UUIDS["A-EDITOR-2"],
            case_id=CASE_UUIDS["A-ACQ-001"],
            kind="review",
            title="Review requested",
            body="Please check draft.",
            target={"type": "case", "caseId": CASE_ACQ},
        )
        n2 = await create_notification(
            db_session,
            firm_id=FIRM_UUIDS["FIRM-A"],
            user_id=USER_UUIDS["A-EDITOR-2"],
            case_id=None,
            kind="access",
            title="Account update",
            body="Welcome to VAIDH.",
            target=None,
        )
        n_other = await create_notification(
            db_session,
            firm_id=FIRM_UUIDS["FIRM-B"],
            user_id=USER_UUIDS["B-MEMBER"],
            case_id=CASE_UUIDS["B-MATTER-001"],
            kind="comment",
            title="Firm B comment",
            body="Private to Firm B.",
            target={"type": "case", "caseId": str(CASE_UUIDS["B-MATTER-001"])},
        )
        await db_session.commit()

        # Cross-firm & cross-user isolation: Nisha cannot see Leena's notification.
        lst = await nisha.get("/api/v1/notifications?limit=1")
        assert lst.status_code == 200
        body = lst.json()
        assert body["unread_count"] >= 2
        assert len(body["items"]) == 1
        assert body["next_cursor"] is not None
        assert n_other.id not in {uuid.UUID(i["id"]) for i in body["items"]}

        # Trying to read/mark/delete another user's notification returns 404.
        assert (
            await nisha.post(
                f"/api/v1/notifications/{n_other.id}/read",
                headers={"X-CSRF-Token": nisha_csrf},
            )
        ).status_code == 404
        assert (
            await nisha.delete(
                f"/api/v1/notifications/{n_other.id}",
                headers={"X-CSRF-Token": nisha_csrf},
            )
        ).status_code == 404

        # CSRF protection required on state-changing notification endpoints.
        assert (await nisha.post(f"/api/v1/notifications/{n1.id}/read")).status_code == 403

        # Mark read -> mark unread -> mark all read -> delete.
        r_read = await nisha.post(
            f"/api/v1/notifications/{n1.id}/read",
            headers={"X-CSRF-Token": nisha_csrf},
        )
        assert r_read.status_code == 200 and r_read.json()["read"] is True

        r_unread = await nisha.post(
            f"/api/v1/notifications/{n1.id}/unread",
            headers={"X-CSRF-Token": nisha_csrf},
        )
        assert r_unread.status_code == 200 and r_unread.json()["read"] is False

        r_all = await nisha.post(
            "/api/v1/notifications/read-all",
            headers={"X-CSRF-Token": nisha_csrf},
        )
        assert r_all.status_code == 200 and r_all.json()["updated"] >= 2

        r_del = await nisha.delete(
            f"/api/v1/notifications/{n2.id}",
            headers={"X-CSRF-Token": nisha_csrf},
        )
        assert r_del.status_code == 204

        # Case-scoped notification disappears when caller's access is revoked.
        members = (await maya.get(f"/api/v1/cases/{CASE_ACQ}/members")).json()["items"]
        nisha_m = next(m for m in members if m["user"]["email"] == "nisha@mehtarao.example")
        rev = await maya.delete(
            f"/api/v1/cases/{CASE_ACQ}/members/{nisha_m['id']}",
            headers={
                "X-CSRF-Token": maya_csrf,
                "If-Match": f'"{nisha_m["membership_version"]}"',
            },
        )
        assert rev.status_code == 204
        after_rev = await nisha.get("/api/v1/notifications")
        assert after_rev.status_code == 200
        assert str(n1.id) not in {i["id"] for i in after_rev.json()["items"]}

        # Reinstate Nisha cleanly.
        rein = await maya.patch(
            f"/api/v1/cases/{CASE_ACQ}/members/{nisha_m['id']}",
            headers={
                "X-CSRF-Token": maya_csrf,
                "If-Match": f'"{nisha_m["membership_version"] + 1}"',
            },
            json={"status": "active"},
        )
        assert rein.status_code == 200

        # Confirm Leena can still see her own Firm B notification.
        leena_list = await leena.get("/api/v1/notifications")
        assert leena_list.status_code == 200
        assert str(n_other.id) in {i["id"] for i in leena_list.json()["items"]}
        assert (
            await leena.delete(
                f"/api/v1/notifications/{n_other.id}",
                headers={"X-CSRF-Token": leena_csrf},
            )
        ).status_code == 204
    finally:
        for c in (maya, nisha, leena):
            await c.aclose()


async def test_cross_case_recent_activity_isolation_and_rbac(
    db_session: AsyncSession,
) -> None:
    maya, _ = await _login("maya@mehtarao.example")
    nisha, _ = await _login("nisha@mehtarao.example")
    leena, _ = await _login("leena@iyermenon.example")
    try:
        # Public-to-case event on A-ACQ-001 (with sensitive detail key that must be stripped).
        ev_acq = await write_audit_event(
            db_session,
            action="document.created",
            outcome="success",
            entity_type="document",
            actor_user_id=USER_UUIDS["A-PARTNER"],
            firm_id=FIRM_UUIDS["FIRM-A"],
            case_id=CASE_UUIDS["A-ACQ-001"],
            details={"secret": "NEVER_LEAK", "title": "SPA"},
        )
        # Partner-only event on A-ACQ-001.
        ev_partner = await write_audit_event(
            db_session,
            action="access.member_granted",
            outcome="success",
            entity_type="case_membership",
            actor_user_id=USER_UUIDS["A-PARTNER"],
            firm_id=FIRM_UUIDS["FIRM-A"],
            case_id=CASE_UUIDS["A-ACQ-001"],
            details={"role": "editor"},
        )
        # Restricted case event (Nisha is NOT a member of A-RESTRICTED-002).
        ev_res = await write_audit_event(
            db_session,
            action="document.created",
            outcome="success",
            entity_type="document",
            actor_user_id=USER_UUIDS["A-PARTNER"],
            firm_id=FIRM_UUIDS["FIRM-A"],
            case_id=CASE_UUIDS["A-RESTRICTED-002"],
            details={},
        )
        await db_session.commit()

        # Maya (partner on both Firm A cases) sees all three, and sensitive key is redacted.
        maya_resp = await maya.get("/api/v1/activity?limit=50")
        assert maya_resp.status_code == 200
        maya_items = maya_resp.json()["items"]
        maya_ids = {i["id"] for i in maya_items}
        assert {str(ev_acq.id), str(ev_partner.id), str(ev_res.id)}.issubset(maya_ids)
        acq_row = next(i for i in maya_items if i["id"] == str(ev_acq.id))
        assert "secret" not in acq_row["details"]

        # Nisha (editor on A-ACQ-001 only) sees ev_acq, NOT ev_partner or ev_res.
        nisha_resp = await nisha.get("/api/v1/activity?limit=50")
        assert nisha_resp.status_code == 200
        nisha_ids = {i["id"] for i in nisha_resp.json()["items"]}
        assert str(ev_acq.id) in nisha_ids
        assert str(ev_partner.id) not in nisha_ids
        assert str(ev_res.id) not in nisha_ids

        # Leena (Firm B) sees ZERO Firm A activity.
        leena_resp = await leena.get("/api/v1/activity?limit=50")
        assert leena_resp.status_code == 200
        leena_ids = {i["id"] for i in leena_resp.json()["items"]}
        assert {str(ev_acq.id), str(ev_partner.id), str(ev_res.id)}.isdisjoint(leena_ids)

        # Pagination works cleanly.
        p1 = await maya.get("/api/v1/activity?limit=1")
        assert p1.status_code == 200
        b1 = p1.json()
        assert len(b1["items"]) == 1
        assert b1["next_cursor"] is not None
        p2 = await maya.get(f"/api/v1/activity?limit=1&cursor={b1['next_cursor']}")
        assert p2.status_code == 200
        assert p1.json()["items"][0]["id"] != p2.json()["items"][0]["id"]
    finally:
        for c in (maya, nisha, leena):
            await c.aclose()
