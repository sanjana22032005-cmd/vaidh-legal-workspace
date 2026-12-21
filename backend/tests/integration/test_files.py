"""Integration tests for S1-S6, W1, W2, AES-GCM encryption, RBAC, and cross-firm isolation."""

from __future__ import annotations

import hashlib
import json
import uuid

from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.main import app
from app.modules.files.extractors import DOCX_MEDIA_TYPE, PDF_MEDIA_TYPE
from app.modules.platform.models import AuditLog
from scripts.seed import CASE_UUIDS

SEED_PW = get_settings().seed_default_password
SAMPLE_SOURCES = get_settings().resolved_sample_data_dir / "sources"


async def _login_client(email: str) -> tuple[AsyncClient, str]:
    client = AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")
    resp = await client.post("/api/v1/auth/login", json={"email": email, "password": SEED_PW})
    assert resp.status_code == 200
    return client, resp.json()["csrf_token"]


async def _upload(
    client: AsyncClient,
    csrf: str,
    case_id: str,
    filename: str,
    data: bytes,
    content_type: str,
    metadata: dict,
    idem_key: str | None = None,
):
    return await client.post(
        f"/api/v1/cases/{case_id}/sources",
        headers={
            "X-CSRF-Token": csrf,
            "Idempotency-Key": idem_key or f"up-{uuid.uuid4().hex}",
        },
        files={"file": (filename, data, content_type)},
        data={"metadata": json.dumps(metadata)},
    )


async def test_upload_encrypt_extract_list_download_range_and_idempotency(
    db_session: AsyncSession,
) -> None:
    maya, csrf = await _login_client("maya@mehtarao.example")
    try:
        case_id = str(CASE_UUIDS["A-ACQ-001"])
        raw_pdf = (SAMPLE_SOURCES / "02_commercial_terms.pdf").read_bytes()
        expected_sha = hashlib.sha256(raw_pdf).hexdigest()
        idem_key = f"pdf-{uuid.uuid4().hex}"

        up = await _upload(
            maya,
            csrf,
            case_id,
            "02_commercial_terms.pdf",
            raw_pdf,
            PDF_MEDIA_TYPE,
            {
                "folder_path": "Sources",
                "display_name": "Commercial terms",
                "source_key": "SRC-TERMS",
            },
            idem_key=idem_key,
        )
        assert up.status_code == 201, up.text
        sf = up.json()["source_file"]
        sf_id = sf["id"]
        assert sf["sha256"] == expected_sha
        assert sf["revision_no"] == 1
        assert sf["is_latest"] is True
        assert up.json()["parse"]["pages"] >= 1
        assert up.json()["parse"]["blocks"] >= 1

        # Verify ciphertext in PostgreSQL does NOT contain plaintext PDF bytes.
        ct = await db_session.scalar(
            text("SELECT ciphertext FROM source_files WHERE id = :id"),
            {"id": uuid.UUID(sf_id)},
        )
        assert ct is not None
        assert not bytes(ct).startswith(b"%PDF-")

        # Exact idempotency replay returns same row + Idempotent-Replay header.
        replay = await _upload(
            maya,
            csrf,
            case_id,
            "02_commercial_terms.pdf",
            raw_pdf,
            PDF_MEDIA_TYPE,
            {
                "folder_path": "Sources",
                "display_name": "Commercial terms",
                "source_key": "SRC-TERMS",
            },
            idem_key=idem_key,
        )
        assert replay.status_code == 201
        assert replay.headers.get("idempotent-replay") == "true"
        assert replay.json()["source_file"]["id"] == sf_id

        # Workspace lists latest version with revision_count=1.
        ws = await maya.get(f"/api/v1/cases/{case_id}/workspace?folder_path=Sources")
        assert ws.status_code == 200
        assert len(ws.json()["sources"]) == 1
        assert ws.json()["sources"][0]["revision_count"] == 1

        # Download full decrypted file (inline allowed for PDF) + verify headers & SHA-256.
        dl = await maya.get(
            f"/api/v1/cases/{case_id}/source-files/{sf_id}/content?disposition=inline"
        )
        assert dl.status_code == 200
        assert dl.content == raw_pdf
        assert dl.headers["x-content-sha256"] == expected_sha
        assert "no-store" in dl.headers["cache-control"]
        assert dl.headers["x-content-type-options"] == "nosniff"
        assert dl.headers["accept-ranges"] == "bytes"
        assert dl.headers["content-disposition"].startswith("inline;")

        # HTTP Range request returns 206 Partial Content.
        rng = await maya.get(
            f"/api/v1/cases/{case_id}/source-files/{sf_id}/content",
            headers={"Range": "bytes=0-15"},
        )
        assert rng.status_code == 206
        assert rng.content == raw_pdf[:16]
        assert rng.headers["content-range"] == f"bytes 0-15/{len(raw_pdf)}"

        # Unsatisfiable Range -> 416.
        bad_rng = await maya.get(
            f"/api/v1/cases/{case_id}/source-files/{sf_id}/content",
            headers={"Range": f"bytes={len(raw_pdf) + 100}-{len(raw_pdf) + 200}"},
        )
        assert bad_rng.status_code == 416

        # Blocks endpoint returns extracted text with page numbers.
        blocks = await maya.get(f"/api/v1/cases/{case_id}/source-files/{sf_id}/blocks?page=1")
        assert blocks.status_code == 200
        assert len(blocks.json()["items"]) >= 1
        assert all(b["page"] == 1 for b in blocks.json()["items"])

        # Case-scoped search finds matching text with plain snippet & offsets.
        search = await maya.get(f"/api/v1/cases/{case_id}/search?q=liability")
        assert search.status_code == 200
        assert len(search.json()["items"]) >= 1
        assert search.json()["items"][0]["source_file_id"] == sf_id

        # Audit records exist for upload and download.
        actions = list(
            (
                await db_session.scalars(
                    select(AuditLog.action).where(AuditLog.entity_id == uuid.UUID(sf_id))
                )
            ).all()
        )
        assert "source.uploaded" in actions
        assert "source.downloaded" in actions
    finally:
        await maya.aclose()


async def test_docx_replacement_version_history_reference_check_and_hindi() -> None:
    maya, csrf = await _login_client("maya@mehtarao.example")
    try:
        case_id = str(CASE_UUIDS["A-ACQ-001"])
        v1_bytes = (SAMPLE_SOURCES / "01_acquisition_agreement_v1.docx").read_bytes()
        v2_bytes = (SAMPLE_SOURCES / "07_acquisition_agreement_v2.docx").read_bytes()

        r1 = await _upload(
            maya,
            csrf,
            case_id,
            "01_acquisition_agreement_v1.docx",
            v1_bytes,
            DOCX_MEDIA_TYPE,
            {
                "folder_path": "Agreements",
                "display_name": "Acquisition agreement",
                "source_key": "SRC-AGREEMENT",
            },
        )
        assert r1.status_code == 201
        v1_id = r1.json()["source_file"]["id"]
        group_id = r1.json()["source_file"]["source_group_id"]

        # Inline preview forbidden for DOCX -> 422.
        inline_docx = await maya.get(
            f"/api/v1/cases/{case_id}/source-files/{v1_id}/content?disposition=inline"
        )
        assert inline_docx.status_code == 422

        # Duplicate name in same folder -> 409 name_conflict.
        dup = await _upload(
            maya,
            csrf,
            case_id,
            "01_acquisition_agreement_v1.docx",
            v1_bytes,
            DOCX_MEDIA_TYPE,
            {"folder_path": "Agreements", "display_name": "Acquisition agreement"},
        )
        assert dup.status_code == 409
        assert dup.json()["error"]["code"] == "name_conflict"

        # Upload v2 replacing v1.
        r2 = await maya.post(
            f"/api/v1/cases/{case_id}/sources/{group_id}/revisions",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"rev-{uuid.uuid4().hex}"},
            files={"file": ("07_acquisition_agreement_v2.docx", v2_bytes, DOCX_MEDIA_TYPE)},
            data={"metadata": json.dumps({"replaces_file_id": v1_id})},
        )
        assert r2.status_code == 201, r2.text
        v2_id = r2.json()["source_file"]["id"]
        assert r2.json()["source_file"]["revision_no"] == 2
        assert r2.json()["previous"]["label"] == "Older version"

        # Stale replacement targeting v1 again -> 409 stale_replace_target.
        stale = await maya.post(
            f"/api/v1/cases/{case_id}/sources/{group_id}/revisions",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"stale-{uuid.uuid4().hex}"},
            files={"file": ("07_acquisition_agreement_v2.docx", v2_bytes, DOCX_MEDIA_TYPE)},
            data={"metadata": json.dumps({"replaces_file_id": v1_id})},
        )
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "stale_replace_target"
        assert stale.json()["error"]["details"]["latest_file_id"] == v2_id

        # S3 versions newest first with derived label.
        vers = await maya.get(f"/api/v1/cases/{case_id}/sources/{group_id}")
        assert vers.status_code == 200
        vlist = vers.json()["versions"]
        assert [v["revision_no"] for v in vlist] == [2, 1]
        assert vlist[0]["is_latest"] is True and vlist[0]["label"] is None
        assert vlist[1]["is_latest"] is False and vlist[1]["label"] == "Older version"

        # S6 reference check between v1 and v2.
        rc = await maya.get(
            f"/api/v1/cases/{case_id}/source-files/{v2_id}/reference-check?against={v1_id}"
        )
        assert rc.status_code == 200
        assert len(rc.json()["mappings"]) >= 1

        # Bilingual Hindi DOCX upload + extraction check.
        hindi_bytes = (SAMPLE_SOURCES / "03_bilingual_client_note.docx").read_bytes()
        rh = await _upload(
            maya,
            csrf,
            case_id,
            "03_bilingual_client_note.docx",
            hindi_bytes,
            DOCX_MEDIA_TYPE,
            {"folder_path": "Sources", "display_name": "Bilingual client note"},
        )
        assert rh.status_code == 201
        h_blocks = await maya.get(
            f"/api/v1/cases/{case_id}/source-files/{rh.json()['source_file']['id']}/blocks"
        )
        combined = " ".join(b["text"] for b in h_blocks.json()["items"])
        assert any("\u0900" <= ch <= "\u097f" for ch in combined)
    finally:
        await maya.aclose()


async def test_corrupt_and_invalid_uploads_and_rbac_cross_firm_isolation() -> None:
    maya, maya_csrf = await _login_client("maya@mehtarao.example")
    nisha, nisha_csrf = await _login_client("nisha@mehtarao.example")
    kabir, kabir_csrf = await _login_client("kabir@reviewer.example")
    leena, leena_csrf = await _login_client("leena@iyermenon.example")
    try:
        res_case_id = str(CASE_UUIDS["A-RESTRICTED-002"])
        mal_case_id = str(CASE_UUIDS["B-MATTER-001"])
        acq_case_id = str(CASE_UUIDS["A-ACQ-001"])

        # Upload real Aravali restricted brief & Malabar agreement.
        ara_bytes = (SAMPLE_SOURCES / "08_aravali_restricted_dispute.pdf").read_bytes()
        up_ara = await _upload(
            maya,
            maya_csrf,
            res_case_id,
            "08_aravali_restricted_dispute.pdf",
            ara_bytes,
            PDF_MEDIA_TYPE,
            {"folder_path": "Restricted", "display_name": "Aravali restricted brief"},
        )
        assert up_ara.status_code == 201
        ara_id = up_ara.json()["source_file"]["id"]

        mal_bytes = (SAMPLE_SOURCES / "09_malabar_supplier_agreement.docx").read_bytes()
        up_mal = await _upload(
            leena,
            leena_csrf,
            mal_case_id,
            "09_malabar_supplier_agreement.docx",
            mal_bytes,
            DOCX_MEDIA_TYPE,
            {"folder_path": "", "display_name": "Malabar supplier agreement"},
        )
        assert up_mal.status_code == 201
        mal_id = up_mal.json()["source_file"]["id"]

        # Allowed reads succeed.
        assert (
            await maya.get(f"/api/v1/cases/{res_case_id}/source-files/{ara_id}/content")
        ).status_code == 200
        assert (
            await leena.get(f"/api/v1/cases/{mal_case_id}/source-files/{mal_id}/content")
        ).status_code == 200

        # Blocked reads (same-firm restricted & cross-firm) all return uniform 404.
        for client, cid, fid in (
            (nisha, res_case_id, ara_id),
            (kabir, res_case_id, ara_id),
            (leena, res_case_id, ara_id),
            (maya, mal_case_id, mal_id),
            (nisha, mal_case_id, mal_id),
            (kabir, mal_case_id, mal_id),
        ):
            r_dl = await client.get(f"/api/v1/cases/{cid}/source-files/{fid}/content")
            assert r_dl.status_code == 404
            assert r_dl.json()["error"]["code"] == "not_found"
            assert (
                await client.get(f"/api/v1/cases/{cid}/source-files/{fid}/blocks")
            ).status_code == 404
            assert (await client.get(f"/api/v1/cases/{cid}/workspace")).status_code == 404
            assert (await client.get(f"/api/v1/cases/{cid}/search?q=aravali")).status_code == 404

        # Cross-case file ID access inside allowed case returns 404.
        assert (
            await maya.get(f"/api/v1/cases/{acq_case_id}/source-files/{ara_id}/content")
        ).status_code == 404

        # Reviewer (Kabir) cannot upload -> 403 permission_denied.
        rev_up = await _upload(
            kabir,
            kabir_csrf,
            acq_case_id,
            "test.pdf",
            ara_bytes,
            PDF_MEDIA_TYPE,
            {"folder_path": "", "display_name": "Blocked upload"},
        )
        assert rev_up.status_code == 403
        assert rev_up.json()["error"]["code"] == "permission_denied"

        # Invalid/corrupt upload rejected cleanly without persisting.
        bad_pdf = await _upload(
            nisha,
            nisha_csrf,
            acq_case_id,
            "broken.pdf",
            b"%PDF-1.7 not valid content",
            PDF_MEDIA_TYPE,
            {"folder_path": "", "display_name": "Broken PDF"},
        )
        assert bad_pdf.status_code == 422
        assert bad_pdf.json()["error"]["code"] == "corrupt_file"
    finally:
        await maya.aclose()
        await nisha.aclose()
        await kabir.aclose()
        await leena.aclose()


async def test_tampered_ciphertext_returns_generic_410_source_unavailable(
    db_session: AsyncSession,
) -> None:
    maya, csrf = await _login_client("maya@mehtarao.example")
    try:
        case_id = str(CASE_UUIDS["A-ACQ-001"])
        raw_pdf = (SAMPLE_SOURCES / "02_commercial_terms.pdf").read_bytes()
        up = await _upload(
            maya,
            csrf,
            case_id,
            "tamper.pdf",
            raw_pdf,
            PDF_MEDIA_TYPE,
            {"folder_path": "TamperTest", "display_name": "Tamper target"},
        )
        assert up.status_code == 201

        # Insert a row directly with invalid ciphertext/wrapped_dek (immutability trigger prevents
        # mutating existing rows) and verify S4 fails closed with generic 410 source_unavailable.
        bad_id = uuid.uuid4()
        await db_session.execute(
            text(
                "INSERT INTO source_files ("
                "  id, case_id, source_group_id, revision_no, display_name, folder_path, "
                "  original_filename, media_type, size_bytes, sha256, ciphertext, nonce, "
                "  wrapped_dek, kek_id, blocks, search_text, parser_version, uploaded_by"
                ") VALUES ("
                "  :id, :case_id, :id, 1, 'Corrupt Blob', 'TamperTest', "
                "  'corrupt.pdf', 'application/pdf', 10, :sha, :ct, :nonce, "
                "  :wdek, 'local-kek-v1', '[]'::jsonb, '', '1.0.0', :by"
                ")"
            ),
            {
                "id": bad_id,
                "case_id": CASE_UUIDS["A-ACQ-001"],
                "sha": "0" * 64,
                "ct": b"corrupted-ciphertext",
                "nonce": b"0" * 12,
                "wdek": b"0" * 44,
                "by": uuid.UUID(up.json()["source_file"]["uploaded_by"]["id"]),
            },
        )
        await db_session.commit()

        resp = await maya.get(f"/api/v1/cases/{case_id}/source-files/{bad_id}/content")
        assert resp.status_code == 410
        assert resp.json()["error"]["code"] == "source_unavailable"
        assert resp.json()["error"]["message"] == "Source unavailable."
    finally:
        await maya.aclose()
