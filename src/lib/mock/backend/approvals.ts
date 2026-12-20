/**
 * What happens to a partner's approval when the thing it approved changes. An approval is
 * tied to two exact saved versions and one combined text; when either draft gets a new saved
 * version, or a conflict resolution changes, the approval is superseded (kept as history,
 * never reusable) and the review goes back from "approved" to "in_review".
 */
import type { Uuid } from "@/lib/api/types";
import type { ReviewRecord } from "../fixtures";
import { getState, mockNow } from "./state";

export function supersedeActiveApproval(review: ReviewRecord, reason: string): Uuid | null {
  const state = getState();
  const active = state.approvals.find((approval) => approval.review_request_id === review.id && approval.status === "active");
  if (!active) return null;
  const now = mockNow();
  active.status = "superseded";
  active.status_reason = reason;
  active.status_changed_at = now;
  if (review.state === "approved") {
    review.state = "in_review";
    review.state_version += 1;
    review.updated_at = now;
  }
  state.reviewEvents.push({
    review_request_id: review.id,
    at: now,
    from: "approved",
    to: review.state,
    actor_user_id: null,
    reason: null,
    cause: reason,
  });
  return active.id;
}

/** B4 and RS1: a branch got a new saved version. Returns the approvals this superseded. */
export function supersedeForMovedHead(branchId: Uuid): Uuid[] {
  const superseded: Uuid[] = [];
  for (const review of getState().reviews) {
    if (review.state === "merged") continue;
    const reason =
      review.target_branch_id === branchId
        ? "left_head_changed"
        : review.source_branch_id === branchId
          ? "right_head_changed"
          : null;
    if (!reason) continue;
    const id = supersedeActiveApproval(review, reason);
    if (id) superseded.push(id);
  }
  return superseded;
}

/** B3 `open_reviews`: reviews on this branch that are not merged yet. */
export function openReviewIds(branchId: Uuid): Uuid[] {
  return getState()
    .reviews.filter(
      (review) => review.state !== "merged" && (review.target_branch_id === branchId || review.source_branch_id === branchId),
    )
    .map((review) => review.id);
}
