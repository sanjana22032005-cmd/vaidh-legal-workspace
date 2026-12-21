"""Integration tests for comments (CM1-CM3), evidence (E1-E5), trigger T7, and isolation."""

from __future__ import annotations

import json
import uuid

from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.main import app
from app.modules.files.extractors import DOCX_MEDIA_TYPE, PDF_MEDIA_TYPE
from app.modules.platform.models import AuditLog
from scripts.seed import CASE_UUIDS

SEED_PW = get_settings().seed_default_password
SAMPLE_SOURCES = get_settings().resolved_sample_data_dir / "sources"
CASE_ACQ = str(CASE_UUIDS["A-ACQ-001"])


async def _login_client(email: str) -> tuple[AsyncClient, str]:
    client = AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")
    resp = await client.post("/api/v1/auth/login", json={"email": email, "password": SEED_PW})
    assert resp.status_code == 200, resp.text
    return client, resp.json()["csrf_token"]


async def _create_isolated_case(maya: AsyncClient, csrf: str, tag: str) -> str:
    resp = await maya.post(
        "/api/v1/cases",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"case-{tag}"},
        json={
            "client_name": "Day4 Evidence Client",
            "external_ref": f"D4E-{tag}",
            "name": f"Day4 Evidence Case {tag}",
            "restricted": False,
        },
    )
    assert resp.status_code == 201, resp.text
    case_id = resp.json()["id"]
    for email, role in (
        ("arjun@mehtarao.example", "editor"),
        ("kabir@reviewer.example", "reviewer"),
    ):
        m = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": csrf},
            json={"user_email": email, "role": role},
        )
        assert m.status_code == 201, m.text
    return case_id


async def _upload_source(
    client: AsyncClient,
    csrf: str,
    case_id: str,
    filename: str,
    content_type: str,
    display_name: str,
    source_key: str | None = None,
    replaces_file_id: str | None = None,
) -> str:
    raw = (SAMPLE_SOURCES / filename).read_bytes()
    if replaces_file_id:
        resp = await client.post(
            f"/api/v1/cases/{case_id}/sources/{replaces_file_id}/revisions",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"srev-{uuid.uuid4().hex}"},
            files={"file": (filename, raw, content_type)},
            data={"metadata": json.dumps({"replaces_file_id": replaces_file_id})},
        )
    else:
        meta = {"folder_path": "Sources", "display_name": display_name}
        if source_key:
            meta["source_key"] = source_key
        resp = await client.post(
            f"/api/v1/cases/{case_id}/sources",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"src-{uuid.uuid4().hex}"},
            files={"file": (filename, raw, content_type)},
            data={"metadata": json.dumps(meta)},
        )
    assert resp.status_code == 201, resp.text
    return resp.json()["source_file"]["id"]


async def test_comments_quote_reply_resolve_and_block_unresolved(
    db_session: AsyncSession,
) -> None:
    maya, maya_csrf = await _login_client("maya@mehtarao.example")
    kabir, kabir_csrf = await _login_client("kabir@reviewer.example")
    leena, _ = await _login_client("leena@iyermenon.example")
    try:
        uid = uuid.uuid4().hex[:6]
        created = (
            await maya.post(
                f"/api/v1/cases/{CASE_ACQ}/documents",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"cd-{uid}"},
                json={"mode": "blank", "title": f"CommentDoc {uid}", "folder_path": "Drafts"},
            )
        ).json()
        doc_id = created["document"]["id"]
        branch_id = created["main_branch"]["id"]
        wc = (
            await maya.get(
                f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/working-copy"
            )
        ).json()
        b0_id = wc["blocks"][0]["block_id"]

        # Add a clause with real text and save checkpoint.
        op = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/ops",
            headers={"X-CSRF-Token": maya_csrf},
            json={
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": 1,
                "changes": [
                    {
                        "block_id": b0_id,
                        "action": "update",
                        "base_rev": wc["blocks"][0]["rev"],
                        "block": {
                            "block_id": b0_id,
                            "type": "paragraph",
                            "level": None,
                            "list": None,
                            "lang": "en",
                            "runs": [
                                {
                                    "text": "Governing law shall be Indian law.",
                                    "bold": False,
                                    "italic": False,
                                }
                            ],
                        },
                    }
                ],
            },
        )
        assert op.status_code == 200
        save1 = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/revisions",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"cs1-{uid}"},
            json={"change_note": "Add governing law", "expected_head_version": 1},
        )
        assert save1.status_code == 201
        rev1_id = save1.json()["revision"]["id"]

        # Invalid quote offset -> 422.
        bad_q = await kabir.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/comments",
            headers={"X-CSRF-Token": kabir_csrf, "Idempotency-Key": f"badq-{uid}"},
            json={
                "anchor_revision_id": rev1_id,
                "block_id": b0_id,
                "quote": {"text": "wrong text", "start": 0, "end": 10},
                "body": "Bad anchor",
            },
        )
        assert bad_q.status_code == 422

        # Reviewer (Kabir) can create anchored comment.
        cm_resp = await kabir.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/comments",
            headers={"X-CSRF-Token": kabir_csrf, "Idempotency-Key": f"cm1-{uid}"},
            json={
                "anchor_revision_id": rev1_id,
                "block_id": b0_id,
                "quote": {
                    "text": "Indian law",
                    "start": 23,
                    "end": 33,
                    "prefix": "shall be ",
                    "suffix": ".",
                },
                "body": "Confirm jurisdiction.",
            },
        )
        assert cm_resp.status_code == 201, cm_resp.text
        cm_id = cm_resp.json()["id"]
        assert cm_resp.json()["anchor_status"] == "attached"

        # Reply anchored to parent.
        reply_resp = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/comments",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"cm2-{uid}"},
            json={
                "anchor_revision_id": rev1_id,
                "block_id": b0_id,
                "parent_comment_id": cm_id,
                "body": "Confirmed Indian law.",
            },
        )
        assert reply_resp.status_code == 201, reply_resp.text

        # Resolve + reopen.
        res = await maya.patch(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/comments/{cm_id}",
            headers={"X-CSRF-Token": maya_csrf},
            json={"status": "resolved"},
        )
        assert res.status_code == 200
        assert res.json()["status"] == "resolved"
        assert res.json()["resolved_at"] is not None

        reopen = await maya.patch(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/comments/{cm_id}",
            headers={"X-CSRF-Token": maya_csrf},
            json={"status": "open"},
        )
        assert reopen.status_code == 200
        assert reopen.json()["status"] == "open"
        assert reopen.json()["resolved_at"] is None

        # Delete the block and save -> comment flips to block_unresolved.
        wc2 = (
            await maya.get(
                f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/working-copy"
            )
        ).json()
        await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/ops",
            headers={"X-CSRF-Token": maya_csrf},
            json={
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": wc2["working_version"],
                "changes": [
                    {"block_id": b0_id, "action": "delete", "base_rev": wc2["blocks"][0]["rev"]}
                ],
            },
        )
        save2 = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/revisions",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"cs2-{uid}"},
            json={"change_note": "Remove governing law block", "expected_head_version": 2},
        )
        assert save2.status_code == 201
        rev2_id = save2.json()["revision"]["id"]

        cm_list = await maya.get(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/comments"
            "?anchor_status=block_unresolved"
        )
        assert cm_list.status_code == 200
        unresolved = [c for c in cm_list.json()["items"] if c["id"] == cm_id]
        assert len(unresolved) == 1
        assert unresolved[0]["unresolved_since_revision_id"] == rev2_id
        assert unresolved[0]["quote"]["text"] == "Indian law"

        # Cross-firm user gets 404.
        assert (
            await leena.get(
                f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/comments"
            )
        ).status_code == 404

        audit = await db_session.scalar(
            select(AuditLog).where(
                AuditLog.action == "comment.created",
                AuditLog.entity_id == uuid.UUID(cm_id),
            )
        )
        assert audit is not None
    finally:
        await maya.aclose()
        await kabir.aclose()
        await leena.aclose()


async def test_evidence_extraction_conflict_correction_and_partner_approval() -> None:
    maya, maya_csrf = await _login_client("maya@mehtarao.example")
    arjun, arjun_csrf = await _login_client("arjun@mehtarao.example")
    leena, _ = await _login_client("leena@iyermenon.example")
    try:
        uid = uuid.uuid4().hex[:6]
        case_id = await _create_isolated_case(maya, maya_csrf, f"ev-{uid}")
        v1_id = await _upload_source(
            maya,
            maya_csrf,
            case_id,
            "01_acquisition_agreement_v1.docx",
            DOCX_MEDIA_TYPE,
            f"Acq Agreement {uid}",
            source_key=f"SRC-ACQ-{uid}",
        )
        terms_id = await _upload_source(
            maya,
            maya_csrf,
            case_id,
            "02_commercial_terms.pdf",
            PDF_MEDIA_TYPE,
            f"Commercial Terms {uid}",
            source_key=f"SRC-TERMS-{uid}",
        )

        # E2: Extract v1.
        ex1 = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/extract",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"source_file_id": v1_id},
        )
        assert ex1.status_code == 200, ex1.text
        assert len(ex1.json()["created"]) == 3

        # Idempotent re-run reports already_present = 3.
        ex1_again = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/extract",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"source_file_id": v1_id},
        )
        assert ex1_again.status_code == 200
        assert len(ex1_again.json()["created"]) == 0
        assert ex1_again.json()["already_present"] == 3

        # E2: Extract commercial terms PDF.
        ex_terms = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/extract",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"source_file_id": terms_id},
        )
        assert ex_terms.status_code == 200, ex_terms.text
        assert len(ex_terms.json()["created"]) == 3

        # E1: Conflicts on effective_date & liability_cap; notice_period is unknown (never 0).
        table1 = await maya.get(f"/api/v1/cases/{case_id}/evidence")
        assert table1.status_code == 200
        fields = {f["field_key"]: f for f in table1.json()["fields"]}
        assert fields["effective_date"]["status"] == "conflict"
        assert fields["liability_cap"]["status"] == "conflict"
        assert fields["notice_period"]["status"] == "unknown"
        assert all(
            e["value"]["state"] == "unknown" and "days" not in e["value"]
            for e in fields["notice_period"]["entries"]
        )

        # Upload v2 replacing v1 and extract -> v1 entries labeled "Older version".
        v2_id = await _upload_source(
            maya,
            maya_csrf,
            case_id,
            "07_acquisition_agreement_v2.docx",
            DOCX_MEDIA_TYPE,
            f"Acq Agreement v2 {uid}",
            replaces_file_id=v1_id,
        )
        ex2 = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/extract",
            headers={"X-CSRF-Token": arjun_csrf},
            json={"source_file_id": v2_id},
        )
        assert ex2.status_code == 200, ex2.text
        table2 = await maya.get(f"/api/v1/cases/{case_id}/evidence")
        eff_entries = next(
            f["entries"] for f in table2.json()["fields"] if f["field_key"] == "effective_date"
        )
        v1_eff = next(
            e for e in eff_entries if e["source"] and e["source"]["source_file_id"] == v1_id
        )
        assert v1_eff["source"]["label"] == "Older version"
        assert v1_eff["source"]["is_latest"] is False

        # E3: Editor adds lawyer correction (separate row, approval=null).
        corr_resp = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/corrections",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"corr-{uid}"},
            json={
                "field_key": "notice_period",
                "value": {"state": "value", "days": 45},
                "display_text": "45 calendar days (agreed by counsel)",
                "note": "Client email confirmation dated 2027-06-21.",
                "supersedes_entry_id": None,
            },
        )
        assert corr_resp.status_code == 201, corr_resp.text
        corr_id = corr_resp.json()["id"]
        assert corr_resp.json()["kind"] == "correction"
        assert corr_resp.json()["approval"] is None

        # Double supersede -> 409 name_conflict.
        sup1 = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/corrections",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"sup1-{uid}"},
            json={
                "field_key": "notice_period",
                "value": {"state": "value", "days": 60},
                "display_text": "60 days",
                "note": "Updated confirmation.",
                "supersedes_entry_id": corr_id,
            },
        )
        assert sup1.status_code == 201
        sup2 = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/corrections",
            headers={"X-CSRF-Token": arjun_csrf, "Idempotency-Key": f"sup2-{uid}"},
            json={
                "field_key": "notice_period",
                "value": {"state": "value", "days": 90},
                "display_text": "90 days",
                "note": "Conflicting supersede.",
                "supersedes_entry_id": corr_id,
            },
        )
        assert sup2.status_code == 409
        assert sup2.json()["error"]["code"] == "name_conflict"

        # E4: Editor cannot approve (403); Partner (Maya) can approve & revoke (E5).
        target_id = sup1.json()["id"]
        ed_app = await arjun.post(
            f"/api/v1/cases/{case_id}/evidence/entries/{target_id}/approve",
            headers={"X-CSRF-Token": arjun_csrf},
        )
        assert ed_app.status_code == 403

        pa_app = await maya.post(
            f"/api/v1/cases/{case_id}/evidence/entries/{target_id}/approve",
            headers={"X-CSRF-Token": maya_csrf},
        )
        assert pa_app.status_code == 200, pa_app.text
        assert pa_app.json()["approval"] is not None

        pa_rev = await maya.post(
            f"/api/v1/cases/{case_id}/evidence/entries/{target_id}/revoke-approval",
            headers={"X-CSRF-Token": maya_csrf},
        )
        assert pa_rev.status_code == 200, pa_rev.text
        assert pa_rev.json()["approval"] is None

        # Cross-firm gets 404.
        assert (await leena.get(f"/api/v1/cases/{case_id}/evidence")).status_code == 404
    finally:
        await maya.aclose()
        await arjun.aclose()
        await leena.aclose()
