import type { AuditEvent, AuditQuery } from "@/lib/api";
import type { Destination } from "@/lib/nav";

/** Filters kept in the URL. Dates are calendar days in the reader's time zone. */
export interface AuditView {
  /** An action prefix, such as "review." */
  action?: string;
  outcome?: string;
  /** User ID. */
  actor?: string;
  from?: string;
  to?: string;
}

export const PAGE_SIZE = 25;

/** Groups offered in the action filter. AU1 matches `action` by prefix. */
export const ACTION_GROUPS: readonly { prefix: string; label: string }[] = [
  { prefix: "access.", label: "Members and invitations" },
  { prefix: "case.", label: "Case settings and access checks" },
  { prefix: "source.", label: "Source files" },
  { prefix: "document.", label: "Drafts" },
  { prefix: "revision.", label: "Saved versions" },
  { prefix: "branch.", label: "Branches" },
  { prefix: "edit.", label: "Editing" },
  { prefix: "comment.", label: "Comments" },
  { prefix: "evidence.", label: "Evidence" },
  { prefix: "review.", label: "Reviews and approvals" },
  { prefix: "merge.", label: "Merges" },
];

/** The outcomes the schema allows (`audit_log.outcome`). */
export const OUTCOMES: readonly { value: string; label: string }[] = [
  { value: "success", label: "Done" },
  { value: "denied", label: "Refused: not permitted" },
  { value: "rejected", label: "Rejected" },
  { value: "duplicate", label: "Duplicate" },
  { value: "failed", label: "Failed" },
];

const ACTION_LABEL: Record<string, string> = {
  "access.member_granted": "Member added",
  "access.member_role_changed": "Member role changed",
  "access.member_revoked": "Member access removed",
  "access.member_reinstated": "Member reinstated",
  "access.invitation_created": "Invitation created",
  "access.invitation_revoked": "Invitation revoked",
  "access.invitation_redeemed": "Invitation accepted",
  "case.updated": "Case settings changed",
  "case.access": "Case opened",
  "source.upload": "Source file uploaded",
  "source.upload_revision": "Source file replaced",
  "source.downloaded": "Source file downloaded",
  "document.create": "Draft created",
  "document.export": "Draft exported",
  "revision.save": "Version saved",
  "revision.restore": "Version restored",
  "branch.create": "Branch created",
  "edit.rejected": "Edit rejected",
  "edit.resolve_conflict": "Editing conflict resolved",
  "comment.create": "Comment added",
  "comment.update": "Comment resolved or reopened",
  "evidence.extracted": "Evidence extracted",
  "evidence.corrected": "Evidence corrected",
  "evidence.approved": "Evidence approved",
  "evidence.approval_revoked": "Evidence approval withdrawn",
  "review.created": "Review opened",
  "review.submitted": "Review submitted",
  "review.changes_requested": "Changes requested",
  "review.state_changed": "Review moved to a new state",
  "review.approved": "Review approved",
  "review.approve": "Review approval",
  "review.approval_revoked": "Approval withdrawn",
  "review.approval_superseded": "Approval stopped applying",
  "merge.preview_created": "Merge preview created",
  "merge.preview_failed": "Merge preview failed",
  "merge.resolutions_updated": "Conflict resolutions saved",
  "merge.executed": "Merge completed",
};

function humanize(code: string): string {
  const words = code.replace(/[._]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : code;
}

/** A readable name for an action. Unknown actions are shown from their code, never hidden. */
export function actionLabel(action: string): string {
  return ACTION_LABEL[action] ?? humanize(action);
}

/** The line shown for a record: what happened, or what was tried when it did not go through. */
export function eventTitle(event: Pick<AuditEvent, "action" | "outcome">): string {
  return event.outcome === "success" || event.outcome === "duplicate" ? actionLabel(event.action) : `Attempted: ${humanize(event.action).toLowerCase()}`;
}

export function outcomeLabel(outcome: string): string {
  return OUTCOMES.find((item) => item.value === outcome)?.label ?? humanize(outcome);
}

export function outcomeTone(outcome: string): "success" | "danger" | "warning" | "neutral" {
  if (outcome === "success") return "success";
  if (outcome === "denied" || outcome === "failed") return "danger";
  if (outcome === "rejected") return "warning";
  return "neutral";
}

const ENTITY_LABEL: Record<string, string> = {
  case: "Case",
  case_membership: "Membership",
  invitation: "Invitation",
  source_file: "Source file",
  document: "Draft",
  branch: "Branch",
  revision: "Saved version",
  comment: "Comment",
  edit_op: "Edit",
  evidence_entry: "Evidence value",
  review_request: "Review",
  merge_preview: "Merge preview",
  approval: "Approval",
};

export function entityLabel(entityType: string): string {
  return ENTITY_LABEL[entityType] ?? humanize(entityType);
}

export function actorName(event: AuditEvent): string {
  return event.actor.kind === "user" ? event.actor.user.display_name : "System";
}

/** `details` as label and value pairs. Values are IDs, versions, counts and reason codes. */
export function detailRows(details: Record<string, unknown>): { key: string; label: string; value: string }[] {
  return Object.entries(details)
    .filter(([, value]) => value !== null && value !== undefined && value !== "")
    .map(([key, value]) => ({
      key,
      label: humanize(key),
      value: typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : JSON.stringify(value),
    }));
}

/** One line under the action: the reason code or permission when there is one. */
export function summaryLine(event: AuditEvent): string | null {
  const permission = event.details["required_permission"];
  if (event.outcome === "denied" && typeof permission === "string") return `Needed permission ${permission}`;
  const from = event.details["from"];
  const to = event.details["to"];
  if (typeof to === "string") return typeof from === "string" ? `${humanize(from)} → ${humanize(to)}` : `Started as ${humanize(to).toLowerCase()}`;
  const fromRole = event.details["from_role"];
  const toRole = event.details["to_role"];
  if (typeof fromRole === "string" && typeof toRole === "string" && fromRole !== toRole) return `${humanize(fromRole)} → ${humanize(toRole)}`;
  const reason = event.details["reason"] ?? event.details["cause"];
  return typeof reason === "string" ? humanize(reason) : null;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (value: string | undefined): value is string => value !== undefined && DAY_RE.test(value);

/** A calendar day in local time, as the first or last instant the server should include. */
function dayBoundary(day: string, end: boolean): string | undefined {
  const date = new Date(`${day}T${end ? "23:59:59.999" : "00:00:00.000"}`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** The AU1 query for a set of filters. */
export function auditQuery(view: AuditView, cursor?: string): AuditQuery {
  const from = isDay(view.from) ? dayBoundary(view.from, false) : undefined;
  const to = isDay(view.to) ? dayBoundary(view.to, true) : undefined;
  return {
    limit: PAGE_SIZE,
    ...(cursor ? { cursor } : {}),
    ...(view.action ? { action: view.action } : {}),
    ...(view.outcome ? { outcome: view.outcome } : {}),
    ...(view.actor ? { actor_id: view.actor } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
}

export function dateRangeProblem(view: AuditView): string | null {
  return isDay(view.from) && isDay(view.to) && view.from > view.to ? "The start date is after the end date." : null;
}

export const hasFilters = (view: AuditView): boolean => Boolean(view.action || view.outcome || view.actor || view.from || view.to);

/** Where the thing an event is about can be opened, when the event carries enough to find it. */
export function linkFor(event: AuditEvent): { dest: Destination; label: string } | null {
  const caseId = event.case_id;
  const { entity_type: type, entity_id: id, document_id: docId } = event;
  if (type === "review_request" && id && docId) return { dest: { to: "review", caseId, docId, reviewId: id }, label: "Open review" };
  const reviewId = event.details["review_request_id"];
  if ((type === "approval" || type === "merge_preview") && docId && typeof reviewId === "string") {
    return { dest: { to: "review", caseId, docId, reviewId }, label: "Open review" };
  }
  if (type === "source_file" && id) return { dest: { to: "source", caseId, fileId: id }, label: "Open source file" };
  if (type === "evidence_entry" && id) return { dest: { to: "evidence", caseId, entry: id }, label: "Open evidence" };
  if (type === "revision" && docId && event.revision_id) {
    return { dest: { to: "history", caseId, docId, rev: event.revision_id, ...(event.branch_id ? { branch: event.branch_id } : {}) }, label: "Open version" };
  }
  if (docId) return { dest: { to: "document", caseId, docId, ...(event.branch_id ? { branch: event.branch_id } : {}) }, label: "Open draft" };
  if (type === "case_membership" || type === "invitation") return { dest: { to: "case", caseId, tab: "members" }, label: "Open members" };
  return null;
}
