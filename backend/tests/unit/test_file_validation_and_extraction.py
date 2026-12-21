"""Unit tests for file validation, zip-bomb/XXE guards, PDF/DOCX parsing, and reference check."""

from __future__ import annotations

import io
import zipfile

import pytest

from app.config import get_settings
from app.core.errors import AppError
from app.modules.files.extractors import (
    DOCX_MEDIA_TYPE,
    MAX_FILE_BYTES,
    PDF_MEDIA_TYPE,
    compute_reference_check,
    detect_and_validate_upload,
    normalize_folder_path,
    parse_source_bytes,
    sanitize_original_filename,
)

SAMPLE_SOURCES = get_settings().resolved_sample_data_dir / "sources"


def test_sanitize_original_filename_strips_paths_and_rejects_bad_names() -> None:
    assert sanitize_original_filename("../../evil/secret.pdf") == "secret.pdf"
    assert sanitize_original_filename(r"C:\Users\bob\contract.docx") == "contract.docx"
    for bad in ("", "   ", ".", "..", "/", None):
        with pytest.raises(AppError) as exc:
            sanitize_original_filename(bad)
        assert exc.value.status_code == 422


def test_normalize_folder_path_rules() -> None:
    assert normalize_folder_path("") == ""
    assert normalize_folder_path("Agreements/2027") == "Agreements/2027"
    for bad in ("/leading", "trailing/", "a//b", "../escape", "a/../b", "a\\b"):
        with pytest.raises(AppError) as exc:
            normalize_folder_path(bad)
        assert exc.value.status_code == 422


def test_rejects_empty_oversized_wrong_extension_and_magic_mismatch() -> None:
    with pytest.raises(AppError) as exc:
        detect_and_validate_upload(filename="empty.pdf", content_type=PDF_MEDIA_TYPE, data=b"")
    assert exc.value.status_code == 422
    assert exc.value.code == "corrupt_file"

    with pytest.raises(AppError) as exc:
        detect_and_validate_upload(
            filename="huge.pdf",
            content_type=PDF_MEDIA_TYPE,
            data=b"%PDF-" + b"x" * MAX_FILE_BYTES,
        )
    assert exc.value.status_code == 413
    assert exc.value.code == "payload_too_large"

    with pytest.raises(AppError) as exc:
        detect_and_validate_upload(filename="script.sh", content_type="text/plain", data=b"echo 1")
    assert exc.value.status_code == 415

    # Extension says .pdf, magic bytes are plaintext.
    with pytest.raises(AppError) as exc:
        detect_and_validate_upload(
            filename="fake.pdf",
            content_type=PDF_MEDIA_TYPE,
            data=b"not actually a pdf",
        )
    assert exc.value.status_code == 415

    # Extension says .docx, magic bytes are PDF.
    with pytest.raises(AppError) as exc:
        detect_and_validate_upload(
            filename="fake.docx",
            content_type=DOCX_MEDIA_TYPE,
            data=b"%PDF-1.4 fake",
        )
    assert exc.value.status_code == 415


def test_rejects_docx_zip_slip_xxe_and_corrupt_archive() -> None:
    # Zip missing word/document.xml -> 415
    buf_no_doc = io.BytesIO()
    with zipfile.ZipFile(buf_no_doc, "w") as zf:
        zf.writestr("hello.txt", "world")
    with pytest.raises(AppError) as exc:
        detect_and_validate_upload(
            filename="notdocx.docx",
            content_type=DOCX_MEDIA_TYPE,
            data=buf_no_doc.getvalue(),
        )
    assert exc.value.status_code == 415

    # Zip-slip traversal entry -> 422 unsafe_archive
    buf_slip = io.BytesIO()
    with zipfile.ZipFile(buf_slip, "w") as zf:
        zf.writestr("../evil.xml", "<x/>")
        zf.writestr("word/document.xml", "<w:document/>")
    with pytest.raises(AppError) as exc:
        detect_and_validate_upload(
            filename="slip.docx",
            content_type=DOCX_MEDIA_TYPE,
            data=buf_slip.getvalue(),
        )
    assert exc.value.status_code == 422
    assert exc.value.code == "unsafe_archive"

    # XXE entity expansion -> 422 unsafe_archive (defusedxml)
    xxe_xml = (
        '<?xml version="1.0"?>'
        '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>'
        "<root>&xxe;</root>"
    )
    buf_xxe = io.BytesIO()
    with zipfile.ZipFile(buf_xxe, "w") as zf:
        zf.writestr("word/document.xml", xxe_xml)
    with pytest.raises(AppError) as exc:
        detect_and_validate_upload(
            filename="xxe.docx",
            content_type=DOCX_MEDIA_TYPE,
            data=buf_xxe.getvalue(),
        )
    assert exc.value.status_code == 422
    assert exc.value.code == "unsafe_archive"


def test_parse_real_sample_docx_including_hindi_and_pdf() -> None:
    bilingual_path = SAMPLE_SOURCES / "03_bilingual_client_note.docx"
    data = bilingual_path.read_bytes()
    media = detect_and_validate_upload(
        filename=bilingual_path.name,
        content_type=DOCX_MEDIA_TYPE,
        data=data,
    )
    assert media == DOCX_MEDIA_TYPE
    parsed = parse_source_bytes(media_type=media, data=data)
    assert len(parsed.blocks) > 0
    assert parsed.pages is None
    # Verify Devanagari / Hindi text preserved cleanly.
    assert any("\u0900" <= ch <= "\u097f" for ch in parsed.search_text)

    pdf_path = SAMPLE_SOURCES / "02_commercial_terms.pdf"
    pdf_data = pdf_path.read_bytes()
    pdf_media = detect_and_validate_upload(
        filename=pdf_path.name,
        content_type=PDF_MEDIA_TYPE,
        data=pdf_data,
    )
    assert pdf_media == PDF_MEDIA_TYPE
    pdf_parsed = parse_source_bytes(media_type=pdf_media, data=pdf_data)
    assert pdf_parsed.pages is not None and pdf_parsed.pages >= 1
    assert len(pdf_parsed.blocks) > 0
    assert all(b["page"] is not None and b["page"] >= 1 for b in pdf_parsed.blocks)


def test_parse_corrupt_pdf_raises_422_corrupt_file() -> None:
    with pytest.raises(AppError) as exc:
        parse_source_bytes(media_type=PDF_MEDIA_TYPE, data=b"%PDF-1.7 garbage broken stream")
    assert exc.value.status_code == 422
    assert exc.value.code == "corrupt_file"


def test_reference_check_detects_moved_exact_modified_and_new_clauses() -> None:
    v1 = [
        {
            "ordinal": 0,
            "heading_path": "1. Confidentiality",
            "text": "1. Parties keep data secret.",
        },
        {
            "ordinal": 1,
            "heading_path": "2. Liability",
            "text": "2. Seller liability is INR 3,000,000.",
        },
    ]
    v2 = [
        {
            "ordinal": 0,
            "heading_path": "1. Notice",
            "text": "1. At least 30 days notice required.",
        },
        {
            "ordinal": 1,
            "heading_path": "2. Confidentiality",
            "text": "2. Parties keep data secret.",
        },
        {
            "ordinal": 2,
            "heading_path": "3. Liability",
            "text": "3. Seller liability is INR 4,000,000.",
        },
    ]
    mappings, unmatched = compute_reference_check(v1, v2)
    by_from = {m["from_ordinal"]: m for m in mappings}
    assert by_from[0]["match"] == "exact"
    assert by_from[0]["verdict"] == "valid"
    assert by_from[0]["to_ordinal"] == 1
    assert by_from[1]["match"] == "similar"
    assert by_from[1]["verdict"] == "needs_review"
    assert by_from[1]["to_ordinal"] == 2
    assert unmatched == [{"ordinal": 0, "heading": "1. Notice"}]
