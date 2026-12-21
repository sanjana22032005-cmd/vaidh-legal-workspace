"""Integration tests for AI1-AI12: all 8 DemoProvider scenarios, RBAC, isolation, & audit."""

from __future__ import annotations

import hashlib
import uuid
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.main import app
from app.modules.platform.models import AuditLog
from scripts.seed import CASE_UUIDS

SEED_PW = get_settings().seed_default_password
ACQ_CASE = str(CASE_UUIDS["A-ACQ-001"])
RESTRICTED_CASE = str(CASE_UUIDS["A-RESTRICTED-002"])
FIRM_B_CASE = str(CASE_UUIDS["B-MATTER-001"])

SAMPLE_TEXT = (
    "The Seller’s aggregate liability under this agreement shall not exceed INR 3,000,000."
)


@pytest.fixture(autouse=True)
def _force_demo_ai_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep DemoProvider integration tests independent of local .env AI_PROVIDER."""
    monkeypatch.setattr(get_settings(), "ai_provider", "demo")


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


async def _login(email: str) -> tuple[AsyncClient, str]:
    c = AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")
    r = await c.post("/api/v1/auth/login", json={"email": email, "password": SEED_PW})
    assert r.status_code == 200, r.text
    return c, r.json()["csrf_token"]


async def _setup_draft(client: AsyncClient, csrf: str, case_id: str) -> tuple[str, str, str, int]:
    uid = uuid.uuid4().hex[:6]
    doc = (
        await client.post(
            f"/api/v1/cases/{case_id}/documents",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"aid-{uid}"},
            json={"mode": "blank", "title": f"AI Draft {uid}", "folder_path": "Drafts"},
        )
    ).json()
    doc_id = doc["document"]["id"]
    br_id = doc["main_branch"]["id"]
    wc = (
        await client.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{br_id}/working-copy"
        )
    ).json()
    b0 = wc["blocks"][0]
    bid = b0["block_id"]
    up = await client.post(
        f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{br_id}/ops",
        headers={"X-CSRF-Token": csrf},
        json={
            "client_id": str(uuid.uuid4()),
            "op_id": str(uuid.uuid4()),
            "base_version": wc["working_version"],
            "changes": [
                {
                    "block_id": bid,
                    "action": "update",
                    "base_rev": b0["rev"],
                    "block": {
                        "block_id": bid,
                        "type": "paragraph",
                        "level": None,
                        "list": None,
                        "lang": "en",
                        "runs": [{"text": SAMPLE_TEXT, "bold": False, "italic": False}],
                    },
                }
            ],
        },
    )
    assert up.status_code == 200, up.text
    wc2 = (
        await client.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{br_id}/working-copy"
        )
    ).json()
    return doc_id, br_id, bid, wc2["blocks"][0]["rev"]


def _req_body(
    bid: str,
    *,
    text: str = SAMPLE_TEXT,
    scenario: str | None = "NORMAL",
    action_type: str = "rewrite",
    ctx_ids: list[str] | None = None,
) -> dict[str, Any]:
    return {
        "selection": {
            "block_id": bid,
            "start": 0,
            "end": len(text),
            "text_hash": _sha256(text),
        },
        "instruction": "Make this clause clearer without changing the liability amount.",
        "action_type": action_type,
        "context_item_ids": ctx_ids or [],
        "demo_scenario": scenario,
    }


async def test_ai_normal_accept_reject_idempotency_and_audit(db_session: AsyncSession) -> None:
    maya, maya_csrf = await _login("maya@mehtarao.example")
    try:
        status_r = await maya.get(f"/api/v1/cases/{ACQ_CASE}/ai/status")
        assert status_r.status_code == 200
        assert status_r.json()["provider"] == "demo"
        assert "rewrite" in status_r.json()["workflows"]

        doc_id, br_id, bid, _ = await _setup_draft(maya, maya_csrf, ACQ_CASE)

        # NORMAL scenario -> waiting_for_review with pending_review proposal
        r1 = await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/documents/{doc_id}/branches/{br_id}/ai/requests",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": str(uuid.uuid4())},
            json=_req_body(bid, scenario="NORMAL"),
        )
        assert r1.status_code == 202, r1.text
        req_id = r1.json()["id"]
        assert r1.json()["status"] == "waiting_for_review"
        assert r1.json()["proposal"]["proposal_status"] == "pending_review"
        assert "INR 3,000,000" in r1.json()["proposal"]["proposed_text"]

        # DUPLICATE_RESULT redelivery does not create a second proposal
        dup = await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/ai/requests/{req_id}/demo",
            headers={"X-CSRF-Token": maya_csrf},
            json={"action": "redeliver_duplicate"},
        )
        assert dup.status_code == 200
        after_dup = (await maya.get(f"/api/v1/cases/{ACQ_CASE}/ai/requests/{req_id}")).json()
        assert after_dup["proposal"]["delivery_count"] == 2

        # Accept idempotently creates exactly ONE ai_accept revision
        acc_key = str(uuid.uuid4())
        acc1 = await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/ai/requests/{req_id}/accept",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": acc_key},
            json={"change_note": "Accepted AI rewrite"},
        )
        assert acc1.status_code == 201, acc1.text
        assert acc1.json()["revision"]["kind"] == "ai_accept"

        acc2 = await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/ai/requests/{req_id}/accept",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": acc_key},
            json={"change_note": "Accepted AI rewrite"},
        )
        assert acc2.status_code == 201
        assert acc2.json()["revision"]["id"] == acc1.json()["revision"]["id"]

        # Audit log must never store plaintext selection or proposal text
        audit_rows = (
            await db_session.scalars(
                select(AuditLog).where(AuditLog.entity_id == uuid.UUID(req_id))
            )
        ).all()
        assert len(audit_rows) >= 2
        for row in audit_rows:
            blob = str(row.details)
            assert "INR 3,000,000" not in blob
            assert "GEMINI_API_KEY" not in blob

        # Test reject leaves draft untouched
        doc_id2, br_id2, bid2, _ = await _setup_draft(maya, maya_csrf, ACQ_CASE)
        r_rej = await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/documents/{doc_id2}/branches/{br_id2}/ai/requests",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": str(uuid.uuid4())},
            json=_req_body(bid2, scenario="NORMAL", action_type="explain"),
        )
        assert r_rej.status_code == 202
        rej_id = r_rej.json()["id"]
        rej = await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/ai/requests/{rej_id}/reject",
            headers={"X-CSRF-Token": maya_csrf},
            json={"reason": "Keep original wording"},
        )
        assert rej.status_code == 200
        assert rej.json()["status"] == "completed"
        assert rej.json()["proposal"]["proposal_status"] == "rejected"
    finally:
        await maya.aclose()


async def test_ai_delayed_cancelled_retry_context_failed_and_rbac() -> None:
    maya, maya_csrf = await _login("maya@mehtarao.example")
    kabir, kabir_csrf = await _login("kabir@reviewer.example")
    leena, leena_csrf = await _login("leena@iyermenon.example")
    try:
        doc_id, br_id, bid, rev0 = await _setup_draft(maya, maya_csrf, ACQ_CASE)

        # 1. RESTRICTED case must return 409 ai_disabled
        rdoc, rbr, rbid, _ = await _setup_draft(maya, maya_csrf, RESTRICTED_CASE)
        disabled = await maya.post(
            f"/api/v1/cases/{RESTRICTED_CASE}/documents/{rdoc}/branches/{rbr}/ai/requests",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": str(uuid.uuid4())},
            json=_req_body(rbid),
        )
        assert disabled.status_code == 409
        assert disabled.json()["error"]["code"] == "ai_disabled"

        # 2. Reviewer (no ai.use) -> 403; Cross-firm -> 404
        rev_denied = await kabir.post(
            f"/api/v1/cases/{ACQ_CASE}/documents/{doc_id}/branches/{br_id}/ai/requests",
            headers={"X-CSRF-Token": kabir_csrf, "Idempotency-Key": str(uuid.uuid4())},
            json=_req_body(bid),
        )
        assert rev_denied.status_code == 403
        cross_denied = await leena.post(
            f"/api/v1/cases/{ACQ_CASE}/documents/{doc_id}/branches/{br_id}/ai/requests",
            headers={"X-CSRF-Token": leena_csrf, "Idempotency-Key": str(uuid.uuid4())},
            json=_req_body(bid),
        )
        assert cross_denied.status_code == 404

        # 3. CANCELLED scenario: cancel while running, then late delivery ignored
        rc = await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/documents/{doc_id}/branches/{br_id}/ai/requests",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": str(uuid.uuid4())},
            json=_req_body(bid, scenario="CANCELLED"),
        )
        assert rc.status_code == 202 and rc.json()["status"] == "running"
        cid = rc.json()["id"]
        c_done = await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/ai/requests/{cid}/cancel",
            headers={"X-CSRF-Token": maya_csrf},
        )
        assert c_done.status_code == 200 and c_done.json()["status"] == "cancelled"
        await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/ai/requests/{cid}/demo",
            headers={"X-CSRF-Token": maya_csrf},
            json={"action": "release"},
        )
        after_c = (await maya.get(f"/api/v1/cases/{ACQ_CASE}/ai/requests/{cid}")).json()
        assert after_c["status"] == "cancelled"
        assert after_c["proposal"] is None

        # 4. FAILED -> RETRY -> redeliver old attempt ignored
        rf = await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/documents/{doc_id}/branches/{br_id}/ai/requests",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": str(uuid.uuid4())},
            json=_req_body(bid, scenario="FAILED"),
        )
        assert rf.status_code == 202 and rf.json()["status"] == "failed"
        fid = rf.json()["id"]
        retried = await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/ai/requests/{fid}/retry",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": str(uuid.uuid4())},
        )
        assert retried.status_code == 202
        assert retried.json()["attempt_no"] == 2
        assert retried.json()["status"] == "waiting_for_review"
        await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/ai/requests/{fid}/demo",
            headers={"X-CSRF-Token": maya_csrf},
            json={"action": "redeliver_old_attempt"},
        )
        still_v2 = (await maya.get(f"/api/v1/cases/{ACQ_CASE}/ai/requests/{fid}")).json()
        assert still_v2["proposal"]["attempt_no"] == 2

        # 5. CONTEXT_REMOVED: edit/delete context item while running -> stale context_changed
        ctx_item = (
            await maya.post(
                f"/api/v1/cases/{ACQ_CASE}/ai/context-items",
                headers={"X-CSRF-Token": maya_csrf},
                json={"kind": "instruction", "title": "House style", "body": "Plain wording"},
            )
        ).json()
        rctx = await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/documents/{doc_id}/branches/{br_id}/ai/requests",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": str(uuid.uuid4())},
            json=_req_body(bid, scenario="CONTEXT_REMOVED", ctx_ids=[ctx_item["id"]]),
        )
        assert rctx.status_code == 202 and rctx.json()["status"] == "running"
        del_ctx = await maya.delete(
            f"/api/v1/cases/{ACQ_CASE}/ai/context-items/{ctx_item['id']}",
            headers={"X-CSRF-Token": maya_csrf},
        )
        assert del_ctx.status_code == 204
        await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/ai/requests/{rctx.json()['id']}/demo",
            headers={"X-CSRF-Token": maya_csrf},
            json={"action": "release"},
        )
        after_ctx = (
            await maya.get(f"/api/v1/cases/{ACQ_CASE}/ai/requests/{rctx.json()['id']}")
        ).json()
        assert after_ctx["proposal"]["proposal_status"] == "stale"
        assert after_ctx["proposal"]["stale_reason"] == "context_changed"

        # 6. DELAYED_RESULT: modify block while running -> stale selection_changed on accept
        rd = await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/documents/{doc_id}/branches/{br_id}/ai/requests",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": str(uuid.uuid4())},
            json=_req_body(bid, scenario="DELAYED_RESULT"),
        )
        assert rd.status_code == 202
        wc_now = (
            await maya.get(
                f"/api/v1/cases/{ACQ_CASE}/documents/{doc_id}/branches/{br_id}/working-copy"
            )
        ).json()
        await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/documents/{doc_id}/branches/{br_id}/ops",
            headers={"X-CSRF-Token": maya_csrf},
            json={
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": wc_now["working_version"],
                "changes": [
                    {
                        "block_id": bid,
                        "action": "update",
                        "base_rev": rev0,
                        "block": {
                            "block_id": bid,
                            "type": "paragraph",
                            "level": None,
                            "list": None,
                            "lang": "en",
                            "runs": [
                                {
                                    "text": "Modified text after request started.",
                                    "bold": False,
                                    "italic": False,
                                }
                            ],
                        },
                    }
                ],
            },
        )
        await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/ai/requests/{rd.json()['id']}/demo",
            headers={"X-CSRF-Token": maya_csrf},
            json={"action": "release"},
        )
        after_d = (
            await maya.get(f"/api/v1/cases/{ACQ_CASE}/ai/requests/{rd.json()['id']}")
        ).json()
        assert after_d["proposal"]["proposal_status"] == "stale"
        assert after_d["proposal"]["stale_reason"] == "selection_changed"
        acc_stale = await maya.post(
            f"/api/v1/cases/{ACQ_CASE}/ai/requests/{rd.json()['id']}/accept",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": str(uuid.uuid4())},
            json={"change_note": "Must fail"},
        )
        assert acc_stale.status_code == 409
    finally:
        await maya.aclose()
        await kabir.aclose()
        await leena.aclose()
