/** The mock's version of CasePolicy.require (architecture §4): one check for every case-scoped call. */
import type { CasePermission, UserRef, Uuid } from "@/lib/api/types";
import type { CaseRecord, MembershipRecord, UserRecord } from "../fixtures";
import { ROLE_PERMISSIONS } from "./permissions";
import { uuid } from "@/lib/ids";
import { activeMembership, fail, getState, mockNow, requireUser } from "./state";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** §1.3: missing, other firm, other case and no membership are indistinguishable. */
export function notFound(): never {
  fail(404, "not_found", "Not found.");
}

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export function requireCase(
  caseId: Uuid,
  permission: CasePermission,
  /** Names the attempt in the audit log when it is refused. */
  auditAction = "case.access",
): { user: UserRecord; caseRecord: CaseRecord; membership: MembershipRecord } {
  const user = requireUser();
  if (!isUuid(caseId)) notFound();
  const caseRecord = getState().cases.find((c) => c.id === caseId);
  const membership = caseRecord ? activeMembership(user.id, caseRecord.id) : undefined;
  if (!caseRecord || !membership) notFound();
  if (!ROLE_PERMISSIONS[membership.role].includes(permission)) {
    // A refused attempt by a member is recorded with a reason code, never a resource name.
    getState().audit.push({
      id: uuid(),
      occurred_at: mockNow(),
      case_id: caseRecord.id,
      actor_user_id: user.id,
      action: auditAction,
      outcome: "denied",
      entity_type: "case",
      entity_id: caseRecord.id,
      document_id: null,
      branch_id: null,
      revision_id: null,
      details: { reason: "permission_denied", required_permission: permission },
    });
    fail(403, "permission_denied", `Requires ${permission}.`, { required_permission: permission });
  }
  return { user, caseRecord, membership };
}

/** A UserRef without the email: other people's addresses are not shown on file lists. */
export function userRef(userId: Uuid): UserRef {
  const user = getState().users.find((u) => u.id === userId);
  return { id: userId, display_name: user?.display_name ?? "Unknown user" };
}

/**
 * Idempotency-Key handling (§1.4): same key and body replays the first result,
 * same key with a different body is refused, a missing key is a 400.
 */
export function idempotent<T>(
  userId: Uuid,
  key: string | undefined,
  fingerprint: string,
  run: () => Promise<T>,
): Promise<T> {
  if (!key) fail(400, "idempotency_key_required", "Idempotency-Key header is required.");
  const store = getState().idempotency;
  const storeKey = `${userId}:${key}`;
  const existing = store.get(storeKey);
  if (existing) {
    if (existing.fingerprint !== fingerprint) {
      fail(422, "idempotency_key_reuse", "This key was used with a different request.");
    }
    return existing.result as Promise<T>;
  }
  const result = run();
  store.set(storeKey, { fingerprint, result });
  // A failed first attempt is not remembered, so the same action can be retried with its key.
  result.catch(() => store.delete(storeKey));
  return result;
}
