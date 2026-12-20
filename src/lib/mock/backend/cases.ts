import type { CasesApi } from "@/lib/api/contract";
import type { CaseDetail, CaseSummary } from "@/lib/api/types";
import type { MembershipRecord } from "../fixtures";
import { uuid } from "@/lib/ids";
import type { CaseRecord } from "../fixtures";
import { requireCase } from "./access";
import { recordAudit } from "./auditLog";
import { ROLE_PERMISSIONS } from "./permissions";
import { activeMembership, delay, fail, getState, mockNow, requireCsrf, requireUser } from "./state";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** §1.3: missing, other firm, other case and no membership are indistinguishable. */
function notFound(): never {
  fail(404, "not_found", "Not found.");
}

function summary(c: CaseRecord, role: CaseSummary["my_role"]): CaseSummary {
  return {
    id: c.id,
    client_name: c.client_name,
    external_ref: c.external_ref,
    name: c.name,
    restricted: c.restricted,
    status: c.status,
    my_role: role,
  };
}

/** Weak ETag from updated_at as epoch microseconds (§1.5). */
function caseEtag(c: CaseRecord): string {
  return `W/"${Date.parse(c.updated_at) * 1000}"`;
}

function detail(c: CaseRecord, membership: MembershipRecord): CaseDetail {
  return {
    id: c.id,
    client_name: c.client_name,
    external_ref: c.external_ref,
    name: c.name,
    restricted: c.restricted,
    ai_enabled: c.ai_enabled,
    status: c.status,
    my_role: membership.role,
    membership_version: membership.membership_version,
    my_permissions: [...ROLE_PERMISSIONS[membership.role]],
    updated_at: c.updated_at,
  };
}

export const mockCasesApi: CasesApi = {
  async list(query, options) {
    await delay(options?.signal);
    const user = requireUser();
    const s = getState();
    const limit = Math.min(Math.max(query?.limit ?? 50, 1), 200);
    const offset = query?.cursor ? Number.parseInt(query.cursor, 10) : 0;
    if (!Number.isFinite(offset) || offset < 0) fail(400, "bad_request", "Invalid cursor.");

    const visible = s.cases.flatMap((c) => {
      const membership = activeMembership(user.id, c.id);
      if (!membership) return [];
      if (query?.status && c.status !== query.status) return [];
      return [summary(c, membership.role)];
    });
    const items = visible.slice(offset, offset + limit);
    const next = offset + limit;
    return { items, next_cursor: next < visible.length ? String(next) : null };
  },

  async create(body, options) {
    await delay(options?.signal);
    const user = requireUser();
    requireCsrf();
    if (user.firm_role !== "partner") {
      fail(403, "permission_denied", "Requires firm.partner.", {
        required_permission: "firm.partner",
      });
    }
    const client_name = body.client_name.trim();
    const external_ref = body.external_ref.trim();
    const name = body.name.trim();
    if (!client_name || !external_ref || !name) {
      fail(422, "validation_error", "client_name, external_ref and name are required.");
    }
    const s = getState();
    if (s.cases.some((c) => c.firm_id === user.firm_id && c.external_ref === external_ref)) {
      fail(409, "name_conflict", "external_ref is already used in this firm.");
    }
    const now = mockNow();
    const record: CaseRecord = {
      id: uuid(),
      firm_id: user.firm_id,
      client_name,
      external_ref,
      name,
      restricted: body.restricted,
      // ai_enabled is false when the case is created restricted.
      ai_enabled: !body.restricted,
      status: "open",
      created_by: user.id,
      created_at: now,
      updated_at: now,
    };
    const membership_id = uuid();
    s.cases.unshift(record);
    s.memberships.push({
      id: membership_id,
      case_id: record.id,
      firm_id: user.firm_id,
      user_id: user.id,
      role: "partner",
      status: "active",
      membership_version: 1,
    });
    return {
      ...summary(record, "partner"),
      my_role: "partner",
      ai_enabled: record.ai_enabled,
      membership_id,
    };
  },

  async get(caseId, options) {
    await delay(options?.signal);
    const user = requireUser();
    // A malformed path ID is a 404, not a 422 (§1.1).
    if (!UUID_RE.test(caseId)) notFound();
    const c = getState().cases.find((x) => x.id === caseId);
    const membership = c ? activeMembership(user.id, c.id) : undefined;
    if (!c || !membership) notFound();
    return { data: detail(c, membership), etag: caseEtag(c) };
  },

  async update(caseId, body, options) {
    await delay(options?.signal);
    requireCsrf();
    const { user, caseRecord: c, membership } = requireCase(caseId, "members.manage", "case.updated");
    if (!options?.ifMatch) fail(428, "precondition_required", "If-Match is required.");
    if (options.ifMatch !== caseEtag(c)) fail(412, "precondition_failed", "The case changed.");
    const name = body.name === undefined ? c.name : body.name.trim();
    if (name === "" || name.length > 300) fail(422, "validation_error", "The name must be 1 to 300 characters.", { field: "name" });
    if (body.status !== undefined && body.status !== "open" && body.status !== "closed") {
      fail(422, "validation_error", "Unknown status.", { field: "status" });
    }
    const restricted = body.restricted ?? c.restricted;
    if (restricted && body.ai_enabled === true) {
      fail(422, "validation_error", "AI assistance cannot be turned on for a restricted case.", { field: "ai_enabled" });
    }
    // Restricting a case always turns AI assistance off.
    const ai_enabled = restricted ? false : (body.ai_enabled ?? c.ai_enabled);
    const status = body.status ?? c.status;
    const changed: string[] = [];
    if (name !== c.name) changed.push("name");
    if (status !== c.status) changed.push("status");
    if (restricted !== c.restricted) changed.push("restricted");
    if (ai_enabled !== c.ai_enabled) changed.push("ai_enabled");
    if (changed.length > 0) {
      c.name = name;
      c.status = status;
      c.restricted = restricted;
      c.ai_enabled = ai_enabled;
      c.updated_at = mockNow();
      recordAudit({
        case_id: c.id,
        actor_user_id: user.id,
        action: "case.updated",
        entity_type: "case",
        entity_id: c.id,
        // Which settings changed and the new flags; never the name itself.
        details: { changed, status, restricted, ai_enabled },
      });
    }
    return { data: detail(c, membership), etag: caseEtag(c) };
  },
};