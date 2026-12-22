"""Documents service: import, revisions, branches, block-level ops, restore, and comments."""

from __future__ import annotations

import base64
import json
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import func, null, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.crypto import decrypt_source_bytes
from app.core.errors import AppError
from app.core.ids import NIL_UUID, uuid7
from app.modules.collaboration.hub import collaboration_hub
from app.modules.documents.blocks import (
    block_plain_text,
    blocks_equal,
    blocks_plain_text,
    blocks_to_docx_bytes,
    blocks_to_tiptap_doc,
    canonicalize_block,
    clone_blocks,
    compute_content_hash,
    docx_bytes_to_blocks,
    extract_block_ids,
    seed_working_content,
    strip_rev,
)
from app.modules.documents.models import Branch, Comment, Document, EditOp, Revision
from app.modules.documents.schemas import (
    BranchDetailResponse,
    BranchListResponse,
    BranchResponse,
    CommentListResponse,
    CommentQuoteResponse,
    CommentResponse,
    CreateBranchRequest,
    CreateCommentRequest,
    CreateDocumentRequest,
    CreateDocumentResponse,
    DocumentDetailResponse,
    DocumentResponse,
    EditConflictItem,
    EditConflictListResponse,
    ResolveEditConflictRequest,
    ResolveEditConflictResponse,
    RestoreRevisionRequest,
    RestoreRevisionResponse,
    RevisionResponse,
    RevisionSummary,
    SaveVersionRequest,
    SaveVersionResponse,
    SubmitOpRequest,
    SubmitOpResponse,
    UpdateCommentStatusRequest,
    VersionTimelineItem,
    VersionTimelineResponse,
    WorkingCopyResponse,
)
from app.modules.files.extractors import DOCX_MEDIA_TYPE
from app.modules.files.models import SourceFile
from app.modules.files.service import (
    _fetch_metadata_row,
    _is_latest_in_group,
    _row_to_source_file_response,
)
from app.modules.identity.models import User
from app.modules.identity.policy import CaseAccess, CasePolicy
from app.modules.identity.schemas import UserRef
from app.modules.merge.models import Approval, ReviewRequest
from app.modules.platform.service import (
    canonical_request_hash,
    lookup_idempotency_key,
    store_idempotency_key,
    write_audit_event,
)

MAX_OP_PAYLOAD_BYTES = 256 * 1024  # 256 KB per API contract B6


def _user_ref(user: User, *, show_email: bool) -> UserRef:
    return UserRef(
        id=user.id,
        display_name=user.display_name,
        email=user.email if show_email else None,
    )


def _doc_response(doc: Document, author: User, *, show_email: bool) -> DocumentResponse:
    return DocumentResponse(
        id=doc.id,
        case_id=doc.case_id,
        folder_path=doc.folder_path,
        title=doc.title,
        origin_source_file_id=doc.origin_source_file_id,
        created_by=_user_ref(author, show_email=show_email),
        created_at=doc.created_at,
    )


def _rev_summary(rev: Revision, author: User, *, show_email: bool) -> RevisionSummary:
    return RevisionSummary(
        id=rev.id,
        document_id=rev.document_id,
        revision_no=rev.revision_no,
        kind=rev.kind,  # type: ignore[arg-type]
        branch_name=rev.branch_name,
        author=_user_ref(author, show_email=show_email),
        change_note=rev.change_note,
        content_hash=rev.content_hash,
        parent_revision_id=rev.parent_revision_id,
        merge_parent_revision_id=rev.merge_parent_revision_id,
        restored_from_revision_id=rev.restored_from_revision_id,
        created_at=rev.created_at,
    )


def _branch_response(branch: Branch, creator: User, *, show_email: bool) -> BranchResponse:
    return BranchResponse(
        id=branch.id,
        document_id=branch.document_id,
        name=branch.name,
        is_default=branch.is_default,
        created_from_revision_id=branch.created_from_revision_id,
        head_revision_id=branch.head_revision_id,
        head_version=branch.head_version,
        working_version=branch.working_version,
        saved_version=branch.saved_version,
        dirty=branch.working_version > branch.saved_version,
        created_by=_user_ref(creator, show_email=show_email),
        created_at=branch.created_at,
    )


async def _get_doc_or_404(
    session: AsyncSession, *, case_id: uuid.UUID, document_id: str | uuid.UUID
) -> tuple[Document, User]:
    parsed_doc_id = (
        document_id
        if isinstance(document_id, uuid.UUID)
        else CasePolicy.parse_uuid_or_404(document_id)
    )
    row = (
        await session.execute(
            select(Document, User)
            .join(User, User.id == Document.created_by)
            .where(Document.case_id == case_id, Document.id == parsed_doc_id)
        )
    ).first()
    if row is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    return row[0], row[1]


async def _get_branch_or_404(
    session: AsyncSession,
    *,
    case_id: uuid.UUID,
    document_id: uuid.UUID,
    branch_id: str | uuid.UUID,
    for_update: bool = False,
) -> Branch:
    parsed_branch_id = (
        branch_id if isinstance(branch_id, uuid.UUID) else CasePolicy.parse_uuid_or_404(branch_id)
    )
    stmt = select(Branch).where(
        Branch.case_id == case_id,
        Branch.document_id == document_id,
        Branch.id == parsed_branch_id,
    )
    if for_update:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    branch = await session.scalar(stmt)
    if branch is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    return branch


async def _next_revision_no(
    session: AsyncSession, *, case_id: uuid.UUID, document_id: uuid.UUID
) -> int:
    # Serialize per-document revision_no assignment via locking the document row.
    await session.scalar(
        select(Document.id)
        .where(Document.case_id == case_id, Document.id == document_id)
        .with_for_update()
    )
    current = await session.scalar(
        select(func.max(Revision.revision_no)).where(
            Revision.case_id == case_id, Revision.document_id == document_id
        )
    )
    return int(current or 0) + 1


async def _supersede_branch_approvals(
    session: AsyncSession,
    *,
    case_id: uuid.UUID,
    firm_id: uuid.UUID,
    document_id: uuid.UUID,
    branch_id: uuid.UUID,
    request_id: str | None,
) -> list[uuid.UUID]:
    """Supersede active approvals on reviews depending on this branch and move to in_review."""
    reviews = (
        await session.scalars(
            select(ReviewRequest)
            .where(
                ReviewRequest.case_id == case_id,
                ReviewRequest.document_id == document_id,
                ReviewRequest.state == "approved",
                (ReviewRequest.target_branch_id == branch_id)
                | (ReviewRequest.source_branch_id == branch_id),
            )
            .with_for_update()
        )
    ).all()

    now = datetime.now(UTC)
    superseded_ids: list[uuid.UUID] = []
    for review in reviews:
        reason = (
            "left_head_changed"
            if review.target_branch_id == branch_id
            else "right_head_changed"
        )
        approvals = (
            await session.scalars(
                select(Approval)
                .where(
                    Approval.case_id == case_id,
                    Approval.review_request_id == review.id,
                    Approval.status == "active",
                )
                .with_for_update()
            )
        ).all()
        for approval in approvals:
            approval.status = "superseded"
            approval.status_reason = reason
            approval.status_changed_at = now
            superseded_ids.append(approval.id)

        review.state = "in_review"
        review.state_version += 1
        await write_audit_event(
            session,
            action="review.state_changed",
            outcome="success",
            entity_type="review_request",
            actor_kind="system",
            actor_user_id=None,
            firm_id=firm_id,
            case_id=case_id,
            entity_id=review.id,
            document_id=document_id,
            branch_id=branch_id,
            request_id=request_id,
            details={"from": "approved", "to": "in_review", "cause": reason},
        )
    return superseded_ids


async def _update_comment_anchors_for_revision(
    session: AsyncSession,
    *,
    case_id: uuid.UUID,
    document_id: uuid.UUID,
    branch_id: uuid.UUID,
    new_revision_id: uuid.UUID,
    present_block_ids: list[uuid.UUID],
) -> None:
    """Flip attached comments on deleted blocks to block_unresolved (never fuzzily re-attach)."""
    present_set = set(present_block_ids)
    comments = (
        await session.scalars(
            select(Comment).where(
                Comment.case_id == case_id,
                Comment.document_id == document_id,
                Comment.branch_id == branch_id,
                Comment.anchor_status == "attached",
            )
        )
    ).all()
    for cmt in comments:
        if cmt.block_id not in present_set:
            cmt.anchor_status = "block_unresolved"
            cmt.unresolved_since_revision_id = new_revision_id


# ---------------------------------------------------------------------------
# D1 - D5: Documents and Versions
# ---------------------------------------------------------------------------


async def create_document(
    session: AsyncSession,
    *,
    access: CaseAccess,
    payload: CreateDocumentRequest,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    """D1: Create document + revision 1 (import) + main branch in one atomic transaction."""
    scope = f"case.{access.case.id}.document.create"
    req_hash = canonical_request_hash(payload.model_dump(mode="json"))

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

    origin_id: uuid.UUID | None = None
    if payload.mode == "import":
        if payload.source_file_id is None:
            raise AppError(
                status_code=422,
                code="validation_error",
                message="source_file_id is required when mode is 'import'.",
            )
        sf_row = (
            await session.execute(
                select(
                    SourceFile.id,
                    SourceFile.case_id,
                    SourceFile.media_type,
                    SourceFile.sha256,
                    SourceFile.ciphertext,
                    SourceFile.nonce,
                    SourceFile.wrapped_dek,
                ).where(
                    SourceFile.case_id == access.case.id,
                    SourceFile.id == payload.source_file_id,
                )
            )
        ).first()
        if sf_row is None:
            raise AppError(status_code=404, code="not_found", message="Resource not found.")
        if sf_row.media_type != DOCX_MEDIA_TYPE:
            raise AppError(
                status_code=422,
                code="corrupt_file",
                message="Only DOCX source files can be imported into editable documents.",
            )
        try:
            raw_docx = decrypt_source_bytes(
                ciphertext=sf_row.ciphertext,
                nonce=sf_row.nonce,
                wrapped_dek=sf_row.wrapped_dek,
                file_id=sf_row.id,
                case_id=sf_row.case_id,
                master_key=get_settings().get_master_key_bytes(),
                expected_sha256=sf_row.sha256,
            )
        except Exception as exc:
            raise AppError(
                status_code=410,
                code="source_unavailable",
                message="Source unavailable.",
            ) from exc

        blocks = docx_bytes_to_blocks(raw_docx)
        if not blocks:
            raise AppError(
                status_code=422,
                code="corrupt_file",
                message="DOCX file produced no mappable content blocks.",
            )
        origin_id = sf_row.id
        change_note = "Imported from source file"
    else:
        if payload.source_file_id is not None:
            raise AppError(
                status_code=422,
                code="validation_error",
                message="source_file_id must be omitted when mode is 'blank'.",
            )
        blocks = [
            {
                "block_id": str(uuid7()),
                "type": "paragraph",
                "level": None,
                "list": None,
                "lang": "en",
                "runs": [{"text": "", "bold": False, "italic": False}],
            }
        ]
        change_note = "Created blank draft"

    canonical_blocks = strip_rev(blocks)
    content_hash = compute_content_hash(canonical_blocks)
    block_ids = extract_block_ids(canonical_blocks)
    plain = blocks_plain_text(canonical_blocks)
    working_blocks = seed_working_content(canonical_blocks, rev=1)

    doc_id = uuid7()
    rev_id = uuid7()
    branch_id = uuid7()

    doc = Document(
        id=doc_id,
        case_id=access.case.id,
        folder_path=payload.folder_path,
        title=payload.title,
        origin_source_file_id=origin_id,
        created_by=access.user.id,
    )
    rev = Revision(
        id=rev_id,
        case_id=access.case.id,
        document_id=doc_id,
        revision_no=1,
        kind="import",
        content=canonical_blocks,
        content_hash=content_hash,
        block_ids=block_ids,
        plain_text=plain,
        change_note=change_note,
        author_id=access.user.id,
        parent_revision_id=None,
        merge_parent_revision_id=None,
        restored_from_revision_id=None,
        branch_name="main",
        working_version=None,
    )
    main_branch = Branch(
        id=branch_id,
        case_id=access.case.id,
        document_id=doc_id,
        name="main",
        is_default=True,
        created_from_revision_id=rev_id,
        head_revision_id=rev_id,
        head_version=1,
        working_content=working_blocks,
        working_version=1,
        saved_version=1,
        created_by=access.user.id,
    )

    try:
        session.add(doc)
        await session.flush()
        session.add(rev)
        await session.flush()
        session.add(main_branch)
        await session.flush()

        show_email = access.role == "partner"
        body = CreateDocumentResponse(
            document=_doc_response(doc, access.user, show_email=show_email),
            main_branch=_branch_response(main_branch, access.user, show_email=show_email),
            initial_revision=_rev_summary(rev, access.user, show_email=show_email),
        ).model_dump(mode="json")

        await write_audit_event(
            session,
            action="document.created",
            outcome="success",
            entity_type="document",
            actor_user_id=access.user.id,
            firm_id=access.user.firm_id,
            case_id=access.case.id,
            entity_id=doc.id,
            document_id=doc.id,
            branch_id=main_branch.id,
            revision_id=rev.id,
            request_id=request_id,
            details={"mode": payload.mode, "blocks": len(canonical_blocks)},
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
            message="A document with this title already exists in the folder.",
        ) from exc


async def get_document(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
) -> DocumentDetailResponse:
    """D2: Retrieve document metadata, its branches, and optional origin source file."""
    doc, creator = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    show_email = access.role == "partner"

    branch_rows = (
        await session.execute(
            select(Branch, User)
            .join(User, User.id == Branch.created_by)
            .where(Branch.case_id == access.case.id, Branch.document_id == doc.id)
            .order_by(Branch.is_default.desc(), Branch.created_at.asc())
        )
    ).all()

    origin_resp = None
    if doc.origin_source_file_id is not None:
        sf_meta = await _fetch_metadata_row(
            session, case_id=access.case.id, file_id=doc.origin_source_file_id
        )
        if sf_meta is not None:
            is_latest = await _is_latest_in_group(
                session,
                case_id=access.case.id,
                source_group_id=sf_meta.source_group_id,
                revision_no=sf_meta.revision_no,
            )
            origin_resp = _row_to_source_file_response(
                sf_meta, is_latest=is_latest, show_email=show_email
            )

    return DocumentDetailResponse(
        document=_doc_response(doc, creator, show_email=show_email),
        branches=[_branch_response(b, u, show_email=show_email) for b, u in branch_rows],
        origin=origin_resp,
    )


async def list_versions(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    branch_id: str | None,
    kind: str | None,
    limit: int,
    cursor: str | None,
) -> VersionTimelineResponse:
    """D3: Saved-version timeline across branches (or first-parent chain for branch_id)."""
    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    show_email = access.role == "partner"

    if kind is not None and kind not in {"import", "checkpoint", "restore", "merge", "ai_accept"}:
        raise AppError(status_code=422, code="validation_error", message="Invalid revision kind.")

    branches = (
        await session.scalars(
            select(Branch).where(Branch.case_id == access.case.id, Branch.document_id == doc.id)
        )
    ).all()
    heads_map: dict[uuid.UUID, list[uuid.UUID]] = {}
    for b in branches:
        heads_map.setdefault(b.head_revision_id, []).append(b.id)

    after_rev_no: int | None = None
    if cursor is not None:
        try:
            padded = cursor + "=" * (-len(cursor) % 4)
            after_rev_no = int(json.loads(base64.urlsafe_b64decode(padded))["rev_no"])
        except Exception as exc:
            raise AppError(
                status_code=422, code="validation_error", message="Invalid cursor."
            ) from exc

    if branch_id is not None:
        target = await _get_branch_or_404(
            session, case_id=access.case.id, document_id=doc.id, branch_id=branch_id
        )
        # First-parent chain from target.head_revision_id
        rev_rows_all = (
            await session.execute(
                select(Revision, User)
                .join(User, User.id == Revision.author_id)
                .where(Revision.case_id == access.case.id, Revision.document_id == doc.id)
            )
        ).all()
        by_id = {r.id: (r, u) for r, u in rev_rows_all}
        chain: list[tuple[Revision, User]] = []
        cur_id: uuid.UUID | None = target.head_revision_id
        while cur_id is not None and cur_id in by_id:
            r, u = by_id[cur_id]
            if (kind is None or r.kind == kind) and (
                after_rev_no is None or r.revision_no < after_rev_no
            ):
                chain.append((r, u))
            cur_id = r.parent_revision_id
        page = chain[:limit]
        has_more = len(chain) > limit
    else:
        stmt = (
            select(Revision, User)
            .join(User, User.id == Revision.author_id)
            .where(Revision.case_id == access.case.id, Revision.document_id == doc.id)
        )
        if kind is not None:
            stmt = stmt.where(Revision.kind == kind)
        if after_rev_no is not None:
            stmt = stmt.where(Revision.revision_no < after_rev_no)
        stmt = stmt.order_by(Revision.revision_no.desc()).limit(limit + 1)
        rows = (await session.execute(stmt)).all()
        has_more = len(rows) > limit
        page = [(r, u) for r, u in rows[:limit]]

    next_cursor = None
    if has_more and page:
        last_no = page[-1][0].revision_no
        next_cursor = (
            base64.urlsafe_b64encode(json.dumps({"rev_no": last_no}).encode("utf-8"))
            .rstrip(b"=")
            .decode("ascii")
        )

    items = [
        VersionTimelineItem(
            revision=_rev_summary(r, u, show_email=show_email),
            is_head_of=heads_map.get(r.id, []),
        )
        for r, u in page
    ]
    return VersionTimelineResponse(items=items, next_cursor=next_cursor)


async def get_revision(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    revision_id: str,
) -> tuple[RevisionResponse, str]:
    """D4: Return immutable revision content plus its content_hash ETag."""
    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    parsed_rev_id = CasePolicy.parse_uuid_or_404(revision_id)
    row = (
        await session.execute(
            select(Revision, User)
            .join(User, User.id == Revision.author_id)
            .where(
                Revision.case_id == access.case.id,
                Revision.document_id == doc.id,
                Revision.id == parsed_rev_id,
            )
        )
    ).first()
    if row is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    rev, author = row
    summary = _rev_summary(rev, author, show_email=access.role == "partner")
    resp = RevisionResponse(
        **summary.model_dump(),
        content=rev.content,
        tiptap=blocks_to_tiptap_doc(rev.content),
    )
    return resp, rev.content_hash


async def export_revision_docx(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    revision_id: str,
    export_format: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[bytes, str, str]:
    """D5: Export an immutable revision as DOCX (headings, marks, lists, Hindi)."""
    if export_format.lower() != "docx":
        raise AppError(
            status_code=422,
            code="validation_error",
            message="Only format=docx is supported.",
        )
    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    parsed_rev_id = CasePolicy.parse_uuid_or_404(revision_id)
    rev = await session.scalar(
        select(Revision).where(
            Revision.case_id == access.case.id,
            Revision.document_id == doc.id,
            Revision.id == parsed_rev_id,
        )
    )
    if rev is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")

    docx_bytes = blocks_to_docx_bytes(rev.content, title=doc.title)
    safe_title = "".join(ch if ch.isalnum() or ch in "._- " else "_" for ch in doc.title).strip()
    filename = f"{safe_title or 'document'}_rev{rev.revision_no}.docx"

    await write_audit_event(
        session,
        action="document.exported",
        outcome="success",
        entity_type="revision",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=rev.id,
        document_id=doc.id,
        revision_id=rev.id,
        request_id=request_id,
        details={"format": "docx", "revision_no": rev.revision_no},
        ip=ip,
    )
    await session.commit()
    return docx_bytes, rev.content_hash, filename


# ---------------------------------------------------------------------------
# B1 - B8: Branches & Live Editing
# ---------------------------------------------------------------------------


async def list_branches(
    session: AsyncSession, *, access: CaseAccess, document_id: str
) -> BranchListResponse:
    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    show_email = access.role == "partner"
    rows = (
        await session.execute(
            select(Branch, User)
            .join(User, User.id == Branch.created_by)
            .where(Branch.case_id == access.case.id, Branch.document_id == doc.id)
            .order_by(Branch.is_default.desc(), Branch.created_at.asc())
        )
    ).all()
    return BranchListResponse(
        items=[_branch_response(b, u, show_email=show_email) for b, u in rows]
    )


async def create_branch(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    payload: CreateBranchRequest,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    """B2: Create a branch pointer seeded from an existing saved revision (no revision added)."""
    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    scope = f"doc.{doc.id}.branch.create"
    req_hash = canonical_request_hash(payload.model_dump(mode="json"))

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

    source_rev = await session.scalar(
        select(Revision).where(
            Revision.case_id == access.case.id,
            Revision.document_id == doc.id,
            Revision.id == payload.from_revision_id,
        )
    )
    if source_rev is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")

    branch = Branch(
        id=uuid7(),
        case_id=access.case.id,
        document_id=doc.id,
        name=payload.name,
        is_default=False,
        created_from_revision_id=source_rev.id,
        head_revision_id=source_rev.id,
        head_version=1,
        working_content=seed_working_content(source_rev.content, rev=1),
        working_version=1,
        saved_version=1,
        created_by=access.user.id,
    )
    try:
        session.add(branch)
        await session.flush()
        body = _branch_response(
            branch, access.user, show_email=access.role == "partner"
        ).model_dump(mode="json")

        await write_audit_event(
            session,
            action="branch.created",
            outcome="success",
            entity_type="branch",
            actor_user_id=access.user.id,
            firm_id=access.user.firm_id,
            case_id=access.case.id,
            entity_id=branch.id,
            document_id=doc.id,
            branch_id=branch.id,
            revision_id=source_rev.id,
            request_id=request_id,
            details={"name": branch.name},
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
            message="A branch with this name already exists on this document.",
        ) from exc


async def get_branch_detail(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    branch_id: str,
) -> BranchDetailResponse:
    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    branch = await _get_branch_or_404(
        session, case_id=access.case.id, document_id=doc.id, branch_id=branch_id
    )
    creator = await session.get(User, branch.created_by)
    assert creator is not None

    open_conflicts = int(
        await session.scalar(
            select(func.count(EditOp.id)).where(
                EditOp.case_id == access.case.id,
                EditOp.branch_id == branch.id,
                EditOp.status == "conflicted",
            )
        )
        or 0
    )
    open_reviews = list(
        (
            await session.scalars(
                select(ReviewRequest.id).where(
                    ReviewRequest.case_id == access.case.id,
                    ReviewRequest.document_id == doc.id,
                    ReviewRequest.state != "merged",
                    (ReviewRequest.target_branch_id == branch.id)
                    | (ReviewRequest.source_branch_id == branch.id),
                )
            )
        ).all()
    )
    base = _branch_response(branch, creator, show_email=access.role == "partner")
    return BranchDetailResponse(
        **base.model_dump(),
        open_edit_conflicts=open_conflicts,
        open_reviews=open_reviews,
    )


async def get_working_copy(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    branch_id: str,
) -> WorkingCopyResponse:
    """B5: Current live working copy with per-block rev and TipTap representation."""
    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    branch = await _get_branch_or_404(
        session, case_id=access.case.id, document_id=doc.id, branch_id=branch_id
    )
    creator = await session.get(User, branch.created_by)
    assert creator is not None
    mode = "edit" if access.has("doc.edit") else "read"
    return WorkingCopyResponse(
        branch=_branch_response(branch, creator, show_email=access.role == "partner"),
        blocks=branch.working_content,
        tiptap=blocks_to_tiptap_doc(branch.working_content),
        working_version=branch.working_version,
        saved_version=branch.saved_version,
        head_revision_id=branch.head_revision_id,
        mode=mode,  # type: ignore[arg-type]
        role=access.role,  # type: ignore[arg-type]
        membership_version=access.membership.membership_version,
    )


async def save_version(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    branch_id: str,
    payload: SaveVersionRequest,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    """B4: Materialise working copy into an immutable revision with CAS on head_version."""
    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    branch = await _get_branch_or_404(
        session, case_id=access.case.id, document_id=doc.id, branch_id=branch_id, for_update=True
    )
    scope = f"branch.{branch.id}.save_version"
    req_hash = canonical_request_hash(payload.model_dump(mode="json"))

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

    creator = await session.get(User, branch.created_by)
    assert creator is not None
    show_email = access.role == "partner"

    # Clean branch returns 200 unchanged even with a different idempotency key.
    if branch.working_version == branch.saved_version:
        head_row = (
            await session.execute(
                select(Revision, User)
                .join(User, User.id == Revision.author_id)
                .where(Revision.id == branch.head_revision_id, Revision.document_id == doc.id)
            )
        ).first()
        assert head_row is not None
        head_rev, head_author = head_row
        body = SaveVersionResponse(
            unchanged=True,
            revision=_rev_summary(head_rev, head_author, show_email=show_email),
            branch=_branch_response(branch, creator, show_email=show_email),
            superseded_approval_ids=[],
        ).model_dump(mode="json")
        return body, 200, False

    if branch.head_version != payload.expected_head_version:
        raise AppError(
            status_code=409,
            code="head_version_mismatch",
            message="Branch head version has changed.",
            details={
                "current_head_version": branch.head_version,
                "current_head_revision_id": str(branch.head_revision_id),
            },
        )

    canonical_blocks = strip_rev(branch.working_content)
    block_ids = extract_block_ids(canonical_blocks)
    rev_no = await _next_revision_no(session, case_id=access.case.id, document_id=doc.id)

    new_rev = Revision(
        id=uuid7(),
        case_id=access.case.id,
        document_id=doc.id,
        revision_no=rev_no,
        kind="checkpoint",
        content=canonical_blocks,
        content_hash=compute_content_hash(canonical_blocks),
        block_ids=block_ids,
        plain_text=blocks_plain_text(canonical_blocks),
        change_note=payload.change_note.strip(),
        author_id=access.user.id,
        parent_revision_id=branch.head_revision_id,
        merge_parent_revision_id=None,
        restored_from_revision_id=None,
        branch_name=branch.name,
        working_version=branch.working_version,
    )
    session.add(new_rev)
    await session.flush()

    branch.head_revision_id = new_rev.id
    branch.head_version += 1
    branch.saved_version = branch.working_version
    await session.flush()

    await _update_comment_anchors_for_revision(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        branch_id=branch.id,
        new_revision_id=new_rev.id,
        present_block_ids=block_ids,
    )
    superseded = await _supersede_branch_approvals(
        session,
        case_id=access.case.id,
        firm_id=access.user.firm_id,
        document_id=doc.id,
        branch_id=branch.id,
        request_id=request_id,
    )

    body = SaveVersionResponse(
        unchanged=False,
        revision=_rev_summary(new_rev, access.user, show_email=show_email),
        branch=_branch_response(branch, creator, show_email=show_email),
        superseded_approval_ids=superseded,
    ).model_dump(mode="json")

    await write_audit_event(
        session,
        action="revision.saved",
        outcome="success",
        entity_type="revision",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=new_rev.id,
        document_id=doc.id,
        branch_id=branch.id,
        revision_id=new_rev.id,
        request_id=request_id,
        details={
            "revision_no": new_rev.revision_no,
            "head_version": branch.head_version,
            "superseded_approvals": len(superseded),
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
    await collaboration_hub.notify_branch_head_moved(
        branch.id,
        head_revision_id=branch.head_revision_id,
        head_version=branch.head_version,
        saved_version=branch.saved_version,
        working_version=branch.working_version,
    )
    return body, 201, False


def _find_block_index(blocks: list[dict[str, Any]], block_id_str: str) -> int | None:
    for idx, blk in enumerate(blocks):
        if blk.get("block_id") == block_id_str:
            return idx
    return None


def _insert_block(
    blocks: list[dict[str, Any]], new_block: dict[str, Any], after_block_id: uuid.UUID | None
) -> None:
    if after_block_id is None:
        blocks.insert(0, new_block)
        return
    idx = _find_block_index(blocks, str(after_block_id))
    if idx is None:
        blocks.append(new_block)
    else:
        blocks.insert(idx + 1, new_block)


async def submit_edit_op(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    branch_id: str,
    payload: SubmitOpRequest,
    raw_body_len: int,
    request_id: str | None,
    ip: str | None,
    exclude_ws_connection_id: uuid.UUID | None = None,
) -> SubmitOpResponse:
    """B6: Apply per-block edit ops with optimistic block rev checks, dedupe, and conflicts."""
    if raw_body_len > MAX_OP_PAYLOAD_BYTES:
        raise AppError(
            status_code=413,
            code="payload_too_large",
            message="Edit operation exceeds 256 KB limit.",
        )

    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    branch = await _get_branch_or_404(
        session, case_id=access.case.id, document_id=doc.id, branch_id=branch_id, for_update=True
    )

    # Dedupe check via UNIQUE (branch_id, client_id, op_id).
    existing_op = await session.scalar(
        select(EditOp).where(
            EditOp.branch_id == branch.id,
            EditOp.client_id == payload.client_id,
            EditOp.op_id == payload.op_id,
        )
    )
    if existing_op is not None:
        applied_ids = [
            uuid.UUID(ch["block_id"])
            for ch in existing_op.changes
            if ch.get("block_id")
            and ch["block_id"]
            not in {c["block_id"] for c in (existing_op.conflicts or [])}
        ]
        return SubmitOpResponse(
            status="conflicted" if existing_op.conflicts else "applied",
            duplicate=True,
            applied_version=existing_op.applied_version,
            working_version=branch.working_version,
            applied_block_ids=applied_ids,
            conflicts=existing_op.conflicts or [],
        )

    working = clone_blocks(branch.working_content)
    next_version = branch.working_version + 1
    mutated = False
    applied_block_ids: list[uuid.UUID] = []
    conflicts: list[dict[str, Any]] = []

    for change in payload.changes:
        bid = str(change.block_id)
        if change.action == "insert":
            if change.block is None:
                raise AppError(
                    status_code=422,
                    code="validation_error",
                    message="insert action requires a block payload.",
                )
            clean = canonicalize_block(change.block, keep_rev=False)
            if clean["block_id"] != bid:
                raise AppError(
                    status_code=422,
                    code="validation_error",
                    message="block.block_id must match change.block_id.",
                )
            if _find_block_index(working, bid) is not None:
                raise AppError(
                    status_code=422,
                    code="validation_error",
                    message="Cannot insert a block_id that already exists.",
                )
            clean["rev"] = next_version
            _insert_block(working, clean, change.after_block_id)
            mutated = True
            applied_block_ids.append(change.block_id)

        elif change.action == "update":
            if change.block is None:
                raise AppError(
                    status_code=422,
                    code="validation_error",
                    message="update action requires a block payload.",
                )
            clean = canonicalize_block(change.block, keep_rev=False)
            if clean["block_id"] != bid:
                raise AppError(
                    status_code=422,
                    code="validation_error",
                    message="block.block_id must match change.block_id.",
                )
            idx = _find_block_index(working, bid)
            if idx is None:
                conflicts.append(
                    {
                        "block_id": bid,
                        "reason": "block_deleted",
                        "theirs": None,
                        "yours": clean,
                    }
                )
                continue
            server_block = working[idx]
            if blocks_equal(server_block, clean):
                applied_block_ids.append(change.block_id)
                continue
            if int(server_block.get("rev", 1)) <= change.base_rev:
                clean["rev"] = next_version
                working[idx] = clean
                mutated = True
                applied_block_ids.append(change.block_id)
            else:
                conflicts.append(
                    {
                        "block_id": bid,
                        "reason": "block_changed",
                        "theirs": server_block,
                        "yours": clean,
                    }
                )

        elif change.action == "delete":
            idx = _find_block_index(working, bid)
            if idx is None:
                # delete-vs-delete is a no-op
                applied_block_ids.append(change.block_id)
                continue
            server_block = working[idx]
            if int(server_block.get("rev", 1)) <= change.base_rev:
                working.pop(idx)
                mutated = True
                applied_block_ids.append(change.block_id)
            else:
                conflicts.append(
                    {
                        "block_id": bid,
                        "reason": "block_changed",
                        "theirs": server_block,
                        "yours": None,
                    }
                )

        elif change.action == "move":
            idx = _find_block_index(working, bid)
            if idx is None:
                conflicts.append(
                    {
                        "block_id": bid,
                        "reason": "block_deleted",
                        "theirs": None,
                        "yours": {
                            "action": "move",
                            "after_block_id": str(change.after_block_id)
                            if change.after_block_id
                            else None,
                        },
                    }
                )
                continue
            server_block = working[idx]
            if int(server_block.get("rev", 1)) <= change.base_rev:
                moved = working.pop(idx)
                moved["rev"] = next_version
                _insert_block(working, moved, change.after_block_id)
                mutated = True
                applied_block_ids.append(change.block_id)
            else:
                conflicts.append(
                    {
                        "block_id": bid,
                        "reason": "block_changed",
                        "theirs": server_block,
                        "yours": {
                            "action": "move",
                            "after_block_id": str(change.after_block_id)
                            if change.after_block_id
                            else None,
                        },
                    }
                )

    applied_version: int | None = None
    if mutated:
        branch.working_content = working
        branch.working_version = next_version
        applied_version = next_version

    op_status = "conflicted" if conflicts else "applied"
    op_row = EditOp(
        id=uuid7(),
        case_id=access.case.id,
        document_id=doc.id,
        branch_id=branch.id,
        client_id=payload.client_id,
        op_id=payload.op_id,
        origin="client",
        author_id=access.user.id,
        base_version=payload.base_version,
        applied_version=applied_version,
        status=op_status,
        changes=[ch.model_dump(mode="json") for ch in payload.changes],
        conflicts=conflicts if conflicts else null(),
    )
    session.add(op_row)
    await session.flush()

    await write_audit_event(
        session,
        action="edit.conflicted" if conflicts else "edit.applied",
        outcome="success",
        entity_type="edit_op",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=op_row.id,
        document_id=doc.id,
        branch_id=branch.id,
        request_id=request_id,
        details={
            "op_id": str(payload.op_id),
            "applied_version": applied_version,
            "applied_count": len(applied_block_ids),
            "conflict_count": len(conflicts),
        },
        ip=ip,
    )
    await session.commit()

    if mutated and applied_block_ids:
        applied_set = set(applied_block_ids)
        applied_changes = [
            ch.model_dump(mode="json") for ch in payload.changes if ch.block_id in applied_set
        ]
        await collaboration_hub.notify_ops_applied(
            branch.id,
            author_id=access.user.id,
            author_display_name=access.user.display_name,
            op_id=payload.op_id,
            working_version=branch.working_version,
            applied_block_ids=applied_block_ids,
            changes=applied_changes,
            exclude_connection_id=exclude_ws_connection_id,
        )

    return SubmitOpResponse(
        status=op_status,  # type: ignore[arg-type]
        duplicate=False,
        applied_version=applied_version,
        working_version=branch.working_version,
        applied_block_ids=applied_block_ids,
        conflicts=conflicts,
    )


async def list_edit_conflicts(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    branch_id: str,
    status_filter: str,
) -> EditConflictListResponse:
    """B7: List conflicted or resolved edit ops retaining both versions."""
    if status_filter not in {"conflicted", "resolved"}:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="status must be 'conflicted' or 'resolved'.",
        )
    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    branch = await _get_branch_or_404(
        session, case_id=access.case.id, document_id=doc.id, branch_id=branch_id
    )
    rows = (
        await session.execute(
            select(EditOp, User)
            .join(User, User.id == EditOp.author_id)
            .where(
                EditOp.case_id == access.case.id,
                EditOp.branch_id == branch.id,
                EditOp.status == status_filter,
            )
            .order_by(EditOp.created_at.desc())
        )
    ).all()
    show_email = access.role == "partner"
    items = [
        EditConflictItem(
            op_id=op.op_id,
            author=_user_ref(u, show_email=show_email),
            created_at=op.created_at,
            status=op.status,  # type: ignore[arg-type]
            conflicts=op.conflicts or [],
            resolution=op.resolution,
        )
        for op, u in rows
    ]
    return EditConflictListResponse(items=items)


async def resolve_edit_conflict(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    branch_id: str,
    op_id: str,
    payload: ResolveEditConflictRequest,
    request_id: str | None,
    ip: str | None,
) -> ResolveEditConflictResponse:
    """B8: Resolve retained edit conflicts via a new server-recorded conflict_resolution op."""
    parsed_op_id = CasePolicy.parse_uuid_or_404(op_id)
    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    branch = await _get_branch_or_404(
        session, case_id=access.case.id, document_id=doc.id, branch_id=branch_id, for_update=True
    )
    op_row = await session.scalar(
        select(EditOp)
        .where(
            EditOp.case_id == access.case.id,
            EditOp.branch_id == branch.id,
            EditOp.op_id == parsed_op_id,
        )
        .with_for_update()
    )
    if op_row is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    if op_row.status == "resolved":
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="This edit conflict is already resolved.",
        )
    if op_row.status != "conflicted" or not op_row.conflicts:
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="This operation has no unresolved conflicts.",
        )

    conflict_by_bid = {c["block_id"]: c for c in op_row.conflicts}
    working = clone_blocks(branch.working_content)
    next_version = branch.working_version + 1
    chosen_kinds: set[str] = set()
    recorded_changes: list[dict[str, Any]] = []

    for res in payload.resolutions:
        bid = str(res.block_id)
        conflict = conflict_by_bid.get(bid)
        if conflict is None:
            raise AppError(
                status_code=404,
                code="not_found",
                message="Conflict block not found in this operation.",
            )
        idx = _find_block_index(working, bid)
        current_block = working[idx] if idx is not None else None
        recorded_theirs = conflict.get("theirs")

        # Verify block did not change again since conflict was recorded.
        if (current_block is None) != (recorded_theirs is None) or (
            current_block is not None
            and recorded_theirs is not None
            and int(current_block.get("rev", 1)) != int(recorded_theirs.get("rev", 1))
        ):
            raise AppError(
                status_code=409,
                code="edit_conflict_changed",
                message="The block changed again while resolving this conflict.",
                details={"block_id": bid, "theirs": current_block},
            )

        if res.choice == "theirs":
            chosen_kinds.add("kept_theirs")
            recorded_changes.append({"block_id": bid, "action": "keep_theirs"})
        elif res.choice == "yours":
            chosen_kinds.add("kept_yours")
            yours = conflict.get("yours")
            if yours is None:
                if idx is not None:
                    working.pop(idx)
                recorded_changes.append({"block_id": bid, "action": "delete"})
            elif isinstance(yours, dict) and yours.get("action") == "move":
                if idx is not None:
                    moved = working.pop(idx)
                    moved["rev"] = next_version
                    after_raw = yours.get("after_block_id")
                    _insert_block(working, moved, uuid.UUID(after_raw) if after_raw else None)
                recorded_changes.append({"block_id": bid, "action": "move"})
            else:
                clean = canonicalize_block(yours, keep_rev=False)
                clean["rev"] = next_version
                if idx is not None:
                    working[idx] = clean
                else:
                    working.append(clean)
                recorded_changes.append({"block_id": bid, "action": "update", "block": clean})
        else:
            if res.block is None:
                raise AppError(
                    status_code=422,
                    code="validation_error",
                    message="custom resolution requires a block payload.",
                )
            chosen_kinds.add("custom")
            clean = canonicalize_block(res.block, keep_rev=False)
            if clean["block_id"] != bid:
                raise AppError(
                    status_code=422,
                    code="validation_error",
                    message="block.block_id must match resolution block_id.",
                )
            clean["rev"] = next_version
            if idx is not None:
                working[idx] = clean
            else:
                working.append(clean)
            recorded_changes.append({"block_id": bid, "action": "custom", "block": clean})

    resolution_label = (
        next(iter(chosen_kinds)) if len(chosen_kinds) == 1 else "custom"
    )
    now = datetime.now(UTC)

    branch.working_content = working
    branch.working_version = next_version

    op_row.status = "resolved"
    op_row.resolution = resolution_label
    op_row.resolved_by = access.user.id
    op_row.resolved_at = now

    res_op = EditOp(
        id=uuid7(),
        case_id=access.case.id,
        document_id=doc.id,
        branch_id=branch.id,
        client_id=NIL_UUID,
        op_id=uuid7(),
        origin="conflict_resolution",
        author_id=access.user.id,
        base_version=branch.working_version - 1,
        applied_version=next_version,
        status="applied",
        changes=recorded_changes,
        conflicts=null(),
    )
    session.add(res_op)
    await session.flush()

    await write_audit_event(
        session,
        action="edit.conflict_resolved",
        outcome="success",
        entity_type="edit_op",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=op_row.id,
        document_id=doc.id,
        branch_id=branch.id,
        request_id=request_id,
        details={
            "op_id": str(op_row.op_id),
            "resolution": resolution_label,
            "applied_version": next_version,
        },
        ip=ip,
    )
    await session.commit()

    resolved_bids = [uuid.UUID(r["block_id"]) for r in recorded_changes]
    if resolved_bids:
        await collaboration_hub.notify_ops_applied(
            branch.id,
            author_id=access.user.id,
            author_display_name=access.user.display_name,
            op_id=res_op.op_id,
            working_version=branch.working_version,
            applied_block_ids=resolved_bids,
            changes=recorded_changes,
        )

    return ResolveEditConflictResponse(
        op_id=op_row.op_id,
        status="resolved",
        resolution=resolution_label,  # type: ignore[arg-type]
        applied_version=next_version,
        working_version=branch.working_version,
    )


# ---------------------------------------------------------------------------
# RS1: Restore Previous Revision (never edits history)
# ---------------------------------------------------------------------------


async def restore_revision(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    branch_id: str,
    payload: RestoreRevisionRequest,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    """RS1: Append a restore revision copying an earlier saved revision's content."""
    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    branch = await _get_branch_or_404(
        session, case_id=access.case.id, document_id=doc.id, branch_id=branch_id, for_update=True
    )
    scope = f"branch.{branch.id}.restore"
    req_hash = canonical_request_hash(payload.model_dump(mode="json"))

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

    if branch.working_version > branch.saved_version:
        raise AppError(
            status_code=409,
            code="working_copy_dirty",
            message="Save unsaved edits before restoring an earlier version.",
            details={
                "branch_id": str(branch.id),
                "working_version": branch.working_version,
                "saved_version": branch.saved_version,
            },
        )
    if branch.head_version != payload.expected_head_version:
        raise AppError(
            status_code=409,
            code="head_version_mismatch",
            message="Branch head version has changed.",
            details={
                "current_head_version": branch.head_version,
                "current_head_revision_id": str(branch.head_revision_id),
            },
        )

    source_rev = await session.scalar(
        select(Revision).where(
            Revision.case_id == access.case.id,
            Revision.document_id == doc.id,
            Revision.id == payload.source_revision_id,
        )
    )
    if source_rev is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")

    current_head = await session.get(Revision, branch.head_revision_id)
    assert current_head is not None
    if source_rev.content_hash == current_head.content_hash:
        raise AppError(
            status_code=409,
            code="already_current",
            message="Selected revision already matches the current branch head.",
        )

    restored_blocks = strip_rev(source_rev.content)
    block_ids = extract_block_ids(restored_blocks)
    rev_no = await _next_revision_no(session, case_id=access.case.id, document_id=doc.id)
    new_version = branch.working_version + 1

    new_rev = Revision(
        id=uuid7(),
        case_id=access.case.id,
        document_id=doc.id,
        revision_no=rev_no,
        kind="restore",
        content=restored_blocks,
        content_hash=source_rev.content_hash,
        block_ids=block_ids,
        plain_text=blocks_plain_text(restored_blocks),
        change_note=payload.change_note.strip() or f"Restored revision {source_rev.revision_no}",
        author_id=access.user.id,
        parent_revision_id=branch.head_revision_id,
        merge_parent_revision_id=None,
        restored_from_revision_id=source_rev.id,
        branch_name=branch.name,
        working_version=None,
    )
    session.add(new_rev)
    await session.flush()

    branch.head_revision_id = new_rev.id
    branch.head_version += 1
    branch.working_content = seed_working_content(restored_blocks, rev=new_version)
    branch.working_version = new_version
    branch.saved_version = new_version
    await session.flush()

    await _update_comment_anchors_for_revision(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        branch_id=branch.id,
        new_revision_id=new_rev.id,
        present_block_ids=block_ids,
    )
    superseded = await _supersede_branch_approvals(
        session,
        case_id=access.case.id,
        firm_id=access.user.firm_id,
        document_id=doc.id,
        branch_id=branch.id,
        request_id=request_id,
    )

    creator = await session.get(User, branch.created_by)
    assert creator is not None
    show_email = access.role == "partner"
    body = RestoreRevisionResponse(
        revision=_rev_summary(new_rev, access.user, show_email=show_email),
        branch=_branch_response(branch, creator, show_email=show_email),
        restored_from_revision_id=source_rev.id,
        superseded_approval_ids=superseded,
    ).model_dump(mode="json")

    await write_audit_event(
        session,
        action="revision.restored",
        outcome="success",
        entity_type="revision",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=new_rev.id,
        document_id=doc.id,
        branch_id=branch.id,
        revision_id=new_rev.id,
        request_id=request_id,
        details={
            "restored_from_revision_id": str(source_rev.id),
            "revision_no": new_rev.revision_no,
            "head_version": branch.head_version,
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
    await collaboration_hub.notify_branch_head_moved(
        branch.id,
        head_revision_id=new_rev.id,
        head_version=branch.head_version,
        saved_version=branch.saved_version,
        working_version=branch.working_version,
    )
    await collaboration_hub.notify_working_copy_reset(
        branch.id,
        head_revision_id=new_rev.id,
        head_version=branch.head_version,
        working_version=branch.working_version,
        saved_version=branch.saved_version,
        blocks=branch.working_content,
        reason="restore",
    )
    return body, 201, False


# ---------------------------------------------------------------------------
# CM1 - CM3: Comments anchored to stable block IDs
# ---------------------------------------------------------------------------


def _comment_response(
    c: Comment, author: User, resolver: User | None, *, show_email: bool
) -> CommentResponse:
    quote = None
    if c.quote is not None and c.quote_start is not None and c.quote_end is not None:
        quote = CommentQuoteResponse(
            text=c.quote,
            start=c.quote_start,
            end=c.quote_end,
            prefix=c.quote_prefix or "",
            suffix=c.quote_suffix or "",
        )
    return CommentResponse(
        id=c.id,
        document_id=c.document_id,
        branch_id=c.branch_id,
        anchor_revision_id=c.anchor_revision_id,
        block_id=c.block_id,
        quote=quote,
        parent_comment_id=c.parent_comment_id,
        body=c.body,
        status=c.status,  # type: ignore[arg-type]
        anchor_status=c.anchor_status,  # type: ignore[arg-type]
        unresolved_since_revision_id=c.unresolved_since_revision_id,
        carried_from_comment_id=c.carried_from_comment_id,
        review_request_id=c.review_request_id,
        author=_user_ref(author, show_email=show_email),
        resolved_by=_user_ref(resolver, show_email=show_email) if resolver else None,
        resolved_at=c.resolved_at,
        created_at=c.created_at,
    )


async def list_comments(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    branch_id: str,
    status_filter: str | None,
    block_id: str | None,
    anchor_status: str | None,
    review_request_id: str | None,
) -> CommentListResponse:
    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    branch = await _get_branch_or_404(
        session, case_id=access.case.id, document_id=doc.id, branch_id=branch_id
    )
    stmt = (
        select(Comment, User)
        .join(User, User.id == Comment.author_id)
        .where(
            Comment.case_id == access.case.id,
            Comment.document_id == doc.id,
            Comment.branch_id == branch.id,
        )
    )
    if status_filter is not None:
        if status_filter not in {"open", "resolved"}:
            raise AppError(status_code=422, code="validation_error", message="Invalid status.")
        stmt = stmt.where(Comment.status == status_filter)
    if block_id is not None:
        stmt = stmt.where(Comment.block_id == CasePolicy.parse_uuid_or_404(block_id))
    if anchor_status is not None:
        if anchor_status not in {"attached", "passage_unresolved", "block_unresolved"}:
            raise AppError(
                status_code=422, code="validation_error", message="Invalid anchor_status."
            )
        stmt = stmt.where(Comment.anchor_status == anchor_status)
    if review_request_id is not None:
        stmt = stmt.where(
            Comment.review_request_id == CasePolicy.parse_uuid_or_404(review_request_id)
        )

    stmt = stmt.order_by(Comment.created_at.asc(), Comment.id.asc())
    rows = (await session.execute(stmt)).all()
    resolver_ids = {c.resolved_by for c, _ in rows if c.resolved_by is not None}
    resolvers: dict[uuid.UUID, User] = {}
    if resolver_ids:
        for u in (await session.scalars(select(User).where(User.id.in_(resolver_ids)))).all():
            resolvers[u.id] = u

    show_email = access.role == "partner"
    items = [
        _comment_response(c, author, resolvers.get(c.resolved_by), show_email=show_email)
        for c, author in rows
    ]
    return CommentListResponse(items=items)


async def create_comment(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    branch_id: str,
    payload: CreateCommentRequest,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    branch = await _get_branch_or_404(
        session, case_id=access.case.id, document_id=doc.id, branch_id=branch_id
    )
    scope = f"branch.{branch.id}.comment.create"
    req_hash = canonical_request_hash(payload.model_dump(mode="json"))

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

    anchor_rev = await session.scalar(
        select(Revision).where(
            Revision.case_id == access.case.id,
            Revision.document_id == doc.id,
            Revision.id == payload.anchor_revision_id,
        )
    )
    if anchor_rev is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")

    target_block = next(
        (b for b in anchor_rev.content if b.get("block_id") == str(payload.block_id)),
        None,
    )
    if target_block is None:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="block_id does not exist in anchor_revision_id.",
        )

    if payload.quote is not None:
        btext = block_plain_text(target_block)
        if payload.quote.end <= payload.quote.start or payload.quote.end > len(btext):
            raise AppError(
                status_code=422,
                code="validation_error",
                message="Quote offsets are outside the target block.",
            )
        actual_slice = btext[payload.quote.start : payload.quote.end]
        if actual_slice != payload.quote.text:
            raise AppError(
                status_code=422,
                code="validation_error",
                message="Quote text does not match the target block at those offsets.",
            )

    if payload.parent_comment_id is not None:
        parent = await session.scalar(
            select(Comment).where(
                Comment.case_id == access.case.id,
                Comment.document_id == doc.id,
                Comment.branch_id == branch.id,
                Comment.id == payload.parent_comment_id,
            )
        )
        if parent is None:
            raise AppError(status_code=404, code="not_found", message="Resource not found.")
        if parent.block_id != payload.block_id:
            raise AppError(
                status_code=422,
                code="validation_error",
                message="Reply comment must target the same block_id as its parent.",
            )

    if payload.review_request_id is not None:
        rv = await session.scalar(
            select(ReviewRequest.id).where(
                ReviewRequest.case_id == access.case.id,
                ReviewRequest.document_id == doc.id,
                ReviewRequest.id == payload.review_request_id,
            )
        )
        if rv is None:
            raise AppError(status_code=404, code="not_found", message="Resource not found.")

    comment = Comment(
        id=uuid7(),
        case_id=access.case.id,
        document_id=doc.id,
        branch_id=branch.id,
        anchor_revision_id=anchor_rev.id,
        block_id=payload.block_id,
        quote=payload.quote.text if payload.quote else None,
        quote_start=payload.quote.start if payload.quote else None,
        quote_end=payload.quote.end if payload.quote else None,
        quote_prefix=payload.quote.prefix if payload.quote else None,
        quote_suffix=payload.quote.suffix if payload.quote else None,
        parent_comment_id=payload.parent_comment_id,
        body=payload.body,
        status="open",
        anchor_status="attached",
        review_request_id=payload.review_request_id,
        author_id=access.user.id,
    )
    session.add(comment)
    await session.flush()

    body = _comment_response(
        comment, access.user, None, show_email=access.role == "partner"
    ).model_dump(mode="json")

    await write_audit_event(
        session,
        action="comment.created",
        outcome="success",
        entity_type="comment",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=comment.id,
        document_id=doc.id,
        branch_id=branch.id,
        revision_id=anchor_rev.id,
        request_id=request_id,
        details={
            "block_id": str(comment.block_id),
            "is_reply": comment.parent_comment_id is not None,
        },
        ip=ip,
    )
    from app.modules.platform.service import notify_case_members

    await notify_case_members(
        session,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        actor_user_id=access.user.id,
        kind="comment",
        title=(
            f"{access.user.display_name} replied to a comment"
            if comment.parent_comment_id is not None
            else f"{access.user.display_name} commented on {doc.title}"
        ),
        body=f"New comment on branch {branch.name}.",
        target={
            "type": "document",
            "caseId": str(access.case.id),
            "documentId": str(doc.id),
            "branchId": str(branch.id),
        },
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


async def update_comment_status(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    branch_id: str,
    comment_id: str,
    payload: UpdateCommentStatusRequest,
    request_id: str | None,
    ip: str | None,
) -> CommentResponse:
    doc, _ = await _get_doc_or_404(session, case_id=access.case.id, document_id=document_id)
    branch = await _get_branch_or_404(
        session, case_id=access.case.id, document_id=doc.id, branch_id=branch_id
    )
    parsed_cid = CasePolicy.parse_uuid_or_404(comment_id)
    row = (
        await session.execute(
            select(Comment, User)
            .join(User, User.id == Comment.author_id)
            .where(
                Comment.case_id == access.case.id,
                Comment.document_id == doc.id,
                Comment.branch_id == branch.id,
                Comment.id == parsed_cid,
            )
            .with_for_update(of=Comment)
        )
    ).first()
    if row is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    comment, author = row

    show_email = access.role == "partner"
    if comment.status == payload.status:
        resolver = await session.get(User, comment.resolved_by) if comment.resolved_by else None
        return _comment_response(comment, author, resolver, show_email=show_email)

    if payload.status == "resolved":
        comment.status = "resolved"
        comment.resolved_by = access.user.id
        comment.resolved_at = datetime.now(UTC)
        action = "comment.resolved"
        resolver = access.user
    else:
        comment.status = "open"
        comment.resolved_by = None
        comment.resolved_at = None
        action = "comment.reopened"
        resolver = None

    await write_audit_event(
        session,
        action=action,
        outcome="success",
        entity_type="comment",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        entity_id=comment.id,
        document_id=doc.id,
        branch_id=branch.id,
        request_id=request_id,
        details={"block_id": str(comment.block_id)},
        ip=ip,
    )
    await session.commit()
    return _comment_response(comment, author, resolver, show_email=show_email)
