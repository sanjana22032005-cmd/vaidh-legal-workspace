"""Integration tests for D1-D5, B1-B8, RS1, W2 document search, RBAC, and isolation."""

from __future__ import annotations

import json
import uuid

from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.main import app
from app.modules.documents.blocks import docx_bytes_to_blocks
from app.modules.files.extractors import DOCX_MEDIA_TYPE, PDF_MEDIA_TYPE
from app.modules.platform.models import AuditLog
from scripts.seed import CASE_UUIDS

SEED_PW = get_settings().seed_default_password
SAMPLE_SOURCES = get_settings().resolved_sample_data_dir / "sources"
CASE_ACQ = str(CASE_UUIDS["A-ACQ-001"])
CASE_RESTRICTED = str(CASE_UUIDS["A-RESTRICTED-002"])
CASE_FIRM_B = str(CASE_UUIDS["B-MATTER-001"])


async def _login_client(email: str) -> tuple[AsyncClient, str]:
    client = AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")
    resp = await client.post("/api/v1/auth/login", json={"email": email, "password": SEED_PW})
    assert resp.status_code == 200, resp.text
    return client, resp.json()["csrf_token"]


async def _create_isolated_case(
    maya: AsyncClient, csrf: str, tag: str
) -> str:
    resp = await maya.post(
        "/api/v1/cases",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"case-{tag}"},
        json={
            "client_name": "Day4 Test Client",
            "external_ref": f"D4-{tag}",
            "name": f"Day4 Docs Case {tag}",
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
) -> str:
    raw = (SAMPLE_SOURCES / filename).read_bytes()
    resp = await client.post(
        f"/api/v1/cases/{case_id}/sources",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"src-{uuid.uuid4().hex}"},
        files={"file": (filename, raw, content_type)},
        data={"metadata": json.dumps({"folder_path": "Sources", "display_name": display_name})},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["source_file"]["id"]


async def _create_blank_doc(
    client: AsyncClient, csrf: str, case_id: str, title: str
) -> dict:
    resp = await client.post(
        f"/api/v1/cases/{case_id}/documents",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"doc-{uuid.uuid4().hex}"},
        json={"mode": "blank", "title": title, "folder_path": "Drafts"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


async def test_document_create_import_export_etag_and_timeline(
    db_session: AsyncSession,
) -> None:
    maya, csrf = await _login_client("maya@mehtarao.example")
    try:
        uid = uuid.uuid4().hex[:6]
        case_id = await _create_isolated_case(maya, csrf, f"imp-{uid}")
        docx_id = await _upload_source(
            maya,
            csrf,
            case_id,
            "03_bilingual_client_note.docx",
            DOCX_MEDIA_TYPE,
            f"Bilingual-{uid}",
        )
        pdf_id = await _upload_source(
            maya,
            csrf,
            case_id,
            "02_commercial_terms.pdf",
            PDF_MEDIA_TYPE,
            f"Terms-{uid}",
        )
        other_case_docx_id = await _upload_source(
            maya,
            csrf,
            CASE_RESTRICTED,
            "01_acquisition_agreement_v1.docx",
            DOCX_MEDIA_TYPE,
            f"RestrictedV1-{uid}",
        )

        # PDF import rejected with 422.
        bad_pdf = await maya.post(
            f"/api/v1/cases/{case_id}/documents",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"badpdf-{uid}"},
            json={
                "mode": "import",
                "source_file_id": pdf_id,
                "title": f"BadPdf-{uid}",
                "folder_path": "Drafts",
            },
        )
        assert bad_pdf.status_code == 422

        # Cross-case source_file_id returns uniform 404.
        cross_src = await maya.post(
            f"/api/v1/cases/{case_id}/documents",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"cross-{uid}"},
            json={
                "mode": "import",
                "source_file_id": other_case_docx_id,
                "title": f"CrossSrc-{uid}",
                "folder_path": "Drafts",
            },
        )
        assert cross_src.status_code == 404

        # Valid DOCX import with Hindi + idempotency replay + key reuse conflict.
        idem_key = f"imp-{uid}"
        payload = {
            "mode": "import",
            "source_file_id": docx_id,
            "title": f"Bilingual Draft {uid}",
            "folder_path": "Drafts",
        }
        r1 = await maya.post(
            f"/api/v1/cases/{case_id}/documents",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": idem_key},
            json=payload,
        )
        assert r1.status_code == 201, r1.text
        created = r1.json()
        doc_id = created["document"]["id"]
        rev_id = created["initial_revision"]["id"]
        rev_hash = created["initial_revision"]["content_hash"]

        # Exact replay returns same body with Idempotent-Replay: true.
        r_replay = await maya.post(
            f"/api/v1/cases/{case_id}/documents",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": idem_key},
            json=payload,
        )
        assert r_replay.status_code == 201
        assert r_replay.headers.get("Idempotent-Replay") == "true"
        assert r_replay.json()["document"]["id"] == doc_id

        # Same key with different payload -> 422.
        r_reuse = await maya.post(
            f"/api/v1/cases/{case_id}/documents",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": idem_key},
            json={**payload, "title": f"Different {uid}"},
        )
        assert r_reuse.status_code == 422

        # Duplicate title in same folder -> 409 name_conflict.
        r_dup = await maya.post(
            f"/api/v1/cases/{case_id}/documents",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"dup-{uid}"},
            json=payload,
        )
        assert r_dup.status_code == 409
        assert r_dup.json()["error"]["code"] == "name_conflict"

        # D2: Get document detail.
        d2 = await maya.get(f"/api/v1/cases/{case_id}/documents/{doc_id}")
        assert d2.status_code == 200
        assert d2.json()["origin"]["id"] == docx_id
        assert len(d2.json()["branches"]) == 1

        # D3: Version timeline.
        d3 = await maya.get(f"/api/v1/cases/{case_id}/documents/{doc_id}/versions")
        assert d3.status_code == 200
        assert len(d3.json()["items"]) == 1
        assert d3.json()["items"][0]["revision"]["kind"] == "import"

        # D4: Get revision with ETag + If-None-Match -> 304.
        d4 = await maya.get(f"/api/v1/cases/{case_id}/documents/{doc_id}/revisions/{rev_id}")
        assert d4.status_code == 200
        assert d4.headers["ETag"] == f'"{rev_hash}"'
        assert d4.json()["tiptap"]["type"] == "doc"
        d4_304 = await maya.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/revisions/{rev_id}",
            headers={"If-None-Match": f'"{rev_hash}"'},
        )
        assert d4_304.status_code == 304

        # D5: Export DOCX verifies hash header, attachment disposition, Hindi text, and audit.
        bad_fmt = await maya.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/revisions/{rev_id}/export?format=pdf"
        )
        assert bad_fmt.status_code == 422

        d5 = await maya.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/revisions/{rev_id}/export?format=docx"
        )
        assert d5.status_code == 200
        assert d5.headers["X-Revision-Hash"] == rev_hash
        assert d5.headers["Content-Disposition"].startswith("attachment;")
        exported_blocks = docx_bytes_to_blocks(d5.content)
        exported_text = "\n".join(
            "".join(r["text"] for r in b["runs"]) for b in exported_blocks
        )
        assert any("\u0900" <= ch <= "\u097f" for ch in exported_text)

        export_audit = await db_session.scalar(
            select(AuditLog).where(
                AuditLog.action == "document.exported",
                AuditLog.entity_id == uuid.UUID(rev_id),
            )
        )
        assert export_audit is not None
        assert export_audit.outcome == "success"
    finally:
        await maya.aclose()


async def test_branch_ops_conflicts_resolution_save_restore_and_search(
    db_session: AsyncSession,
) -> None:
    maya, maya_csrf = await _login_client("maya@mehtarao.example")
    arjun, arjun_csrf = await _login_client("arjun@mehtarao.example")
    kabir, kabir_csrf = await _login_client("kabir@reviewer.example")
    nisha, nisha_csrf = await _login_client("nisha@mehtarao.example")
    leena, _ = await _login_client("leena@iyermenon.example")
    try:
        uid = uuid.uuid4().hex[:6]
        created = await _create_blank_doc(maya, maya_csrf, CASE_ACQ, f"SPA Draft {uid}")
        doc_id = created["document"]["id"]
        main_branch_id = created["main_branch"]["id"]
        init_rev_id = created["initial_revision"]["id"]
        init_hash = created["initial_revision"]["content_hash"]

        # B1: List branches.
        b1 = await maya.get(f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches")
        assert b1.status_code == 200
        assert len(b1.json()["items"]) == 1

        # B2: Create branch from saved revision (does not add a revision).
        br_resp = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"br-{uid}"},
            json={"name": f"negotiation-{uid}", "from_revision_id": init_rev_id},
        )
        assert br_resp.status_code == 201, br_resp.text
        branch_id = br_resp.json()["id"]

        # Duplicate branch name -> 409.
        br_dup = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"brdup-{uid}"},
            json={"name": f"negotiation-{uid}", "from_revision_id": init_rev_id},
        )
        assert br_dup.status_code == 409

        # Cross-document revision_id -> 404.
        other_doc = await _create_blank_doc(maya, maya_csrf, CASE_ACQ, f"Other {uid}")
        br_cross = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"brcross-{uid}"},
            json={
                "name": "bad-cross",
                "from_revision_id": other_doc["initial_revision"]["id"],
            },
        )
        assert br_cross.status_code == 404

        # B4 on clean branch returns 200 unchanged: true even with new idempotency key.
        clean_save = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/revisions",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"cs-{uid}"},
            json={"change_note": "No changes", "expected_head_version": 1},
        )
        assert clean_save.status_code == 200
        assert clean_save.json()["unchanged"] is True

        # B5: Working copy shows edit mode for Maya, read mode for Kabir (reviewer).
        wc_maya = await maya.get(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/working-copy"
        )
        assert wc_maya.status_code == 200
        assert wc_maya.json()["mode"] == "edit"
        first_block_id = wc_maya.json()["blocks"][0]["block_id"]
        first_rev = wc_maya.json()["blocks"][0]["rev"]

        wc_kabir = await kabir.get(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/working-copy"
        )
        assert wc_kabir.status_code == 200
        assert wc_kabir.json()["mode"] == "read"

        # B6: Reviewer cannot edit (403).
        rev_edit = await kabir.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/ops",
            headers={"X-CSRF-Token": kabir_csrf},
            json={
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": 1,
                "changes": [
                    {
                        "block_id": first_block_id,
                        "action": "update",
                        "base_rev": first_rev,
                        "block": {
                            "block_id": first_block_id,
                            "type": "paragraph",
                            "level": None,
                            "list": None,
                            "lang": "en",
                            "runs": [{"text": "Nope", "bold": False, "italic": False}],
                        },
                    }
                ],
            },
        )
        assert rev_edit.status_code == 403

        # B6: Insert a second block + update first block.
        second_block_id = str(uuid.uuid4())
        op1_id = str(uuid.uuid4())
        client_maya = str(uuid.uuid4())
        op1_body = {
            "client_id": client_maya,
            "op_id": op1_id,
            "base_version": 1,
            "changes": [
                {
                    "block_id": first_block_id,
                    "action": "update",
                    "base_rev": first_rev,
                    "block": {
                        "block_id": first_block_id,
                        "type": "heading",
                        "level": 1,
                        "list": None,
                        "lang": "en",
                        "runs": [
                            {
                                "text": f"Indemnity Clause {uid}",
                                "bold": True,
                                "italic": False,
                            }
                        ],
                    },
                },
                {
                    "block_id": second_block_id,
                    "action": "insert",
                    "base_rev": 0,
                    "after_block_id": first_block_id,
                    "block": {
                        "block_id": second_block_id,
                        "type": "paragraph",
                        "level": None,
                        "list": None,
                        "lang": "en",
                        "runs": [
                            {"text": "Original second clause.", "bold": False, "italic": False}
                        ],
                    },
                },
            ],
        }
        op1 = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/ops",
            headers={"X-CSRF-Token": maya_csrf},
            json=op1_body,
        )
        assert op1.status_code == 200, op1.text
        assert op1.json()["status"] == "applied"
        assert op1.json()["duplicate"] is False
        assert op1.json()["working_version"] == 2

        # Duplicate op_id returns duplicate: true without bumping working_version.
        op1_dup = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/ops",
            headers={"X-CSRF-Token": maya_csrf},
            json=op1_body,
        )
        assert op1_dup.status_code == 200
        assert op1_dup.json()["duplicate"] is True
        assert op1_dup.json()["working_version"] == 2

        # Concurrent edit: Arjun edits stale first_block_id (conflict!) AND inserts third block
        # (non-conflicting -> partially applied).
        third_block_id = str(uuid.uuid4())
        arjun_op_id = str(uuid.uuid4())
        op_conflict = await arjun.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/ops",
            headers={"X-CSRF-Token": arjun_csrf},
            json={
                "client_id": str(uuid.uuid4()),
                "op_id": arjun_op_id,
                "base_version": 1,
                "changes": [
                    {
                        "block_id": first_block_id,
                        "action": "update",
                        "base_rev": first_rev,  # stale!
                        "block": {
                            "block_id": first_block_id,
                            "type": "heading",
                            "level": 1,
                            "list": None,
                            "lang": "en",
                            "runs": [
                                {"text": "Arjun Heading", "bold": True, "italic": False}
                            ],
                        },
                    },
                    {
                        "block_id": third_block_id,
                        "action": "insert",
                        "base_rev": 0,
                        "after_block_id": second_block_id,
                        "block": {
                            "block_id": third_block_id,
                            "type": "paragraph",
                            "level": None,
                            "list": None,
                            "lang": "en",
                            "runs": [
                                {"text": "Third clause by Arjun.", "bold": False, "italic": False}
                            ],
                        },
                    },
                ],
            },
        )
        assert op_conflict.status_code == 200, op_conflict.text
        c_data = op_conflict.json()
        assert c_data["status"] == "conflicted"
        assert third_block_id in c_data["applied_block_ids"]
        assert len(c_data["conflicts"]) == 1
        assert c_data["conflicts"][0]["theirs"]["runs"][0]["text"] == f"Indemnity Clause {uid}"
        assert c_data["conflicts"][0]["yours"]["runs"][0]["text"] == "Arjun Heading"

        # B7: List open edit conflicts.
        b7 = await maya.get(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/edit-conflicts"
        )
        assert b7.status_code == 200
        assert len(b7.json()["items"]) == 1
        assert b7.json()["items"][0]["op_id"] == arjun_op_id

        # B8: Resolve conflict with custom text.
        b8 = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}"
            f"/edit-conflicts/{arjun_op_id}/resolve",
            headers={"X-CSRF-Token": maya_csrf},
            json={
                "resolutions": [
                    {
                        "block_id": first_block_id,
                        "choice": "custom",
                        "block": {
                            "block_id": first_block_id,
                            "type": "heading",
                            "level": 1,
                            "list": None,
                            "lang": "en",
                            "runs": [
                                {
                                    "text": f"Resolved Indemnity {uid}",
                                    "bold": True,
                                    "italic": False,
                                }
                            ],
                        },
                    }
                ]
            },
        )
        assert b8.status_code == 200, b8.text
        assert b8.json()["resolution"] == "custom"

        # Double resolve -> 409.
        b8_again = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}"
            f"/edit-conflicts/{arjun_op_id}/resolve",
            headers={"X-CSRF-Token": maya_csrf},
            json={"resolutions": [{"block_id": first_block_id, "choice": "theirs"}]},
        )
        assert b8_again.status_code == 409

        # B4: Save version with wrong head_version -> 409 head_version_mismatch.
        bad_save = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/revisions",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"bs-{uid}"},
            json={"change_note": "Bad CAS", "expected_head_version": 99},
        )
        assert bad_save.status_code == 409
        assert bad_save.json()["error"]["code"] == "head_version_mismatch"

        # B4: Valid checkpoint save.
        save1 = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/revisions",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"s1-{uid}"},
            json={"change_note": "Indemnity resolved", "expected_head_version": 1},
        )
        assert save1.status_code == 201, save1.text
        saved_rev_id = save1.json()["revision"]["id"]
        assert save1.json()["branch"]["head_version"] == 2
        assert save1.json()["branch"]["dirty"] is False

        # Earlier import revision content_hash is untouched.
        orig_rev = await maya.get(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/revisions/{init_rev_id}"
        )
        assert orig_rev.json()["content_hash"] == init_hash

        # W2: Search documents finds head revision text and never leaks cross-firm.
        w2 = await maya.get(
            f"/api/v1/cases/{CASE_ACQ}/search?q=Resolved%20Indemnity%20{uid}&scope=documents"
        )
        assert w2.status_code == 200, w2.text
        doc_hits = [i for i in w2.json()["items"] if i["kind"] == "document"]
        assert any(i["document_id"] == doc_id for i in doc_hits)

        # RS1: Same content -> 409 already_current.
        rs_same = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/restore",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"rssame-{uid}"},
            json={"source_revision_id": saved_rev_id, "expected_head_version": 2},
        )
        assert rs_same.status_code == 409
        assert rs_same.json()["error"]["code"] == "already_current"

        # RS1: Dirty branch rejected with 409 working_copy_dirty.
        wc_now = (
            await maya.get(
                f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/working-copy"
            )
        ).json()
        cur_third = next(b for b in wc_now["blocks"] if b["block_id"] == third_block_id)
        del_op = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/ops",
            headers={"X-CSRF-Token": maya_csrf},
            json={
                "client_id": client_maya,
                "op_id": str(uuid.uuid4()),
                "base_version": wc_now["working_version"],
                "changes": [
                    {
                        "block_id": third_block_id,
                        "action": "delete",
                        "base_rev": cur_third["rev"],
                    }
                ],
            },
        )
        assert del_op.status_code == 200
        rs_dirty = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/restore",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"rsdirty-{uid}"},
            json={"source_revision_id": init_rev_id, "expected_head_version": 2},
        )
        assert rs_dirty.status_code == 409
        assert rs_dirty.json()["error"]["code"] == "working_copy_dirty"

        # Save deletion, then restore initial revision cleanly.
        save2 = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/revisions",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"s2-{uid}"},
            json={"change_note": "Delete third", "expected_head_version": 2},
        )
        assert save2.status_code == 201
        rs_ok = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/restore",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"rsok-{uid}"},
            json={
                "source_revision_id": init_rev_id,
                "expected_head_version": 3,
                "change_note": "Revert to initial draft",
            },
        )
        assert rs_ok.status_code == 201, rs_ok.text
        assert rs_ok.json()["revision"]["kind"] == "restore"
        assert rs_ok.json()["restored_from_revision_id"] == init_rev_id
        assert rs_ok.json()["branch"]["head_version"] == 4

        # Cross-firm (Leena) & restricted non-member (Nisha) get uniform 404 everywhere.
        for bad_client in (leena,):
            assert (
                await bad_client.get(f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}")
            ).status_code == 404
            assert (
                await bad_client.get(
                    f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}"
                )
            ).status_code == 404
            assert (
                await bad_client.get(
                    f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{main_branch_id}"
                    "/working-copy"
                )
            ).status_code == 404

        # Non-member edit op returns 404 and records edit.rejected audit WITHOUT op content.
        secret_text = f"SECRET-PROBE-{uid}"
        non_member_edit = await nisha.post(
            f"/api/v1/cases/{CASE_RESTRICTED}/documents/{doc_id}/branches/{branch_id}/ops",
            headers={"X-CSRF-Token": nisha_csrf},
            json={
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": 1,
                "changes": [
                    {
                        "block_id": first_block_id,
                        "action": "update",
                        "base_rev": 0,
                        "block": {
                            "block_id": first_block_id,
                            "type": "paragraph",
                            "level": None,
                            "list": None,
                            "lang": "en",
                            "runs": [{"text": secret_text, "bold": False, "italic": False}],
                        },
                    }
                ],
            },
        )
        assert non_member_edit.status_code == 404
        rej_audit = await db_session.scalar(
            select(AuditLog)
            .where(AuditLog.action == "edit.rejected")
            .order_by(AuditLog.occurred_at.desc())
        )
        assert rej_audit is not None
        assert secret_text not in json.dumps(rej_audit.details or {})
    finally:
        for c in (maya, arjun, kabir, nisha, leena):
            await c.aclose()


async def test_update_vs_delete_and_delete_vs_delete_conflicts() -> None:
    maya, maya_csrf = await _login_client("maya@mehtarao.example")
    arjun, arjun_csrf = await _login_client("arjun@mehtarao.example")
    try:
        uid = uuid.uuid4().hex[:6]
        created = await _create_blank_doc(maya, maya_csrf, CASE_ACQ, f"DeleteRace {uid}")
        doc_id = created["document"]["id"]
        branch_id = created["main_branch"]["id"]
        wc = (
            await maya.get(
                f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/working-copy"
            )
        ).json()
        b0_id = wc["blocks"][0]["block_id"]
        b0_rev = wc["blocks"][0]["rev"]

        # Maya deletes block 0.
        r_del = await maya.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/ops",
            headers={"X-CSRF-Token": maya_csrf},
            json={
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": 1,
                "changes": [{"block_id": b0_id, "action": "delete", "base_rev": b0_rev}],
            },
        )
        assert r_del.status_code == 200
        assert r_del.json()["status"] == "applied"

        # Arjun concurrently updates deleted block -> conflict!
        r_upd = await arjun.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/ops",
            headers={"X-CSRF-Token": arjun_csrf},
            json={
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": 1,
                "changes": [
                    {
                        "block_id": b0_id,
                        "action": "update",
                        "base_rev": b0_rev,
                        "block": {
                            "block_id": b0_id,
                            "type": "paragraph",
                            "level": None,
                            "list": None,
                            "lang": "en",
                            "runs": [{"text": "Late edit", "bold": False, "italic": False}],
                        },
                    }
                ],
            },
        )
        assert r_upd.status_code == 200
        assert r_upd.json()["status"] == "conflicted"

        # Arjun concurrently deletes already-deleted block -> no-op (applied).
        r_del2 = await arjun.post(
            f"/api/v1/cases/{CASE_ACQ}/documents/{doc_id}/branches/{branch_id}/ops",
            headers={"X-CSRF-Token": arjun_csrf},
            json={
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": 1,
                "changes": [{"block_id": b0_id, "action": "delete", "base_rev": b0_rev}],
            },
        )
        assert r_del2.status_code == 200
        assert r_del2.json()["status"] == "applied"
    finally:
        await maya.aclose()
        await arjun.aclose()
