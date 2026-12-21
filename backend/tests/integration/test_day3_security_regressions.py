"""Day 3 security regression tests: crypto auth tags, archive bombs, audit hygiene, rollback."""

from __future__ import annotations

import io
import json
import os
import uuid
import zipfile

import pytest
from cryptography.exceptions import InvalidTag
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.crypto import decrypt_source_bytes, encrypt_source_bytes
from app.core.errors import AppError
from app.core.ids import uuid7
from app.main import app
from app.modules.files.extractors import (
    DOCX_MEDIA_TYPE,
    MAX_FILE_BYTES,
    PDF_MEDIA_TYPE,
    detect_and_validate_upload,
    parse_source_bytes,
)
from app.modules.files.models import SourceFile
from app.modules.platform.models import AuditLog, IdempotencyKey
from scripts.seed import CASE_UUIDS

SEED_PW = get_settings().seed_default_password
SAMPLE_SOURCES = get_settings().resolved_sample_data_dir / "sources"


def test_aes_gcm_rejects_any_tampering_or_context_swap() -> None:
    master_key = os.urandom(32)
    file_id, case_id = uuid7(), uuid7()
    enc = encrypt_source_bytes(
        b"Sensitive legal contract text",
        file_id=file_id,
        case_id=case_id,
        master_key=master_key,
        kek_id="kek-1",
    )

    # Bit-flip ciphertext, nonce, and wrapped_dek tag/bytes.
    for bad_kwargs in (
        {
            "ciphertext": bytes([enc.ciphertext[0] ^ 1]) + enc.ciphertext[1:],
            "nonce": enc.nonce,
            "wrapped_dek": enc.wrapped_dek,
            "file_id": file_id,
            "case_id": case_id,
            "master_key": master_key,
            "expected_sha256": enc.sha256,
        },
        {
            "ciphertext": enc.ciphertext,
            "nonce": bytes([enc.nonce[0] ^ 1]) + enc.nonce[1:],
            "wrapped_dek": enc.wrapped_dek,
            "file_id": file_id,
            "case_id": case_id,
            "master_key": master_key,
            "expected_sha256": enc.sha256,
        },
        {
            "ciphertext": enc.ciphertext,
            "nonce": enc.nonce,
            "wrapped_dek": enc.wrapped_dek[:-1] + bytes([enc.wrapped_dek[-1] ^ 1]),
            "file_id": file_id,
            "case_id": case_id,
            "master_key": master_key,
            "expected_sha256": enc.sha256,
        },
        {
            "ciphertext": enc.ciphertext,
            "nonce": enc.nonce,
            "wrapped_dek": enc.wrapped_dek,
            "file_id": file_id,
            "case_id": case_id,
            "master_key": os.urandom(32),
            "expected_sha256": enc.sha256,
        },
        {
            "ciphertext": enc.ciphertext,
            "nonce": enc.nonce,
            "wrapped_dek": enc.wrapped_dek,
            "file_id": uuid7(),
            "case_id": case_id,
            "master_key": master_key,
            "expected_sha256": enc.sha256,
        },
        {
            "ciphertext": enc.ciphertext,
            "nonce": enc.nonce,
            "wrapped_dek": enc.wrapped_dek,
            "file_id": file_id,
            "case_id": uuid7(),
            "master_key": master_key,
            "expected_sha256": enc.sha256,
        },
    ):
        with pytest.raises(InvalidTag):
            decrypt_source_bytes(**bad_kwargs)

    with pytest.raises(ValueError, match="SHA-256"):
        decrypt_source_bytes(
            ciphertext=enc.ciphertext,
            nonce=enc.nonce,
            wrapped_dek=enc.wrapped_dek,
            file_id=file_id,
            case_id=case_id,
            master_key=master_key,
            expected_sha256="0" * 64,
        )


def test_docx_rejects_duplicate_entries_zip_bomb_and_billion_laughs() -> None:
    # Duplicate entry names (parser-confusion guard).
    buf_dup = io.BytesIO()
    with zipfile.ZipFile(buf_dup, "w") as zf:
        zf.writestr("word/document.xml", "<w:document/>")
        zf.writestr("word/document.xml", "<w:document/>")
    with pytest.raises(AppError) as exc:
        detect_and_validate_upload(
            filename="dup.docx", content_type=DOCX_MEDIA_TYPE, data=buf_dup.getvalue()
        )
    assert exc.value.status_code == 422
    assert exc.value.code == "unsafe_archive"

    # High compression ratio zip bomb.
    buf_bomb = io.BytesIO()
    with zipfile.ZipFile(buf_bomb, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("word/document.xml", b"<w:document/>")
        zf.writestr("word/bomb.xml", b"A" * (2 * 1024 * 1024))
    with pytest.raises(AppError) as exc:
        detect_and_validate_upload(
            filename="bomb.docx", content_type=DOCX_MEDIA_TYPE, data=buf_bomb.getvalue()
        )
    assert exc.value.status_code == 422
    assert exc.value.code == "unsafe_archive"

    # Billion laughs XML entity expansion bomb.
    bl_xml = (
        '<?xml version="1.0"?>'
        '<!DOCTYPE lolz [<!ENTITY lol "lol">'
        '<!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">'
        '<!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">]>'
        "<root>&lol3;</root>"
    )
    buf_bl = io.BytesIO()
    with zipfile.ZipFile(buf_bl, "w") as zf:
        zf.writestr("word/document.xml", bl_xml)
    with pytest.raises(AppError) as exc:
        detect_and_validate_upload(
            filename="bl.docx", content_type=DOCX_MEDIA_TYPE, data=buf_bl.getvalue()
        )
    assert exc.value.status_code == 422
    assert exc.value.code == "unsafe_archive"


def test_all_nine_sample_files_validate_and_extract_cleanly() -> None:
    files = sorted(SAMPLE_SOURCES.iterdir())
    assert len(files) == 9
    for path in files:
        data = path.read_bytes()
        ct = PDF_MEDIA_TYPE if path.suffix.lower() == ".pdf" else DOCX_MEDIA_TYPE
        media = detect_and_validate_upload(filename=path.name, content_type=ct, data=data)
        parsed = parse_source_bytes(media_type=media, data=data)
        assert len(parsed.blocks) > 0
        assert len(parsed.search_text) > 0


async def test_failed_extraction_leaves_no_db_rows_and_audit_logs_hide_secrets(
    db_session: AsyncSession,
) -> None:
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as c:
        login = await c.post(
            "/api/v1/auth/login",
            json={"email": "maya@mehtarao.example", "password": SEED_PW},
        )
        assert login.status_code == 200
        csrf = login.json()["csrf_token"]
        case_id = str(CASE_UUIDS["A-ACQ-001"])

        before_sf = await db_session.scalar(select(func.count(SourceFile.id)))
        before_ik = await db_session.scalar(select(func.count(IdempotencyKey.id)))

        # Corrupt PDF upload must not persist source_files or idempotency_keys.
        bad = await c.post(
            f"/api/v1/cases/{case_id}/sources",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"fail-{uuid.uuid4().hex}"},
            files={"file": ("corrupt.pdf", b"%PDF-1.7 corrupt bytes", PDF_MEDIA_TYPE)},
            data={"metadata": json.dumps({"folder_path": "", "display_name": "Should Not Exist"})},
        )
        assert bad.status_code == 422
        assert bad.json()["error"]["code"] == "corrupt_file"

        # Oversized upload via HTTP returns 413 cleanly.
        oversized = await c.post(
            f"/api/v1/cases/{case_id}/sources",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"big-{uuid.uuid4().hex}"},
            files={"file": ("huge.pdf", b"%PDF-" + b"0" * MAX_FILE_BYTES, PDF_MEDIA_TYPE)},
            data={"metadata": json.dumps({"folder_path": "", "display_name": "Too Large"})},
        )
        assert oversized.status_code == 413
        assert oversized.json()["error"]["code"] == "payload_too_large"

        assert await db_session.scalar(select(func.count(SourceFile.id))) == before_sf
        assert await db_session.scalar(select(func.count(IdempotencyKey.id))) == before_ik

        # Upload a real file and inspect its audit_log details for secret/content/path leakage.
        raw_pdf = (SAMPLE_SOURCES / "08_aravali_restricted_dispute.pdf").read_bytes()
        ok = await c.post(
            f"/api/v1/cases/{CASE_UUIDS['A-RESTRICTED-002']}/sources",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": f"aud-{uuid.uuid4().hex}"},
            files={"file": ("08_aravali_restricted_dispute.pdf", raw_pdf, PDF_MEDIA_TYPE)},
            data={"metadata": json.dumps({"folder_path": "Sec", "display_name": "Audit Check"})},
        )
        assert ok.status_code == 201
        sf_id = ok.json()["source_file"]["id"]
        assert (
            await c.get(
                f"/api/v1/cases/{CASE_UUIDS['A-RESTRICTED-002']}/source-files/{sf_id}/content"
            )
        ).status_code == 200

        logs = list(
            (
                await db_session.scalars(
                    select(AuditLog).where(AuditLog.entity_id == uuid.UUID(sf_id))
                )
            ).all()
        )
        assert len(logs) >= 2
        forbidden_keys = {
            "ciphertext",
            "nonce",
            "wrapped_dek",
            "dek",
            "master_key",
            "original_filename",
            "search_text",
            "text",
            "path",
        }
        for log in logs:
            assert forbidden_keys.isdisjoint(set(log.details.keys()))
            if "blocks" in log.details:
                # Only the integer block count may be audited, never extracted text arrays.
                assert isinstance(log.details["blocks"], int)
            serialized = json.dumps(log.details).lower()
            assert "08_aravali_restricted_dispute" not in serialized
            assert "master_key" not in serialized
            assert "c:\\" not in serialized
