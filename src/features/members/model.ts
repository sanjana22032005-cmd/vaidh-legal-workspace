import { hasCode, isApiError, describeError, type CaseRole, type Invitation, type InvitationStatus, type Member } from "@/lib/api";

export const CASE_ROLES: readonly CaseRole[] = ["partner", "editor", "reviewer"];

/** What each role can do, in the words of the permission table (API contracts §2). */
export const ROLE_SUMMARY: Record<CaseRole, string> = {
  partner: "Everything an editor can do, plus approve and merge reviews, approve evidence, manage members and read the audit log.",
  editor: "Upload files, edit drafts, create branches, comment, request reviews and correct evidence.",
  reviewer: "Read everything in the case, comment, and send a review back for changes. Cannot edit.",
};

export const INVITATION_STATUSES: readonly InvitationStatus[] = ["pending", "accepted", "expired", "revoked"];

export const INVITATION_STATUS_LABEL: Record<InvitationStatus, string> = {
  pending: "Pending",
  accepted: "Accepted",
  expired: "Expired",
  revoked: "Revoked",
};

/** Choices for how long an invitation stays open (the server allows 1 hour to 14 days). */
export const EXPIRY_OPTIONS: readonly { hours: number; label: string }[] = [
  { hours: 24, label: "1 day" },
  { hours: 48, label: "2 days" },
  { hours: 168, label: "7 days" },
  { hours: 336, label: "14 days" },
];

const ROLE_ORDER: Record<CaseRole, number> = { partner: 0, editor: 1, reviewer: 2 };

/** Active members first by role then name; people whose access was removed are listed apart. */
export function splitMembers(members: readonly Member[]): { active: Member[]; revoked: Member[] } {
  const sorted = [...members].sort(
    (a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.user.display_name.localeCompare(b.user.display_name),
  );
  return { active: sorted.filter((m) => m.status === "active"), revoked: sorted.filter((m) => m.status === "revoked") };
}

export function invitationCounts(invitations: readonly Invitation[]): Record<InvitationStatus, number> {
  const counts: Record<InvitationStatus, number> = { pending: 0, accepted: 0, expired: 0, revoked: 0 };
  for (const invitation of invitations) counts[invitation.status] += 1;
  return counts;
}

export function filterInvitations(invitations: readonly Invitation[], status: InvitationStatus | undefined): Invitation[] {
  return status ? invitations.filter((invitation) => invitation.status === status) : [...invitations];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isEmail = (value: string): boolean => EMAIL_RE.test(value.trim());

/** The link the invited person opens. The token is in it once and is never stored by the app. */
export function inviteLink(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, "")}/invite?token=${encodeURIComponent(token)}`;
}

function reasonOf(error: unknown): string | null {
  const reason = isApiError(error) ? error.details["reason"] : null;
  return typeof reason === "string" ? reason : null;
}

/** Plain words for what went wrong when adding, changing or removing a member. */
export function memberErrorText(error: unknown, action: "add" | "role" | "revoke" | "reinstate"): string {
  if (hasCode(error, "not_found") && action === "add") {
    return "No one in your firm has this email address. To bring in someone from outside the firm, send an invitation instead.";
  }
  if (hasCode(error, "membership_exists")) {
    return "This person already has a membership on this case. If their access was removed, reinstate them from the list of former members.";
  }
  if (hasCode(error, "last_partner")) {
    return "A case must keep at least one partner. Make another firm partner a case partner first.";
  }
  if (hasCode(error, "precondition_failed", "precondition_required")) {
    return "This membership was changed by someone else a moment ago. The list has been refreshed; check it and try again.";
  }
  if (hasCode(error, "validation_error")) {
    const reason = reasonOf(error);
    if (reason === "guest_reviewer_only") return "This person is a guest of the firm, and a guest can only be a reviewer.";
    if (reason === "firm_partner_required") return "Only a partner of the firm can be a partner on a case.";
    return "The server did not accept this role for this person. A guest can only be a reviewer, and only a firm partner can be a case partner.";
  }
  if (hasCode(error, "permission_denied")) return "Only a partner on this case can manage its members.";
  return describeError(error).message;
}

export function invitationErrorText(error: unknown): string {
  if (hasCode(error, "membership_exists")) return "This person is already a member of the case.";
  if (hasCode(error, "invitation_open")) return "An invitation to this email is already pending. Revoke it first to send a new one.";
  if (hasCode(error, "state_transition_invalid")) return "This invitation has already been accepted, so it can no longer be revoked.";
  if (hasCode(error, "validation_error")) return "The server did not accept these details. Check the email address and how long the invitation lasts.";
  if (hasCode(error, "permission_denied")) return "Only a partner on this case can manage invitations.";
  return describeError(error).message;
}
