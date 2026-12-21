"""Integration tests for M1-M4 memberships and I1-I4 invitations."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.ids import uuid7
from app.core.security import generate_opaque_token, hash_token
from app.main import app
from app.modules.identity.models import Invitation
from scripts.seed import CASE_UUIDS, FIRM_UUIDS, USER_UUIDS

SEED_PW = get_settings().seed_default_password


async def _login_client(email: str) -> tuple[AsyncClient, str]:
    client = AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")
    resp = await client.post("/api/v1/auth/login", json={"email": email, "password": SEED_PW})
    assert resp.status_code == 200
    return client, resp.json()["csrf_token"]


async def _new_case(maya: AsyncClient, csrf: str) -> tuple[str, str]:
    r = await maya.post(
        "/api/v1/cases",
        headers={"X-CSRF-Token": csrf},
        json={
            "client_name": "Member Test Client",
            "external_ref": f"MEM-{uuid.uuid4().hex[:6]}",
            "name": "Member Test Case",
            "restricted": False,
        },
    )
    assert r.status_code == 201
    return r.json()["id"], r.json()["membership_id"]


async def test_member_list_hides_emails_from_non_partners() -> None:
    maya, _ = await _login_client("maya@mehtarao.example")
    nisha, _ = await _login_client("nisha@mehtarao.example")
    kabir, _ = await _login_client("kabir@reviewer.example")
    try:
        cid = CASE_UUIDS["A-ACQ-001"]
        r_partner = await maya.get(f"/api/v1/cases/{cid}/members")
        assert r_partner.status_code == 200
        assert all(m["user"]["email"] is not None for m in r_partner.json()["items"])

        for client in (nisha, kabir):
            r = await client.get(f"/api/v1/cases/{cid}/members")
            assert r.status_code == 200
            assert all(m["user"]["email"] is None for m in r.json()["items"])
    finally:
        await maya.aclose()
        await nisha.aclose()
        await kabir.aclose()


async def test_grant_update_revoke_member_and_cross_firm_block() -> None:
    maya, maya_csrf = await _login_client("maya@mehtarao.example")
    nisha, _ = await _login_client("nisha@mehtarao.example")
    try:
        case_id, maya_mem_id = await _new_case(maya, maya_csrf)

        # Cross-firm grant blocked with uniform 404.
        cross = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": maya_csrf},
            json={"user_email": "leena@iyermenon.example", "role": "reviewer"},
        )
        assert cross.status_code == 404

        # Guest cannot be editor -> 422.
        guest_ed = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": maya_csrf},
            json={"user_email": "kabir@reviewer.example", "role": "editor"},
        )
        assert guest_ed.status_code == 422

        # Non-firm-partner cannot be case partner -> 422.
        non_p = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": maya_csrf},
            json={"user_email": "nisha@mehtarao.example", "role": "partner"},
        )
        assert non_p.status_code == 422

        # Last active partner cannot be revoked -> 409 last_partner.
        last_p = await maya.delete(
            f"/api/v1/cases/{case_id}/members/{maya_mem_id}",
            headers={"X-CSRF-Token": maya_csrf, "If-Match": '"1"'},
        )
        assert last_p.status_code == 409
        assert last_p.json()["error"]["code"] == "last_partner"

        # Valid grant -> Nisha can read case.
        granted = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": maya_csrf},
            json={"user_email": "nisha@mehtarao.example", "role": "editor"},
        )
        assert granted.status_code == 201
        nisha_mem_id = granted.json()["id"]
        assert (await nisha.get(f"/api/v1/cases/{case_id}")).status_code == 200

        # Duplicate grant -> 409 membership_exists.
        dup = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": maya_csrf},
            json={"user_email": "nisha@mehtarao.example", "role": "reviewer"},
        )
        assert dup.status_code == 409
        assert dup.json()["error"]["code"] == "membership_exists"

        # Update role to reviewer with If-Match.
        upd = await maya.patch(
            f"/api/v1/cases/{case_id}/members/{nisha_mem_id}",
            headers={"X-CSRF-Token": maya_csrf, "If-Match": '"1"'},
            json={"role": "reviewer"},
        )
        assert upd.status_code == 200
        assert upd.json()["role"] == "reviewer"
        assert upd.json()["membership_version"] == 2

        # Stale If-Match on revoke -> 412.
        stale = await maya.delete(
            f"/api/v1/cases/{case_id}/members/{nisha_mem_id}",
            headers={"X-CSRF-Token": maya_csrf, "If-Match": '"1"'},
        )
        assert stale.status_code == 412

        # Valid revoke -> 204; Nisha immediately loses access to this case ONLY.
        revoked = await maya.delete(
            f"/api/v1/cases/{case_id}/members/{nisha_mem_id}",
            headers={"X-CSRF-Token": maya_csrf, "If-Match": '"2"'},
        )
        assert revoked.status_code == 204
        assert (await nisha.get(f"/api/v1/cases/{case_id}")).status_code == 404
        # Nisha's session remains valid for her other cases.
        assert (await nisha.get(f"/api/v1/cases/{CASE_UUIDS['A-ACQ-001']}")).status_code == 200
    finally:
        await maya.aclose()
        await nisha.aclose()


async def test_invitation_idempotency_single_use_expiry_and_email_mismatch(
    db_session: AsyncSession,
) -> None:
    maya, maya_csrf = await _login_client("maya@mehtarao.example")
    nisha, _ = await _login_client("nisha@mehtarao.example")
    try:
        case_id, _ = await _new_case(maya, maya_csrf)
        guest_email = f"guest-{uuid.uuid4().hex[:6]}@reviewer.example"
        idem_key = f"inv-{uuid.uuid4().hex}"

        # Missing Idempotency-Key -> 400.
        no_key = await maya.post(
            f"/api/v1/cases/{case_id}/invitations",
            headers={"X-CSRF-Token": maya_csrf},
            json={"email": guest_email, "case_role": "reviewer", "expires_in_hours": 48},
        )
        assert no_key.status_code == 400
        assert no_key.json()["error"]["code"] == "idempotency_key_required"

        # New external guest as editor -> 422.
        bad_role = await maya.post(
            f"/api/v1/cases/{case_id}/invitations",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"bad-{uuid.uuid4().hex}"},
            json={"email": guest_email, "case_role": "editor", "expires_in_hours": 48},
        )
        assert bad_role.status_code == 422

        # Create invitation -> 201 with one-time token.
        inv1 = await maya.post(
            f"/api/v1/cases/{case_id}/invitations",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": idem_key},
            json={"email": guest_email, "case_role": "reviewer", "expires_in_hours": 48},
        )
        assert inv1.status_code == 201
        raw_token = inv1.json()["token"]
        inv_id = inv1.json()["id"]

        # Exact replay -> 201 + Idempotent-Replay: true.
        replay = await maya.post(
            f"/api/v1/cases/{case_id}/invitations",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": idem_key},
            json={"email": guest_email, "case_role": "reviewer", "expires_in_hours": 48},
        )
        assert replay.status_code == 201
        assert replay.headers.get("idempotent-replay") == "true"
        assert replay.json()["id"] == inv_id

        # Same key, different body -> 422 idempotency_key_reuse.
        mismatch = await maya.post(
            f"/api/v1/cases/{case_id}/invitations",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": idem_key},
            json={"email": guest_email, "case_role": "reviewer", "expires_in_hours": 24},
        )
        assert mismatch.status_code == 422
        assert mismatch.json()["error"]["code"] == "idempotency_key_reuse"

        # List never exposes raw token.
        inv_list = await maya.get(f"/api/v1/cases/{case_id}/invitations")
        assert inv_list.status_code == 200
        assert "token" not in inv_list.json()["items"][0]

        # Logged-in Nisha redeeming another email's invite -> 403 email_mismatch.
        em_mismatch = await nisha.post(
            "/api/v1/invitations/redeem",
            json={"token": raw_token},
        )
        assert em_mismatch.status_code == 403
        assert em_mismatch.json()["error"]["code"] == "email_mismatch"

        # Public guest redeems token -> 200 + session cookie created.
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver"
        ) as guest_client:
            redeem = await guest_client.post(
                "/api/v1/invitations/redeem",
                json={
                    "token": raw_token,
                    "new_user": {
                        "display_name": "Invited Guest",
                        "password": "GuestStrongPassword!2027",
                    },
                },
            )
            assert redeem.status_code == 200
            assert redeem.json()["role"] == "reviewer"
            assert redeem.json()["csrf_token"]

            # Guest can now read only this case.
            me = await guest_client.get("/api/v1/auth/me")
            assert me.status_code == 200
            assert [m["case_id"] for m in me.json()["case_memberships"]] == [case_id]

            # Second redeem of same token -> 410 invitation_unavailable.
            reuse = await guest_client.post(
                "/api/v1/invitations/redeem",
                json={
                    "token": raw_token,
                    "new_user": {"display_name": "Again", "password": "GuestStrongPassword!2027"},
                },
            )
            assert reuse.status_code == 410
            assert reuse.json()["error"]["code"] == "invitation_unavailable"

        # Accepted invitation cannot be revoked -> 409 state_transition_invalid.
        rev_acc = await maya.delete(
            f"/api/v1/cases/{case_id}/invitations/{inv_id}",
            headers={"X-CSRF-Token": maya_csrf},
        )
        assert rev_acc.status_code == 409

        # Expired invitation returns uniform 410 invitation_unavailable.
        # Inserted directly with past timestamps because trigger freezes created_at/expires_at.
        exp_token = generate_opaque_token(32)
        past = datetime.now(UTC) - timedelta(hours=2)
        db_session.add(
            Invitation(
                id=uuid7(),
                case_id=uuid.UUID(case_id),
                firm_id=FIRM_UUIDS["FIRM-A"],
                invited_email=f"expired-{uuid.uuid4().hex[:6]}@reviewer.example",
                case_role="reviewer",
                token_hash=hash_token(exp_token),
                created_by=USER_UUIDS["A-PARTNER"],
                created_at=past - timedelta(hours=1),
                expires_at=past,
            )
        )
        await db_session.commit()

        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver"
        ) as exp_client:
            exp_resp = await exp_client.post(
                "/api/v1/invitations/redeem",
                json={
                    "token": exp_token,
                    "new_user": {"display_name": "Late", "password": "GuestStrongPassword!2027"},
                },
            )
            assert exp_resp.status_code == 410
            assert exp_resp.json()["error"]["code"] == "invitation_unavailable"
    finally:
        await maya.aclose()
        await nisha.aclose()
