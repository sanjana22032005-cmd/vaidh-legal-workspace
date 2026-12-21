"""Files service: encrypted upload, replacement, retrieval, download, blocks, workspace, search."""

from __future__ import annotations

import hashlib
import re
import uuid
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote

from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.crypto import decrypt_source_bytes, encrypt_source_bytes
from app.core.errors import AppError
from app.core.ids import uuid7
from app.modules.documents.models import Document
from app.modules.files.extractors import (
    PARSER_VERSION,
    PDF_MEDIA_TYPE,
    compute_reference_check,
    detect_and_validate_upload,
    normalize_folder_path,
    parse_source_bytes,
    sanitize_original_filename,
)
from app.modules.files.models import EvidenceEntry, SourceFile
from app.modules.files.schemas import (
    DocumentSummaryItem,
    ParseSummary,
    ReferenceCheckResponse,
    ReferenceImpact,
    ReferenceMappingItem,
    SearchResponse,
    SearchResultItem,
    SourceBlockItem,
    SourceBlocksResponse,
    SourceFileResponse,
    SourceGroupVersionsResponse,
    SourceRevisionMetadata,
    SourceUploadMetadata,
    UnmatchedBlockItem,
    UploadRevisionResponse,
    UploadSourceResponse,
    WorkspaceResponse,
    WorkspaceSourceFileItem,
)
from app.modules.identity.models import User
from app.modules.identity.policy import CaseAccess, CasePolicy
from app.modules.identity.schemas import UserRef
from app.modules.platform.service import (
    canonical_request_hash,
    lookup_idempotency_key,
    store_idempotency_key,
    write_audit_event,
)

# Explicit metadata projection: ciphertext, nonce, and wrapped_dek are NEVER selected here.
_SF_METADATA_COLS = (
    SourceFile.id,
    SourceFile.case_id,
    SourceFile.source_group_id,
    SourceFile.source_key,
    SourceFile.revision_no,
    SourceFile.replaces_file_id,
    SourceFile.display_name,
    SourceFile.folder_path,
    SourceFile.original_filename,
    SourceFile.media_type,
    SourceFile.size_bytes,
    SourceFile.sha256,
    SourceFile.uploaded_by,
    SourceFile.created_at,
    User.display_name.label("uploader_name"),
    User.email.label("uploader_email"),
)

_RANGE_HEADER_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


@dataclass(frozen=True, slots=True)
class DownloadPayload:
    content: bytes
    status_code: int
    media_type: str
    content_disposition: str
    sha256: str
    total_size: int
    content_range: str | None = None


def _row_to_source_file_response(
    row: Any,
    *,
    is_latest: bool,
    show_email: bool,
) -> SourceFileResponse:
    return SourceFileResponse(
        id=row.id,
        case_id=row.case_id,
        source_group_id=row.source_group_id,
        source_key=row.source_key,
        revision_no=row.revision_no,
        replaces_file_id=row.replaces_file_id,
        is_latest=is_latest,
        label=None if is_latest else "Older version",
        display_name=row.display_name,
        folder_path=row.folder_path,
        original_filename=row.original_filename,
        media_type=row.media_type,
        size_bytes=row.size_bytes,
        sha256=row.sha256,
        uploaded_by=UserRef(
            id=row.uploaded_by,
            display_name=row.uploader_name,
            email=row.uploader_email if show_email else None,
        ),
        created_at=row.created_at,
    )


def _content_disposition_header(disposition: str, original_filename: str) -> str:
    ascii_fallback = re.sub(r'[^A-Za-z0-9._ -]', "_", original_filename).strip() or "document"
    encoded = quote(original_filename, safe="")
    return f"{disposition}; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded}"


def _parse_byte_range(range_header: str, total_size: int) -> tuple[int, int]:
    """Parse a single HTTP byte Range header; raise 416 if unsatisfiable."""
    match = _RANGE_HEADER_RE.match(range_header.strip())
    if not match or (match.group(1) == "" and match.group(2) == ""):
        raise AppError(
            status_code=416,
            code="bad_request",
            message="Requested range is not satisfiable.",
            headers={"Content-Range": f"bytes */{total_size}"},
        )
    start_s, end_s = match.group(1), match.group(2)
    if start_s == "":
        suffix = int(end_s)
        if suffix <= 0:
            raise AppError(
                status_code=416,
                code="bad_request",
                message="Requested range is not satisfiable.",
                headers={"Content-Range": f"bytes */{total_size}"},
            )
        start = max(0, total_size - suffix)
        end = total_size - 1
    else:
        start = int(start_s)
        end = int(end_s) if end_s != "" else total_size - 1
        end = min(end, total_size - 1)
    if start >= total_size or start > end:
        raise AppError(
            status_code=416,
            code="bad_request",
            message="Requested range is not satisfiable.",
            headers={"Content-Range": f"bytes */{total_size}"},
        )
    return start, end


async def _fetch_metadata_row(
    session: AsyncSession,
    *,
    case_id: uuid.UUID,
    file_id: uuid.UUID,
) -> Any | None:
    return (
        await session.execute(
            select(*_SF_METADATA_COLS)
            .join(User, User.id == SourceFile.uploaded_by)
            .where(SourceFile.case_id == case_id, SourceFile.id == file_id)
        )
    ).first()


async def _is_latest_in_group(
    session: AsyncSession,
    *,
    case_id: uuid.UUID,
    source_group_id: uuid.UUID,
    revision_no: int,
) -> bool:
    max_rev = await session.scalar(
        select(func.max(SourceFile.revision_no)).where(
            SourceFile.case_id == case_id,
            SourceFile.source_group_id == source_group_id,
        )
    )
    return max_rev == revision_no


async def upload_source_file(
    session: AsyncSession,
    *,
    access: CaseAccess,
    filename: str | None,
    content_type: str | None,
    data: bytes,
    metadata: SourceUploadMetadata,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    """S1: Validate, parse, encrypt, and insert revision 1 of a source file in one transaction."""
    safe_name = sanitize_original_filename(filename)
    file_sha256 = hashlib.sha256(data).hexdigest()
    scope = f"case.{access.case.id}.source.upload"
    req_hash = canonical_request_hash(
        {
            "metadata": metadata.model_dump(),
            "filename": safe_name,
            "sha256": file_sha256,
            "size_bytes": len(data),
        }
    )

    replay = await lookup_idempotency_key(
        session,
        user_id=access.user.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
    )
    if replay is not None:
        status_code, body = replay
        return body, status_code, True

    media_type = detect_and_validate_upload(
        filename=safe_name,
        content_type=content_type,
        data=data,
    )
    parsed = parse_source_bytes(media_type=media_type, data=data)

    settings = get_settings()
    file_id = uuid7()
    encrypted = encrypt_source_bytes(
        data,
        file_id=file_id,
        case_id=access.case.id,
        master_key=settings.get_master_key_bytes(),
        kek_id=settings.kek_id,
    )

    source = SourceFile(
        id=file_id,
        case_id=access.case.id,
        source_group_id=file_id,
        source_key=metadata.source_key,
        revision_no=1,
        replaces_file_id=None,
        display_name=metadata.display_name,
        folder_path=metadata.folder_path,
        original_filename=safe_name,
        media_type=media_type,
        size_bytes=encrypted.size_bytes,
        sha256=encrypted.sha256,
        ciphertext=encrypted.ciphertext,
        nonce=encrypted.nonce,
        wrapped_dek=encrypted.wrapped_dek,
        kek_id=encrypted.kek_id,
        blocks=parsed.blocks,
        search_text=parsed.search_text,
        parser_version=PARSER_VERSION,
        uploaded_by=access.user.id,
    )

    try:
        session.add(source)
        await session.flush()

        sf_resp = SourceFileResponse(
            id=source.id,
            case_id=source.case_id,
            source_group_id=source.source_group_id,
            source_key=source.source_key,
            revision_no=source.revision_no,
            replaces_file_id=None,
            is_latest=True,
            label=None,
            display_name=source.display_name,
            folder_path=source.folder_path,
            original_filename=source.original_filename,
            media_type=source.media_type,
            size_bytes=source.size_bytes,
            sha256=source.sha256,
            uploaded_by=UserRef(
                id=access.user.id,
                display_name=access.user.display_name,
                email=access.user.email if access.role == "partner" else None,
            ),
            created_at=source.created_at,
        )
        body = UploadSourceResponse(
            source_file=sf_resp,
            parse=ParseSummary(blocks=len(parsed.blocks), pages=parsed.pages),
        ).model_dump(mode="json")

        await write_audit_event(
            session,
            action="source.uploaded",
            outcome="success",
            entity_type="source_file",
            actor_user_id=access.user.id,
            firm_id=access.user.firm_id,
            case_id=access.case.id,
            entity_id=source.id,
            request_id=request_id,
            details={
                "source_group_id": str(source.source_group_id),
                "revision_no": 1,
                "media_type": media_type,
                "size_bytes": encrypted.size_bytes,
                "blocks": len(parsed.blocks),
            },
            ip=ip,
        )
        concurrent_replay = await store_idempotency_key(
            session,
            user_id=access.user.id,
            case_id=access.case.id,
            scope=scope,
            idempotency_key=idempotency_key,
            request_hash=req_hash,
            response_status=201,
            response_body=body,
        )
        if concurrent_replay is not None:
            await session.rollback()
            r_status, r_body = concurrent_replay
            return r_body, r_status, True
        await session.commit()
        return body, 201, False
    except IntegrityError as exc:
        await session.rollback()
        raise AppError(
            status_code=409,
            code="name_conflict",
            message="A source file with this name in the folder or source_key already exists.",
        ) from exc


async def upload_source_revision(
    session: AsyncSession,
    *,
    access: CaseAccess,
    source_group_id: str,
    filename: str | None,
    content_type: str | None,
    data: bytes,
    metadata: SourceRevisionMetadata,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    """S2: Upload an immutable replacement version pointing to the current latest version."""
    group_uuid = CasePolicy.parse_uuid_or_404(source_group_id)
    safe_name = sanitize_original_filename(filename)
    file_sha256 = hashlib.sha256(data).hexdigest()
    scope = f"case.{access.case.id}.source.{group_uuid}.revision"
    req_hash = canonical_request_hash(
        {
            "metadata": metadata.model_dump(mode="json"),
            "filename": safe_name,
            "sha256": file_sha256,
            "size_bytes": len(data),
        }
    )

    replay = await lookup_idempotency_key(
        session,
        user_id=access.user.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
    )
    if replay is not None:
        status_code, body = replay
        return body, status_code, True

    # Lock latest metadata row in this group (within case_id). Never load ciphertext.
    latest_row = (
        await session.execute(
            select(*_SF_METADATA_COLS)
            .join(User, User.id == SourceFile.uploaded_by)
            .where(
                SourceFile.case_id == access.case.id,
                SourceFile.source_group_id == group_uuid,
            )
            .order_by(SourceFile.revision_no.desc())
            .limit(1)
            .with_for_update(of=SourceFile)
        )
    ).first()
    if latest_row is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")

    if metadata.replaces_file_id != latest_row.id:
        raise AppError(
            status_code=409,
            code="stale_replace_target",
            message="Replacement must target the current latest version of this source.",
            details={"latest_file_id": str(latest_row.id)},
        )

    media_type = detect_and_validate_upload(
        filename=safe_name,
        content_type=content_type,
        data=data,
    )
    parsed = parse_source_bytes(media_type=media_type, data=data)

    settings = get_settings()
    new_file_id = uuid7()
    encrypted = encrypt_source_bytes(
        data,
        file_id=new_file_id,
        case_id=access.case.id,
        master_key=settings.get_master_key_bytes(),
        kek_id=settings.kek_id,
    )

    new_source = SourceFile(
        id=new_file_id,
        case_id=access.case.id,
        source_group_id=group_uuid,
        source_key=latest_row.source_key,
        revision_no=latest_row.revision_no + 1,
        replaces_file_id=latest_row.id,
        display_name=latest_row.display_name,
        folder_path=latest_row.folder_path,
        original_filename=safe_name,
        media_type=media_type,
        size_bytes=encrypted.size_bytes,
        sha256=encrypted.sha256,
        ciphertext=encrypted.ciphertext,
        nonce=encrypted.nonce,
        wrapped_dek=encrypted.wrapped_dek,
        kek_id=encrypted.kek_id,
        blocks=parsed.blocks,
        search_text=parsed.search_text,
        parser_version=PARSER_VERSION,
        uploaded_by=access.user.id,
    )
    try:
        session.add(new_source)
        await session.flush()

        show_email = access.role == "partner"
        new_resp = SourceFileResponse(
            id=new_source.id,
            case_id=new_source.case_id,
            source_group_id=new_source.source_group_id,
            source_key=new_source.source_key,
            revision_no=new_source.revision_no,
            replaces_file_id=new_source.replaces_file_id,
            is_latest=True,
            label=None,
            display_name=new_source.display_name,
            folder_path=new_source.folder_path,
            original_filename=new_source.original_filename,
            media_type=new_source.media_type,
            size_bytes=new_source.size_bytes,
            sha256=new_source.sha256,
            uploaded_by=UserRef(
                id=access.user.id,
                display_name=access.user.display_name,
                email=access.user.email if show_email else None,
            ),
            created_at=new_source.created_at,
        )
        prev_resp = _row_to_source_file_response(
            latest_row, is_latest=False, show_email=show_email
        )
        href = (
            f"/cases/{access.case.id}/source-files/{new_source.id}"
            f"/reference-check?against={latest_row.id}"
        )
        body = UploadRevisionResponse(
            source_file=new_resp,
            previous=prev_resp,
            reference_check_href=href,
        ).model_dump(mode="json")

        await write_audit_event(
            session,
            action="source.uploaded",
            outcome="success",
            entity_type="source_file",
            actor_user_id=access.user.id,
            firm_id=access.user.firm_id,
            case_id=access.case.id,
            entity_id=new_source.id,
            request_id=request_id,
            details={
                "source_group_id": str(group_uuid),
                "revision_no": new_source.revision_no,
                "replaces_file_id": str(latest_row.id),
                "media_type": media_type,
                "size_bytes": encrypted.size_bytes,
                "blocks": len(parsed.blocks),
            },
            ip=ip,
        )
        concurrent_replay = await store_idempotency_key(
            session,
            user_id=access.user.id,
            case_id=access.case.id,
            scope=scope,
            idempotency_key=idempotency_key,
            request_hash=req_hash,
            response_status=201,
            response_body=body,
        )
        if concurrent_replay is not None:
            await session.rollback()
            r_status, r_body = concurrent_replay
            return r_body, r_status, True
        await session.commit()
        return body, 201, False
    except IntegrityError as exc:
        await session.rollback()
        raise AppError(
            status_code=409,
            code="stale_replace_target",
            message="Replacement conflicted with a concurrent update; refresh and retry.",
        ) from exc


async def get_source_group_versions(
    session: AsyncSession,
    *,
    access: CaseAccess,
    source_group_id: str,
) -> SourceGroupVersionsResponse:
    """S3: Return all versions of one logical source file, newest first."""
    group_uuid = CasePolicy.parse_uuid_or_404(source_group_id)
    rows = (
        await session.execute(
            select(*_SF_METADATA_COLS)
            .join(User, User.id == SourceFile.uploaded_by)
            .where(
                SourceFile.case_id == access.case.id,
                SourceFile.source_group_id == group_uuid,
            )
            .order_by(SourceFile.revision_no.desc())
        )
    ).all()
    if not rows:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")

    show_email = access.role == "partner"
    versions = [
        _row_to_source_file_response(row, is_latest=(idx == 0), show_email=show_email)
        for idx, row in enumerate(rows)
    ]
    return SourceGroupVersionsResponse(source_group_id=group_uuid, versions=versions)


async def get_source_file_content(
    session: AsyncSession,
    *,
    access: CaseAccess,
    file_id: str,
    disposition: str,
    range_header: str | None,
    request_id: str | None,
    ip: str | None,
) -> DownloadPayload:
    """S4: Decrypt original bytes, verify SHA-256, support Range, and audit download."""
    parsed_file_id = CasePolicy.parse_uuid_or_404(file_id)
    if disposition not in {"attachment", "inline"}:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="disposition must be 'attachment' or 'inline'.",
        )

    row = (
        await session.execute(
            select(
                SourceFile.id,
                SourceFile.case_id,
                SourceFile.media_type,
                SourceFile.original_filename,
                SourceFile.sha256,
                SourceFile.ciphertext,
                SourceFile.nonce,
                SourceFile.wrapped_dek,
            ).where(
                SourceFile.case_id == access.case.id,
                SourceFile.id == parsed_file_id,
            )
        )
    ).first()
    if row is None:
        await write_audit_event(
            session,
            action="source.downloaded",
            outcome="denied",
            entity_type="source_file",
            actor_user_id=access.user.id,
            firm_id=access.user.firm_id,
            case_id=access.case.id,
            entity_id=parsed_file_id,
            request_id=request_id,
            details={"reason": "not_found"},
            ip=ip,
        )
        await session.commit()
        raise AppError(status_code=404, code="not_found", message="Resource not found.")

    if disposition == "inline" and row.media_type != PDF_MEDIA_TYPE:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="Inline preview is only supported for PDF files.",
        )

    try:
        plaintext = decrypt_source_bytes(
            ciphertext=row.ciphertext,
            nonce=row.nonce,
            wrapped_dek=row.wrapped_dek,
            file_id=row.id,
            case_id=row.case_id,
            master_key=get_settings().get_master_key_bytes(),
            expected_sha256=row.sha256,
        )
    except Exception as exc:
        await write_audit_event(
            session,
            action="source.downloaded",
            outcome="failed",
            entity_type="source_file",
            actor_user_id=access.user.id,
            firm_id=access.user.firm_id,
            case_id=access.case.id,
            entity_id=row.id,
            request_id=request_id,
            details={"reason": "integrity_failure"},
            ip=ip,
        )
        await session.commit()
        raise AppError(
            status_code=410,
            code="source_unavailable",
            message="Source unavailable.",
        ) from exc

    total_size = len(plaintext)
    status_code = 200
    body = plaintext
    content_range: str | None = None
    if range_header:
        start, end = _parse_byte_range(range_header, total_size)
        body = plaintext[start : end + 1]
        status_code = 206
        content_range = f"bytes {start}-{end}/{total_size}"

    await write_audit_event(
        session,
        action="source.downloaded",
        outcome="success",
        entity_type="source_file",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=row.id,
        request_id=request_id,
        details={"disposition": disposition, "range": bool(range_header)},
        ip=ip,
    )
    await session.commit()

    return DownloadPayload(
        content=body,
        status_code=status_code,
        media_type=row.media_type,
        content_disposition=_content_disposition_header(disposition, row.original_filename),
        sha256=row.sha256,
        total_size=total_size,
        content_range=content_range,
    )


async def get_source_file_blocks(
    session: AsyncSession,
    *,
    access: CaseAccess,
    file_id: str,
    page: int | None,
    from_ordinal: int | None,
    limit: int,
) -> SourceBlocksResponse:
    """S5: Return parsed text blocks without selecting ciphertext."""
    parsed_file_id = CasePolicy.parse_uuid_or_404(file_id)
    blocks = await session.scalar(
        select(SourceFile.blocks).where(
            SourceFile.case_id == access.case.id,
            SourceFile.id == parsed_file_id,
        )
    )
    if blocks is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")

    items: list[SourceBlockItem] = []
    for block in blocks:
        if page is not None and block.get("page") != page:
            continue
        if from_ordinal is not None and int(block.get("ordinal", 0)) < from_ordinal:
            continue
        items.append(
            SourceBlockItem(
                ordinal=block["ordinal"],
                page=block.get("page"),
                heading_path=block.get("heading_path"),
                text=block["text"],
            )
        )
        if len(items) >= limit:
            break
    return SourceBlocksResponse(items=items)


async def get_reference_check(
    session: AsyncSession,
    *,
    access: CaseAccess,
    file_id: str,
    against_file_id: str,
) -> ReferenceCheckResponse:
    """S6: Compute clause reference check on demand between two versions in the same group."""
    to_uuid = CasePolicy.parse_uuid_or_404(file_id)
    from_uuid = CasePolicy.parse_uuid_or_404(against_file_id)

    to_meta = await _fetch_metadata_row(session, case_id=access.case.id, file_id=to_uuid)
    from_meta = await _fetch_metadata_row(session, case_id=access.case.id, file_id=from_uuid)
    if to_meta is None or from_meta is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    if to_meta.source_group_id != from_meta.source_group_id:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")

    to_blocks = (
        await session.scalar(
            select(SourceFile.blocks).where(
                SourceFile.case_id == access.case.id, SourceFile.id == to_uuid
            )
        )
        or []
    )
    from_blocks = (
        await session.scalar(
            select(SourceFile.blocks).where(
                SourceFile.case_id == access.case.id, SourceFile.id == from_uuid
            )
        )
        or []
    )

    mappings, unmatched = compute_reference_check(from_blocks, to_blocks)
    entries_to_review = list(
        (
            await session.scalars(
                select(EvidenceEntry.id).where(
                    EvidenceEntry.case_id == access.case.id,
                    EvidenceEntry.source_file_id == from_uuid,
                )
            )
        ).all()
    )

    show_email = access.role == "partner"
    from_is_latest = await _is_latest_in_group(
        session,
        case_id=access.case.id,
        source_group_id=from_meta.source_group_id,
        revision_no=from_meta.revision_no,
    )
    to_is_latest = await _is_latest_in_group(
        session,
        case_id=access.case.id,
        source_group_id=to_meta.source_group_id,
        revision_no=to_meta.revision_no,
    )

    return ReferenceCheckResponse(
        from_file=_row_to_source_file_response(
            from_meta, is_latest=from_is_latest, show_email=show_email
        ),
        to_file=_row_to_source_file_response(
            to_meta, is_latest=to_is_latest, show_email=show_email
        ),
        mappings=[ReferenceMappingItem(**m) for m in mappings],
        unmatched_new=[UnmatchedBlockItem(**u) for u in unmatched],
        impact=ReferenceImpact(entries_to_review=entries_to_review),
    )


async def get_workspace(
    session: AsyncSession,
    *,
    access: CaseAccess,
    folder_path: str | None,
) -> WorkspaceResponse:
    """W1: Return latest version of each source group (with revision_count) and documents."""
    normalized_prefix = normalize_folder_path(folder_path) if folder_path else ""
    show_email = access.role == "partner"

    counts_subq = (
        select(
            SourceFile.source_group_id,
            func.max(SourceFile.revision_no).label("max_rev"),
            func.count(SourceFile.id).label("rev_count"),
        )
        .where(SourceFile.case_id == access.case.id)
        .group_by(SourceFile.source_group_id)
        .subquery()
    )

    sf_query = (
        select(*_SF_METADATA_COLS, counts_subq.c.rev_count)
        .join(
            counts_subq,
            (SourceFile.source_group_id == counts_subq.c.source_group_id)
            & (SourceFile.revision_no == counts_subq.c.max_rev),
        )
        .join(User, User.id == SourceFile.uploaded_by)
        .where(SourceFile.case_id == access.case.id)
    )
    if normalized_prefix:
        sf_query = sf_query.where(
            (SourceFile.folder_path == normalized_prefix)
            | SourceFile.folder_path.like(f"{normalized_prefix}/%")
        )
    sf_query = sf_query.order_by(SourceFile.folder_path.asc(), SourceFile.display_name.asc())
    sf_rows = (await session.execute(sf_query)).all()

    sources = [
        WorkspaceSourceFileItem(
            **_row_to_source_file_response(
                row, is_latest=True, show_email=show_email
            ).model_dump(),
            revision_count=int(row.rev_count),
        )
        for row in sf_rows
    ]

    doc_query = (
        select(
            Document.id,
            Document.case_id,
            Document.folder_path,
            Document.title,
            Document.origin_source_file_id,
            Document.created_by,
            Document.created_at,
            User.display_name.label("creator_name"),
            User.email.label("creator_email"),
        )
        .join(User, User.id == Document.created_by)
        .where(Document.case_id == access.case.id)
    )
    if normalized_prefix:
        doc_query = doc_query.where(
            (Document.folder_path == normalized_prefix)
            | Document.folder_path.like(f"{normalized_prefix}/%")
        )
    doc_query = doc_query.order_by(Document.folder_path.asc(), Document.title.asc())
    doc_rows = (await session.execute(doc_query)).all()

    documents = [
        DocumentSummaryItem(
            id=d.id,
            case_id=d.case_id,
            folder_path=d.folder_path,
            title=d.title,
            origin_source_file_id=d.origin_source_file_id,
            created_by=UserRef(
                id=d.created_by,
                display_name=d.creator_name,
                email=d.creator_email if show_email else None,
            ),
            created_at=d.created_at,
        )
        for d in doc_rows
    ]
    return WorkspaceResponse(sources=sources, documents=documents)


def _build_plain_snippet(
    block_text: str, query: str, radius: int = 80
) -> tuple[str, list[list[int]]]:
    """Return plain-text snippet and [start, end] highlight offsets (never HTML)."""
    lower_text = block_text.lower()
    terms = [t for t in re.split(r"\s+", query.strip().lower()) if len(t) >= 2]
    first_pos = -1
    for term in terms:
        pos = lower_text.find(term)
        if pos != -1 and (first_pos == -1 or pos < first_pos):
            first_pos = pos

    if first_pos == -1:
        snippet = block_text[: radius * 2]
        return snippet, []

    start = max(0, first_pos - radius)
    end = min(len(block_text), first_pos + radius)
    snippet = block_text[start:end]
    prefix = "…" if start > 0 else ""
    suffix = "…" if end < len(block_text) else ""
    display = f"{prefix}{snippet}{suffix}"
    offset_shift = len(prefix) - start

    highlights: list[list[int]] = []
    display_lower = display.lower()
    for term in terms:
        idx = display_lower.find(term, max(0, first_pos + offset_shift - 2))
        if idx == -1:
            idx = display_lower.find(term)
        if idx != -1:
            highlights.append([idx, idx + len(term)])
    return display, highlights


async def search_case(
    session: AsyncSession,
    *,
    access: CaseAccess,
    query: str,
    scope: str,
    limit: int,
) -> SearchResponse:
    """W2: Case-scoped full-text search (case_id filter runs BEFORE ranking)."""
    cleaned_q = query.strip()
    if len(cleaned_q) < 2:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="Search query must be at least 2 characters.",
        )
    if scope not in {"all", "sources", "documents"}:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="scope must be 'all', 'sources', or 'documents'.",
        )

    items: list[SearchResultItem] = []
    if scope in {"all", "sources"}:
        # Filter strictly by case_id BEFORE ranking; never select ciphertext.
        sql = text(
            """
            WITH latest_per_group AS (
                SELECT source_group_id, max(revision_no) AS max_rev
                FROM source_files
                WHERE case_id = :case_id
                GROUP BY source_group_id
            )
            SELECT
                sf.id,
                sf.display_name,
                sf.revision_no,
                sf.blocks,
                (sf.revision_no < lg.max_rev) AS is_older,
                ts_rank(sf.tsv, plainto_tsquery('simple', :q)) AS rank
            FROM source_files sf
            JOIN latest_per_group lg ON lg.source_group_id = sf.source_group_id
            WHERE sf.case_id = :case_id
              AND sf.tsv @@ plainto_tsquery('simple', :q)
            ORDER BY rank DESC, sf.revision_no DESC
            LIMIT :lim
            """
        )
        rows = (
            await session.execute(
                sql,
                {"case_id": access.case.id, "q": cleaned_q, "lim": limit},
            )
        ).all()

        terms = [t for t in re.split(r"\s+", cleaned_q.lower()) if len(t) >= 2]
        for row in rows:
            best_block = None
            for b in row.blocks:
                bt = b["text"].lower()
                if any(term in bt for term in terms):
                    best_block = b
                    break
            if best_block is None and row.blocks:
                best_block = row.blocks[0]
            block_text = best_block["text"] if best_block else ""
            snippet, highlights = _build_plain_snippet(block_text, cleaned_q)
            items.append(
                SearchResultItem(
                    kind="source",
                    source_file_id=row.id,
                    title=row.display_name,
                    block_ordinal=best_block["ordinal"] if best_block else None,
                    page=best_block.get("page") if best_block else None,
                    snippet=snippet,
                    highlights=highlights,
                    label="Older version" if row.is_older else None,
                )
            )

    if scope in {"all", "documents"}:
        # Filter strictly by case_id BEFORE ranking; search each branch's head revision.
        doc_sql = text(
            """
            SELECT
                d.id AS document_id,
                d.title AS title,
                b.name AS branch_name,
                r.content AS content,
                ts_rank(r.tsv, plainto_tsquery('simple', :q)) AS rank
            FROM branches b
            JOIN revisions r
              ON r.id = b.head_revision_id
             AND r.case_id = :case_id
            JOIN documents d
              ON d.id = b.document_id
             AND d.case_id = :case_id
            WHERE b.case_id = :case_id
              AND r.tsv @@ plainto_tsquery('simple', :q)
            ORDER BY rank DESC, b.updated_at DESC
            LIMIT :lim
            """
        )
        doc_rows = (
            await session.execute(
                doc_sql,
                {"case_id": access.case.id, "q": cleaned_q, "lim": limit},
            )
        ).all()

        terms = [t for t in re.split(r"\s+", cleaned_q.lower()) if len(t) >= 2]
        for row in doc_rows:
            blocks = row.content or []
            best_ordinal: int | None = None
            best_text = ""
            for idx, b in enumerate(blocks):
                bt = "".join(str(run.get("text", "")) for run in (b.get("runs") or []))
                bt_lower = bt.lower()
                if any(term in bt_lower for term in terms):
                    best_ordinal = idx
                    best_text = bt
                    break
            if best_ordinal is None and blocks:
                best_ordinal = 0
                best_text = "".join(
                    str(run.get("text", "")) for run in (blocks[0].get("runs") or [])
                )
            snippet, highlights = _build_plain_snippet(best_text, cleaned_q)
            items.append(
                SearchResultItem(
                    kind="document",
                    document_id=row.document_id,
                    title=row.title,
                    block_ordinal=best_ordinal,
                    page=None,
                    snippet=snippet,
                    highlights=highlights,
                    label=row.branch_name,
                )
            )

    return SearchResponse(items=items[:limit], next_cursor=None)
