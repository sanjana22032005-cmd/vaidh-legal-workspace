"""Integration tests for X1-X4, V1-V9, LCA, stale approval, concurrency, and rollback."""

from __future__ import annotations

import asyncio
import uuid
from unittest.mock import patch

from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.db import get_session_factory
from app.main import app
from app.modules.documents.models import Revision
from app.modules.merge.models import Approval, ReviewRequest
from scripts.seed import CASE_UUIDS

SEED_PW = get_settings().seed_default_password
CASE_FIRM_B = str(CASE_UUIDS["B-MATTER-001"])


async def _login(email: str) -> tuple[AsyncClient, str]:
    c = AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")
    r = await c.post("/api/v1/auth/login", json={"email": email, "password": SEED_PW})
    assert r.status_code == 200, r.text
    return c, r.json()["csrf_token"]


async def _create_case(maya: AsyncClient, csrf: str, tag: str) -> str:
    r = await maya.post(
        "/api/v1/cases",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"mc-{tag}"},
        json={
            "client_name": "Merge Client",
            "external_ref": f"MRG-{tag}",
            "name": f"Merge Case {tag}",
            "restricted": False,
        },
    )
    assert r.status_code == 201, r.text
    case_id = r.json()["id"]
    for email, role in (
        ("arjun@mehtarao.example", "editor"),
        ("nisha@mehtarao.example", "editor"),
        ("kabir@reviewer.example", "reviewer"),
    ):
        m = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": csrf},
            json={"user_email": email, "role": role},
        )
        assert m.status_code == 201, m.text
    return case_id


def _para(bid: str, text: str) -> dict:
    return {
        "block_id": bid,
        "type": "paragraph",
        "level": None,
        "list": None,
        "lang": "en",
        "runs": [{"text": text, "bold": False, "italic": False}],
    }


async def _edit_and_save(
    client: AsyncClient,
    csrf: str,
    case_id: str,
    doc_id: str,
    branch_id: str,
    changes: list[dict],
    note: str,
) -> dict:
    wc = (
        await client.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{branch_id}/working-copy"
        )
    ).json()
    op = await client.post(
        f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{branch_id}/ops",
        headers={"X-CSRF-Token": csrf},
        json={
            "client_id": str(uuid.uuid4()),
            "op_id": str(uuid.uuid4()),
            "base_version": wc["working_version"],
            "changes": changes,
        },
    )
    assert op.status_code == 200, op.text
    assert op.json()["status"] == "applied", op.text
    save = await client.post(
        f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{branch_id}/revisions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"sv-{uuid.uuid4().hex}"},
        json={"change_note": note, "expected_head_version": wc["branch"]["head_version"]},
    )
    assert save.status_code == 201, save.text
    return save.json()


async def _setup_conflicting_branches(
    maya: AsyncClient, maya_csrf: str, arjun: AsyncClient, arjun_csrf: str, case_id: str
) -> dict:
    uid = uuid.uuid4().hex[:6]
    doc = (
        await maya.post(
            f"/api/v1/cases/{case_id}/documents",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"d-{uid}"},
            json={"mode": "blank", "title": f"MergeDoc {uid}", "folder_path": "Drafts"},
        )
    ).json()
    doc_id = doc["document"]["id"]
    main_id = doc["main_branch"]["id"]
    wc = (
        await maya.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{main_id}/working-copy"
        )
    ).json()
    b0_id = wc["blocks"][0]["block_id"]
    b1_id = str(uuid.uuid4())
    # Save base revision with two blocks.
    base_save = await _edit_and_save(
        maya,
        maya_csrf,
        case_id,
        doc_id,
        main_id,
        [
            {
                "block_id": b0_id,
                "action": "update",
                "base_rev": wc["blocks"][0]["rev"],
                "block": _para(b0_id, "Liability cap INR 3,000,000."),
            },
            {
                "block_id": b1_id,
                "action": "insert",
                "base_rev": 0,
                "after_block_id": b0_id,
                "block": _para(b1_id, "Notice period undecided."),
            },
        ],
        "Base clauses",
    )
    base_rev_id = base_save["revision"]["id"]
    base_hash = base_save["revision"]["content_hash"]

    # Create source branch from base.
    src_br = (
        await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"br-{uid}"},
            json={"name": f"proposal-{uid}", "from_revision_id": base_rev_id},
        )
    ).json()
    src_id = src_br["id"]

    # Edit b0 on main (left) and b0+b1 on proposal (right) -> conflict on b0!
    wc_l = (
        await maya.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{main_id}/working-copy"
        )
    ).json()
    b0_l = next(b for b in wc_l["blocks"] if b["block_id"] == b0_id)
    left_save = await _edit_and_save(
        maya,
        maya_csrf,
        case_id,
        doc_id,
        main_id,
        [
            {
                "block_id": b0_id,
                "action": "update",
                "base_rev": b0_l["rev"],
                "block": _para(b0_id, "Liability cap INR 4,000,000."),
            }
        ],
        "Target cap update",
    )

    wc_r = (
        await arjun.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{src_id}/working-copy"
        )
    ).json()
    b0_r = next(b for b in wc_r["blocks"] if b["block_id"] == b0_id)
    b1_r = next(b for b in wc_r["blocks"] if b["block_id"] == b1_id)
    right_save = await _edit_and_save(
        arjun,
        arjun_csrf,
        case_id,
        doc_id,
        src_id,
        [
            {
                "block_id": b0_id,
                "action": "update",
                "base_rev": b0_r["rev"],
                "block": _para(b0_id, "Liability cap INR 5,000,000."),
            },
            {
                "block_id": b1_id,
                "action": "update",
                "base_rev": b1_r["rev"],
                "block": _para(b1_id, "Notice period 30 calendar days."),
            },
        ],
        "Source proposal",
    )

    return {
        "doc_id": doc_id,
        "main_id": main_id,
        "src_id": src_id,
        "b0_id": b0_id,
        "b1_id": b1_id,
        "base_rev_id": base_rev_id,
        "base_hash": base_hash,
        "left_save": left_save,
        "right_save": right_save,
    }


async def test_full_review_merge_comments_history_and_isolation(
    db_session: AsyncSession,
) -> None:
    maya, maya_csrf = await _login("maya@mehtarao.example")
    arjun, arjun_csrf = await _login("arjun@mehtarao.example")
    nisha, nisha_csrf = await _login("nisha@mehtarao.example")
    kabir, kabir_csrf = await _login("kabir@reviewer.example")
    leena, _ = await _login("leena@iyermenon.example")
    try:
        uid = uuid.uuid4().hex[:6]
        case_id = await _create_case(maya, maya_csrf, f"full-{uid}")
        s = await _setup_conflicting_branches(maya, maya_csrf, arjun, arjun_csrf, case_id)
        doc_id, main_id, src_id = s["doc_id"], s["main_id"], s["src_id"]
        left_rev_id = s["left_save"]["revision"]["id"]
        right_rev_id = s["right_save"]["revision"]["id"]

        # X1: Diff works; from==to -> 422.
        assert (
            await maya.get(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/diff?from={left_rev_id}&to={left_rev_id}"
            )
        ).status_code == 422
        diff = await maya.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/diff?from={s['base_rev_id']}&to={right_rev_id}"
        )
        assert diff.status_code == 200
        assert diff.json()["summary"]["modified"] == 2

        # Add an open comment on source branch to verify carry-over on merge.
        cm = await kabir.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{src_id}/comments",
            headers={"X-CSRF-Token": kabir_csrf, "Idempotency-Key": f"cm-{uid}"},
            json={
                "anchor_revision_id": right_rev_id,
                "block_id": s["b0_id"],
                "body": "Please confirm INR cap with client.",
            },
        )
        assert cm.status_code == 201, cm.text
        src_cm_id = cm.json()["id"]

        # V1: Create review request (Arjun); duplicate returns 409 review_already_open.
        rv_create = await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"rv-{uid}"},
            json={
                "title": "Liability cap merge",
                "description": "Compare proposal with main",
                "target_branch_id": main_id,
                "source_branch_id": src_id,
            },
        )
        assert rv_create.status_code == 201, rv_create.text
        rv_id = rv_create.json()["id"]

        rv_dup = await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"rvdup-{uid}"},
            json={
                "title": "Dup",
                "target_branch_id": main_id,
                "source_branch_id": src_id,
            },
        )
        assert rv_dup.status_code == 409
        assert rv_dup.json()["error"]["code"] == "review_already_open"

        # V4: Submit review (draft -> in_review).
        sub = await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/submit",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"expected_state_version": 1, "note": "Ready for review"},
        )
        assert sub.status_code == 200 and sub.json()["state"] == "in_review"

        # V5: Arjun (own request) cannot request changes -> 403; Nisha can -> changes_requested.
        self_rc = await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/request-changes",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"expected_state_version": 2, "reason": "Self reject"},
        )
        assert self_rc.status_code == 403

        rc = await nisha.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/request-changes",
            headers={"X-CSRF-Token": nisha_csrf},
            json={"expected_state_version": 2, "reason": "Verify cap figure"},
        )
        assert rc.status_code == 200 and rc.json()["state"] == "changes_requested"

        resub = await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/submit",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"expected_state_version": 3, "note": "Verified"},
        )
        assert resub.status_code == 200 and resub.json()["state"] == "in_review"

        # X2: Create merge preview (returns 201, repeat returns 200 same row).
        pv1 = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews",
            headers={"X-CSRF-Token": maya_csrf},
            json={},
        )
        assert pv1.status_code == 201, pv1.text
        pv_id = pv1.json()["preview"]["id"]
        assert pv1.json()["preview"]["is_complete"] is False
        assert len(pv1.json()["preview"]["conflicts"]) == 1
        conflict_id = pv1.json()["preview"]["conflicts"][0]["conflict_id"]

        pv_same = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews",
            headers={"X-CSRF-Token": maya_csrf},
            json={},
        )
        assert pv_same.status_code == 200
        assert pv_same.json()["preview"]["id"] == pv_id

        # V6: Unresolved conflict prevents approval -> 409 conflicts_unresolved.
        unres_app = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"appu-{uid}"},
            json={
                "expected_state_version": 4,
                "preview_id": pv_id,
                "resolution_version": 0,
                "left_revision_id": left_rev_id,
                "right_revision_id": right_rev_id,
                "base_revision_id": s["base_rev_id"],
                "result_hash": "0" * 64,
            },
        )
        assert unres_app.status_code == 409
        assert unres_app.json()["error"]["code"] == "conflicts_unresolved"

        # X4: Empty reason rejected (422); valid custom resolution records retained comment.
        bad_res = await arjun.put(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews/{pv_id}/resolutions",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"rb-{uid}"},
            json={
                "expected_resolution_version": 0,
                "resolutions": [
                    {"conflict_id": conflict_id, "choice": "take_left", "reason": "   "}
                ],
            },
        )
        assert bad_res.status_code == 422

        ok_res = await arjun.put(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews/{pv_id}/resolutions",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"ro-{uid}"},
            json={
                "expected_resolution_version": 0,
                "resolutions": [
                    {
                        "conflict_id": conflict_id,
                        "choice": "custom",
                        "chosen_block": _para(s["b0_id"], "Liability cap INR 4,500,000."),
                        "reason": "Compromise agreed by counsel.",
                    }
                ],
            },
        )
        assert ok_res.status_code == 200, ok_res.text
        assert src_cm_id in ok_res.json()["retained_comment_ids"]
        assert ok_res.json()["preview"]["is_complete"] is True
        result_hash = ok_res.json()["preview"]["result_hash"]

        # V6: Editor & Reviewer cannot approve (403).
        for bad_c, bad_csrf in ((arjun, arjun_csrf), (kabir, kabir_csrf)):
            r_forb = await bad_c.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals",
                headers={"X-CSRF-Token": bad_csrf, "Idempotency-Key": f"fb-{uuid.uuid4().hex}"},
                json={
                    "expected_state_version": 4,
                    "preview_id": pv_id,
                    "resolution_version": 1,
                    "left_revision_id": left_rev_id,
                    "right_revision_id": right_rev_id,
                    "base_revision_id": s["base_rev_id"],
                    "result_hash": result_hash,
                },
            )
            assert r_forb.status_code == 403

        # V6: Partner approves exact preview -> approved.
        app_ok = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"app1-{uid}"},
            json={
                "expected_state_version": 4,
                "preview_id": pv_id,
                "resolution_version": 1,
                "left_revision_id": left_rev_id,
                "right_revision_id": right_rev_id,
                "base_revision_id": s["base_rev_id"],
                "result_hash": result_hash,
                "comment": "Looks good.",
            },
        )
        assert app_ok.status_code == 201, app_ok.text
        approval1_id = app_ok.json()["approval"]["id"]
        assert app_ok.json()["review"]["state"] == "approved"

        # Editing resolution supersedes active approval and returns review to in_review!
        re_res = await arjun.put(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews/{pv_id}/resolutions",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"ro2-{uid}"},
            json={
                "expected_resolution_version": 1,
                "resolutions": [
                    {
                        "conflict_id": conflict_id,
                        "choice": "custom",
                        "chosen_block": _para(s["b0_id"], "Liability cap INR 4,250,000."),
                        "reason": "Final agreed amount.",
                    }
                ],
            },
        )
        assert re_res.status_code == 200
        assert re_res.json()["invalidated_approval_id"] == approval1_id
        assert re_res.json()["review"]["state"] == "in_review"
        final_hash = re_res.json()["preview"]["result_hash"]

        # Re-approve with updated resolution_version=2, then revoke (V7), then re-approve.
        app2 = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"app2-{uid}"},
            json={
                "expected_state_version": 6,
                "preview_id": pv_id,
                "resolution_version": 2,
                "left_revision_id": left_rev_id,
                "right_revision_id": right_rev_id,
                "base_revision_id": s["base_rev_id"],
                "result_hash": final_hash,
            },
        )
        assert app2.status_code == 201, app2.text
        app2_id = app2.json()["approval"]["id"]

        rev_app = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals/{app2_id}/revoke",
            headers={"X-CSRF-Token": maya_csrf},
            json={"expected_state_version": 7, "reason": "Double-checking"},
        )
        assert rev_app.status_code == 200
        assert rev_app.json()["approval"]["status"] == "revoked"
        assert rev_app.json()["review"]["state"] == "in_review"

        # Save a new resolution version (v3) before re-approving
        # (UNIQUE (preview_id, resolution_version, approved_by) prevents duplicate approval rows).
        res_v3 = await maya.put(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}"
            f"/previews/{pv_id}/resolutions",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"ro3-{uid}"},
            json={
                "expected_resolution_version": 2,
                "resolutions": [
                    {
                        "conflict_id": conflict_id,
                        "choice": "custom",
                        "chosen_block": _para(s["b0_id"], "Liability cap INR 4,250,000."),
                        "reason": "Confirmed after double-check.",
                    }
                ],
            },
        )
        assert res_v3.status_code == 200
        final_hash = res_v3.json()["preview"]["result_hash"]

        app3 = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"app3-{uid}"},
            json={
                "expected_state_version": 8,
                "preview_id": pv_id,
                "resolution_version": 3,
                "left_revision_id": left_rev_id,
                "right_revision_id": right_rev_id,
                "base_revision_id": s["base_rev_id"],
                "result_hash": final_hash,
            },
        )
        assert app3.status_code == 201, app3.text
        app3_id = app3.json()["approval"]["id"]

        # V8: Atomic merge execution + exact replay.
        m_key = f"merge-{uid}"
        merge_resp = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/merge",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": m_key},
            json={
                "approval_id": app3_id,
                "expected_state_version": 9,
                "expected_target_head_version": s["left_save"]["branch"]["head_version"],
                "expected_source_head_version": s["right_save"]["branch"]["head_version"],
            },
        )
        assert merge_resp.status_code == 201, merge_resp.text
        m_data = merge_resp.json()
        assert m_data["review"]["state"] == "merged"
        assert m_data["merge_revision"]["content_hash"] == final_hash
        assert len(m_data["carried_comment_ids"]) == 1

        # Exact replay returns 200 Idempotent-Replay: true.
        m_replay = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/merge",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": m_key},
            json={
                "approval_id": app3_id,
                "expected_state_version": 9,
                "expected_target_head_version": s["left_save"]["branch"]["head_version"],
                "expected_source_head_version": s["right_save"]["branch"]["head_version"],
            },
        )
        assert m_replay.status_code == 200
        assert m_replay.headers.get("Idempotent-Replay") == "true"

        # Different key on merged review returns 409 already_merged.
        m_dup = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/merge",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"mdup-{uid}"},
            json={
                "approval_id": app3_id,
                "expected_state_version": 9,
                "expected_target_head_version": s["left_save"]["branch"]["head_version"],
                "expected_source_head_version": s["right_save"]["branch"]["head_version"],
            },
        )
        assert m_dup.status_code == 409
        assert m_dup.json()["error"]["code"] == "already_merged"

        # Base revision hash unchanged (immutable!).
        orig_base = await maya.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/revisions/{s['base_rev_id']}"
        )
        assert orig_base.json()["content_hash"] == s["base_hash"]

        # V9: History includes user + system transitions.
        hist = await maya.get(f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/history")
        assert hist.status_code == 200
        assert any(
            i["actor"]["kind"] == "system" and i["cause"] == "result_changed"
            for i in hist.json()["items"]
        )

        # Cross-firm gets uniform 404.
        assert (
            await leena.get(f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}")
        ).status_code == 404
    finally:
        for c in (maya, arjun, nisha, kabir, leena):
            await c.aclose()


async def test_stale_approval_on_head_move_and_concurrent_merge_and_rollback(
    db_session: AsyncSession,
) -> None:
    maya, maya_csrf = await _login("maya@mehtarao.example")
    arjun, arjun_csrf = await _login("arjun@mehtarao.example")
    try:
        uid = uuid.uuid4().hex[:6]
        case_id = await _create_case(maya, maya_csrf, f"conc-{uid}")
        s = await _setup_conflicting_branches(maya, maya_csrf, arjun, arjun_csrf, case_id)
        doc_id, main_id, src_id = s["doc_id"], s["main_id"], s["src_id"]
        left_rev_id = s["left_save"]["revision"]["id"]
        right_rev_id = s["right_save"]["revision"]["id"]

        # Create review, submit, preview, resolve, approve.
        rv = (
            await arjun.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews",
                headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"rv-{uid}"},
                json={
                    "title": "Race test",
                    "target_branch_id": main_id,
                    "source_branch_id": src_id,
                },
            )
        ).json()
        rv_id = rv["id"]
        await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/submit",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"expected_state_version": 1},
        )
        pv = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews",
                headers={"X-CSRF-Token": maya_csrf},
                json={},
            )
        ).json()["preview"]
        cid = pv["conflicts"][0]["conflict_id"]
        res = (
            await maya.put(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews/{pv['id']}/resolutions",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"res-{uid}"},
                json={
                    "expected_resolution_version": 0,
                    "resolutions": [
                        {"conflict_id": cid, "choice": "take_right", "reason": "Accept proposal"}
                    ],
                },
            )
        ).json()
        rhash = res["preview"]["result_hash"]
        app_resp = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"ap-{uid}"},
                json={
                    "expected_state_version": 2,
                    "preview_id": pv["id"],
                    "resolution_version": 1,
                    "left_revision_id": left_rev_id,
                    "right_revision_id": right_rev_id,
                    "base_revision_id": s["base_rev_id"],
                    "result_hash": rhash,
                },
            )
        ).json()
        approval_id = app_resp["approval"]["id"]

        # Inject a failure during merge write -> full rollback, branch & review untouched!
        with patch("app.modules.merge.service.write_audit_event", side_effect=RuntimeError("boom")):
            try:
                await maya.post(
                    f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/merge",
                    headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"rbk-{uid}"},
                    json={
                        "approval_id": approval_id,
                        "expected_state_version": 3,
                        "expected_target_head_version": s["left_save"]["branch"]["head_version"],
                        "expected_source_head_version": s["right_save"]["branch"]["head_version"],
                    },
                )
            except RuntimeError:
                pass

        async with get_session_factory()() as check_sess:
            rv_row = await check_sess.get(ReviewRequest, uuid.UUID(rv_id))
            ap_row = await check_sess.get(Approval, uuid.UUID(approval_id))
            assert rv_row is not None and rv_row.state == "approved"
            assert ap_row is not None and ap_row.status == "active"

        # Two concurrent merge requests with different keys -> only ONE wins!
        merge_payload = {
            "approval_id": approval_id,
            "expected_state_version": 3,
            "expected_target_head_version": s["left_save"]["branch"]["head_version"],
            "expected_source_head_version": s["right_save"]["branch"]["head_version"],
        }
        r1, r2 = await asyncio.gather(
            maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/merge",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"c1-{uid}"},
                json=merge_payload,
            ),
            maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/merge",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"c2-{uid}"},
                json=merge_payload,
            ),
        )
        statuses = sorted([r1.status_code, r2.status_code])
        assert statuses == [201, 409], (r1.text, r2.text)

        async with get_session_factory()() as check_sess:
            merge_revs = (
                await check_sess.scalars(
                    select(Revision).where(
                        Revision.document_id == uuid.UUID(doc_id),
                        Revision.kind == "merge",
                    )
                )
            ).all()
            assert len(merge_revs) == 1
    finally:
        await maya.aclose()
        await arjun.aclose()


async def test_merge_base_ambiguous_crisscross_stopped_without_preview() -> None:
    """Criss-cross DAG with two common ancestors must return 409 merge_base_ambiguous."""
    maya, maya_csrf = await _login("maya@mehtarao.example")
    arjun, arjun_csrf = await _login("arjun@mehtarao.example")
    try:
        uid = uuid.uuid4().hex[:6]
        case_id = await _create_case(maya, maya_csrf, f"cc-{uid}")
        doc = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"d-{uid}"},
                json={"mode": "blank", "title": f"CrissCross {uid}", "folder_path": "Drafts"},
            )
        ).json()
        doc_id = doc["document"]["id"]
        main_id = doc["main_branch"]["id"]
        init_rev_id = doc["initial_revision"]["id"]
        wc = (
            await maya.get(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{main_id}/working-copy"
            )
        ).json()
        b0_id = wc["blocks"][0]["block_id"]

        # Branch B from init.
        br_b = (
            await arjun.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/branches",
                headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"bb-{uid}"},
                json={"name": f"branch-b-{uid}", "from_revision_id": init_rev_id},
            )
        ).json()
        br_b_id = br_b["id"]

        # Commit A1 on main, B1 on branch-b.
        a1 = await _edit_and_save(
            maya,
            maya_csrf,
            case_id,
            doc_id,
            main_id,
            [
                {
                    "block_id": b0_id,
                    "action": "update",
                    "base_rev": wc["blocks"][0]["rev"],
                    "block": _para(b0_id, "A1 text"),
                }
            ],
            "A1",
        )
        b_add = str(uuid.uuid4())
        b1 = await _edit_and_save(
            arjun,
            arjun_csrf,
            case_id,
            doc_id,
            br_b_id,
            [
                {
                    "block_id": b_add,
                    "action": "insert",
                    "base_rev": 0,
                    "after_block_id": b0_id,
                    "block": _para(b_add, "B1 text"),
                }
            ],
            "B1",
        )

        # Create temp branch B2 from A1 and merge B1 into B2 (so B2 descends from both A1 & B1)
        # while creating A2 from B1 and merging A1 into A2 -> classic criss-cross!
        # Simpler: directly insert two merge revisions in DB? No, verify via real DAG insert
        # Using revisions API: merge B1 -> main gives M_AB; branch from B1 & merge A1 -> M_BA.
        rv1 = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"rv1-{uid}"},
                json={"title": "M_AB", "target_branch_id": main_id, "source_branch_id": br_b_id},
            )
        ).json()
        await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv1['id']}/submit",
            headers={"X-CSRF-Token": maya_csrf},
            json={"expected_state_version": 1},
        )
        pv1 = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv1['id']}/previews",
                headers={"X-CSRF-Token": maya_csrf},
                json={},
            )
        ).json()["preview"]
        ap1 = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv1['id']}/approvals",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"ap1-{uid}"},
                json={
                    "expected_state_version": 2,
                    "preview_id": pv1["id"],
                    "resolution_version": 0,
                    "left_revision_id": a1["revision"]["id"],
                    "right_revision_id": b1["revision"]["id"],
                    "base_revision_id": init_rev_id,
                    "result_hash": pv1["result_hash"],
                },
            )
        ).json()
        await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv1['id']}/merge",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"mg1-{uid}"},
            json={
                "approval_id": ap1["approval"]["id"],
                "expected_state_version": 3,
                "expected_target_head_version": a1["branch"]["head_version"],
                "expected_source_head_version": b1["branch"]["head_version"],
            },
        )

        # Now branch br_c from A1, and merge B1 -> br_c? No, A1 and B1 already merged into main;
        # branch br_c from B1 and review br_c <- br_a1 (branched from A1) to create M_BA!
        br_a1 = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/branches",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"ba1-{uid}"},
                json={"name": f"branch-a1-{uid}", "from_revision_id": a1["revision"]["id"]},
            )
        ).json()
        rv2 = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"rv2-{uid}"},
                json={
                    "title": "M_BA",
                    "target_branch_id": br_b_id,
                    "source_branch_id": br_a1["id"],
                },
            )
        ).json()
        await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv2['id']}/submit",
            headers={"X-CSRF-Token": maya_csrf},
            json={"expected_state_version": 1},
        )
        pv2 = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv2['id']}/previews",
                headers={"X-CSRF-Token": maya_csrf},
                json={},
            )
        ).json()["preview"]
        ap2 = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv2['id']}/approvals",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"ap2-{uid}"},
                json={
                    "expected_state_version": 2,
                    "preview_id": pv2["id"],
                    "resolution_version": 0,
                    "left_revision_id": b1["revision"]["id"],
                    "right_revision_id": a1["revision"]["id"],
                    "base_revision_id": init_rev_id,
                    "result_hash": pv2["result_hash"],
                },
            )
        ).json()
        await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv2['id']}/merge",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"mg2-{uid}"},
            json={
                "approval_id": ap2["approval"]["id"],
                "expected_state_version": 3,
                "expected_target_head_version": b1["branch"]["head_version"],
                "expected_source_head_version": br_a1["head_version"],
            },
        )

        # Wait: M_AB and M_BA both have parents {A1, B1}.
        # Merge preview between main (M_AB) and br_b (M_BA) must stop with merge_base_ambiguous!
        rv_cc = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"rvcc-{uid}"},
                json={
                    "title": "CrissCross",
                    "target_branch_id": main_id,
                    "source_branch_id": br_b_id,
                },
            )
        ).json()
        pv_cc = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_cc['id']}/previews",
            headers={"X-CSRF-Token": maya_csrf},
            json={},
        )
        assert pv_cc.status_code == 409, pv_cc.text
        assert pv_cc.json()["error"]["code"] == "merge_base_ambiguous"
        assert set(pv_cc.json()["error"]["details"]["candidate_revision_ids"]) == {
            a1["revision"]["id"],
            b1["revision"]["id"],
        }
    finally:
        await maya.aclose()
        await arjun.aclose()


async def test_stale_approval_rejected_after_source_branch_head_moves() -> None:
    maya, maya_csrf = await _login("maya@mehtarao.example")
    arjun, arjun_csrf = await _login("arjun@mehtarao.example")
    try:
        uid = uuid.uuid4().hex[:6]
        case_id = await _create_case(maya, maya_csrf, f"st-{uid}")
        s = await _setup_conflicting_branches(maya, maya_csrf, arjun, arjun_csrf, case_id)
        doc_id, main_id, src_id = s["doc_id"], s["main_id"], s["src_id"]
        left_rev_id = s["left_save"]["revision"]["id"]
        right_rev_id = s["right_save"]["revision"]["id"]

        rv = (
            await arjun.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews",
                headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"rvst-{uid}"},
                json={
                    "title": "Stale head test",
                    "target_branch_id": main_id,
                    "source_branch_id": src_id,
                },
            )
        ).json()
        rv_id = rv["id"]
        await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/submit",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"expected_state_version": 1},
        )
        pv = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/previews",
                headers={"X-CSRF-Token": maya_csrf},
                json={},
            )
        ).json()["preview"]
        cid = pv["conflicts"][0]["conflict_id"]
        res = (
            await maya.put(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}"
                f"/previews/{pv['id']}/resolutions",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"rsst-{uid}"},
                json={
                    "expected_resolution_version": 0,
                    "resolutions": [
                        {
                            "conflict_id": cid,
                            "choice": "take_left",
                            "reason": "Keep target cap",
                        }
                    ],
                },
            )
        ).json()
        rhash = res["preview"]["result_hash"]

        # Move source branch head AFTER preview was computed.
        wc_r = (
            await arjun.get(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{src_id}/working-copy"
            )
        ).json()
        b1_r = next(b for b in wc_r["blocks"] if b["block_id"] == s["b1_id"])
        await _edit_and_save(
            arjun,
            arjun_csrf,
            case_id,
            doc_id,
            src_id,
            [
                {
                    "block_id": s["b1_id"],
                    "action": "update",
                    "base_rev": b1_r["rev"],
                    "block": _para(s["b1_id"], "Notice period 60 calendar days."),
                }
            ],
            "Late edit on source",
        )

        # V6 must reject stale approval naming right_head_changed!
        stale_app = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/reviews/{rv_id}/approvals",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"aps-{uid}"},
            json={
                "expected_state_version": 2,
                "preview_id": pv["id"],
                "resolution_version": 1,
                "left_revision_id": left_rev_id,
                "right_revision_id": right_rev_id,
                "base_revision_id": s["base_rev_id"],
                "result_hash": rhash,
            },
        )
        assert stale_app.status_code == 409, stale_app.text
        assert stale_app.json()["error"]["code"] == "stale_approval"
        assert "right_head_changed" in stale_app.json()["error"]["details"]["mismatches"]
    finally:
        await maya.aclose()
        await arjun.aclose()
