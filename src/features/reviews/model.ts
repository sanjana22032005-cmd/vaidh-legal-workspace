/**
 * Pure helpers for the review and merge screens: labels for the backend's states and codes,
 * what a failed call means and how to recover from it, and small derivations from the
 * objects V2, V3 and X3 return. No React, no router; nothing here decides a permission.
 *
 * Throughout: "target" is the branch the changes go into (the backend's "left"), "source"
 * is the branch they come from ("right"), and "base" is the version both started from.
 */
import type {
  Approval,
  AutoMergedBlock,
  Block,
  Branch,
  CasePermission,
  CaseRole,
  MergeConflict,
  MergePreview,
  ResolutionChoice,
  ReviewRequest,
  ReviewState,
} from "@/lib/api";
import { hasCode, isApiError } from "@/lib/api";

export const REVIEW_STATES: readonly ReviewState[] = ["draft", "in_review", "changes_requested", "approved", "merged"];

export const STATE_LABEL: Record<ReviewState, string> = {
  draft: "Draft",
  in_review: "In review",
  changes_requested: "Changes requested",
  approved: "Approved",
  merged: "Merged",
};
/** A state the app does not know yet is shown as sent. */
export const stateLabel = (state: string): string => STATE_LABEL[state as ReviewState] ?? state;

export const STATE_TONE = {
  draft: "neutral",
  in_review: "info",
  changes_requested: "warning",
  approved: "success",
  merged: "primary",
} as const satisfies Record<ReviewState, string>;

const CONFLICT_LABEL: Record<string, string> = {
  modify_modify: "Both drafts changed this paragraph",
  delete_modify: "The target draft deleted it; the source draft changed it",
  modify_delete: "The target draft changed it; the source draft deleted it",
  move_move: "Both drafts moved this paragraph to different places",
};
export const conflictLabel = (type: string): string => CONFLICT_LABEL[type] ?? type;

const AUTO_LABEL: Record<string, string> = {
  left_modified: "Changed in the target draft only",
  right_modified: "Changed in the source draft only",
  identical_edit: "Changed the same way in both drafts",
  left_added: "Added in the target draft",
  right_added: "Added in the source draft",
  left_deleted: "Deleted in the target draft",
  right_deleted: "Deleted in the source draft",
  both_deleted: "Deleted in both drafts",
  left_moved: "Moved in the target draft",
  right_moved: "Moved in the source draft",
  identical_move: "Moved the same way in both drafts",
};
export const autoMergedLabel = (item: AutoMergedBlock): string => AUTO_LABEL[item.kind] ?? item.kind;

const MISMATCH_LABEL: Record<string, string> = {
  left_head_changed: "The target draft has a newer saved version",
  right_head_changed: "The source draft has a newer saved version",
  preview_changed: "A newer merge preview exists",
  preview_missing: "There is no merge preview",
  base_changed: "The shared starting version changed",
  resolution_version_changed: "A conflict resolution changed",
  result_changed: "The combined text changed",
  access_revoked: "The approving partner no longer has partner access",
  role_changed: "The approving partner's role changed",
  manual_revoke: "Withdrawn by the partner",
  merged: "Used for the merge",
};
export const mismatchLabel = (code: string): string => MISMATCH_LABEL[code] ?? code;

export const CHOICE_LABEL: Record<ResolutionChoice, string> = {
  take_left: "Target draft's wording kept",
  take_right: "Source draft's wording kept",
  custom: "New wording written",
  delete: "Paragraph removed",
};

export function conflictCounts(preview: MergePreview | null): { total: number; resolved: number; unresolved: number } {
  if (!preview) return { total: 0, resolved: 0, unresolved: 0 };
  const resolved = preview.conflicts.filter((conflict) => preview.resolutions[conflict.conflict_id]).length;
  return { total: preview.conflicts.length, resolved, unresolved: preview.conflicts.length - resolved };
}

/** The preview was computed for saved versions that are no longer the heads of the two drafts. */
export function previewOutdated(
  preview: Pick<MergePreview, "left_revision_id" | "right_revision_id">,
  target: Pick<Branch, "head_revision_id"> | undefined,
  source: Pick<Branch, "head_revision_id"> | undefined,
): boolean {
  return !target || !source || preview.left_revision_id !== target.head_revision_id || preview.right_revision_id !== source.head_revision_id;
}

export const activeApproval = (approvals: readonly Approval[]): Approval | null =>
  approvals.find((approval) => approval.status === "active") ?? null;

/**
 * Whether this review is waiting on the signed-in person. Only a hint for sorting the
 * dashboard: it reads the permissions the server sent and never grants anything.
 */
export function waitingOnMe(
  review: Pick<ReviewRequest, "state" | "requested_by">,
  me: { id: string; role: CaseRole; permissions: readonly CasePermission[] },
): boolean {
  const mine = review.requested_by.id === me.id;
  if (review.state === "draft" || review.state === "changes_requested") return mine && me.permissions.includes("review.request");
  if (review.state === "in_review") {
    if (me.permissions.includes("review.approve")) return true;
    // The backend refuses an editor who sends back their own request.
    return me.permissions.includes("review.request_changes") && !(mine && me.role === "editor");
  }
  if (review.state === "approved") return me.permissions.includes("review.approve");
  return false;
}

/** Custom wording for a conflict: the same paragraph (ID, type, list level), with new plain text. */
export function customBlock(conflict: MergeConflict, text: string): Block | null {
  const template = conflict.left ?? conflict.right ?? conflict.base;
  if (!template) return null;
  return { ...template, block_id: conflict.block_id, runs: [{ text, bold: false, italic: false }] };
}

export type Recovery = "reload" | "new_preview" | "save_target" | "open_merge" | "resolve" | "open_existing" | null;

export interface Problem {
  title: string;
  message: string;
  recovery: Recovery;
  /** For stale approvals: what moved, in words. */
  details: string[];
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** What a failed review or merge call means for the user, and the way out. */
export function describeProblem(error: unknown): Problem {
  const plain = (title: string, message: string, recovery: Recovery = null, details: string[] = []): Problem => ({ title, message, recovery, details });
  if (!isApiError(error)) return plain("Something unexpected happened", "Please try again.", "reload");
  switch (error.code) {
    case "merge_base_ambiguous":
      return plain(
        "These drafts have more than one possible starting point",
        "The two drafts were merged into each other in both directions, so there is no single version they both started from. Nothing is guessed. Merge one draft into the other in one direction first, then try again.",
        null,
        strings(error.details["candidate_revision_ids"]).map((id) => `Candidate version ${id.slice(0, 8)}`),
      );
    case "merge_base_not_found":
      return plain("These drafts share no starting version", "The two drafts have no version in common, so they cannot be merged.");
    case "resolution_version_stale":
      return plain(
        "Someone else saved a resolution first",
        "Your choice was not saved, so nothing was overwritten. Reload to see the latest resolutions, then decide again.",
        "reload",
      );
    case "preview_outdated":
      return plain(
        "The drafts changed after this preview was made",
        "One of the drafts has a newer saved version. Prepare a new merge preview; conflicts will be worked out again against the new text.",
        "new_preview",
      );
    case "stale_approval":
      return plain(
        "The approval no longer matches the drafts",
        "What was approved is not what would be merged now, so nothing was merged. The review is back in review and needs a fresh approval of the current text.",
        "reload",
        strings(error.details["mismatches"]).map(mismatchLabel),
      );
    case "conflicts_unresolved":
      return plain("Some conflicts are not resolved yet", "Every conflict needs a decision and a reason before this can go ahead.", "resolve");
    case "already_merged":
      return plain("This review has already been merged", "Nothing was merged a second time.", "open_merge");
    case "state_version_mismatch":
      return plain("This review changed while you were looking at it", "Someone else acted on it first. Reload to see where it stands.", "reload");
    case "head_version_mismatch":
      return plain("A draft has a newer saved version", "One of the drafts was saved again after this page was loaded. Reload and check the changes again.", "reload");
    case "working_copy_dirty":
      return plain(
        "The target draft has unsaved edits",
        "Merging would discard them, so nothing was merged. Save a version of the target draft first, then prepare the preview again.",
        "save_target",
      );
    case "approval_not_active":
      return plain("This approval is no longer in force", "It was withdrawn or replaced. Reload to see the current state.", "reload");
    case "state_transition_invalid":
      return plain("That is not possible in the review's current state", error.message, "reload");
    case "review_already_open":
      return plain("A review is already open for these two drafts", "Continue with the existing one instead of opening a second.", "open_existing");
    case "reason_required":
      return plain("A reason is required", "Write a short reason so the decision can be understood later.");
    case "permission_denied":
      return plain(
        "Your role does not allow this",
        hasCode(error, "permission_denied") && error.requiredPermission
          ? `This needs the permission ${error.requiredPermission}.`
          : error.message || "A partner on this case can change your role if you need access.",
      );
    case "not_found":
      return plain("This is no longer there", "It may have been removed, or your access to the case changed.", "reload");
    default:
      return plain("That did not work", error.userMessage, error.code === "network_error" ? null : "reload");
  }
}
