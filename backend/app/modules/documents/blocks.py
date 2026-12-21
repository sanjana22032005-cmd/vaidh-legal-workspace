"""Canonical block model, hashing, TipTap mapping, and DOCX import/export (incl. Hindi)."""

from __future__ import annotations

import copy
import hashlib
import io
import json
import re
import unicodedata
import uuid
from typing import Any

import docx
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

from app.core.errors import AppError
from app.core.ids import uuid7

_DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")
_W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_W_P = f"{{{_W_NS}}}p"
_W_TBL = f"{{{_W_NS}}}tbl"
_W_TR = f"{{{_W_NS}}}tr"
_W_TC = f"{{{_W_NS}}}tc"
_W_R = f"{{{_W_NS}}}r"
_W_T = f"{{{_W_NS}}}t"
_W_BR = f"{{{_W_NS}}}br"
_W_TAB = f"{{{_W_NS}}}tab"
_W_PPR = f"{{{_W_NS}}}pPr"
_W_PSTYLE = f"{{{_W_NS}}}pStyle"
_W_NUMPR = f"{{{_W_NS}}}numPr"
_W_ILVL = f"{{{_W_NS}}}ilvl"
_W_NUMID = f"{{{_W_NS}}}numId"
_W_RPR = f"{{{_W_NS}}}rPr"
_W_B = f"{{{_W_NS}}}b"
_W_BCS = f"{{{_W_NS}}}bCs"
_W_I = f"{{{_W_NS}}}i"
_W_ICS = f"{{{_W_NS}}}iCs"
_W_VAL = f"{{{_W_NS}}}val"
_W_ABSTRACT_NUM = f"{{{_W_NS}}}abstractNum"
_W_NUM = f"{{{_W_NS}}}num"
_W_ABSTRACT_NUM_ID = f"{{{_W_NS}}}abstractNumId"
_W_LVL = f"{{{_W_NS}}}lvl"
_W_NUM_FMT = f"{{{_W_NS}}}numFmt"

_VALID_BLOCK_TYPES = {"paragraph", "heading", "list_item"}
_VALID_LIST_KINDS = {"bullet", "ordered"}
_FALSE_TOGGLES = {"0", "false", "off", "none"}


def nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text.replace("\r\n", "\n").replace("\r", "\n"))


def detect_lang(text: str) -> str:
    """Return 'hi' when Devanagari characters appear, else 'en'."""
    return "hi" if _DEVANAGARI_RE.search(text) else "en"


def block_plain_text(block: dict[str, Any]) -> str:
    """Flatten a block's runs into plain text."""
    return "".join(str(run.get("text", "")) for run in block.get("runs", []))


def blocks_plain_text(blocks: list[dict[str, Any]]) -> str:
    """Flatten an ordered block array into searchable plain text."""
    return "\n".join(block_plain_text(b) for b in blocks if block_plain_text(b))


def extract_block_ids(blocks: list[dict[str, Any]]) -> list[uuid.UUID]:
    """Return UUID objects for all blocks in order."""
    return [uuid.UUID(str(b["block_id"])) for b in blocks]


def canonicalize_block(block: dict[str, Any], *, keep_rev: bool = False) -> dict[str, Any]:
    """Normalize and validate one canonical block dictionary."""
    if not isinstance(block, dict):
        raise AppError(status_code=422, code="validation_error", message="Block must be an object.")
    raw_id = block.get("block_id")
    try:
        block_id = str(uuid.UUID(str(raw_id)))
    except (ValueError, TypeError) as exc:
        raise AppError(
            status_code=422, code="validation_error", message="Block block_id must be a valid UUID."
        ) from exc

    btype = block.get("type")
    if btype not in _VALID_BLOCK_TYPES:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="Block type must be 'paragraph', 'heading', or 'list_item'.",
        )

    level = block.get("level")
    if btype == "heading":
        if not isinstance(level, int) or isinstance(level, bool) or not (1 <= level <= 6):
            raise AppError(
                status_code=422,
                code="validation_error",
                message="Heading blocks require an integer level between 1 and 6.",
            )
    else:
        level = None

    raw_list = block.get("list")
    if btype == "list_item":
        if not isinstance(raw_list, dict):
            raise AppError(
                status_code=422,
                code="validation_error",
                message="list_item blocks require a list object with kind and depth.",
            )
        kind = raw_list.get("kind")
        depth = raw_list.get("depth", 0)
        if kind not in _VALID_LIST_KINDS:
            raise AppError(
                status_code=422,
                code="validation_error",
                message="list.kind must be 'bullet' or 'ordered'.",
            )
        if not isinstance(depth, int) or isinstance(depth, bool) or not (0 <= depth <= 6):
            raise AppError(
                status_code=422,
                code="validation_error",
                message="list.depth must be an integer between 0 and 6.",
            )
        list_meta: dict[str, Any] | None = {"kind": kind, "depth": depth}
    else:
        list_meta = None

    raw_runs = block.get("runs")
    if not isinstance(raw_runs, list):
        raise AppError(
            status_code=422, code="validation_error", message="Block runs must be an array."
        )
    runs: list[dict[str, Any]] = []
    for run in raw_runs:
        if not isinstance(run, dict) or not isinstance(run.get("text"), str):
            raise AppError(
                status_code=422,
                code="validation_error",
                message="Each run must be an object with a string 'text' field.",
            )
        text = nfc(run["text"])
        if not text and len(raw_runs) > 1:
            continue
        runs.append(
            {
                "text": text,
                "bold": bool(run.get("bold", False)),
                "italic": bool(run.get("italic", False)),
            }
        )
    if not runs:
        runs = [{"text": "", "bold": False, "italic": False}]

    combined = "".join(r["text"] for r in runs)
    raw_lang = block.get("lang")
    lang = str(raw_lang) if raw_lang else detect_lang(combined)

    out: dict[str, Any] = {
        "block_id": block_id,
        "type": btype,
        "level": level,
        "list": list_meta,
        "lang": lang,
        "runs": runs,
    }
    if keep_rev and "rev" in block:
        out["rev"] = int(block["rev"])
    return out


def strip_rev(blocks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return canonical block copies without working-copy 'rev' fields."""
    return [canonicalize_block(b, keep_rev=False) for b in blocks]


def seed_working_content(blocks: list[dict[str, Any]], *, rev: int = 1) -> list[dict[str, Any]]:
    """Attach initial per-block 'rev' markers when seeding a branch working copy."""
    seeded: list[dict[str, Any]] = []
    for block in blocks:
        clean = canonicalize_block(block, keep_rev=False)
        clean["rev"] = rev
        seeded.append(clean)
    return seeded


def compute_content_hash(blocks: list[dict[str, Any]]) -> str:
    """SHA-256 of canonical JSON serialization WITHOUT 'rev' (sorted keys, NFC, no spaces)."""
    canonical = strip_rev(blocks)
    encoded = json.dumps(
        canonical,
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def blocks_equal(a: dict[str, Any] | None, b: dict[str, Any] | None) -> bool:
    """Compare two blocks ignoring their per-block 'rev' field."""
    if a is None or b is None:
        return a is b
    ca = canonicalize_block(a, keep_rev=False)
    cb = canonicalize_block(b, keep_rev=False)
    return ca == cb


def _toggle_on(rpr: Any, tag: str) -> bool:
    if rpr is None:
        return False
    el = rpr.find(tag)
    if el is None:
        return False
    val = (el.get(_W_VAL) or "").strip().lower()
    return val not in _FALSE_TOGGLES


def _load_numbering_map(document: Any) -> dict[str, str]:
    """Map OOXML numId -> 'bullet' | 'ordered'."""
    result: dict[str, str] = {}
    try:
        num_part = document.part.numbering_part
    except Exception:
        return result
    if num_part is None:
        return result
    root = num_part.element
    abstract_fmts: dict[str, str] = {}
    for ab in root.findall(_W_ABSTRACT_NUM):
        ab_id = ab.get(_W_ABSTRACT_NUM_ID)
        if not ab_id:
            continue
        lvl = ab.find(_W_LVL)
        fmt = ""
        if lvl is not None:
            fmt_el = lvl.find(_W_NUM_FMT)
            if fmt_el is not None:
                fmt = (fmt_el.get(_W_VAL) or "").lower()
        abstract_fmts[ab_id] = "bullet" if fmt == "bullet" else "ordered"

    for num in root.findall(_W_NUM):
        num_id = num.get(_W_NUMID)
        ab_ref = num.find(_W_ABSTRACT_NUM_ID)
        if num_id and ab_ref is not None:
            ref_id = ab_ref.get(_W_VAL)
            if ref_id in abstract_fmts:
                result[num_id] = abstract_fmts[ref_id]
    return result


def _merge_adjacent_runs(runs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged: list[dict[str, Any]] = []
    for run in runs:
        if not run["text"]:
            continue
        if (
            merged
            and merged[-1]["bold"] == run["bold"]
            and merged[-1]["italic"] == run["italic"]
        ):
            merged[-1]["text"] += run["text"]
        else:
            merged.append(dict(run))
    return merged or [{"text": "", "bold": False, "italic": False}]


def _extract_runs(p_elem: Any) -> list[dict[str, Any]]:
    runs: list[dict[str, Any]] = []
    for r_elem in p_elem.findall(_W_R):
        rpr = r_elem.find(_W_RPR)
        bold = _toggle_on(rpr, _W_B) or _toggle_on(rpr, _W_BCS)
        italic = _toggle_on(rpr, _W_I) or _toggle_on(rpr, _W_ICS)
        parts: list[str] = []
        for child in r_elem:
            if child.tag == _W_T and child.text:
                parts.append(child.text)
            elif child.tag == _W_TAB:
                parts.append("\t")
            elif child.tag == _W_BR:
                parts.append("\n")
        text = nfc("".join(parts))
        if text:
            runs.append({"text": text, "bold": bold, "italic": italic})
    return _merge_adjacent_runs(runs)


def _heading_level(p_elem: Any) -> int | None:
    ppr = p_elem.find(_W_PPR)
    if ppr is None:
        return None
    pstyle = ppr.find(_W_PSTYLE)
    if pstyle is None:
        return None
    val = (pstyle.get(_W_VAL) or "").strip()
    if val.lower() == "title":
        return 1
    match = re.match(r"^heading\s*(\d+)$", val, re.IGNORECASE)
    if match:
        return max(1, min(6, int(match.group(1))))
    return None


def _list_info(p_elem: Any, num_map: dict[str, str]) -> dict[str, Any] | None:
    ppr = p_elem.find(_W_PPR)
    if ppr is None:
        return None
    numpr = ppr.find(_W_NUMPR)
    if numpr is not None:
        ilvl_el = numpr.find(_W_ILVL)
        numid_el = numpr.find(_W_NUMID)
        depth = int(ilvl_el.get(_W_VAL, "0")) if ilvl_el is not None else 0
        depth = max(0, min(6, depth))
        num_id = numid_el.get(_W_VAL) if numid_el is not None else None
        kind = num_map.get(num_id or "", "bullet")
        return {"kind": kind, "depth": depth}

    # Style-based fallback (e.g., List Bullet / List Number).
    pstyle = ppr.find(_W_PSTYLE)
    if pstyle is not None:
        val = (pstyle.get(_W_VAL) or "").lower()
        if "bullet" in val:
            return {"kind": "bullet", "depth": 0}
        if "number" in val:
            return {"kind": "ordered", "depth": 0}
    return None


def docx_bytes_to_blocks(data: bytes) -> list[dict[str, Any]]:
    """Import DOCX bytes into canonical blocks preserving headings, marks, lists, and Hindi."""
    try:
        document = docx.Document(io.BytesIO(data))
        body = document.element.body
        num_map = _load_numbering_map(document)
    except Exception as exc:
        raise AppError(
            status_code=422,
            code="corrupt_file",
            message="Could not map DOCX document to canonical blocks.",
        ) from exc

    blocks: list[dict[str, Any]] = []
    for child in body:
        if child.tag == _W_P:
            runs = _extract_runs(child)
            full_text = "".join(r["text"] for r in runs).strip()
            if not full_text:
                continue
            level = _heading_level(child)
            lst = _list_info(child, num_map)
            if level is not None:
                btype = "heading"
                lst = None
            elif lst is not None:
                btype = "list_item"
                level = None
            else:
                btype = "paragraph"
                level = None
            blocks.append(
                {
                    "block_id": str(uuid7()),
                    "type": btype,
                    "level": level,
                    "list": lst,
                    "lang": detect_lang(full_text),
                    "runs": runs,
                }
            )
        elif child.tag == _W_TBL:
            for row in child.findall(_W_TR):
                cell_texts: list[str] = []
                for cell in row.findall(_W_TC):
                    lines = [
                        "".join(r["text"] for r in _extract_runs(p)).strip()
                        for p in cell.findall(_W_P)
                    ]
                    joined = " ".join(ln for ln in lines if ln)
                    if joined:
                        cell_texts.append(joined)
                if cell_texts:
                    row_str = nfc(" | ".join(cell_texts))
                    blocks.append(
                        {
                            "block_id": str(uuid7()),
                            "type": "paragraph",
                            "level": None,
                            "list": None,
                            "lang": detect_lang(row_str),
                            "runs": [{"text": row_str, "bold": False, "italic": False}],
                        }
                    )
    return blocks


def _apply_complex_script_properties(run: Any, *, bold: bool, italic: bool, is_hindi: bool) -> None:
    rpr = run._r.get_or_add_rPr()
    if bold:
        run.bold = True
        rpr.append(OxmlElement("w:bCs"))
    if italic:
        run.italic = True
        rpr.append(OxmlElement("w:iCs"))
    if is_hindi:
        rfonts = rpr.find(qn("w:rFonts"))
        if rfonts is None:
            rfonts = OxmlElement("w:rFonts")
            rpr.append(rfonts)
        rfonts.set(qn("w:ascii"), "Noto Sans Devanagari")
        rfonts.set(qn("w:hAnsi"), "Noto Sans Devanagari")
        rfonts.set(qn("w:cs"), "Noto Sans Devanagari")
        lang_el = OxmlElement("w:lang")
        lang_el.set(qn("w:bidi"), "hi-IN")
        rpr.append(lang_el)


def blocks_to_docx_bytes(blocks: list[dict[str, Any]], *, title: str | None = None) -> bytes:
    """Export canonical blocks to DOCX with headings, marks, lists, and Hindi complex-script."""
    doc = docx.Document()
    if title:
        doc.core_properties.title = title

    for block in blocks:
        btype = block.get("type", "paragraph")
        if btype == "heading":
            level = int(block.get("level") or 1)
            paragraph = doc.add_heading("", level=max(1, min(6, level)))
        elif btype == "list_item":
            list_meta = block.get("list") or {}
            style_name = "List Number" if list_meta.get("kind") == "ordered" else "List Bullet"
            try:
                paragraph = doc.add_paragraph(style=style_name)
            except KeyError:
                paragraph = doc.add_paragraph()
        else:
            paragraph = doc.add_paragraph()

        for rdata in block.get("runs", []):
            text = nfc(str(rdata.get("text", "")))
            if not text:
                continue
            run = paragraph.add_run(text)
            is_hi = bool(_DEVANAGARI_RE.search(text)) or block.get("lang") == "hi"
            _apply_complex_script_properties(
                run,
                bold=bool(rdata.get("bold", False)),
                italic=bool(rdata.get("italic", False)),
                is_hindi=is_hi,
            )

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def blocks_to_tiptap_doc(blocks: list[dict[str, Any]]) -> dict[str, Any]:
    """Convert canonical blocks to TipTap/ProseMirror JSON with stable block_id attrs."""
    content: list[dict[str, Any]] = []
    for block in blocks:
        inline: list[dict[str, Any]] = []
        for run in block.get("runs", []):
            text = run.get("text", "")
            if not text:
                continue
            marks: list[dict[str, str]] = []
            if run.get("bold"):
                marks.append({"type": "bold"})
            if run.get("italic"):
                marks.append({"type": "italic"})
            node: dict[str, Any] = {"type": "text", "text": text}
            if marks:
                node["marks"] = marks
            inline.append(node)

        attrs: dict[str, Any] = {
            "blockId": block["block_id"],
            "lang": block.get("lang"),
        }
        if "rev" in block:
            attrs["rev"] = block["rev"]

        btype = block["type"]
        if btype == "heading":
            attrs["level"] = block.get("level") or 1
            content.append({"type": "heading", "attrs": attrs, "content": inline})
        elif btype == "list_item":
            list_meta = block.get("list") or {"kind": "bullet", "depth": 0}
            attrs["listKind"] = list_meta["kind"]
            attrs["listDepth"] = list_meta["depth"]
            content.append({"type": "listItem", "attrs": attrs, "content": inline})
        else:
            content.append({"type": "paragraph", "attrs": attrs, "content": inline})
    return {"type": "doc", "content": content}


def clone_blocks(blocks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return copy.deepcopy(blocks)
