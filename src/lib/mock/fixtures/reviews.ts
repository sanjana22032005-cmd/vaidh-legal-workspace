/**
 * Mock reviews, merge previews and approvals from VAIDH_DATABASE_SCHEMA_FINAL.md §6.4.
 * From the schema: RV-1 (nisha-liability-wording into arjun-liability-cap, merged as R5 by
 * Maya, state version 6), previews MP-1 (R2, R3, base R1) and MP-2 (R2, R4, base R1) with
 * the liability conflict resolved by custom wording and its reason, approvals A-1 (superseded,
 * right_head_changed) and A-2 (consumed by the merge), and the state history.
 * Illustrative: UUIDs, timestamps other than the merge, RV-1's title, and the whole of RV-2
 * (an open review that brings arjun-liability-cap into main), which is there so the review,
 * approval and merge screens have something open to work on.
 */
import type { Block, IsoTimestamp, ResolutionChoice, ReviewState, Uuid } from "@/lib/api/types";
import { conflictId } from "../merge-engine";
import { BR_ARJUN, BR_MAIN, BR_NISHA, B_LIAB, R1, R2, R3, R4, R5 } from "./documents";
import { CMT_1, CMT_3 } from "./comments";
import { DOC_AGR } from "./files";
import { CASE_ACQ, U_ARJUN, U_MAYA } from "./identity";

const id = (suffix: string): Uuid => `019b3c00-0000-7000-8000-00000000${suffix}`;

export const RV_1 = id("0701");
export const RV_2 = id("0702");
export const MP_1 = id("0711");
export const MP_2 = id("0712");
export const MP_3 = id("0713");
export const AP_1 = id("0721");
export const AP_2 = id("0722");

export interface ReviewRecord {
  id: Uuid;
  case_id: Uuid;
  document_id: Uuid;
  target_branch_id: Uuid;
  source_branch_id: Uuid;
  title: string;
  description: string;
  state: ReviewState;
  state_version: number;
  requested_by: Uuid;
  merged_at: IsoTimestamp | null;
  merged_by: Uuid | null;
  merge_revision_id: Uuid | null;
  created_at: IsoTimestamp;
  updated_at: IsoTimestamp;
}

export interface StoredResolutionRecord {
  choice: ResolutionChoice;
  chosen_block: Block | null;
  reason: string;
  resolved_by: Uuid;
  retained_comment_ids: Uuid[];
}

/** Conflicts, automatic merges and the combined text are recomputed from the three revisions. */
export interface PreviewRecord {
  id: Uuid;
  case_id: Uuid;
  document_id: Uuid;
  review_request_id: Uuid;
  left_revision_id: Uuid;
  right_revision_id: Uuid;
  base_revision_id: Uuid;
  resolutions: Record<Uuid, StoredResolutionRecord>;
  resolution_version: number;
  created_by: Uuid;
  created_at: IsoTimestamp;
}

export interface ApprovalRecord {
  id: Uuid;
  case_id: Uuid;
  review_request_id: Uuid;
  preview_id: Uuid;
  resolution_version: number;
  left_revision_id: Uuid;
  right_revision_id: Uuid;
  base_revision_id: Uuid;
  /** Filled in when first read (seeds only). */
  result_hash: string;
  approved_by: Uuid;
  status: "active" | "superseded" | "consumed" | "revoked";
  status_reason: string | null;
  status_changed_at: IsoTimestamp | null;
  merge_revision_id: Uuid | null;
  created_at: IsoTimestamp;
}

/** One state move, as the audit log records it (V9 reads these). */
export interface ReviewEventRecord {
  review_request_id: Uuid;
  at: IsoTimestamp;
  from: string | null;
  to: string | null;
  /** null for a move the system made. */
  actor_user_id: Uuid | null;
  reason: string | null;
  cause: string | null;
}

const liability = (rest: string): Block => ({
  block_id: B_LIAB,
  type: "paragraph",
  level: null,
  list: null,
  lang: null,
  runs: [{ text: `The Seller's aggregate liability under this agreement shall not exceed ${rest}`, bold: false, italic: false }],
});

const REASON = "Client change request of 19 June sets INR 4,000,000; fraud carve-out kept as drafted.";
const resolved = (rightId: Uuid): Record<Uuid, StoredResolutionRecord> => ({
  [conflictId(B_LIAB, "modify_modify", R1, R2, rightId)]: {
    choice: "custom",
    chosen_block: liability("INR 4,000,000, excluding liability for fraud."),
    reason: REASON,
    resolved_by: U_ARJUN,
    retained_comment_ids: [CMT_1, CMT_3],
  },
});

export const reviewSeeds: readonly ReviewRecord[] = [
  {
    id: RV_1,
    case_id: CASE_ACQ,
    document_id: DOC_AGR,
    target_branch_id: BR_ARJUN,
    source_branch_id: BR_NISHA,
    title: "Liability cap and wording",
    description: "Brings Nisha's fraud carve-out and drafting note into the liability cap draft.",
    state: "merged",
    state_version: 6,
    requested_by: U_ARJUN,
    merged_at: "2026-06-22T07:00:00Z",
    merged_by: U_MAYA,
    merge_revision_id: R5,
    created_at: "2026-06-20T07:10:00Z",
    updated_at: "2026-06-22T07:00:00Z",
  },
  {
    id: RV_2,
    case_id: CASE_ACQ,
    document_id: DOC_AGR,
    target_branch_id: BR_MAIN,
    source_branch_id: BR_ARJUN,
    title: "Agreed liability clause into main",
    description: "The merged liability wording (cap of INR 4,000,000 with the fraud carve-out) is ready for the main draft.",
    state: "in_review",
    state_version: 2,
    requested_by: U_ARJUN,
    merged_at: null,
    merged_by: null,
    merge_revision_id: null,
    created_at: "2026-06-22T08:10:00Z",
    updated_at: "2026-06-22T08:20:00Z",
  },
];

const preview = (pid: Uuid, review: Uuid, left: Uuid, right: Uuid, resolutions: PreviewRecord["resolutions"], created_at: IsoTimestamp): PreviewRecord => ({
  id: pid,
  case_id: CASE_ACQ,
  document_id: DOC_AGR,
  review_request_id: review,
  left_revision_id: left,
  right_revision_id: right,
  base_revision_id: R1,
  resolutions,
  resolution_version: Object.keys(resolutions).length > 0 ? 1 : 0,
  created_by: U_ARJUN,
  created_at,
});

export const previewSeeds: readonly PreviewRecord[] = [
  preview(MP_1, RV_1, R2, R3, resolved(R3), "2026-06-20T07:20:00Z"),
  preview(MP_2, RV_1, R2, R4, resolved(R4), "2026-06-22T05:55:00Z"),
  // main (R1) has no saved changes of its own yet, so everything merges automatically.
  preview(MP_3, RV_2, R1, R5, {}, "2026-06-22T08:15:00Z"),
];

const approval = (
  aid: Uuid,
  preview_id: Uuid,
  right: Uuid,
  status: ApprovalRecord["status"],
  status_reason: string,
  status_changed_at: IsoTimestamp,
  merge_revision_id: Uuid | null,
  created_at: IsoTimestamp,
): ApprovalRecord => ({
  id: aid,
  case_id: CASE_ACQ,
  review_request_id: RV_1,
  preview_id,
  resolution_version: 1,
  left_revision_id: R2,
  right_revision_id: right,
  base_revision_id: R1,
  result_hash: "",
  approved_by: U_MAYA,
  status,
  status_reason,
  status_changed_at,
  merge_revision_id,
  created_at,
});

export const approvalSeeds: readonly ApprovalRecord[] = [
  // A-1 is the stale approval: Nisha saved R4 after it, so it can never be used.
  approval(AP_1, MP_1, R3, "superseded", "right_head_changed", "2026-06-22T05:40:00Z", null, "2026-06-21T06:35:00Z"),
  approval(AP_2, MP_2, R4, "consumed", "merged", "2026-06-22T07:00:00Z", R5, "2026-06-22T06:20:00Z"),
];

const event = (review: Uuid, at: IsoTimestamp, from: string | null, to: string, actor: Uuid | null, reason: string | null = null, cause: string | null = null): ReviewEventRecord => ({
  review_request_id: review,
  at,
  from,
  to,
  actor_user_id: actor,
  reason,
  cause,
});

export const reviewEventSeeds: readonly ReviewEventRecord[] = [
  event(RV_1, "2026-06-20T07:10:00Z", null, "draft", U_ARJUN),
  event(RV_1, "2026-06-20T07:25:00Z", "draft", "in_review", U_ARJUN, "Ready for Maya"),
  event(RV_1, "2026-06-21T06:35:00Z", "in_review", "approved", U_MAYA),
  event(RV_1, "2026-06-22T05:40:00Z", "approved", "in_review", null, null, "right_head_changed"),
  event(RV_1, "2026-06-22T06:20:00Z", "in_review", "approved", U_MAYA, "Approved with the fraud carve-out as drafted."),
  event(RV_1, "2026-06-22T07:00:00Z", "approved", "merged", U_MAYA),
  event(RV_2, "2026-06-22T08:10:00Z", null, "draft", U_ARJUN),
  event(RV_2, "2026-06-22T08:20:00Z", "draft", "in_review", U_ARJUN, "Ready for partner review"),
];
