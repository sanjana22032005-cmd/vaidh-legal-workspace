import type { InvitationsApi } from "@/lib/api/contract";
import { setCsrfToken } from "@/lib/api/csrf";
import type { Invitation, InvitationStatus } from "@/lib/api/types";
import { uuid } from "@/lib/ids";
import type { InvitationRecord, MembershipRecord, UserRecord } from "../fixtures";
import { idempotent, isUuid, notFound, requireCase } from "./access";
import { recordAudit } from "./auditLog";
import { clearCsrf, currentUser, delay, fail, getState, issueCsrf, mockNow, requireCsrf, writeSession } from "./state";

const HOUR = 3_600_000;
const MAX_HOURS = 14 * 24;
const MIN_PASSWORD = 10;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Stands in for the stored token hash: the token itself is never kept (FNV-1a, sample only). */
export function tokenHash(token: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < token.length; i++) {
    const c = token.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x811c9dc5) >>> 0;
  }
  return `${a.toString(16).padStart(8, "0")}${b.toString(16).padStart(8, "0")}`;
}

function statusOf(record: InvitationRecord, now: number): InvitationStatus {
  if (record.accepted_at) return "accepted";
  if (record.revoked_at) return "revoked";
  return Date.parse(record.expires_at) > now ? "pending" : "expired";
}

function toInvitation(record: InvitationRecord, now: number): Invitation {
  return {
    id: record.id,
    invited_email: record.invited_email,
    case_role: record.case_role,
    status: statusOf(record, now),
    expires_at: record.expires_at,
    accepted_at: record.accepted_at,
    revoked_at: record.revoked_at,
  };
}

/** One refusal for unknown, used, expired and revoked: the caller cannot tell which. */
function unavailable(): never {
  fail(410, "invitation_unavailable", "This invitation is not available.");
}

export const mockInvitationsApi: InvitationsApi = {
  async create(caseId, body, options) {
    await delay(options?.signal);
    requireCsrf();
    const { user, caseRecord } = requireCase(caseId, "members.manage", "access.invitation_created");
    return idempotent(user.id, options?.idempotencyKey, JSON.stringify([caseId, body]), async () => {
      const email = (body.email ?? "").trim().toLowerCase();
      const hours = body.expires_in_hours ?? 48;
      if (!EMAIL_RE.test(email) || email.length > 320) fail(422, "validation_error", "Enter a valid email address.", { field: "email" });
      if (body.case_role !== "editor" && body.case_role !== "reviewer") {
        fail(422, "validation_error", "An invitation is for an editor or a reviewer.", { field: "case_role" });
      }
      if (!Number.isInteger(hours) || hours < 1 || hours > MAX_HOURS) {
        fail(422, "validation_error", "An invitation lasts between 1 hour and 14 days.", { field: "expires_in_hours" });
      }
      const s = getState();
      const now = Date.now();
      const existingUser = s.users.find((u) => u.email === email);
      if (existingUser && s.memberships.some((m) => m.case_id === caseId && m.user_id === existingUser.id && m.status === "active")) {
        fail(409, "membership_exists", "This person is already a member of the case.");
      }
      if (s.invitations.some((i) => i.case_id === caseId && i.invited_email === email && statusOf(i, now) === "pending")) {
        fail(409, "invitation_open", "An invitation to this email is already open.");
      }
      // 256 bits, returned this once; only its hash is kept.
      const token = `${uuid()}${uuid()}`.replace(/-/g, "");
      const created_at = mockNow();
      const record: InvitationRecord = {
        id: uuid(),
        case_id: caseId,
        firm_id: caseRecord.firm_id,
        invited_email: email,
        case_role: body.case_role,
        token_hash: tokenHash(token),
        created_by: user.id,
        created_at,
        expires_at: new Date(Date.parse(created_at) + hours * HOUR).toISOString(),
        accepted_at: null,
        accepted_by: null,
        revoked_at: null,
        revoked_by: null,
      };
      s.invitations.push(record);
      recordAudit({
        case_id: caseId,
        actor_user_id: user.id,
        action: "access.invitation_created",
        entity_type: "invitation",
        entity_id: record.id,
        details: { case_role: record.case_role, expires_in_hours: hours },
      });
      return { id: record.id, invited_email: email, case_role: record.case_role, expires_at: record.expires_at, token };
    });
  },

  async list(caseId, options) {
    await delay(options?.signal);
    requireCase(caseId, "members.manage", "access.invitation_list");
    const now = Date.now();
    const items = getState()
      .invitations.filter((i) => i.case_id === caseId)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .map((i) => toInvitation(i, now));
    return { items };
  },

  async revoke(caseId, invitationId, options) {
    await delay(options?.signal);
    requireCsrf();
    const { user } = requireCase(caseId, "members.manage", "access.invitation_revoked");
    const record = isUuid(invitationId)
      ? getState().invitations.find((i) => i.id === invitationId && i.case_id === caseId)
      : undefined;
    if (!record) notFound();
    if (record.accepted_at) fail(409, "state_transition_invalid", "An accepted invitation cannot be revoked.");
    if (record.revoked_at) return;
    record.revoked_at = mockNow();
    record.revoked_by = user.id;
    recordAudit({
      case_id: caseId,
      actor_user_id: user.id,
      action: "access.invitation_revoked",
      entity_type: "invitation",
      entity_id: record.id,
    });
  },

  async redeem(body, options) {
    await delay(options?.signal);
    const s = getState();
    const token = typeof body.token === "string" ? body.token : "";
    if (token.length < 16 || token.length > 256) fail(422, "validation_error", "The token is not valid.", { field: "token" });
    const hash = tokenHash(token);
    const record = s.invitations.find((i) => i.token_hash === hash);
    if (!record || statusOf(record, Date.now()) !== "pending") unavailable();
    const caseRecord = s.cases.find((c) => c.id === record.case_id);
    if (!caseRecord) unavailable();

    let user: UserRecord | null = currentUser();
    let createdSession = false;
    let createdUser = false;
    if (user) {
      requireCsrf();
      if (user.email !== record.invited_email) {
        fail(403, "email_mismatch", "This invitation was sent to a different email address.");
      }
    } else {
      const existing = s.users.find((u) => u.email === record.invited_email);
      if (existing) fail(409, "login_required", "Sign in to accept this invitation.");
      const displayName = body.new_user?.display_name?.trim() ?? "";
      const password = body.new_user?.password ?? "";
      if (!body.new_user || displayName === "" || displayName.length > 200) {
        fail(422, "validation_error", "A name is required to create the account.", { field: "new_user.display_name" });
      }
      if (password.length < MIN_PASSWORD || password.length > 512) {
        fail(422, "validation_error", "The password is too short.", { field: "new_user.password", min_length: MIN_PASSWORD });
      }
      user = {
        id: uuid(),
        firm_id: record.firm_id,
        firm_role: "guest",
        email: record.invited_email,
        display_name: displayName,
        status: "active",
      };
      createdUser = true;
    }
    // A person of another firm cannot hold a membership here; told apart from nothing else.
    if (user.firm_id !== record.firm_id || user.status !== "active") unavailable();
    if (user.firm_role === "guest" && record.case_role !== "reviewer") {
      fail(422, "validation_error", "A guest can only be a reviewer.", { field: "case_role", reason: "guest_reviewer_only" });
    }

    // From here on everything succeeds together: user, membership, the used invitation.
    const now = mockNow();
    if (createdUser) {
      s.users.push(user);
      s.passwords.set(user.id, body.new_user?.password ?? "");
      clearCsrf();
      writeSession(user.id);
      createdSession = true;
    }
    const userId = user.id;
    let membership: MembershipRecord | undefined = s.memberships.find((m) => m.case_id === record.case_id && m.user_id === userId);
    if (membership) {
      if (membership.status !== "active") {
        membership.status = "active";
        membership.role = record.case_role;
        membership.membership_version += 1;
      }
      membership.granted_via_invitation_id = record.id;
    } else {
      membership = {
        id: uuid(),
        case_id: record.case_id,
        firm_id: record.firm_id,
        user_id: userId,
        role: record.case_role,
        status: "active",
        membership_version: 1,
        granted_via_invitation_id: record.id,
      };
      s.memberships.push(membership);
    }
    record.accepted_at = now;
    record.accepted_by = userId;
    recordAudit({
      case_id: record.case_id,
      actor_user_id: userId,
      action: "access.invitation_redeemed",
      entity_type: "invitation",
      entity_id: record.id,
      details: { case_role: record.case_role, membership_id: membership.id, new_user: createdUser },
    });

    let csrf_token: string | null = null;
    if (createdSession) {
      csrf_token = issueCsrf();
      setCsrfToken(csrf_token);
    }
    return { case: { id: caseRecord.id, name: caseRecord.name }, role: record.case_role, membership_id: membership.id, csrf_token };
  },
};
