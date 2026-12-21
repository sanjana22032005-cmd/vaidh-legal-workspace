"""Secure file validation, zip-bomb/XXE guards, PDF/DOCX extraction, and reference check."""

from __future__ import annotations

import difflib
import io
import re
import unicodedata
import zipfile
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Any

import docx
import pdfplumber
from defusedxml import ElementTree as DefusedET
from defusedxml.common import DefusedXmlException
from lxml import etree

from app.core.errors import AppError

MAX_FILE_BYTES = 20 * 1024 * 1024  # 20 MiB (matches DB CHECK size_bytes <= 20971520)
PDF_MEDIA_TYPE = "application/pdf"
DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
ALLOWED_EXTENSIONS: dict[str, str] = {
    ".pdf": PDF_MEDIA_TYPE,
    ".docx": DOCX_MEDIA_TYPE,
}
PARSER_VERSION = "1.0.0"

# Archive safety limits (zip-bomb / zip-slip protection)
MAX_ZIP_ENTRIES = 1000
MAX_ZIP_UNCOMPRESSED_BYTES = 100 * 1024 * 1024  # 100 MiB
MAX_ZIP_SINGLE_ENTRY_BYTES = 50 * 1024 * 1024  # 50 MiB
MAX_ZIP_COMPRESSION_RATIO = 100

_CLAUSE_PREFIX_RE = re.compile(r"^\s*(?:clause\s+)?\d+(?:\.\d+)*[.):\-]?\s+", re.IGNORECASE)
_CONTROL_CHAR_RE = re.compile(r"[\x00-\x1f\x7f]")
_HEADING_LINE_RE = re.compile(r"^\s*\d+(?:\.\d+)*\.?\s+[A-Z\u0900-\u097F].{0,80}$")

_W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_W_P = f"{{{_W_NS}}}p"
_W_TBL = f"{{{_W_NS}}}tbl"
_W_TR = f"{{{_W_NS}}}tr"
_W_TC = f"{{{_W_NS}}}tc"
_W_T = f"{{{_W_NS}}}t"
_W_BR = f"{{{_W_NS}}}br"
_W_TAB = f"{{{_W_NS}}}tab"
_W_PPR = f"{{{_W_NS}}}pPr"
_W_PSTYLE = f"{{{_W_NS}}}pStyle"
_W_VAL = f"{{{_W_NS}}}val"


@dataclass(frozen=True, slots=True)
class ParsedDocument:
    """Extracted blocks, flattened search text, and optional PDF page count."""

    blocks: list[dict[str, Any]]
    search_text: str
    pages: int | None


def sanitize_original_filename(filename: str | None) -> str:
    """Return safe basename metadata only (never used as a filesystem path)."""
    if not filename:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="Uploaded file must include a filename.",
        )
    # Strip both POSIX and Windows directory separators.
    normalized = filename.replace("\\", "/")
    basename = PurePosixPath(normalized).name.strip()
    basename = _CONTROL_CHAR_RE.sub("", basename)
    if not basename or basename in {".", ".."}:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="Uploaded filename is invalid.",
        )
    if len(basename) > 255:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="Uploaded filename exceeds 255 characters.",
        )
    return basename


def normalize_folder_path(raw: str | None) -> str:
    """Validate and normalize slash-separated folder_path matching the DB CHECK constraint."""
    if raw is None:
        return ""
    path = raw.strip()
    if not path:
        return ""
    if (
        "\\" in path
        or _CONTROL_CHAR_RE.search(path)
        or path.startswith("/")
        or path.endswith("/")
        or "//" in path
    ):
        raise AppError(
            status_code=422,
            code="validation_error",
            message="folder_path must be slash-separated with no leading/trailing slash.",
        )
    parts = path.split("/")
    if any(part in {"", ".", ".."} for part in parts):
        raise AppError(
            status_code=422,
            code="validation_error",
            message="folder_path must not contain '..' or empty segments.",
        )
    return "/".join(parts)


def detect_and_validate_upload(
    *,
    filename: str,
    content_type: str | None,
    data: bytes,
) -> str:
    """Validate size, extension, magic bytes, and archive safety; return canonical media_type."""
    if len(data) > MAX_FILE_BYTES:
        raise AppError(
            status_code=413,
            code="payload_too_large",
            message="Uploaded file exceeds the 20 MiB limit.",
        )
    if len(data) == 0:
        raise AppError(
            status_code=422,
            code="corrupt_file",
            message="Uploaded file is empty.",
        )

    ext = PurePosixPath(filename.lower()).suffix
    expected_media_type = ALLOWED_EXTENSIONS.get(ext)
    if expected_media_type is None:
        raise AppError(
            status_code=415,
            code="unsupported_media_type",
            message="Only PDF (.pdf) and DOCX (.docx) files are supported.",
        )

    # Allow generic application/octet-stream from CLI/browser clients, otherwise require match.
    if content_type:
        ct = content_type.split(";", 1)[0].strip().lower()
        if ct and ct not in {expected_media_type, "application/octet-stream"}:
            raise AppError(
                status_code=415,
                code="unsupported_media_type",
                message="File Content-Type does not match file extension.",
            )

    if expected_media_type == PDF_MEDIA_TYPE:
        if not data.startswith(b"%PDF-"):
            raise AppError(
                status_code=415,
                code="unsupported_media_type",
                message="File contents do not match PDF format.",
            )
        return PDF_MEDIA_TYPE

    # DOCX must be a valid ZIP archive containing word/document.xml and passing safety checks.
    if not data.startswith(b"PK\x03\x04"):
        raise AppError(
            status_code=415,
            code="unsupported_media_type",
            message="File contents do not match DOCX format.",
        )
    _validate_docx_archive_safety(data)
    return DOCX_MEDIA_TYPE


def _validate_docx_archive_safety(data: bytes) -> None:
    """Block zip-bombs, path traversal, encrypted entries, and unsafe XML (XXE/billion laughs)."""
    try:
        with zipfile.ZipFile(io.BytesIO(data), mode="r") as zf:
            infos = zf.infolist()
            if len(infos) > MAX_ZIP_ENTRIES:
                raise AppError(
                    status_code=422,
                    code="unsafe_archive",
                    message="Archive contains too many entries.",
                )

            total_uncompressed = 0
            names: set[str] = set()
            for info in infos:
                name = info.filename
                if name in names:
                    raise AppError(
                        status_code=422,
                        code="unsafe_archive",
                        message="Archive contains duplicate entries.",
                    )
                names.add(name)

                # Reject path traversal / absolute paths inside archive.
                normalized = name.replace("\\", "/")
                if (
                    normalized.startswith("/")
                    or re.match(r"^[A-Za-z]:", normalized)
                    or ".." in normalized.split("/")
                ):
                    raise AppError(
                        status_code=422,
                        code="unsafe_archive",
                        message="Archive contains unsafe entry paths.",
                    )

                # Reject encrypted entries.
                if info.flag_bits & 0x1:
                    raise AppError(
                        status_code=422,
                        code="corrupt_file",
                        message="Encrypted archives are not supported.",
                    )

                if info.file_size > MAX_ZIP_SINGLE_ENTRY_BYTES:
                    raise AppError(
                        status_code=422,
                        code="unsafe_archive",
                        message="Archive entry exceeds allowed uncompressed size.",
                    )
                total_uncompressed += info.file_size
                if total_uncompressed > MAX_ZIP_UNCOMPRESSED_BYTES:
                    raise AppError(
                        status_code=422,
                        code="unsafe_archive",
                        message="Archive exceeds allowed total uncompressed size.",
                    )
                if info.compress_size > 0 and info.file_size > 0:
                    ratio = info.file_size / info.compress_size
                    if ratio > MAX_ZIP_COMPRESSION_RATIO and info.file_size > 1024 * 1024:
                        raise AppError(
                            status_code=422,
                            code="unsafe_archive",
                            message="Archive compression ratio exceeds safe limit.",
                        )

            if "word/document.xml" not in names:
                raise AppError(
                    status_code=415,
                    code="unsupported_media_type",
                    message="ZIP archive is not a valid DOCX document.",
                )

            # Bounded read + defusedxml check protects against spoofed ZIP size headers & XXE.
            actual_total_xml = 0
            for info in infos:
                if info.filename.lower().endswith((".xml", ".rels")):
                    chunks: list[bytes] = []
                    entry_actual = 0
                    with zf.open(info, "r") as stream:
                        while True:
                            chunk = stream.read(64 * 1024)
                            if not chunk:
                                break
                            entry_actual += len(chunk)
                            actual_total_xml += len(chunk)
                            if (
                                entry_actual > MAX_ZIP_SINGLE_ENTRY_BYTES
                                or actual_total_xml > MAX_ZIP_UNCOMPRESSED_BYTES
                            ):
                                raise AppError(
                                    status_code=422,
                                    code="unsafe_archive",
                                    message="Archive entry exceeds allowed uncompressed size.",
                                )
                            if (
                                info.compress_size > 0
                                and entry_actual > 1024 * 1024
                                and (entry_actual / info.compress_size) > MAX_ZIP_COMPRESSION_RATIO
                            ):
                                raise AppError(
                                    status_code=422,
                                    code="unsafe_archive",
                                    message="Archive compression ratio exceeds safe limit.",
                                )
                            chunks.append(chunk)
                    raw_xml = b"".join(chunks)
                    try:
                        DefusedET.fromstring(raw_xml)
                    except DefusedXmlException as exc:
                        raise AppError(
                            status_code=422,
                            code="unsafe_archive",
                            message="Document XML failed security validation.",
                        ) from exc
                    except Exception as exc:
                        raise AppError(
                            status_code=422,
                            code="corrupt_file",
                            message="Document XML is malformed.",
                        ) from exc
    except AppError:
        raise
    except zipfile.BadZipFile as exc:
        raise AppError(
            status_code=422,
            code="corrupt_file",
            message="File is not a valid DOCX archive.",
        ) from exc
    except Exception as exc:
        raise AppError(
            status_code=422,
            code="corrupt_file",
            message="Could not inspect uploaded DOCX file.",
        ) from exc


def _normalize_text(text: str) -> str:
    return unicodedata.normalize("NFC", text.replace("\r\n", "\n").replace("\r", "\n")).strip()


def _extract_docx_paragraph_text(elem: etree._Element) -> str:
    """Extract paragraph text cleanly via lxml preserving tabs and line breaks."""
    parts: list[str] = []
    for node in elem.iter():
        if node.tag == _W_T and node.text:
            parts.append(node.text)
        elif node.tag == _W_TAB:
            parts.append("\t")
        elif node.tag == _W_BR:
            parts.append("\n")
    return _normalize_text("".join(parts))


def _docx_heading_level(elem: etree._Element) -> int | None:
    ppr = elem.find(_W_PPR)
    if ppr is None:
        return None
    pstyle = ppr.find(_W_PSTYLE)
    if pstyle is None:
        return None
    style_val = (pstyle.get(_W_VAL) or "").strip()
    if style_val.lower() == "title":
        return 1
    match = re.match(r"^heading\s*(\d+)$", style_val, re.IGNORECASE)
    if match:
        return max(1, min(6, int(match.group(1))))
    return None


def parse_docx_bytes(data: bytes) -> ParsedDocument:
    """Extract ordered text blocks and heading paths from a validated DOCX file."""
    try:
        document = docx.Document(io.BytesIO(data))
        body = document.element.body
    except Exception as exc:
        raise AppError(
            status_code=422,
            code="corrupt_file",
            message="Could not parse DOCX document.",
        ) from exc

    blocks: list[dict[str, Any]] = []
    heading_stack: dict[int, str] = {}
    ordinal = 0

    for child in body:
        if child.tag == _W_P:
            text = _extract_docx_paragraph_text(child)
            if not text:
                continue
            level = _docx_heading_level(child)
            if level is not None:
                heading_stack = {k: v for k, v in heading_stack.items() if k < level}
                heading_stack[level] = text
            heading_path = " > ".join(heading_stack[k] for k in sorted(heading_stack)) or None
            blocks.append(
                {
                    "ordinal": ordinal,
                    "page": None,
                    "heading_path": heading_path,
                    "text": text,
                }
            )
            ordinal += 1
        elif child.tag == _W_TBL:
            heading_path = " > ".join(heading_stack[k] for k in sorted(heading_stack)) or None
            for row in child.findall(_W_TR):
                cells: list[str] = []
                for cell in row.findall(_W_TC):
                    cell_lines = [
                        _extract_docx_paragraph_text(p) for p in cell.findall(_W_P)
                    ]
                    cell_text = " ".join(line for line in cell_lines if line)
                    if cell_text:
                        cells.append(cell_text)
                row_text = " | ".join(cells)
                if row_text:
                    blocks.append(
                        {
                            "ordinal": ordinal,
                            "page": None,
                            "heading_path": heading_path,
                            "text": row_text,
                        }
                    )
                    ordinal += 1

    search_text = "\n".join(block["text"] for block in blocks)
    return ParsedDocument(blocks=blocks, search_text=search_text, pages=None)


def parse_pdf_bytes(data: bytes) -> ParsedDocument:
    """Extract ordered page-linked text blocks from a validated PDF file using pdfplumber."""
    try:
        blocks: list[dict[str, Any]] = []
        ordinal = 0
        current_heading: str | None = None

        with pdfplumber.open(io.BytesIO(data)) as pdf:
            page_count = len(pdf.pages)
            if page_count == 0:
                raise AppError(
                    status_code=422,
                    code="corrupt_file",
                    message="PDF contains no pages.",
                )

            for page_index, page in enumerate(pdf.pages, start=1):
                raw_text = page.extract_text() or ""
                normalized = _normalize_text(raw_text)
                if not normalized:
                    continue

                # Split into logical paragraphs using blank lines; fall back to non-empty lines.
                raw_chunks = [c.strip() for c in re.split(r"\n{2,}", normalized) if c.strip()]
                if len(raw_chunks) <= 1 and "\n" in normalized:
                    raw_chunks = [ln.strip() for ln in normalized.splitlines() if ln.strip()]

                for chunk in raw_chunks:
                    clean = re.sub(r"[ \t]+", " ", chunk).strip()
                    if not clean:
                        continue
                    if _HEADING_LINE_RE.match(clean) and len(clean) <= 90:
                        current_heading = clean
                    blocks.append(
                        {
                            "ordinal": ordinal,
                            "page": page_index,
                            "heading_path": current_heading,
                            "text": clean,
                        }
                    )
                    ordinal += 1

        search_text = "\n".join(block["text"] for block in blocks)
        return ParsedDocument(blocks=blocks, search_text=search_text, pages=page_count)
    except AppError:
        raise
    except Exception as exc:
        raise AppError(
            status_code=422,
            code="corrupt_file",
            message="Could not parse PDF document.",
        ) from exc


def parse_source_bytes(*, media_type: str, data: bytes) -> ParsedDocument:
    """Dispatch extraction by validated canonical media_type."""
    if media_type == PDF_MEDIA_TYPE:
        return parse_pdf_bytes(data)
    if media_type == DOCX_MEDIA_TYPE:
        return parse_docx_bytes(data)
    raise AppError(
        status_code=415,
        code="unsupported_media_type",
        message="Unsupported document type.",
    )


def _normalize_clause_text(text: str) -> str:
    stripped = _CLAUSE_PREFIX_RE.sub("", _normalize_text(text))
    return re.sub(r"\s+", " ", stripped).strip().lower()


def compute_reference_check(
    from_blocks: list[dict[str, Any]],
    to_blocks: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Compare two versions' blocks (exact clause-number-stripped or fuzzy similarity)."""
    to_norm = [_normalize_clause_text(b["text"]) for b in to_blocks]
    matched_to_indices: set[int] = set()
    mappings: list[dict[str, Any]] = []

    # Pass 1: exact normalized matches (detects moved-but-unchanged clauses cleanly).
    pending_from: list[dict[str, Any]] = []
    for fb in from_blocks:
        fn = _normalize_clause_text(fb["text"])
        exact_idx = next(
            (i for i, tn in enumerate(to_norm) if i not in matched_to_indices and tn == fn and fn),
            None,
        )
        if exact_idx is not None:
            matched_to_indices.add(exact_idx)
            tb = to_blocks[exact_idx]
            mappings.append(
                {
                    "from_ordinal": fb["ordinal"],
                    "from_heading": fb.get("heading_path"),
                    "to_ordinal": tb["ordinal"],
                    "to_heading": tb.get("heading_path"),
                    "match": "exact",
                    "similarity": 1.0,
                    "verdict": "valid",
                }
            )
        else:
            pending_from.append(fb)

    # Pass 2: best fuzzy matches for modified clauses.
    for fb in pending_from:
        fn = _normalize_clause_text(fb["text"])
        best_idx: int | None = None
        best_score = 0.0
        for i, tn in enumerate(to_norm):
            if i in matched_to_indices or not tn or not fn:
                continue
            score = difflib.SequenceMatcher(None, fn, tn).ratio()
            if score > best_score:
                best_score = score
                best_idx = i
        if best_idx is not None and best_score >= 0.55:
            matched_to_indices.add(best_idx)
            tb = to_blocks[best_idx]
            mappings.append(
                {
                    "from_ordinal": fb["ordinal"],
                    "from_heading": fb.get("heading_path"),
                    "to_ordinal": tb["ordinal"],
                    "to_heading": tb.get("heading_path"),
                    "match": "similar",
                    "similarity": round(best_score, 4),
                    "verdict": "needs_review",
                }
            )

    unmatched_new = [
        {"ordinal": tb["ordinal"], "heading": tb.get("heading_path")}
        for i, tb in enumerate(to_blocks)
        if i not in matched_to_indices
    ]
    return mappings, unmatched_new
