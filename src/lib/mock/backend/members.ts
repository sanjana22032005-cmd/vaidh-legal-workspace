import type { MembersApi } from "@/lib/api/contract";
import type { CaseRole, Member, Uuid } from "@/lib/api/types";
import { uuid } from "@/lib/ids";
import type { MembershipRecord, UserRecord } from "../fixtures";
import { isUuid, notFound, requireCase } from "./access";
import { supersedeActiveApproval } from "./approvals";
import { recordAudit } from "./auditLog";
import { delay, fail, getState, requireCsrf } from "./state";

const ROLES: readonly string[] = ["partner", "editor", "reviewer"];

function toMember(record: MembershipRecord, withEmail: boolean): Member {
  const user = getState().users.find((u) => u.id === record.user_id);
  return {
    id: record.id,
    user: {
      id: record.user_id,
      display_name: user?.display_name ?? "Unknown user",
      ...(withEmail && user ? { email: user.email } : {}),
    },
    role: record.role,
    status: record.status,
    membership_version: record.membership_version,
    via_invitation: record.granted_via_invitation_id !== undefined,
  };
}

/** Schema rules: a guest may only be a reviewer; a case partner must be a firm partner. */
function checkRoleFor(user: UserRecord, role: CaseRole): void {
  if (user.firm_role === "guest" && role !== "reviewer") {
    fail(422, "validation_error", "A guest can only be a reviewer.", { field: "role", reason: "guest_reviewer_only" });
  }
  if (role === "partner" && user.firm_role !== "partner") {
    fail(422, "validation_error", "Only a firm partner can be a case partner.", { field: "role", reason: "firm_partner_required" });
  }
}

/** §1.5: `If-Match: "<membership_version>"`. Missing is 428, different is 412. */
function checkVersion(record: MembershipRecord, version: number | undefined): void {
  if (version === undefined || version === null) fail(428, "precondition_required", "If-Match is required.");
  if (version !== record.membership_version) {
    fail(412, "precondition_failed", "The membership changed.", { membership_version: record.membership_version });
  }
}

function isLastPartner(record: MembershipRecord): boolean {
  if (record.role !== "partner" || record.status !== "active") return false;
  return !getState().memberships.some(
    (m) => m.case_id === record.case_id && m.id !== record.id && m.role === "partner" && m.status === "active",
  );
}

/** A partner's approvals do not outlive their partner access; the reviews go back to "in review". */
function supersedeApprovalsOf(userId: Uuid, caseId: Uuid, reason: "role_changed" | "access_revoked"): number {
  const state = getState();
  let count = 0;
  for (const review of state.reviews) {
    if (review.case_id !== caseId || review.state === "merged") continue;
    const active = state.approvals.find((a) => a.review_request_id === review.id && a.status === "active");
    if (active?.approved_by === userId && supersedeActiveApproval(review, reason)) count += 1;
  }
  return count;
}

function find(caseId: Uuid, membershipId: Uuid): MembershipRecord {
  const record = isUuid(membershipId)
    ? getState().memberships.find((m) => m.id === membershipId && m.case_id === caseId)
    : undefined;
  if (!record) notFound();
  return record;
}

export const mockMembersApi: MembersApi = {
  async list(caseId, options) {
    await delay(options?.signal);
    const { membership } = requireCase(caseId, "case.read", "member.list");
    const withEmail = membership.role === "partner";
    const items = getState()
      .memberships.filter((m) => m.case_id === caseId)
      .map((m) => toMember(m, withEmail));
    return { items };
  },

  async grant(caseId, body, options) {
    await delay(options?.signal);
    requireCsrf();
    const { user: actor, caseRecord } = requireCase(caseId, "members.manage", "access.member_granted");
    const email = (body.user_email ?? "").trim().toLowerCase();
    if (email.length < 3 || !ROLES.includes(body.role)) fail(422, "validation_error", "user_email and role are required.");
    const s = getState();
    // Only people already in this firm can be granted a role, so cross-firm grants are impossible.
    const user = s.users.find((u) => u.email === email && u.firm_id === caseRecord.firm_id && u.status === "active");
    if (!user) notFound();
    if (s.memberships.some((m) => m.case_id === caseId && m.user_id === user.id)) {
      fail(409, "membership_exists", "This person already has a membership on the case.");
    }
    checkRoleFor(user, body.role);
    const record: MembershipRecord = {
      id: uuid(),
      case_id: caseId,
      firm_id: caseRecord.firm_id,
      user_id: user.id,
      role: body.role,
      status: "active",
      membership_version: 1,
    };
    s.memberships.push(record);
    recordAudit({
      case_id: caseId,
      actor_user_id: actor.id,
      action: "access.member_granted",
      entity_type: "case_membership",
      entity_id: record.id,
      details: { user_id: user.id, role: record.role, membership_version: 1 },
    });
    return toMember(record, true);
  },

  async update(caseId, membershipId, body, options) {
    await delay(options?.signal);
    requireCsrf();
    const { user: actor } = requireCase(caseId, "members.manage", "access.member_updated");
    const record = find(caseId, membershipId);
    checkVersion(record, options?.membershipVersion);
    const user = getState().users.find((u) => u.id === record.user_id);
    if (!user) notFound();
    const role = body.role ?? undefined;
    const reinstate = body.status === "active";
    if (role === undefined && !reinstate) fail(422, "validation_error", "Send a role or status.");
    if (role !== undefined && !ROLES.includes(role)) fail(422, "validation_error", "Unknown role.", { field: "role" });
    const nextRole = role ?? record.role;
    checkRoleFor(user, nextRole);
    if (nextRole !== "partner" && isLastPartner(record)) {
      fail(409, "last_partner", "The last active partner cannot be demoted.");
    }
    const before = { role: record.role, status: record.status };
    const changed = nextRole !== record.role || (reinstate && record.status !== "active");
    let superseded = 0;
    if (changed) {
      if (record.role === "partner" && nextRole !== "partner") {
        superseded = supersedeApprovalsOf(record.user_id, caseId, "role_changed");
      }
      record.role = nextRole;
      if (reinstate) record.status = "active";
      record.membership_version += 1;
      recordAudit({
        case_id: caseId,
        actor_user_id: actor.id,
        action: before.status === "revoked" ? "access.member_reinstated" : "access.member_role_changed",
        entity_type: "case_membership",
        entity_id: record.id,
        details: {
          user_id: record.user_id,
          from_role: before.role,
          to_role: record.role,
          membership_version: record.membership_version,
          approvals_superseded: superseded,
        },
      });
    }
    return toMember(record, true);
  },

  async revoke(caseId, membershipId, options) {
    await delay(options?.signal);
    requireCsrf();
    const { user: actor } = requireCase(caseId, "members.manage", "access.member_revoked");
    const record = find(caseId, membershipId);
    checkVersion(record, options?.membershipVersion);
    if (record.status === "revoked") return;
    if (isLastPartner(record)) fail(409, "last_partner", "The last active partner cannot be removed.");
    // One step: status, version, the person's active approvals, and the audit row.
    const superseded = supersedeApprovalsOf(record.user_id, caseId, "access_revoked");
    record.status = "revoked";
    record.membership_version += 1;
    recordAudit({
      case_id: caseId,
      actor_user_id: actor.id,
      action: "access.member_revoked",
      entity_type: "case_membership",
      entity_id: record.id,
      details: { user_id: record.user_id, role: record.role, membership_version: record.membership_version, approvals_superseded: superseded },
    });
  },
};
