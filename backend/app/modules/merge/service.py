"""Transactional services for diffs (X1), merge previews (X2-X4), and reviews/merges (V1-V9)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import null, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.ids import uuid7
from app.modules.collaboration.hub import collaboration_hub
from app.modules.documents.blocks import (
    blocks_plain_text,
    canonicalize_block,
    compute_content_hash,
    extract_block_ids,
    seed_working_content,
    strip_rev,
)
from app.modules.documents.models import Branch, Comment, Document, Revision
from app.modules.documents.schemas import BranchResponse
from app.modules.documents.service import _branch_response, _next_revision_no, _rev_summary
from app.modules.identity.models import CaseMembership, User
from app.modules.identity.policy import CaseAccess, CasePolicy
from app.modules.identity.schemas import UserRef
from app.modules.merge.engine import (
    ENGINE_VERSION,
    apply_resolutions,
    compute_inputs_hash,
    diff_revisions,
    find_unique_lca,
    three_way_merge,
)
from app.modules.merge.models import Approval, MergePreview, ReviewRequest
from app.modules.merge.schemas import (
    ApprovalResponse,
    CreateApprovalRequest,
    CreateApprovalResponse,
    CreatePreviewRequest,
    CreatePreviewResponse,
    CreateReviewRequest,
    DiffChangeItem,
    DiffResponse,
    DiffSummaryCounts,
    ExecuteMergeRequest,
    ExecuteMergeResponse,
    GetPreviewResponse,
    HistoryActor,
    MergedReviewSummary,
    MergePreviewResponse,
    MoveInfo,
    PreviewResultPayload,
    PreviewWarning,
    RequestChangesRequest,
    ReviewDetailResponse,
    ReviewHistoryItem,
    ReviewHistoryResponse,
    ReviewListResponse,
    ReviewRequestResponse,
    ReviewStateRef,
    RevokeApprovalRequest,
    RevokeApprovalResponse,
    SubmitReviewRequest,
    UpdateResolutionsRequest,
    UpdateResolutionsResponse,
    WordDiffOp,
)
from app.modules.platform.models import AuditLog
from app.modules.platform.service import (
    canonical_request_hash,
    lookup_idempotency_key,
    store_idempotency_key,
    write_audit_event,
)


def _user_ref(user: User, *, show_email: bool) -> UserRef:
    return UserRef(
        id=user.id,
        display_name=user.display_name,
        email=user.email if show_email else None,
    )


async def _load_document(
    session: AsyncSession, *, case_id: uuid.UUID, document_id: str | uuid.UUID
) -> Document:
    doc_uuid = (
        document_id
        if isinstance(document_id, uuid.UUID)
        else CasePolicy.parse_uuid_or_404(document_id)
    )
    doc = await session.scalar(
        select(Document).where(Document.id == doc_uuid, Document.case_id == case_id)
    )
    if doc is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    return doc


async def _load_review(
    session: AsyncSession,
    *,
    case_id: uuid.UUID,
    document_id: uuid.UUID,
    review_id: str | uuid.UUID,
    for_update: bool = False,
) -> ReviewRequest:
    rv_uuid = (
        review_id
        if isinstance(review_id, uuid.UUID)
        else CasePolicy.parse_uuid_or_404(review_id)
    )
    stmt = select(ReviewRequest).where(
        ReviewRequest.id == rv_uuid,
        ReviewRequest.case_id == case_id,
        ReviewRequest.document_id == document_id,
    )
    if for_update:
        stmt = stmt.with_for_update()
    review = await session.scalar(stmt)
    if review is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    return review


async def _load_revision(
    session: AsyncSession,
    *,
    case_id: uuid.UUID,
    document_id: uuid.UUID,
    revision_id: uuid.UUID,
) -> Revision:
    rev = await session.scalar(
        select(Revision).where(
            Revision.id == revision_id,
            Revision.case_id == case_id,
            Revision.document_id == document_id,
        )
    )
    if rev is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    return rev


async def _lock_branch_pair(
    session: AsyncSession,
    *,
    case_id: uuid.UUID,
    document_id: uuid.UUID,
    target_branch_id: uuid.UUID,
    source_branch_id: uuid.UUID,
) -> tuple[Branch, Branch]:
    """Lock both branches in ascending UUID order to prevent deadlocks."""
    ordered = sorted([target_branch_id, source_branch_id])
    rows = (
        await session.scalars(
            select(Branch)
            .where(
                Branch.id.in_(ordered),
                Branch.case_id == case_id,
                Branch.document_id == document_id,
            )
            .order_by(Branch.id.asc())
            .with_for_update()
        )
    ).all()
    by_id = {b.id: b for b in rows}
    target = by_id.get(target_branch_id)
    source = by_id.get(source_branch_id)
    if target is None or source is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    return target, source


async def _review_response(
    session: AsyncSession,
    review: ReviewRequest,
    *,
    show_email: bool,
) -> ReviewRequestResponse:
    uids = {review.requested_by}
    if review.merged_by is not None:
        uids.add(review.merged_by)
    users = {
        u.id: u
        for u in (await session.scalars(select(User).where(User.id.in_(uids)))).all()
    }
    return ReviewRequestResponse(
        id=review.id,
        case_id=review.case_id,
        document_id=review.document_id,
        target_branch_id=review.target_branch_id,
        source_branch_id=review.source_branch_id,
        title=review.title,
        description=review.description,
        state=review.state,  # type: ignore[arg-type]
        state_version=review.state_version,
        requested_by=_user_ref(users[review.requested_by], show_email=show_email),
        merged_at=review.merged_at,
        merged_by=(
            _user_ref(users[review.merged_by], show_email=show_email)
            if review.merged_by is not None
            else None
        ),
        merge_revision_id=review.merge_revision_id,
        created_at=review.created_at,
        updated_at=review.updated_at,
    )


def _evaluate_staleness(
    approval: Approval,
    *,
    target_branch: Branch,
    source_branch: Branch,
    latest_preview: MergePreview | None,
) -> list[str]:
    """Compare approval against current branch heads and current preview hash."""
    mismatches: list[str] = []
    if approval.left_revision_id != target_branch.head_revision_id:
        mismatches.append("left_head_changed")
    if approval.right_revision_id != source_branch.head_revision_id:
        mismatches.append("right_head_changed")
    if latest_preview is None or latest_preview.id != approval.preview_id:
        mismatches.append("preview_changed")
    else:
        if latest_preview.resolution_version != approval.resolution_version:
            mismatches.append("resolution_version_changed")
        if latest_preview.result_hash != approval.result_hash:
            mismatches.append("result_changed")
    return mismatches


def _approval_response(
    approval: Approval,
    *,
    approver: User,
    show_email: bool,
    target_branch: Branch,
    source_branch: Branch,
    latest_preview: MergePreview | None,
) -> ApprovalResponse:
    mismatches: list[str] = []
    if approval.status == "active":
        mismatches = _evaluate_staleness(
            approval,
            target_branch=target_branch,
            source_branch=source_branch,
            latest_preview=latest_preview,
        )
    return ApprovalResponse(
        id=approval.id,
        review_request_id=approval.review_request_id,
        preview_id=approval.preview_id,
        resolution_version=approval.resolution_version,
        left_revision_id=approval.left_revision_id,
        right_revision_id=approval.right_revision_id,
        base_revision_id=approval.base_revision_id,
        result_hash=approval.result_hash,
        approved_by=_user_ref(approver, show_email=show_email),
        status=approval.status,  # type: ignore[arg-type]
        status_reason=approval.status_reason,
        status_changed_at=approval.status_changed_at,
        merge_revision_id=approval.merge_revision_id,
        stale=bool(mismatches),
        stale_mismatches=mismatches,
        created_at=approval.created_at,
    )


def _preview_response(
    preview: MergePreview, *, creator: User, show_email: bool
) -> MergePreviewResponse:
    return MergePreviewResponse(
        id=preview.id,
        review_request_id=preview.review_request_id,
        document_id=preview.document_id,
        left_revision_id=preview.left_revision_id,
        right_revision_id=preview.right_revision_id,
        base_revision_id=preview.base_revision_id,
        engine_version=preview.engine_version,
        inputs_hash=preview.inputs_hash,
        conflicts=preview.conflicts,
        auto_merged=preview.auto_merged,
        resolutions=preview.resolutions,
        resolution_version=preview.resolution_version,
        is_complete=preview.is_complete,
        result_hash=preview.result_hash,
        created_by=_user_ref(creator, show_email=show_email),
        created_at=preview.created_at,
    )


async def _get_latest_preview(
    session: AsyncSession, *, review_request_id: uuid.UUID, case_id: uuid.UUID
) -> MergePreview | None:
    return await session.scalar(
        select(MergePreview)
        .where(
            MergePreview.review_request_id == review_request_id,
            MergePreview.case_id == case_id,
        )
        .order_by(MergePreview.created_at.desc(), MergePreview.id.desc())
        .limit(1)
    )


async def _supersede_active_approval(
    session: AsyncSession,
    *,
    review: ReviewRequest,
    reason: str,
    firm_id: uuid.UUID,
    request_id: str | None,
    ip: str | None,
) -> uuid.UUID | None:
    active = await session.scalar(
        select(Approval)
        .where(
            Approval.review_request_id == review.id,
            Approval.case_id == review.case_id,
            Approval.status == "active",
        )
        .with_for_update()
    )
    if active is None:
        return None
    now = datetime.now(UTC)
    active.status = "superseded"
    active.status_reason = reason
    active.status_changed_at = now
    if review.state == "approved":
        review.state = "in_review"
        review.state_version += 1
    await write_audit_event(
        session,
        action="review.approval_superseded",
        outcome="success",
        entity_type="approval",
        actor_kind="system",
        actor_user_id=None,
        firm_id=firm_id,
        case_id=review.case_id,
        document_id=review.document_id,
        entity_id=active.id,
        request_id=request_id,
        details={
            "review_request_id": str(review.id),
            "from": "approved",
            "to": review.state,
            "cause": reason,
        },
        ip=ip,
    )
    return active.id


# ---------------------------------------------------------------------------
# X1: Diff two saved revisions
# ---------------------------------------------------------------------------


async def diff_document_revisions(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    from_id: str,
    to_id: str,
) -> DiffResponse:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    from_uuid = CasePolicy.parse_uuid_or_404(from_id)
    to_uuid = CasePolicy.parse_uuid_or_404(to_id)
    if from_uuid == to_uuid:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="from and to revision IDs must be different.",
        )
    rev_from = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=from_uuid
    )
    rev_to = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=to_uuid
    )
    author_ids = {rev_from.author_id, rev_to.author_id}
    authors = {
        u.id: u
        for u in (await session.scalars(select(User).where(User.id.in_(author_ids)))).all()
    }
    show_email = access.role == "partner"
    summary_dict, raw_changes = diff_revisions(rev_from.content, rev_to.content)
    changes = [
        DiffChangeItem(
            block_id=uuid.UUID(c["block_id"]),
            change=c["change"],
            clause_heading=c["clause_heading"],
            before=c["before"],
            after=c["after"],
            word_diff=(
                [WordDiffOp(**op) for op in c["word_diff"]] if c["word_diff"] is not None else None
            ),
            moved=MoveInfo(**c["moved"]) if c["moved"] is not None else None,
        )
        for c in raw_changes
    ]
    return DiffResponse(
        from_revision=_rev_summary(rev_from, authors[rev_from.author_id], show_email=show_email),
        to_revision=_rev_summary(rev_to, authors[rev_to.author_id], show_email=show_email),
        summary=DiffSummaryCounts(**summary_dict),
        changes=changes,
    )


# ---------------------------------------------------------------------------
# V1 - V3: Create / List / Detail Reviews
# ---------------------------------------------------------------------------


async def create_review(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    payload: CreateReviewRequest,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    scope = f"doc.{doc.id}.reviews.create"
    req_hash = canonical_request_hash(payload.model_dump(mode="json"))

    replay = await lookup_idempotency_key(
        session,
        user_id=access.user.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
    )
    if replay is not None:
        return replay[1], replay[0], True

    if payload.target_branch_id == payload.source_branch_id:
        raise AppError(
            status_code=422,
            code="validation_error",
            message="target_branch_id and source_branch_id must be different branches.",
        )

    await _lock_branch_pair(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=payload.target_branch_id,
        source_branch_id=payload.source_branch_id,
    )

    existing_open = await session.scalar(
        select(ReviewRequest.id).where(
            ReviewRequest.target_branch_id == payload.target_branch_id,
            ReviewRequest.source_branch_id == payload.source_branch_id,
            ReviewRequest.state != "merged",
        )
    )
    if existing_open is not None:
        raise AppError(
            status_code=409,
            code="review_already_open",
            message="An open review already exists for this branch pair.",
            details={"review_id": str(existing_open)},
        )

    review = ReviewRequest(
        id=uuid7(),
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=payload.target_branch_id,
        source_branch_id=payload.source_branch_id,
        title=payload.title,
        description=payload.description,
        state="draft",
        state_version=1,
        requested_by=access.user.id,
    )
    session.add(review)
    await session.flush()

    await write_audit_event(
        session,
        action="review.created",
        outcome="success",
        entity_type="review_request",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=review.id,
        request_id=request_id,
        details={
            "from": None,
            "to": "draft",
            "target_branch_id": str(review.target_branch_id),
            "source_branch_id": str(review.source_branch_id),
        },
        ip=ip,
    )
    body = (
        await _review_response(session, review, show_email=access.role == "partner")
    ).model_dump(mode="json")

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
        return concurrent_replay[1], concurrent_replay[0], True

    await session.commit()
    return body, 201, False


async def list_reviews(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    state_filter: str | None,
    branch_id_filter: str | None,
) -> ReviewListResponse:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    stmt = select(ReviewRequest).where(
        ReviewRequest.case_id == access.case.id,
        ReviewRequest.document_id == doc.id,
    )
    if state_filter:
        if state_filter not in {"draft", "in_review", "changes_requested", "approved", "merged"}:
            raise AppError(
                status_code=422, code="validation_error", message="Invalid review state filter."
            )
        stmt = stmt.where(ReviewRequest.state == state_filter)
    if branch_id_filter:
        b_uuid = CasePolicy.parse_uuid_or_404(branch_id_filter)
        stmt = stmt.where(
            (ReviewRequest.target_branch_id == b_uuid)
            | (ReviewRequest.source_branch_id == b_uuid)
        )
    stmt = stmt.order_by(ReviewRequest.created_at.desc(), ReviewRequest.id.desc())
    reviews = list((await session.scalars(stmt)).all())
    show_email = access.role == "partner"
    items = [await _review_response(session, r, show_email=show_email) for r in reviews]
    return ReviewListResponse(items=items)


async def get_review_detail(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
) -> tuple[ReviewDetailResponse, int]:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id
    )
    target_branch, source_branch = await _lock_branch_pair(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=review.target_branch_id,
        source_branch_id=review.source_branch_id,
    )
    latest_preview = await _get_latest_preview(
        session, review_request_id=review.id, case_id=access.case.id
    )
    approvals = list(
        (
            await session.scalars(
                select(Approval)
                .where(
                    Approval.review_request_id == review.id,
                    Approval.case_id == access.case.id,
                )
                .order_by(Approval.created_at.desc(), Approval.id.desc())
            )
        ).all()
    )
    approver_ids = {a.approved_by for a in approvals}
    approvers = (
        {
            u.id: u
            for u in (await session.scalars(select(User).where(User.id.in_(approver_ids)))).all()
        }
        if approver_ids
        else {}
    )
    show_email = access.role == "partner"
    resp = ReviewDetailResponse(
        review=await _review_response(session, review, show_email=show_email),
        approvals=[
            _approval_response(
                a,
                approver=approvers[a.approved_by],
                show_email=show_email,
                target_branch=target_branch,
                source_branch=source_branch,
                latest_preview=latest_preview,
            )
            for a in approvals
        ],
        current_preview_id=latest_preview.id if latest_preview else None,
    )
    return resp, review.state_version


# ---------------------------------------------------------------------------
# X2 - X4: Merge Preview & Conflict Resolution
# ---------------------------------------------------------------------------


async def create_or_get_preview(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    payload: CreatePreviewRequest,
    request_id: str | None,
    ip: str | None,
) -> tuple[CreatePreviewResponse, int]:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id, for_update=True
    )
    if review.state == "merged":
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="Cannot create a merge preview for an already merged review.",
        )

    target_branch, source_branch = await _lock_branch_pair(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=review.target_branch_id,
        source_branch_id=review.source_branch_id,
    )

    if (
        payload.expected_target_head_version is not None
        and target_branch.head_version != payload.expected_target_head_version
    ):
        raise AppError(
            status_code=409,
            code="head_version_mismatch",
            message="Target branch head version has changed.",
            details={"current_head_version": target_branch.head_version},
        )
    if (
        payload.expected_source_head_version is not None
        and source_branch.head_version != payload.expected_source_head_version
    ):
        raise AppError(
            status_code=409,
            code="head_version_mismatch",
            message="Source branch head version has changed.",
            details={"current_head_version": source_branch.head_version},
        )

    left_rev_id = target_branch.head_revision_id
    right_rev_id = source_branch.head_revision_id
    if left_rev_id == right_rev_id:
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="Target and source branches point to the same revision.",
        )

    warnings: list[PreviewWarning] = []
    if target_branch.working_version > target_branch.saved_version:
        warnings.append(
            PreviewWarning(
                code="target_working_copy_dirty",
                message=(
                    "Unsaved edits on the target branch are not included; "
                    "save a version before merging."
                ),
            )
        )
    if source_branch.working_version > source_branch.saved_version:
        warnings.append(
            PreviewWarning(
                code="source_working_copy_dirty",
                message=(
                    "Unsaved edits on the source branch are not included; "
                    "save a version before merging."
                ),
            )
        )

    lca_id, candidates = await find_unique_lca(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        left_revision_id=left_rev_id,
        right_revision_id=right_rev_id,
    )
    if lca_id is None:
        code = "merge_base_ambiguous" if len(candidates) > 1 else "merge_base_not_found"
        await write_audit_event(
            session,
            action="merge.preview_failed",
            outcome="rejected",
            entity_type="review_request",
            actor_user_id=access.user.id,
            firm_id=access.user.firm_id,
            case_id=access.case.id,
            document_id=doc.id,
            entity_id=review.id,
            request_id=request_id,
            details={"reason": code, "candidates": [str(c) for c in candidates]},
            ip=ip,
        )
        await session.commit()
        raise AppError(
            status_code=409,
            code=code,
            message=(
                "Multiple candidate merge bases found; cannot guess a merge base."
                if code == "merge_base_ambiguous"
                else "No common ancestor revision found for these branches."
            ),
            details={"candidate_revision_ids": [str(c) for c in candidates]},
        )

    inputs_hash = compute_inputs_hash(left_rev_id, right_rev_id, lca_id, ENGINE_VERSION)
    existing = await session.scalar(
        select(MergePreview).where(
            MergePreview.review_request_id == review.id,
            MergePreview.inputs_hash == inputs_hash,
        )
    )
    if existing is not None:
        creator = await session.get(User, existing.created_by)
        assert creator is not None
        return (
            CreatePreviewResponse(
                preview=_preview_response(
                    existing, creator=creator, show_email=access.role == "partner"
                ),
                warnings=warnings,
            ),
            200,
        )

    base_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=lca_id
    )
    left_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=left_rev_id
    )
    right_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=right_rev_id
    )

    comp = three_way_merge(
        base_revision_id=lca_id,
        left_revision_id=left_rev_id,
        right_revision_id=right_rev_id,
        base_blocks_raw=base_rev.content,
        left_blocks_raw=left_rev.content,
        right_blocks_raw=right_rev.content,
    )
    is_complete, result_content, result_hash = apply_resolutions(comp, {})

    preview = MergePreview(
        id=uuid7(),
        case_id=access.case.id,
        document_id=doc.id,
        review_request_id=review.id,
        left_revision_id=left_rev_id,
        right_revision_id=right_rev_id,
        base_revision_id=lca_id,
        engine_version=ENGINE_VERSION,
        inputs_hash=inputs_hash,
        conflicts=comp.conflicts,
        auto_merged=comp.auto_merged,
        resolutions={},
        resolution_version=0,
        result_content=result_content if is_complete else null(),
        result_hash=result_hash if is_complete else None,
        is_complete=is_complete,
        created_by=access.user.id,
    )
    session.add(preview)
    await session.flush()

    await write_audit_event(
        session,
        action="merge.preview_created",
        outcome="success",
        entity_type="merge_preview",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=preview.id,
        request_id=request_id,
        details={
            "review_request_id": str(review.id),
            "conflict_count": len(comp.conflicts),
            "is_complete": is_complete,
        },
        ip=ip,
    )
    await session.commit()

    return (
        CreatePreviewResponse(
            preview=_preview_response(
                preview, creator=access.user, show_email=access.role == "partner"
            ),
            warnings=warnings,
        ),
        201,
    )


async def get_preview(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    preview_id: str,
) -> GetPreviewResponse:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id
    )
    pv_uuid = CasePolicy.parse_uuid_or_404(preview_id)
    preview = await session.scalar(
        select(MergePreview).where(
            MergePreview.id == pv_uuid,
            MergePreview.review_request_id == review.id,
            MergePreview.case_id == access.case.id,
        )
    )
    if preview is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    creator = await session.get(User, preview.created_by)
    assert creator is not None
    return GetPreviewResponse(
        preview=_preview_response(preview, creator=creator, show_email=access.role == "partner"),
        result=PreviewResultPayload(
            is_complete=preview.is_complete,
            result_hash=preview.result_hash if preview.is_complete else None,
            content=preview.result_content if preview.is_complete else None,
        ),
    )


async def update_preview_resolutions(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    preview_id: str,
    payload: UpdateResolutionsRequest,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    scope = f"preview.{preview_id}.resolutions"
    req_hash = canonical_request_hash(payload.model_dump(mode="json"))

    replay = await lookup_idempotency_key(
        session,
        user_id=access.user.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
    )
    if replay is not None:
        return replay[1], replay[0], True

    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id, for_update=True
    )
    if review.state == "merged":
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="Cannot update resolutions on an already merged review.",
        )

    target_branch, source_branch = await _lock_branch_pair(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=review.target_branch_id,
        source_branch_id=review.source_branch_id,
    )

    pv_uuid = CasePolicy.parse_uuid_or_404(preview_id)
    preview = await session.scalar(
        select(MergePreview)
        .where(
            MergePreview.id == pv_uuid,
            MergePreview.review_request_id == review.id,
            MergePreview.case_id == access.case.id,
        )
        .with_for_update()
    )
    if preview is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")

    if (
        preview.left_revision_id != target_branch.head_revision_id
        or preview.right_revision_id != source_branch.head_revision_id
    ):
        raise AppError(
            status_code=409,
            code="preview_outdated",
            message="Branch heads have moved; create a new merge preview.",
        )

    if preview.resolution_version != payload.expected_resolution_version:
        raise AppError(
            status_code=409,
            code="resolution_version_stale",
            message="Another resolution edit occurred first; reload the preview.",
            details={"current_resolution_version": preview.resolution_version},
        )

    conflict_by_id = {c["conflict_id"]: c for c in preview.conflicts}
    updated_resolutions = dict(preview.resolutions or {})
    resolved_block_ids: list[uuid.UUID] = []

    for item in payload.resolutions:
        cid = str(item.conflict_id)
        conflict = conflict_by_id.get(cid)
        if conflict is None:
            raise AppError(
                status_code=404,
                code="not_found",
                message="Conflict not found in this preview.",
            )
        reason = item.reason.strip()
        if not reason:
            raise AppError(
                status_code=422,
                code="reason_required",
                message="A non-empty reason is required for every conflict resolution.",
            )

        chosen_block = None
        if item.choice == "custom":
            if item.chosen_block is None:
                raise AppError(
                    status_code=422,
                    code="validation_error",
                    message="chosen_block is required when choice is 'custom'.",
                )
            chosen_block = canonicalize_block(item.chosen_block, keep_rev=False)
        elif item.choice == "take_left":
            chosen_block = conflict.get("left")
        elif item.choice == "take_right":
            chosen_block = conflict.get("right")

        bid = uuid.UUID(conflict["block_id"])
        resolved_block_ids.append(bid)
        open_comment_ids = list(
            (
                await session.scalars(
                    select(Comment.id).where(
                        Comment.case_id == access.case.id,
                        Comment.document_id == doc.id,
                        Comment.branch_id.in_([target_branch.id, source_branch.id]),
                        Comment.block_id == bid,
                        Comment.status == "open",
                    )
                )
            ).all()
        )
        updated_resolutions[cid] = {
            "choice": item.choice,
            "chosen_block": chosen_block,
            "reason": reason,
            "resolved_by": str(access.user.id),
            "retained_comment_ids": [str(c) for c in open_comment_ids],
        }

    # Recompute deterministic merge from base/left/right and apply resolutions.
    base_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=preview.base_revision_id
    )
    left_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=preview.left_revision_id
    )
    right_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=preview.right_revision_id
    )
    comp = three_way_merge(
        base_revision_id=preview.base_revision_id,
        left_revision_id=preview.left_revision_id,
        right_revision_id=preview.right_revision_id,
        base_blocks_raw=base_rev.content,
        left_blocks_raw=left_rev.content,
        right_blocks_raw=right_rev.content,
    )
    is_complete, result_content, result_hash = apply_resolutions(comp, updated_resolutions)

    preview.resolutions = updated_resolutions
    preview.resolution_version += 1
    preview.is_complete = is_complete
    preview.result_content = result_content if is_complete else null()
    preview.result_hash = result_hash if is_complete else None

    invalidated_id = await _supersede_active_approval(
        session,
        review=review,
        reason="result_changed",
        firm_id=access.user.firm_id,
        request_id=request_id,
        ip=ip,
    )
    await session.flush()

    retained_all: list[uuid.UUID] = []
    seen_c: set[str] = set()
    for rval in updated_resolutions.values():
        for cid_str in rval.get("retained_comment_ids", []):
            if cid_str not in seen_c:
                seen_c.add(cid_str)
                retained_all.append(uuid.UUID(cid_str))

    creator = await session.get(User, preview.created_by)
    assert creator is not None
    body = UpdateResolutionsResponse(
        preview=_preview_response(preview, creator=creator, show_email=access.role == "partner"),
        retained_comment_ids=retained_all,
        invalidated_approval_id=invalidated_id,
        review=ReviewStateRef(state=review.state, state_version=review.state_version),  # type: ignore[arg-type]
    ).model_dump(mode="json")

    await write_audit_event(
        session,
        action="merge.resolutions_updated",
        outcome="success",
        entity_type="merge_preview",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=preview.id,
        request_id=request_id,
        details={
            "review_request_id": str(review.id),
            "resolution_version": preview.resolution_version,
            "is_complete": is_complete,
            "invalidated_approval_id": str(invalidated_id) if invalidated_id else None,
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
        response_status=200,
        response_body=body,
    )
    if concurrent_replay is not None:
        await session.rollback()
        return concurrent_replay[1], concurrent_replay[0], True

    await session.commit()
    return body, 200, False


# ---------------------------------------------------------------------------
# V4 - V5: Submit & Request Changes
# ---------------------------------------------------------------------------


async def submit_review(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    payload: SubmitReviewRequest,
    request_id: str | None,
    ip: str | None,
) -> ReviewRequestResponse:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id, for_update=True
    )
    if review.state_version != payload.expected_state_version:
        raise AppError(
            status_code=409,
            code="state_version_mismatch",
            message="Review state version has changed.",
            details={"current_state_version": review.state_version},
        )
    if review.state not in {"draft", "changes_requested"}:
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message=f"Cannot submit a review in state '{review.state}'.",
        )
    prev_state = review.state
    review.state = "in_review"
    review.state_version += 1
    await session.flush()

    await write_audit_event(
        session,
        action="review.submitted",
        outcome="success",
        entity_type="review_request",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=review.id,
        request_id=request_id,
        details={"from": prev_state, "to": "in_review", "reason": payload.note.strip() or None},
        ip=ip,
    )
    from app.modules.platform.service import notify_case_members

    await notify_case_members(
        session,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        actor_user_id=access.user.id,
        kind="review",
        title=f"{access.user.display_name} submitted a review request",
        body=f"“{review.title}” is ready for review.",
        target={
            "type": "review",
            "caseId": str(access.case.id),
            "documentId": str(doc.id),
            "reviewId": str(review.id),
        },
    )
    await session.commit()
    return await _review_response(session, review, show_email=access.role == "partner")


async def request_changes(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    payload: RequestChangesRequest,
    request_id: str | None,
    ip: str | None,
) -> ReviewRequestResponse:
    reason = payload.reason.strip()
    if not reason:
        raise AppError(
            status_code=422,
            code="reason_required",
            message="A non-empty reason is required when requesting changes.",
        )
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id, for_update=True
    )
    if access.role == "editor" and review.requested_by == access.user.id:
        raise AppError(
            status_code=403,
            code="permission_denied",
            message="Editors cannot request changes on their own review request.",
        )
    if review.state_version != payload.expected_state_version:
        raise AppError(
            status_code=409,
            code="state_version_mismatch",
            message="Review state version has changed.",
            details={"current_state_version": review.state_version},
        )
    if review.state != "in_review":
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message=f"Cannot request changes when review is in state '{review.state}'.",
        )
    review.state = "changes_requested"
    review.state_version += 1
    await session.flush()

    await write_audit_event(
        session,
        action="review.changes_requested",
        outcome="success",
        entity_type="review_request",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=review.id,
        request_id=request_id,
        details={"from": "in_review", "to": "changes_requested", "reason": reason},
        ip=ip,
    )
    from app.modules.platform.service import notify_case_members

    await notify_case_members(
        session,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        actor_user_id=access.user.id,
        kind="review",
        title=f"{access.user.display_name} requested changes on a review",
        body=f"“{review.title}” needs updates before approval.",
        target={
            "type": "review",
            "caseId": str(access.case.id),
            "documentId": str(doc.id),
            "reviewId": str(review.id),
        },
    )
    await session.commit()
    return await _review_response(session, review, show_email=access.role == "partner")


# ---------------------------------------------------------------------------
# V6 - V7: Partner Approval & Revocation
# ---------------------------------------------------------------------------


async def create_approval(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    payload: CreateApprovalRequest,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    scope = f"review.{review_id}.approvals.create"
    req_hash = canonical_request_hash(payload.model_dump(mode="json"))

    replay = await lookup_idempotency_key(
        session,
        user_id=access.user.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
    )
    if replay is not None:
        return replay[1], replay[0], True

    # (1) Lock review & check state + state_version.
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id, for_update=True
    )
    if review.state_version != payload.expected_state_version:
        raise AppError(
            status_code=409,
            code="state_version_mismatch",
            message="Review state version has changed.",
            details={"current_state_version": review.state_version},
        )
    if review.state != "in_review":
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message=f"Review must be in 'in_review' to approve (currently '{review.state}').",
        )

    # (2) Lock branches in ascending ID order & check heads + current preview.
    target_branch, source_branch = await _lock_branch_pair(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=review.target_branch_id,
        source_branch_id=review.source_branch_id,
    )
    latest_preview = await _get_latest_preview(
        session, review_request_id=review.id, case_id=access.case.id
    )
    if latest_preview is None:
        raise AppError(
            status_code=409,
            code="stale_approval",
            message="No merge preview exists for this review.",
            details={"mismatches": ["preview_missing"]},
        )

    mismatches: list[str] = []
    if payload.left_revision_id != target_branch.head_revision_id:
        mismatches.append("left_head_changed")
    if payload.right_revision_id != source_branch.head_revision_id:
        mismatches.append("right_head_changed")
    if payload.preview_id != latest_preview.id:
        mismatches.append("preview_changed")
    if payload.base_revision_id != latest_preview.base_revision_id:
        mismatches.append("base_changed")
    if mismatches:
        raise AppError(
            status_code=409,
            code="stale_approval",
            message="The reviewed content no longer matches the branches.",
            details={
                "mismatches": mismatches,
                "current": {
                    "left_revision_id": str(target_branch.head_revision_id),
                    "right_revision_id": str(source_branch.head_revision_id),
                    "preview_id": str(latest_preview.id),
                    "resolution_version": latest_preview.resolution_version,
                    "result_hash": latest_preview.result_hash,
                },
            },
        )

    # (3) Require preview complete and matching resolution_version + result_hash.
    if not latest_preview.is_complete or latest_preview.result_hash is None:
        raise AppError(
            status_code=409,
            code="conflicts_unresolved",
            message="Every merge conflict must be resolved before approving.",
        )
    if (
        payload.resolution_version != latest_preview.resolution_version
        or payload.result_hash != latest_preview.result_hash
    ):
        raise AppError(
            status_code=409,
            code="stale_approval",
            message="The reviewed combined text no longer matches the preview.",
            details={
                "mismatches": ["result_changed"],
                "current": {
                    "left_revision_id": str(target_branch.head_revision_id),
                    "right_revision_id": str(source_branch.head_revision_id),
                    "preview_id": str(latest_preview.id),
                    "resolution_version": latest_preview.resolution_version,
                    "result_hash": latest_preview.result_hash,
                },
            },
        )

    # (4) Re-read caller partner membership right now inside this transaction.
    partner_check = await session.scalar(
        select(CaseMembership.id).where(
            CaseMembership.case_id == access.case.id,
            CaseMembership.firm_id == access.user.firm_id,
            CaseMembership.user_id == access.user.id,
            CaseMembership.role == "partner",
            CaseMembership.status == "active",
        )
    )
    if partner_check is None:
        raise AppError(
            status_code=403,
            code="permission_denied",
            message="Only an active case partner may approve a review.",
        )

    # (5) Ensure no other active approval exists.
    existing_active = await session.scalar(
        select(Approval.id).where(
            Approval.review_request_id == review.id, Approval.status == "active"
        )
    )
    if existing_active is not None:
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="An active approval already exists for this review.",
        )

    approval = Approval(
        id=uuid7(),
        case_id=access.case.id,
        document_id=doc.id,
        review_request_id=review.id,
        preview_id=latest_preview.id,
        resolution_version=latest_preview.resolution_version,
        left_revision_id=latest_preview.left_revision_id,
        right_revision_id=latest_preview.right_revision_id,
        base_revision_id=latest_preview.base_revision_id,
        result_hash=latest_preview.result_hash,
        approved_by=access.user.id,
        status="active",
    )
    session.add(approval)
    review.state = "approved"
    review.state_version += 1
    try:
        await session.flush()
    except IntegrityError as exc:
        await session.rollback()
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message="Approval conflicted with an existing active approval.",
        ) from exc

    await write_audit_event(
        session,
        action="review.approved",
        outcome="success",
        entity_type="approval",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=approval.id,
        request_id=request_id,
        details={
            "review_request_id": str(review.id),
            "from": "in_review",
            "to": "approved",
            "result_hash": approval.result_hash,
            "reason": payload.comment.strip() or None,
        },
        ip=ip,
    )
    from app.modules.platform.service import notify_case_members

    await notify_case_members(
        session,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        actor_user_id=access.user.id,
        kind="approval",
        title=f"{access.user.display_name} approved a review",
        body=f"“{review.title}” was approved and is ready to merge.",
        target={
            "type": "review",
            "caseId": str(access.case.id),
            "documentId": str(doc.id),
            "reviewId": str(review.id),
        },
    )
    body = CreateApprovalResponse(
        approval=_approval_response(
            approval,
            approver=access.user,
            show_email=True,
            target_branch=target_branch,
            source_branch=source_branch,
            latest_preview=latest_preview,
        ),
        review=ReviewStateRef(state="approved", state_version=review.state_version),
    ).model_dump(mode="json")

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
        return concurrent_replay[1], concurrent_replay[0], True

    await session.commit()
    return body, 201, False


async def revoke_approval(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    approval_id: str,
    payload: RevokeApprovalRequest,
    request_id: str | None,
    ip: str | None,
) -> RevokeApprovalResponse:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id, for_update=True
    )
    if review.state_version != payload.expected_state_version:
        raise AppError(
            status_code=409,
            code="state_version_mismatch",
            message="Review state version has changed.",
            details={"current_state_version": review.state_version},
        )
    app_uuid = CasePolicy.parse_uuid_or_404(approval_id)
    approval = await session.scalar(
        select(Approval)
        .where(
            Approval.id == app_uuid,
            Approval.review_request_id == review.id,
            Approval.case_id == access.case.id,
        )
        .with_for_update()
    )
    if approval is None:
        raise AppError(status_code=404, code="not_found", message="Resource not found.")
    if approval.status != "active":
        raise AppError(
            status_code=409,
            code="approval_not_active",
            message="Only an active approval can be revoked.",
        )
    target_branch, source_branch = await _lock_branch_pair(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=review.target_branch_id,
        source_branch_id=review.source_branch_id,
    )
    latest_preview = await _get_latest_preview(
        session, review_request_id=review.id, case_id=access.case.id
    )

    approval.status = "revoked"
    approval.status_reason = "manual_revoke"
    approval.status_changed_at = datetime.now(UTC)
    if review.state == "approved":
        review.state = "in_review"
        review.state_version += 1
    await session.flush()

    await write_audit_event(
        session,
        action="review.approval_revoked",
        outcome="success",
        entity_type="approval",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=approval.id,
        request_id=request_id,
        details={
            "review_request_id": str(review.id),
            "from": "approved",
            "to": review.state,
            "reason": payload.reason.strip() or None,
            "cause": "manual_revoke",
        },
        ip=ip,
    )
    from app.modules.platform.service import notify_case_members

    await notify_case_members(
        session,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        actor_user_id=access.user.id,
        kind="approval",
        title=f"{access.user.display_name} revoked a review approval",
        body=f"Approval for “{review.title}” was revoked.",
        target={
            "type": "review",
            "caseId": str(access.case.id),
            "documentId": str(doc.id),
            "reviewId": str(review.id),
        },
    )
    await session.commit()
    approver = await session.get(User, approval.approved_by)
    assert approver is not None
    return RevokeApprovalResponse(
        approval=_approval_response(
            approval,
            approver=approver,
            show_email=True,
            target_branch=target_branch,
            source_branch=source_branch,
            latest_preview=latest_preview,
        ),
        review=await _review_response(session, review, show_email=True),
    )


# ---------------------------------------------------------------------------
# V8: Atomic Merge Execution
# ---------------------------------------------------------------------------


async def execute_merge(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
    payload: ExecuteMergeRequest,
    idempotency_key: str,
    request_id: str | None,
    ip: str | None,
) -> tuple[dict[str, Any], int, bool]:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    scope = f"review.{review_id}.merge"
    req_hash = canonical_request_hash(payload.model_dump(mode="json"))

    replay = await lookup_idempotency_key(
        session,
        user_id=access.user.id,
        scope=scope,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
    )
    if replay is not None:
        return replay[1], 200, True

    # Lock review, then lock both branches in ascending UUID order.
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id, for_update=True
    )
    if review.state == "merged":
        raise AppError(
            status_code=409,
            code="already_merged",
            message="This review has already been merged.",
            details={"merge_revision_id": str(review.merge_revision_id)},
        )
    if review.state_version != payload.expected_state_version:
        raise AppError(
            status_code=409,
            code="state_version_mismatch",
            message="Review state version has changed.",
            details={"current_state_version": review.state_version},
        )
    if review.state != "approved":
        raise AppError(
            status_code=409,
            code="state_transition_invalid",
            message=f"Review must be 'approved' to merge (currently '{review.state}').",
        )

    target_branch, source_branch = await _lock_branch_pair(
        session,
        case_id=access.case.id,
        document_id=doc.id,
        target_branch_id=review.target_branch_id,
        source_branch_id=review.source_branch_id,
    )

    if target_branch.head_version != payload.expected_target_head_version:
        raise AppError(
            status_code=409,
            code="head_version_mismatch",
            message="Target branch head version has changed.",
            details={"current_head_version": target_branch.head_version},
        )
    if source_branch.head_version != payload.expected_source_head_version:
        raise AppError(
            status_code=409,
            code="head_version_mismatch",
            message="Source branch head version has changed.",
            details={"current_head_version": source_branch.head_version},
        )

    approval = await session.scalar(
        select(Approval)
        .where(
            Approval.id == payload.approval_id,
            Approval.review_request_id == review.id,
            Approval.case_id == access.case.id,
        )
        .with_for_update()
    )
    if approval is None:
        raise AppError(status_code=404, code="not_found", message="Approval not found.")
    if approval.status != "active":
        raise AppError(
            status_code=409,
            code="approval_not_active",
            message=f"Approval is not active (status: '{approval.status}').",
        )

    preview = await session.scalar(
        select(MergePreview)
        .where(
            MergePreview.id == approval.preview_id,
            MergePreview.review_request_id == review.id,
            MergePreview.case_id == access.case.id,
        )
        .with_for_update()
    )
    if preview is None:
        raise AppError(status_code=409, code="stale_approval", message="Preview not found.")

    # Verify heads and resolution version match approval. If moved, supersede and commit!
    stale_reason: str | None = None
    mismatches: list[str] = []
    if approval.left_revision_id != target_branch.head_revision_id:
        stale_reason = "left_head_changed"
        mismatches.append("left_head_changed")
    if approval.right_revision_id != source_branch.head_revision_id:
        stale_reason = stale_reason or "right_head_changed"
        mismatches.append("right_head_changed")
    if preview.resolution_version != approval.resolution_version:
        stale_reason = stale_reason or "result_changed"
        mismatches.append("result_changed")

    # Recompute the merge deterministically from stored base/left/right + resolutions.
    base_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=approval.base_revision_id
    )
    left_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=approval.left_revision_id
    )
    right_rev = await _load_revision(
        session, case_id=access.case.id, document_id=doc.id, revision_id=approval.right_revision_id
    )
    comp = three_way_merge(
        base_revision_id=approval.base_revision_id,
        left_revision_id=approval.left_revision_id,
        right_revision_id=approval.right_revision_id,
        base_blocks_raw=base_rev.content,
        left_blocks_raw=left_rev.content,
        right_blocks_raw=right_rev.content,
    )
    is_complete, recomputed_content, recomputed_hash = apply_resolutions(
        comp, preview.resolutions or {}
    )
    if not is_complete or recomputed_content is None or recomputed_hash is None:
        raise AppError(
            status_code=409,
            code="conflicts_unresolved",
            message="Unresolved conflicts remain on this merge preview.",
        )
    if recomputed_hash != approval.result_hash:
        stale_reason = stale_reason or "result_changed"
        mismatches.append("result_changed")

    if stale_reason is not None:
        await _supersede_active_approval(
            session,
            review=review,
            reason=stale_reason,
            firm_id=access.user.firm_id,
            request_id=request_id,
            ip=ip,
        )
        await session.commit()
        rv_resp = (await _review_response(session, review, show_email=True)).model_dump(mode="json")
        raise AppError(
            status_code=409,
            code="stale_approval",
            message="Approval is stale because branch heads or merged text changed.",
            details={"mismatches": mismatches, "review": rv_resp},
        )

    # Re-check approver still holds active partner membership right now.
    approver_still_partner = await session.scalar(
        select(CaseMembership.id).where(
            CaseMembership.case_id == access.case.id,
            CaseMembership.firm_id == access.user.firm_id,
            CaseMembership.user_id == approval.approved_by,
            CaseMembership.role == "partner",
            CaseMembership.status == "active",
        )
    )
    if approver_still_partner is None:
        await _supersede_active_approval(
            session,
            review=review,
            reason="access_revoked",
            firm_id=access.user.firm_id,
            request_id=request_id,
            ip=ip,
        )
        await session.commit()
        raise AppError(
            status_code=403,
            code="permission_denied",
            message="The approving partner no longer holds partner access on this case.",
        )

    # Require target branch clean before resetting its working copy.
    if target_branch.working_version > target_branch.saved_version:
        raise AppError(
            status_code=409,
            code="working_copy_dirty",
            message="Target branch has unsaved edits; save a version before merging.",
            details={
                "branch_id": str(target_branch.id),
                "working_version": target_branch.working_version,
                "saved_version": target_branch.saved_version,
            },
        )

    now = datetime.now(UTC)
    clean_blocks = strip_rev(recomputed_content)
    final_hash = compute_content_hash(clean_blocks)
    assert final_hash == approval.result_hash

    rev_no = await _next_revision_no(session, case_id=access.case.id, document_id=doc.id)
    merge_rev = Revision(
        id=uuid7(),
        case_id=access.case.id,
        document_id=doc.id,
        revision_no=rev_no,
        kind="merge",
        parent_revision_id=approval.left_revision_id,
        merge_parent_revision_id=approval.right_revision_id,
        content=clean_blocks,
        block_ids=extract_block_ids(clean_blocks),
        content_hash=final_hash,
        plain_text=blocks_plain_text(clean_blocks),
        author_id=access.user.id,
        change_note=f"Merge '{source_branch.name}' into '{target_branch.name}'",
        branch_name=target_branch.name,
        working_version=None,
    )
    session.add(merge_rev)
    await session.flush()

    # Move target branch head (CAS) & reset working copy cleanly.
    new_wv = target_branch.working_version + 1
    new_wc = seed_working_content(clean_blocks, rev=new_wv)
    target_branch.head_revision_id = merge_rev.id
    target_branch.head_version += 1
    target_branch.working_content = new_wc
    target_branch.working_version = new_wv
    target_branch.saved_version = new_wv

    # Consume approval and mark review merged.
    approval.status = "consumed"
    approval.status_reason = "merged"
    approval.status_changed_at = now
    approval.merge_revision_id = merge_rev.id

    review.state = "merged"
    review.state_version += 1
    review.merged_at = now
    review.merged_by = access.user.id
    review.merge_revision_id = merge_rev.id
    await session.flush()

    # Copy open comments from source branch to target branch (roots first, then replies).
    open_src_comments = list(
        (
            await session.scalars(
                select(Comment)
                .where(
                    Comment.case_id == access.case.id,
                    Comment.document_id == doc.id,
                    Comment.branch_id == source_branch.id,
                    Comment.status == "open",
                )
                .order_by(Comment.created_at.asc(), Comment.id.asc())
            )
        ).all()
    )
    id_map: dict[uuid.UUID, uuid.UUID] = {}
    carried_ids: list[uuid.UUID] = []
    merged_block_ids = set(extract_block_ids(clean_blocks))

    def _copy_comment(orig: Comment, new_parent: uuid.UUID | None) -> Comment:
        new_id = uuid7()
        id_map[orig.id] = new_id
        block_present = orig.block_id in merged_block_ids
        anchor_status = orig.anchor_status if block_present else "block_unresolved"
        unresolved_rev = (
            orig.unresolved_since_revision_id
            if orig.anchor_status != "attached"
            else (None if block_present else merge_rev.id)
        )
        return Comment(
            id=new_id,
            case_id=orig.case_id,
            document_id=orig.document_id,
            branch_id=target_branch.id,
            anchor_revision_id=orig.anchor_revision_id,
            block_id=orig.block_id,
            quote=orig.quote,
            quote_start=orig.quote_start,
            quote_end=orig.quote_end,
            quote_prefix=orig.quote_prefix,
            quote_suffix=orig.quote_suffix,
            parent_comment_id=new_parent,
            body=orig.body,
            status="open",
            anchor_status=anchor_status,
            unresolved_since_revision_id=unresolved_rev,
            carried_from_comment_id=orig.id,
            review_request_id=review.id,
            author_id=orig.author_id,
        )

    for orig in open_src_comments:
        if orig.parent_comment_id is None:
            copied = _copy_comment(orig, None)
            session.add(copied)
            carried_ids.append(copied.id)
    await session.flush()

    for orig in open_src_comments:
        if orig.parent_comment_id is not None:
            mapped_parent = id_map.get(orig.parent_comment_id)
            copied = _copy_comment(orig, mapped_parent)
            session.add(copied)
            carried_ids.append(copied.id)
    await session.flush()

    approver = await session.get(User, approval.approved_by)
    assert approver is not None

    body = ExecuteMergeResponse(
        review=MergedReviewSummary(
            state="merged",
            state_version=review.state_version,
            merged_at=now,
            merged_by=_user_ref(access.user, show_email=True),
        ),
        approval=_approval_response(
            approval,
            approver=approver,
            show_email=True,
            target_branch=target_branch,
            source_branch=source_branch,
            latest_preview=preview,
        ),
        merge_revision=_rev_summary(merge_rev, access.user, show_email=True),
        target_branch=BranchResponse(
            **_branch_response(target_branch, access.user, show_email=True).model_dump()
        ),
        carried_comment_ids=carried_ids,
    ).model_dump(mode="json")

    await write_audit_event(
        session,
        action="merge.executed",
        outcome="success",
        entity_type="review_request",
        actor_user_id=access.user.id,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        document_id=doc.id,
        entity_id=review.id,
        revision_id=merge_rev.id,
        request_id=request_id,
        details={
            "from": "approved",
            "to": "merged",
            "approval_id": str(approval.id),
            "merge_revision_id": str(merge_rev.id),
            "carried_comments": len(carried_ids),
        },
        ip=ip,
    )
    from app.modules.platform.service import notify_case_members

    await notify_case_members(
        session,
        firm_id=access.user.firm_id,
        case_id=access.case.id,
        actor_user_id=access.user.id,
        kind="merge",
        title=f"{access.user.display_name} merged a review",
        body=f"“{review.title}” was merged into {target_branch.name}.",
        target={
            "type": "review",
            "caseId": str(access.case.id),
            "documentId": str(doc.id),
            "reviewId": str(review.id),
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
        return concurrent_replay[1], 200, True

    await session.commit()

    # Post-commit real-time room notifications.
    await collaboration_hub.notify_branch_head_moved(
        target_branch.id,
        head_revision_id=merge_rev.id,
        head_version=target_branch.head_version,
        saved_version=target_branch.saved_version,
        working_version=target_branch.working_version,
    )
    await collaboration_hub.notify_working_copy_reset(
        target_branch.id,
        head_revision_id=merge_rev.id,
        head_version=target_branch.head_version,
        working_version=target_branch.working_version,
        saved_version=target_branch.saved_version,
        blocks=new_wc,
        reason="merge",
    )
    return body, 201, False


# ---------------------------------------------------------------------------
# V9: Review State History (from audit_log)
# ---------------------------------------------------------------------------


async def get_review_history(
    session: AsyncSession,
    *,
    access: CaseAccess,
    document_id: str,
    review_id: str,
) -> ReviewHistoryResponse:
    doc = await _load_document(session, case_id=access.case.id, document_id=document_id)
    review = await _load_review(
        session, case_id=access.case.id, document_id=doc.id, review_id=review_id
    )
    actions = (
        "review.created",
        "review.submitted",
        "review.changes_requested",
        "review.approved",
        "review.approval_revoked",
        "review.approval_superseded",
        "merge.executed",
    )
    rows = list(
        (
            await session.scalars(
                select(AuditLog)
                .where(
                    AuditLog.case_id == access.case.id,
                    AuditLog.document_id == doc.id,
                    AuditLog.action.in_(actions),
                    (AuditLog.entity_id == review.id)
                    | (AuditLog.details["review_request_id"].astext == str(review.id)),
                )
                .order_by(AuditLog.occurred_at.asc(), AuditLog.id.asc())
            )
        ).all()
    )
    actor_ids = {r.actor_user_id for r in rows if r.actor_user_id is not None}
    users = (
        {
            u.id: u
            for u in (await session.scalars(select(User).where(User.id.in_(actor_ids)))).all()
        }
        if actor_ids
        else {}
    )
    show_email = access.role == "partner"
    items: list[ReviewHistoryItem] = []
    for r in rows:
        det = r.details or {}
        if r.actor_kind == "user" and r.actor_user_id in users:
            actor = HistoryActor(
                kind="user",
                user=_user_ref(users[r.actor_user_id], show_email=show_email),
            )
        else:
            actor = HistoryActor(kind="system", user=None)
        items.append(
            ReviewHistoryItem(
                at=r.occurred_at,
                from_state=det.get("from"),
                to_state=det.get("to"),
                actor=actor,
                reason=det.get("reason"),
                cause=det.get("cause"),
            )
        )
    return ReviewHistoryResponse(items=items)
