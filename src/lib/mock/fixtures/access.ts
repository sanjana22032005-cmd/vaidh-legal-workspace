/**
 * Mock invitations and the audit trail of the sample story (Stage 7).
 * From VAIDH_DATABASE_SCHEMA_FINAL.md §6.1: INV-KABIR (accepted, produced Kabir's membership),
 * INV-FRESH (pending) and INV-EXPIRED. Illustrative: UUIDs, timestamps, the revoked invitation
 * (there so every status can be seen), and the audit rows, which are derived from the other
 * sample records so the log tells the same story as the screens.
 * Action names: `review.*`, `merge.*`, `evidence.*` and the read/write names come from the
 * backend source; `case.updated` and `access.member_revoked` from the contracts. The other
 * `access.*` names are placeholders until the backend's identity module is supplied.
 */
import type { InvitationRole, IsoTimestamp, Uuid } from "@/lib/api/types";
import { commentSeeds } from "./comments";
import { branchSeeds, revisionSeeds } from "./documents";
import { correctionSeeds, extractionSeeds } from "./evidence";
import { documentSeeds, sourceSeeds } from "./files";
import { CASE_ACQ, U_KABIR, U_MAYA } from "./identity";
import { approvalSeeds, previewSeeds, reviewEventSeeds, reviewSeeds } from "./reviews";

const id = (suffix: string): Uuid => `019b3c00-0000-7000-8000-00000000${suffix}`;

export const INV_KABIR = id("0801");
export const INV_FRESH = id("0802");
export const INV_EXPIRED = id("0803");
export const INV_REVOKED = id("0804");

export interface InvitationRecord {
  id: Uuid;
  case_id: Uuid;
  firm_id: Uuid;
  invited_email: string;
  case_role: InvitationRole;
  /** Only a hash of the token is kept, as in the schema. */
  token_hash: string;
  created_by: Uuid;
  created_at: IsoTimestamp;
  expires_at: IsoTimestamp;
  accepted_at: IsoTimestamp | null;
  accepted_by: Uuid | null;
  revoked_at: IsoTimestamp | null;
  revoked_by: Uuid | null;
}

const HOUR = 3_600_000;

/**
 * `now` is passed in because INV-FRESH must still be open when the sample is viewed:
 * it was sent 20 hours ago and runs for the default 48.
 */
export function invitationSeeds(firmId: Uuid, now: number): InvitationRecord[] {
  const base = { case_id: CASE_ACQ, firm_id: firmId, case_role: "reviewer" as const, created_by: U_MAYA };
  const closed = { accepted_at: null, accepted_by: null, revoked_at: null, revoked_by: null };
  return [
    {
      ...base,
      ...closed,
      id: INV_KABIR,
      invited_email: "kabir@reviewer.example",
      token_hash: "seed-kabir",
      created_at: "2026-06-18T05:30:00Z",
      expires_at: "2026-06-20T05:30:00Z",
      accepted_at: "2026-06-19T04:45:00Z",
      accepted_by: U_KABIR,
    },
    {
      ...base,
      ...closed,
      id: INV_FRESH,
      invited_email: "reviewer2@reviewer.example",
      token_hash: "seed-fresh",
      created_at: new Date(now - 20 * HOUR).toISOString(),
      expires_at: new Date(now + 28 * HOUR).toISOString(),
    },
    {
      ...base,
      ...closed,
      id: INV_EXPIRED,
      invited_email: "late@reviewer.example",
      token_hash: "seed-expired",
      created_at: "2026-06-15T06:00:00Z",
      expires_at: "2026-06-17T06:00:00Z",
    },
    {
      ...base,
      ...closed,
      id: INV_REVOKED,
      invited_email: "counsel@reviewer.example",
      token_hash: "seed-revoked",
      created_at: "2026-06-16T07:15:00Z",
      expires_at: "2026-06-23T07:15:00Z",
      revoked_at: "2026-06-16T09:40:00Z",
      revoked_by: U_MAYA,
    },
  ];
}

export interface AuditRecord {
  id: Uuid;
  occurred_at: IsoTimestamp;
  case_id: Uuid;
  /** null for something the system did. */
  actor_user_id: Uuid | null;
  action: string;
  outcome: string;
  entity_type: string;
  entity_id: Uuid | null;
  document_id: Uuid | null;
  branch_id: Uuid | null;
  revision_id: Uuid | null;
  /** IDs, versions, counts and reason codes only: never document text or file names. */
  details: Record<string, unknown>;
}

type Draft = Omit<AuditRecord, "id" | "document_id" | "branch_id" | "revision_id" | "outcome"> &
  Partial<Pick<AuditRecord, "document_id" | "branch_id" | "revision_id" | "outcome">>;

/** The sample story as the audit log would hold it, oldest first. */
export function auditSeeds(invitations: readonly InvitationRecord[]): AuditRecord[] {
  const rows: Draft[] = [];
  const add = (row: Draft) => rows.push(row);

  for (const file of sourceSeeds) {
    add({
      occurred_at: file.created_at,
      case_id: file.case_id,
      actor_user_id: file.uploaded_by,
      action: file.replaces_file_id ? "source.upload_revision" : "source.upload",
      entity_type: "source_file",
      entity_id: file.id,
      details: { source_group_id: file.source_group_id, revision_no: file.revision_no },
    });
  }
  for (const run of extractionSeeds) {
    const file = sourceSeeds.find((source) => source.id === run.source_file_id);
    if (!file) continue;
    add({
      occurred_at: run.created_at,
      case_id: file.case_id,
      actor_user_id: run.created_by,
      action: "evidence.extracted",
      entity_type: "source_file",
      entity_id: file.id,
      details: { created: Object.keys(run.ids).length, existing: 0 },
    });
  }
  for (const entry of correctionSeeds) {
    add({
      occurred_at: entry.created_at,
      case_id: entry.case_id,
      actor_user_id: entry.created_by,
      action: "evidence.corrected",
      entity_type: "evidence_entry",
      entity_id: entry.id,
      details: { field_key: entry.field_key, supersedes_entry_id: entry.supersedes_entry_id },
    });
  }
  for (const document of documentSeeds) {
    add({
      occurred_at: document.created_at,
      case_id: document.case_id,
      actor_user_id: document.created_by,
      action: "document.create",
      entity_type: "document",
      entity_id: document.id,
      document_id: document.id,
      details: { mode: document.origin_source_file_id ? "import" : "blank", source_file_id: document.origin_source_file_id },
    });
  }
  for (const branch of branchSeeds) {
    if (branch.is_default) continue;
    add({
      occurred_at: branch.created_at,
      case_id: branch.case_id,
      actor_user_id: branch.created_by,
      action: "branch.create",
      entity_type: "branch",
      entity_id: branch.id,
      document_id: branch.document_id,
      branch_id: branch.id,
      revision_id: branch.created_from_revision_id,
      details: { from_revision_id: branch.created_from_revision_id },
    });
  }
  for (const revision of revisionSeeds) {
    if (revision.kind !== "checkpoint" && revision.kind !== "restore") continue;
    const branch = branchSeeds.find((item) => item.document_id === revision.document_id && item.name === revision.branch_name);
    add({
      occurred_at: revision.created_at,
      case_id: revision.case_id,
      actor_user_id: revision.author_id,
      action: revision.kind === "restore" ? "revision.restore" : "revision.save",
      entity_type: "revision",
      entity_id: revision.id,
      document_id: revision.document_id,
      branch_id: branch?.id ?? null,
      revision_id: revision.id,
      details: { revision_no: revision.revision_no, kind: revision.kind },
    });
  }
  for (const comment of commentSeeds) {
    add({
      occurred_at: comment.created_at,
      case_id: comment.case_id,
      actor_user_id: comment.author_id,
      action: "comment.create",
      entity_type: "comment",
      entity_id: comment.id,
      document_id: comment.document_id,
      branch_id: comment.branch_id,
      revision_id: comment.anchor_revision_id,
      details: { block_id: comment.block_id, reply: comment.parent_comment_id !== null },
    });
    if (comment.resolved_at && comment.resolved_by) {
      add({
        occurred_at: comment.resolved_at,
        case_id: comment.case_id,
        actor_user_id: comment.resolved_by,
        action: "comment.update",
        entity_type: "comment",
        entity_id: comment.id,
        document_id: comment.document_id,
        branch_id: comment.branch_id,
        details: { status: "resolved" },
      });
    }
  }
  for (const preview of previewSeeds) {
    add({
      occurred_at: preview.created_at,
      case_id: preview.case_id,
      actor_user_id: preview.created_by,
      action: "merge.preview_created",
      entity_type: "merge_preview",
      entity_id: preview.id,
      document_id: preview.document_id,
      details: {
        review_request_id: preview.review_request_id,
        left_revision_id: preview.left_revision_id,
        right_revision_id: preview.right_revision_id,
        base_revision_id: preview.base_revision_id,
        conflicts: Object.keys(preview.resolutions).length,
      },
    });
  }
  for (const event of reviewEventSeeds) {
    const review = reviewSeeds.find((item) => item.id === event.review_request_id);
    if (!review) continue;
    add({
      occurred_at: event.at,
      case_id: review.case_id,
      actor_user_id: event.actor_user_id,
      action: "review.state_changed",
      entity_type: "review_request",
      entity_id: review.id,
      document_id: review.document_id,
      details: { from: event.from, to: event.to, cause: event.cause },
    });
  }
  for (const approval of approvalSeeds) {
    const review = reviewSeeds.find((item) => item.id === approval.review_request_id);
    const common = {
      case_id: approval.case_id,
      entity_type: "approval",
      entity_id: approval.id,
      document_id: review?.document_id ?? null,
    };
    const versions = {
      review_request_id: approval.review_request_id,
      preview_id: approval.preview_id,
      resolution_version: approval.resolution_version,
      left_revision_id: approval.left_revision_id,
      right_revision_id: approval.right_revision_id,
    };
    add({ ...common, occurred_at: approval.created_at, actor_user_id: approval.approved_by, action: "review.approved", details: versions });
    if (approval.status === "superseded" && approval.status_changed_at) {
      add({
        ...common,
        occurred_at: approval.status_changed_at,
        actor_user_id: null,
        action: "review.approval_superseded",
        details: { review_request_id: approval.review_request_id, reason: approval.status_reason },
      });
    }
    if (approval.status === "consumed" && approval.status_changed_at && review) {
      add({
        occurred_at: approval.status_changed_at,
        case_id: approval.case_id,
        actor_user_id: review.merged_by,
        action: "merge.executed",
        entity_type: "review_request",
        entity_id: review.id,
        document_id: review.document_id,
        branch_id: review.target_branch_id,
        revision_id: approval.merge_revision_id,
        details: { approval_id: approval.id, merge_revision_id: approval.merge_revision_id, preview_id: approval.preview_id },
      });
    }
  }
  for (const invitation of invitations) {
    const base = { case_id: invitation.case_id, entity_type: "invitation", entity_id: invitation.id };
    add({
      ...base,
      occurred_at: invitation.created_at,
      actor_user_id: invitation.created_by,
      action: "access.invitation_created",
      details: { case_role: invitation.case_role },
    });
    if (invitation.accepted_at) {
      add({
        ...base,
        occurred_at: invitation.accepted_at,
        actor_user_id: invitation.accepted_by,
        action: "access.invitation_redeemed",
        details: { case_role: invitation.case_role, new_user: true },
      });
    }
    if (invitation.revoked_at) {
      add({ ...base, occurred_at: invitation.revoked_at, actor_user_id: invitation.revoked_by, action: "access.invitation_revoked", details: {} });
    }
  }
  // Attempts the server refused: a reviewer trying what the role does not include.
  add({
    occurred_at: "2026-06-21T08:22:00Z",
    case_id: CASE_ACQ,
    actor_user_id: U_KABIR,
    action: "revision.save",
    outcome: "denied",
    entity_type: "case",
    entity_id: CASE_ACQ,
    details: { reason: "permission_denied", required_permission: "doc.edit" },
  });
  add({
    occurred_at: "2026-06-22T06:05:00Z",
    case_id: CASE_ACQ,
    actor_user_id: U_KABIR,
    action: "review.approve",
    outcome: "denied",
    entity_type: "case",
    entity_id: CASE_ACQ,
    details: { reason: "permission_denied", required_permission: "review.approve" },
  });

  return rows
    .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))
    .map((row, index) => ({
      document_id: null,
      branch_id: null,
      revision_id: null,
      outcome: "success",
      ...row,
      id: id((0x0900 + index).toString(16).padStart(4, "0")),
    }));
}
