/**
 * Merge previews (X2–X4) and reviews with partner approval (V1–V9), mirroring
 * merge/service.py: the same checks in the same order, the same status and error codes.
 * A review merges the source branch ("right") into the target branch ("left").
 * The merge is all or nothing: every check runs before anything is changed.
 */
import type { ReviewRef, ReviewsApi } from "@/lib/api/contract";
import type { Approval, Block, MergePreview, ReviewRequest, ReviewState, Uuid } from "@/lib/api/types";
import { uuid } from "@/lib/ids";
import { stripRev } from "@/lib/sync/blocks";
import type {
  ApprovalRecord,
  BranchRecord,
  CommentRecord,
  PreviewRecord,
  ReviewRecord,
  RevisionRecord,
  StoredResolutionRecord,
} from "../fixtures";
import { applyResolutions, findUniqueLca, threeWayMerge, type MergeComputation } from "../merge-engine";
import { idempotent, isUuid, notFound, requireCase, userRef } from "./access";
import { recomputeAnchors } from "./anchors";
import { supersedeActiveApproval } from "./approvals";
import { contentHash, findDocument, toBranch, toRevisionSummary } from "./documents";
import { sha256Hex } from "./files";
import { ROLE_PERMISSIONS } from "./permissions";
import { activeMembership, delay, fail, getState, mockNow, requireCsrf } from "./state";

const ENGINE_VERSION = "vaidh-merge-v1";
const STATES: readonly ReviewState[] = ["draft", "in_review", "changes_requested", "approved", "merged"];
const CHOICES = ["take_left", "take_right", "custom", "delete"];
const BLOCK_TYPES = ["paragraph", "heading", "list_item"];

function findReview(ref: ReviewRef): ReviewRecord {
  const document = findDocument(ref.caseId, ref.documentId);
  const record = isUuid(ref.reviewId)
    ? getState().reviews.find((review) => review.id === ref.reviewId && review.document_id === document.id)
    : undefined;
  return record ?? notFound();
}

function branchOf(documentId: Uuid, branchId: Uuid): BranchRecord {
  const record =
    typeof branchId === "string" && isUuid(branchId)
      ? getState().branches.find((branch) => branch.id === branchId && branch.document_id === documentId)
      : undefined;
  return record ?? notFound();
}

function branchPair(review: ReviewRecord): { target: BranchRecord; source: BranchRecord } {
  return {
    target: branchOf(review.document_id, review.target_branch_id),
    source: branchOf(review.document_id, review.source_branch_id),
  };
}

function revisionOf(documentId: Uuid, revisionId: Uuid): RevisionRecord {
  return getState().revisions.find((revision) => revision.id === revisionId && revision.document_id === documentId) ?? notFound();
}

function toReview(record: ReviewRecord): ReviewRequest {
  return {
    id: record.id,
    case_id: record.case_id,
    document_id: record.document_id,
    target_branch_id: record.target_branch_id,
    source_branch_id: record.source_branch_id,
    title: record.title,
    description: record.description,
    state: record.state,
    state_version: record.state_version,
    requested_by: userRef(record.requested_by),
    merged_at: record.merged_at,
    merged_by: record.merged_by ? userRef(record.merged_by) : null,
    merge_revision_id: record.merge_revision_id,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

interface Computed {
  computation: MergeComputation;
  /** null while a conflict is unresolved. */
  content: Block[] | null;
  hash: string | null;
}

/** Always recomputed from the three stored revisions and the stored resolutions. */
async function compute(
  record: Pick<PreviewRecord, "document_id" | "base_revision_id" | "left_revision_id" | "right_revision_id" | "resolutions">,
): Promise<Computed> {
  const computation = threeWayMerge({
    baseId: record.base_revision_id,
    leftId: record.left_revision_id,
    rightId: record.right_revision_id,
    base: revisionOf(record.document_id, record.base_revision_id).content,
    left: revisionOf(record.document_id, record.left_revision_id).content,
    right: revisionOf(record.document_id, record.right_revision_id).content,
  });
  const content = applyResolutions(computation, record.resolutions);
  return { computation, content, hash: content ? await contentHash(content) : null };
}

async function toPreview(record: PreviewRecord, computed?: Computed): Promise<MergePreview> {
  const { computation, hash } = computed ?? (await compute(record));
  return {
    id: record.id,
    review_request_id: record.review_request_id,
    document_id: record.document_id,
    left_revision_id: record.left_revision_id,
    right_revision_id: record.right_revision_id,
    base_revision_id: record.base_revision_id,
    engine_version: ENGINE_VERSION,
    inputs_hash: await sha256Hex(
      new TextEncoder().encode(
        JSON.stringify({ base: record.base_revision_id, engine: ENGINE_VERSION, left: record.left_revision_id, right: record.right_revision_id }),
      ),
    ),
    conflicts: computation.conflicts,
    auto_merged: computation.autoMerged,
    resolutions: Object.fromEntries(
      Object.entries(record.resolutions).map(([id, resolution]) => [id, { ...resolution, retained_comment_ids: [...resolution.retained_comment_ids] }]),
    ),
    resolution_version: record.resolution_version,
    is_complete: hash !== null,
    result_hash: hash,
    created_by: userRef(record.created_by),
    created_at: record.created_at,
  };
}

function latestPreview(reviewId: Uuid): PreviewRecord | undefined {
  return getState()
    .previews.filter((preview) => preview.review_request_id === reviewId)
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))[0];
}

/** The seeded approvals carry no hash; it is the hash of what their preview produces. */
async function resultHashOf(approval: ApprovalRecord): Promise<string> {
  if (!approval.result_hash) {
    const preview = getState().previews.find((item) => item.id === approval.preview_id);
    approval.result_hash = (preview ? (await compute(preview)).hash : null) ?? "";
  }
  return approval.result_hash;
}

async function toApproval(record: ApprovalRecord, review: ReviewRecord): Promise<Approval> {
  const resultHash = await resultHashOf(record);
  const mismatches: string[] = [];
  if (record.status === "active") {
    const { target, source } = branchPair(review);
    const latest = latestPreview(review.id);
    if (record.left_revision_id !== target.head_revision_id) mismatches.push("left_head_changed");
    if (record.right_revision_id !== source.head_revision_id) mismatches.push("right_head_changed");
    if (!latest || latest.id !== record.preview_id) mismatches.push("preview_changed");
    else {
      if (latest.resolution_version !== record.resolution_version) mismatches.push("resolution_version_changed");
      if ((await compute(latest)).hash !== resultHash) mismatches.push("result_changed");
    }
  }
  return {
    id: record.id,
    review_request_id: record.review_request_id,
    preview_id: record.preview_id,
    resolution_version: record.resolution_version,
    left_revision_id: record.left_revision_id,
    right_revision_id: record.right_revision_id,
    base_revision_id: record.base_revision_id,
    result_hash: resultHash,
    approved_by: userRef(record.approved_by),
    status: record.status,
    status_reason: record.status_reason,
    status_changed_at: record.status_changed_at,
    merge_revision_id: record.merge_revision_id,
    stale: mismatches.length > 0,
    stale_mismatches: mismatches,
    created_at: record.created_at,
  };
}

function requireVersion(review: ReviewRecord, expected: unknown): void {
  if (typeof expected !== "number" || !Number.isInteger(expected) || expected < 1) {
    fail(422, "validation_error", "expected_state_version must be a whole number of at least 1.");
  }
  if (review.state_version !== expected) {
    fail(409, "state_version_mismatch", "Review state version has changed.", { current_state_version: review.state_version });
  }
}

function move(review: ReviewRecord, to: ReviewState, actor: Uuid, reason: string | null, cause: string | null = null): void {
  const from = review.state;
  const now = mockNow();
  review.state = to;
  review.state_version += 1;
  review.updated_at = now;
  getState().reviewEvents.push({ review_request_id: review.id, at: now, from, to, actor_user_id: actor, reason, cause });
}

const isOptionalVersion = (value: unknown) => value === undefined || value === null || (Number.isInteger(value) && (value as number) >= 1);
const text = (value: unknown, max: number): string => {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > max) fail(422, "validation_error", "Text is too long or not text.");
  return value;
};

function validBlock(block: unknown): block is Block {
  if (!block || typeof block !== "object") return false;
  const candidate = block as Partial<Block>;
  return (
    typeof candidate.block_id === "string" &&
    isUuid(candidate.block_id) &&
    BLOCK_TYPES.includes(candidate.type as string) &&
    Array.isArray(candidate.runs) &&
    candidate.runs.every((run) => run && typeof run.text === "string")
  );
}

export const mockReviewsApi: ReviewsApi = {
  async create(caseId, documentId, body, options) {
    await delay(options.signal);
    const { user } = requireCase(caseId, "review.request");
    requireCsrf();
    const document = findDocument(caseId, documentId);
    return idempotent(user.id, options.idempotencyKey, JSON.stringify(["review.create", document.id, body]), async () => {
      const title = typeof body.title === "string" ? body.title.trim() : "";
      if (title.length < 1 || title.length > 300) fail(422, "validation_error", "A title of 1 to 300 characters is required.");
      const description = text(body.description, 4000);
      if (body.target_branch_id === body.source_branch_id) {
        fail(422, "validation_error", "target_branch_id and source_branch_id must be different branches.");
      }
      const target = branchOf(document.id, body.target_branch_id);
      const source = branchOf(document.id, body.source_branch_id);
      const state = getState();
      const open = state.reviews.find(
        (review) => review.target_branch_id === target.id && review.source_branch_id === source.id && review.state !== "merged",
      );
      if (open) {
        fail(409, "review_already_open", "An open review already exists for this branch pair.", { review_id: open.id });
      }
      const now = mockNow();
      const review: ReviewRecord = {
        id: uuid(),
        case_id: caseId,
        document_id: document.id,
        target_branch_id: target.id,
        source_branch_id: source.id,
        title,
        description,
        state: "draft",
        state_version: 1,
        requested_by: user.id,
        merged_at: null,
        merged_by: null,
        merge_revision_id: null,
        created_at: now,
        updated_at: now,
      };
      state.reviews.push(review);
      state.reviewEvents.push({ review_request_id: review.id, at: now, from: null, to: "draft", actor_user_id: user.id, reason: null, cause: null });
      return toReview(review);
    });
  },

  async list(caseId, documentId, query, options) {
    await delay(options?.signal);
    requireCase(caseId, "case.read");
    const document = findDocument(caseId, documentId);
    if (query?.state !== undefined && !STATES.includes(query.state)) {
      fail(422, "validation_error", "Invalid review state filter.");
    }
    if (query?.branch_id !== undefined && !isUuid(query.branch_id)) notFound();
    return {
      items: getState()
        .reviews.filter(
          (review) =>
            review.document_id === document.id &&
            (!query?.state || review.state === query.state) &&
            (!query?.branch_id || review.target_branch_id === query.branch_id || review.source_branch_id === query.branch_id),
        )
        .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))
        .map(toReview),
    };
  },

  async get(ref, options) {
    await delay(options?.signal);
    requireCase(ref.caseId, "case.read");
    const review = findReview(ref);
    const approvals = getState()
      .approvals.filter((approval) => approval.review_request_id === review.id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
    return {
      data: {
        review: toReview(review),
        approvals: await Promise.all(approvals.map((approval) => toApproval(approval, review))),
        current_preview_id: latestPreview(review.id)?.id ?? null,
      },
      etag: `"${review.state_version}"`,
    };
  },

  async createPreview(ref, body, options) {
    await delay(options?.signal);
    const { user } = requireCase(ref.caseId, "doc.edit");
    requireCsrf();
    const review = findReview(ref);
    if (!isOptionalVersion(body.expected_target_head_version) || !isOptionalVersion(body.expected_source_head_version)) {
      fail(422, "validation_error", "Expected head versions must be whole numbers of at least 1.");
    }
    if (review.state === "merged") {
      fail(409, "state_transition_invalid", "Cannot create a merge preview for an already merged review.");
    }
    const { target, source } = branchPair(review);
    if (body.expected_target_head_version != null && target.head_version !== body.expected_target_head_version) {
      fail(409, "head_version_mismatch", "Target branch head version has changed.", { current_head_version: target.head_version });
    }
    if (body.expected_source_head_version != null && source.head_version !== body.expected_source_head_version) {
      fail(409, "head_version_mismatch", "Source branch head version has changed.", { current_head_version: source.head_version });
    }
    const left = target.head_revision_id;
    const right = source.head_revision_id;
    if (left === right) {
      fail(409, "state_transition_invalid", "Target and source branches point to the same revision.");
    }
    const warnings: { code: string; message: string }[] = [];
    if (target.working_version > target.saved_version) {
      warnings.push({ code: "target_working_copy_dirty", message: "Unsaved edits on the target branch are not included; save a version before merging." });
    }
    if (source.working_version > source.saved_version) {
      warnings.push({ code: "source_working_copy_dirty", message: "Unsaved edits on the source branch are not included; save a version before merging." });
    }
    const state = getState();
    const { lca, candidates } = findUniqueLca(
      state.revisions.filter((revision) => revision.document_id === review.document_id),
      left,
      right,
    );
    if (!lca) {
      // Nothing is guessed and no preview is stored.
      const ambiguous = candidates.length > 1;
      fail(
        409,
        ambiguous ? "merge_base_ambiguous" : "merge_base_not_found",
        ambiguous
          ? "Multiple candidate merge bases found; cannot guess a merge base."
          : "No common ancestor revision found for these branches.",
        { candidate_revision_ids: candidates },
      );
    }
    const existing = state.previews.find(
      (preview) =>
        preview.review_request_id === review.id &&
        preview.left_revision_id === left &&
        preview.right_revision_id === right &&
        preview.base_revision_id === lca,
    );
    if (existing) return { preview: await toPreview(existing), warnings };
    const record: PreviewRecord = {
      id: uuid(),
      case_id: review.case_id,
      document_id: review.document_id,
      review_request_id: review.id,
      left_revision_id: left,
      right_revision_id: right,
      base_revision_id: lca,
      resolutions: {},
      resolution_version: 0,
      created_by: user.id,
      created_at: mockNow(),
    };
    state.previews.push(record);
    return { preview: await toPreview(record), warnings };
  },

  async preview(ref, previewId, options) {
    await delay(options?.signal);
    requireCase(ref.caseId, "case.read");
    const review = findReview(ref);
    const record = isUuid(previewId)
      ? getState().previews.find((preview) => preview.id === previewId && preview.review_request_id === review.id)
      : undefined;
    if (!record) notFound();
    const computed = await compute(record);
    return {
      preview: await toPreview(record, computed),
      result: { is_complete: computed.hash !== null, result_hash: computed.hash, content: computed.content },
    };
  },

  async resolve(ref, previewId, body, options) {
    await delay(options.signal);
    const { user } = requireCase(ref.caseId, "doc.edit");
    requireCsrf();
    findDocument(ref.caseId, ref.documentId);
    return idempotent(user.id, options.idempotencyKey, JSON.stringify(["preview.resolutions", previewId, body]), async () => {
      if (
        !Number.isInteger(body.expected_resolution_version) ||
        body.expected_resolution_version < 0 ||
        !Array.isArray(body.resolutions) ||
        body.resolutions.length < 1 ||
        body.resolutions.some((item) => !item || typeof item.conflict_id !== "string" || !CHOICES.includes(item.choice))
      ) {
        fail(422, "validation_error", "Request validation failed.");
      }
      const review = findReview(ref);
      if (review.state === "merged") {
        fail(409, "state_transition_invalid", "Cannot update resolutions on an already merged review.");
      }
      const { target, source } = branchPair(review);
      const state = getState();
      const record = isUuid(previewId)
        ? state.previews.find((preview) => preview.id === previewId && preview.review_request_id === review.id)
        : undefined;
      if (!record) notFound();
      if (record.left_revision_id !== target.head_revision_id || record.right_revision_id !== source.head_revision_id) {
        fail(409, "preview_outdated", "Branch heads have moved; create a new merge preview.");
      }
      if (record.resolution_version !== body.expected_resolution_version) {
        fail(409, "resolution_version_stale", "Another resolution edit occurred first; reload the preview.", {
          current_resolution_version: record.resolution_version,
        });
      }
      const { computation } = await compute(record);
      const updated: Record<Uuid, StoredResolutionRecord> = { ...record.resolutions };
      for (const item of body.resolutions) {
        const conflict = computation.conflicts.find((candidate) => candidate.conflict_id === item.conflict_id);
        if (!conflict) fail(404, "not_found", "Conflict not found in this preview.");
        const reason = typeof item.reason === "string" ? item.reason.trim() : "";
        if (!reason) {
          fail(422, "reason_required", "A non-empty reason is required for every conflict resolution.");
        }
        let chosen: Block | null = null;
        if (item.choice === "custom") {
          if (!validBlock(item.chosen_block)) {
            fail(422, "validation_error", "chosen_block is required when choice is 'custom'.");
          }
          chosen = stripRev(item.chosen_block);
        } else if (item.choice === "take_left") chosen = conflict.left;
        else if (item.choice === "take_right") chosen = conflict.right;
        updated[conflict.conflict_id] = {
          choice: item.choice,
          chosen_block: chosen,
          reason,
          resolved_by: user.id,
          // The open comments on the clause are recorded with the resolution.
          retained_comment_ids: state.comments
            .filter(
              (comment) =>
                comment.document_id === review.document_id &&
                (comment.branch_id === target.id || comment.branch_id === source.id) &&
                comment.block_id === conflict.block_id &&
                comment.status === "open",
            )
            .map((comment) => comment.id),
        };
      }
      record.resolutions = updated;
      record.resolution_version += 1;
      // A changed resolution changes the combined text, so an approval of the old text falls away.
      const invalidated = supersedeActiveApproval(review, "result_changed");
      return {
        preview: await toPreview(record),
        retained_comment_ids: [...new Set(Object.values(updated).flatMap((resolution) => resolution.retained_comment_ids))],
        invalidated_approval_id: invalidated,
        review: { state: review.state, state_version: review.state_version },
      };
    });
  },

  async submit(ref, body, options) {
    await delay(options?.signal);
    const { user } = requireCase(ref.caseId, "review.request");
    requireCsrf();
    const review = findReview(ref);
    const note = text(body.note, 2000).trim();
    requireVersion(review, body.expected_state_version);
    if (review.state !== "draft" && review.state !== "changes_requested") {
      fail(409, "state_transition_invalid", `Cannot submit a review in state '${review.state}'.`);
    }
    move(review, "in_review", user.id, note || null);
    return toReview(review);
  },

  async requestChanges(ref, body, options) {
    await delay(options?.signal);
    const { user, membership } = requireCase(ref.caseId, "review.request_changes");
    requireCsrf();
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!reason) fail(422, "reason_required", "A non-empty reason is required when requesting changes.");
    const review = findReview(ref);
    if (membership.role === "editor" && review.requested_by === user.id) {
      fail(403, "permission_denied", "Editors cannot request changes on their own review request.");
    }
    requireVersion(review, body.expected_state_version);
    if (review.state !== "in_review") {
      fail(409, "state_transition_invalid", `Cannot request changes when review is in state '${review.state}'.`);
    }
    move(review, "changes_requested", user.id, reason);
    return toReview(review);
  },

  async approve(ref, body, options) {
    await delay(options.signal);
    const { user } = requireCase(ref.caseId, "review.approve");
    requireCsrf();
    findDocument(ref.caseId, ref.documentId);
    return idempotent(user.id, options.idempotencyKey, JSON.stringify(["review.approve", ref.reviewId, body]), async () => {
      const comment = text(body.comment, 2000).trim();
      if (
        typeof body.result_hash !== "string" ||
        body.result_hash.length !== 64 ||
        !Number.isInteger(body.resolution_version) ||
        body.resolution_version < 0 ||
        ![body.preview_id, body.left_revision_id, body.right_revision_id, body.base_revision_id].every(
          (id) => typeof id === "string" && isUuid(id),
        )
      ) {
        fail(422, "validation_error", "Request validation failed.");
      }
      // (1) State and state version.
      const review = findReview(ref);
      requireVersion(review, body.expected_state_version);
      if (review.state !== "in_review") {
        fail(409, "state_transition_invalid", `Review must be in 'in_review' to approve (currently '${review.state}').`);
      }
      // (2) Both heads and the current preview must be exactly what the partner reviewed.
      const { target, source } = branchPair(review);
      const latest = latestPreview(review.id);
      if (!latest) {
        fail(409, "stale_approval", "No merge preview exists for this review.", { mismatches: ["preview_missing"] });
      }
      const computed = await compute(latest);
      const current = {
        left_revision_id: target.head_revision_id,
        right_revision_id: source.head_revision_id,
        preview_id: latest.id,
        resolution_version: latest.resolution_version,
        result_hash: computed.hash,
      };
      const mismatches: string[] = [];
      if (body.left_revision_id !== target.head_revision_id) mismatches.push("left_head_changed");
      if (body.right_revision_id !== source.head_revision_id) mismatches.push("right_head_changed");
      if (body.preview_id !== latest.id) mismatches.push("preview_changed");
      if (body.base_revision_id !== latest.base_revision_id) mismatches.push("base_changed");
      if (mismatches.length > 0) {
        fail(409, "stale_approval", "The reviewed content no longer matches the branches.", { mismatches, current });
      }
      // (3) Complete, and the same resolutions and combined text.
      if (!computed.hash) {
        fail(409, "conflicts_unresolved", "Every merge conflict must be resolved before approving.");
      }
      if (body.resolution_version !== latest.resolution_version || body.result_hash !== computed.hash) {
        fail(409, "stale_approval", "The reviewed combined text no longer matches the preview.", {
          mismatches: ["result_changed"],
          current,
        });
      }
      // (4) Still an active partner right now.
      const membership = activeMembership(user.id, review.case_id);
      if (membership?.role !== "partner") {
        fail(403, "permission_denied", "Only an active case partner may approve a review.");
      }
      // (5) One active approval at most.
      const state = getState();
      if (state.approvals.some((approval) => approval.review_request_id === review.id && approval.status === "active")) {
        fail(409, "state_transition_invalid", "An active approval already exists for this review.");
      }
      const record: ApprovalRecord = {
        id: uuid(),
        case_id: review.case_id,
        review_request_id: review.id,
        preview_id: latest.id,
        resolution_version: latest.resolution_version,
        left_revision_id: latest.left_revision_id,
        right_revision_id: latest.right_revision_id,
        base_revision_id: latest.base_revision_id,
        result_hash: computed.hash,
        approved_by: user.id,
        status: "active",
        status_reason: null,
        status_changed_at: null,
        merge_revision_id: null,
        created_at: mockNow(),
      };
      state.approvals.push(record);
      move(review, "approved", user.id, comment || null);
      return {
        approval: await toApproval(record, review),
        review: { state: review.state, state_version: review.state_version },
      };
    });
  },

  async revokeApproval(ref, approvalId, body, options) {
    await delay(options?.signal);
    const { user } = requireCase(ref.caseId, "review.approve");
    requireCsrf();
    const review = findReview(ref);
    const reason = text(body.reason, 2000).trim();
    requireVersion(review, body.expected_state_version);
    const approval = isUuid(approvalId)
      ? getState().approvals.find((item) => item.id === approvalId && item.review_request_id === review.id)
      : undefined;
    if (!approval) notFound();
    if (approval.status !== "active") {
      fail(409, "approval_not_active", "Only an active approval can be revoked.");
    }
    approval.status = "revoked";
    approval.status_reason = "manual_revoke";
    approval.status_changed_at = mockNow();
    if (review.state === "approved") move(review, "in_review", user.id, reason || null, "manual_revoke");
    return { approval: await toApproval(approval, review), review: toReview(review) };
  },

  async merge(ref, body, options) {
    await delay(options.signal);
    const { user } = requireCase(ref.caseId, "review.approve");
    requireCsrf();
    findDocument(ref.caseId, ref.documentId);
    // A repeat with the same key returns the first result; nothing is merged twice.
    return idempotent(user.id, options.idempotencyKey, JSON.stringify(["review.merge", ref.reviewId, body]), async () => {
      if (
        typeof body.approval_id !== "string" ||
        !isUuid(body.approval_id) ||
        ![body.expected_target_head_version, body.expected_source_head_version].every((v) => Number.isInteger(v) && v >= 1)
      ) {
        fail(422, "validation_error", "Request validation failed.");
      }
      const review = findReview(ref);
      if (review.state === "merged") {
        fail(409, "already_merged", "This review has already been merged.", { merge_revision_id: review.merge_revision_id });
      }
      requireVersion(review, body.expected_state_version);
      if (review.state !== "approved") {
        fail(409, "state_transition_invalid", `Review must be 'approved' to merge (currently '${review.state}').`);
      }
      const { target, source } = branchPair(review);
      if (target.head_version !== body.expected_target_head_version) {
        fail(409, "head_version_mismatch", "Target branch head version has changed.", { current_head_version: target.head_version });
      }
      if (source.head_version !== body.expected_source_head_version) {
        fail(409, "head_version_mismatch", "Source branch head version has changed.", { current_head_version: source.head_version });
      }
      const state = getState();
      const approval = state.approvals.find((item) => item.id === body.approval_id && item.review_request_id === review.id);
      if (!approval) fail(404, "not_found", "Approval not found.");
      if (approval.status !== "active") {
        fail(409, "approval_not_active", `Approval is not active (status: '${approval.status}').`);
      }
      const preview = state.previews.find((item) => item.id === approval.preview_id && item.review_request_id === review.id);
      if (!preview) fail(409, "stale_approval", "Preview not found.");

      // Recompute from the approved revisions and compare with what was approved.
      const mismatches: string[] = [];
      if (approval.left_revision_id !== target.head_revision_id) mismatches.push("left_head_changed");
      if (approval.right_revision_id !== source.head_revision_id) mismatches.push("right_head_changed");
      if (preview.resolution_version !== approval.resolution_version) mismatches.push("result_changed");
      const computed = await compute({ ...preview, left_revision_id: approval.left_revision_id, right_revision_id: approval.right_revision_id, base_revision_id: approval.base_revision_id });
      if (!computed.content || !computed.hash) {
        fail(409, "conflicts_unresolved", "Unresolved conflicts remain on this merge preview.");
      }
      if (computed.hash !== (await resultHashOf(approval)) && !mismatches.includes("result_changed")) {
        mismatches.push("result_changed");
      }
      if (mismatches.length > 0) {
        // The stale approval is retired in the same call; no merge occurs.
        supersedeActiveApproval(review, mismatches[0] ?? "result_changed");
        fail(409, "stale_approval", "Approval is stale because branch heads or merged text changed.", {
          mismatches,
          review: toReview(review),
        });
      }
      const approver = activeMembership(approval.approved_by, review.case_id);
      if (!approver || !ROLE_PERMISSIONS[approver.role].includes("review.approve")) {
        supersedeActiveApproval(review, "access_revoked");
        fail(403, "permission_denied", "The approving partner no longer holds partner access on this case.");
      }
      if (target.working_version > target.saved_version) {
        fail(409, "working_copy_dirty", "Target branch has unsaved edits; save a version before merging.", {
          branch_id: target.id,
          working_version: target.working_version,
          saved_version: target.saved_version,
        });
      }

      // Every check passed: from here on everything is applied together.
      const now = mockNow();
      const content = computed.content.map(stripRev);
      const mergeRevision: RevisionRecord = {
        id: uuid(),
        case_id: review.case_id,
        document_id: review.document_id,
        revision_no: Math.max(0, ...state.revisions.filter((r) => r.document_id === review.document_id).map((r) => r.revision_no)) + 1,
        kind: "merge",
        branch_name: target.name,
        author_id: user.id,
        change_note: `Merge '${source.name}' into '${target.name}'`,
        parent_revision_id: approval.left_revision_id,
        merge_parent_revision_id: approval.right_revision_id,
        restored_from_revision_id: null,
        content,
        content_hash: computed.hash,
        created_at: now,
      };
      state.revisions.push(mergeRevision);
      target.head_revision_id = mergeRevision.id;
      target.head_version += 1;
      target.working_version += 1;
      target.working_content = content.map((block) => ({ ...block, rev: target.working_version }));
      target.saved_version = target.working_version;
      recomputeAnchors(target.id, mergeRevision);

      approval.status = "consumed";
      approval.status_reason = "merged";
      approval.status_changed_at = now;
      approval.merge_revision_id = mergeRevision.id;
      review.merged_at = now;
      review.merged_by = user.id;
      review.merge_revision_id = mergeRevision.id;
      move(review, "merged", user.id, null);
      review.updated_at = now;

      // Open comments on the source branch come along: threads first, then their replies.
      const present = new Set(content.map((block) => block.block_id));
      const open = state.comments
        .filter((comment) => comment.branch_id === source.id && comment.status === "open")
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      const copies = new Map<Uuid, Uuid>();
      const carried: Uuid[] = [];
      const copy = (original: CommentRecord, parent: Uuid | null) => {
        const id = uuid();
        copies.set(original.id, id);
        carried.push(id);
        const here = present.has(original.block_id);
        state.comments.push({
          ...original,
          id,
          branch_id: target.id,
          parent_comment_id: parent,
          status: "open",
          resolved_by: null,
          resolved_at: null,
          anchor_status: here ? original.anchor_status : "block_unresolved",
          unresolved_since_revision_id:
            original.anchor_status !== "attached" ? original.unresolved_since_revision_id : here ? null : mergeRevision.id,
          carried_from_comment_id: original.id,
          review_request_id: review.id,
          created_at: mockNow(),
        });
      };
      for (const comment of open) if (comment.parent_comment_id === null) copy(comment, null);
      for (const comment of open) {
        if (comment.parent_comment_id !== null) copy(comment, copies.get(comment.parent_comment_id) ?? null);
      }

      return {
        review: { state: "merged" as const, state_version: review.state_version, merged_at: now, merged_by: userRef(user.id) },
        approval: await toApproval(approval, review),
        merge_revision: await toRevisionSummary(mergeRevision),
        target_branch: toBranch(target),
        carried_comment_ids: carried,
      };
    });
  },

  async history(ref, options) {
    await delay(options?.signal);
    requireCase(ref.caseId, "case.read");
    const review = findReview(ref);
    return {
      items: getState()
        .reviewEvents.filter((event) => event.review_request_id === review.id)
        .sort((a, b) => a.at.localeCompare(b.at))
        .map((event) => ({
          at: event.at,
          from: event.from,
          to: event.to,
          actor: event.actor_user_id
            ? { kind: "user" as const, user: userRef(event.actor_user_id) }
            : { kind: "system" as const, user: null },
          reason: event.reason,
          cause: event.cause,
        })),
    };
  },
};
