"""Unit tests for canonical blocks, DOCX round-trip, TipTap output, and evidence extraction."""

from __future__ import annotations

import io
import uuid
import zipfile
from datetime import date
from pathlib import Path

from app.config import get_settings
from app.modules.documents.blocks import (
    blocks_equal,
    blocks_to_docx_bytes,
    blocks_to_tiptap_doc,
    canonicalize_block,
    compute_content_hash,
    detect_lang,
    docx_bytes_to_blocks,
    strip_rev,
)
from app.modules.files.evidence_extractor import extract_evidence_from_blocks
from app.modules.files.extractors import parse_docx_bytes, parse_pdf_bytes

SAMPLE_SOURCES: Path = get_settings().resolved_sample_data_dir / "sources"


def test_canonicalize_block_nfc_and_content_hash_ignores_rev() -> None:
    bid = str(uuid.uuid4())
    b1 = canonicalize_block(
        {
            "block_id": bid,
            "type": "paragraph",
            "level": None,
            "list": None,
            "lang": "en",
            "runs": [{"text": "Cafe\u0301 clause", "bold": True, "italic": False}],
            "rev": 1,
        }
    )
    b2 = {**b1, "rev": 99}
    assert b1["runs"][0]["text"] == "Caf\u00e9 clause"
    assert compute_content_hash([b1]) == compute_content_hash([b2])
    assert compute_content_hash([b1]) == compute_content_hash(strip_rev([b2]))
    assert blocks_equal(b1, b2)

    b3 = {**b1, "runs": [{"text": "Modified clause", "bold": True, "italic": False}]}
    assert not blocks_equal(b1, b3)
    assert compute_content_hash([b1]) != compute_content_hash([b3])


def test_detect_lang_hindi_and_english() -> None:
    assert detect_lang("This agreement governs the acquisition.") == "en"
    assert detect_lang("यह समझौता शर्तों को नियंत्रित करता है।") == "hi"


def test_bilingual_docx_round_trip_preserves_formatting_lists_and_hindi() -> None:
    raw_bytes = (SAMPLE_SOURCES / "03_bilingual_client_note.docx").read_bytes()
    blocks = docx_bytes_to_blocks(raw_bytes)
    assert len(blocks) >= 2
    full_text = "\n".join("".join(r["text"] for r in b["runs"]) for b in blocks)
    assert any("\u0900" <= ch <= "\u097f" for ch in full_text)
    assert any(b["lang"] == "hi" for b in blocks)

    synthetic = [
        canonicalize_block(
            {
                "block_id": str(uuid.uuid4()),
                "type": "heading",
                "level": 1,
                "list": None,
                "lang": "en",
                "runs": [{"text": "Master Agreement", "bold": True, "italic": False}],
            }
        ),
        canonicalize_block(
            {
                "block_id": str(uuid.uuid4()),
                "type": "list_item",
                "level": None,
                "list": {"kind": "bullet", "depth": 0},
                "lang": "en",
                "runs": [
                    {"text": "Bold item", "bold": True, "italic": False},
                    {"text": " and ", "bold": False, "italic": False},
                    {"text": "italic detail", "bold": False, "italic": True},
                ],
            }
        ),
        canonicalize_block(
            {
                "block_id": str(uuid.uuid4()),
                "type": "list_item",
                "level": None,
                "list": {"kind": "ordered", "depth": 0},
                "lang": "hi",
                "runs": [{"text": "समझौता प्रभावी होगा", "bold": True, "italic": True}],
            }
        ),
    ]
    exported = blocks_to_docx_bytes(synthetic)
    reimported = docx_bytes_to_blocks(exported)
    assert len(reimported) == 3

    assert reimported[0]["type"] == "heading"
    assert reimported[0]["level"] == 1
    assert "".join(r["text"] for r in reimported[0]["runs"]) == "Master Agreement"
    assert reimported[0]["runs"][0]["bold"] is True

    assert reimported[1]["type"] == "list_item"
    assert reimported[1]["list"] == {"kind": "bullet", "depth": 0}
    assert any(r["bold"] for r in reimported[1]["runs"])
    assert any(r["italic"] for r in reimported[1]["runs"])

    assert reimported[2]["type"] == "list_item"
    assert reimported[2]["list"] == {"kind": "ordered", "depth": 0}
    assert reimported[2]["lang"] == "hi"
    assert "समझौता" in "".join(r["text"] for r in reimported[2]["runs"])
    assert reimported[2]["runs"][0]["bold"] is True
    assert reimported[2]["runs"][0]["italic"] is True

    with zipfile.ZipFile(io.BytesIO(exported), "r") as zf:
        doc_xml = zf.read("word/document.xml").decode("utf-8")
    assert "w:bCs" in doc_xml
    assert "w:iCs" in doc_xml
    assert 'w:bidi="hi-IN"' in doc_xml


def test_blocks_to_tiptap_doc_structure() -> None:
    blocks = [
        canonicalize_block(
            {
                "block_id": str(uuid.uuid4()),
                "type": "heading",
                "level": 2,
                "list": None,
                "lang": "en",
                "runs": [{"text": "Liability", "bold": True, "italic": False}],
            }
        ),
        canonicalize_block(
            {
                "block_id": str(uuid.uuid4()),
                "type": "list_item",
                "level": None,
                "list": {"kind": "bullet", "depth": 0},
                "lang": "en",
                "runs": [{"text": "Cap item", "bold": False, "italic": True}],
            }
        ),
        canonicalize_block(
            {
                "block_id": str(uuid.uuid4()),
                "type": "paragraph",
                "level": None,
                "list": None,
                "lang": "en",
                "runs": [{"text": "Body text", "bold": False, "italic": False}],
            }
        ),
    ]
    tiptap = blocks_to_tiptap_doc(blocks)
    assert tiptap["type"] == "doc"
    node_types = [n["type"] for n in tiptap["content"]]
    assert node_types == ["heading", "listItem", "paragraph"]
    assert tiptap["content"][0]["attrs"]["blockId"] == blocks[0]["block_id"]
    assert tiptap["content"][0]["attrs"]["level"] == 2
    assert tiptap["content"][1]["attrs"]["listKind"] == "bullet"
    assert tiptap["content"][1]["attrs"]["listDepth"] == 0
    marks = tiptap["content"][0]["content"][0]["marks"]
    assert marks == [{"type": "bold"}]


def _assert_valid_quote_offsets(blocks: list[dict], candidates: list) -> None:
    by_ord = {b["ordinal"]: b["text"] for b in blocks}
    for c in candidates:
        if c.quote is not None:
            txt = by_ord[c.block_ordinal]
            assert txt[c.quote_start : c.quote_end] == c.quote


def test_evidence_extractor_v1_docx() -> None:
    parsed = parse_docx_bytes((SAMPLE_SOURCES / "01_acquisition_agreement_v1.docx").read_bytes())
    found = extract_evidence_from_blocks(parsed.blocks)
    _assert_valid_quote_offsets(parsed.blocks, found)

    by_key = {c.field_key: c for c in found}
    assert set(by_key.keys()) == {"effective_date", "liability_cap", "notice_period"}

    assert by_key["effective_date"].value_state == "value"
    assert by_key["effective_date"].value_date == date(2027, 6, 15)
    assert by_key["effective_date"].qualifier == "stated"

    assert by_key["liability_cap"].value_state == "value"
    assert by_key["liability_cap"].value_amount_minor == 300_000_000
    assert by_key["liability_cap"].value_currency == "INR"
    assert by_key["liability_cap"].qualifier == "stated"

    assert by_key["notice_period"].value_state == "unknown"
    assert by_key["notice_period"].unknown_reason == "clause_absent"
    assert by_key["notice_period"].value_days is None


def test_evidence_extractor_commercial_terms_pdf() -> None:
    parsed = parse_pdf_bytes((SAMPLE_SOURCES / "02_commercial_terms.pdf").read_bytes())
    found = extract_evidence_from_blocks(parsed.blocks)
    _assert_valid_quote_offsets(parsed.blocks, found)

    by_key = {c.field_key: c for c in found}
    assert by_key["effective_date"].value_state == "value"
    assert by_key["effective_date"].value_date == date(2027, 7, 1)
    assert by_key["effective_date"].qualifier == "proposed"

    assert by_key["liability_cap"].value_state == "value"
    assert by_key["liability_cap"].value_amount_minor == 500_000_000
    assert by_key["liability_cap"].qualifier == "proposed"

    assert by_key["notice_period"].value_state == "unknown"
    assert by_key["notice_period"].unknown_reason == "stated_undecided"
    assert by_key["notice_period"].value_days is None


def test_evidence_extractor_v2_docx() -> None:
    parsed = parse_docx_bytes((SAMPLE_SOURCES / "07_acquisition_agreement_v2.docx").read_bytes())
    found = extract_evidence_from_blocks(parsed.blocks)
    _assert_valid_quote_offsets(parsed.blocks, found)

    by_key = {c.field_key: c for c in found}
    assert by_key["effective_date"].value_date == date(2027, 7, 1)
    assert by_key["effective_date"].qualifier == "stated"

    assert by_key["liability_cap"].value_amount_minor == 400_000_000
    assert by_key["liability_cap"].qualifier == "stated"

    assert by_key["notice_period"].value_state == "value"
    assert by_key["notice_period"].value_days == 30
    assert by_key["notice_period"].qualifier == "stated"
