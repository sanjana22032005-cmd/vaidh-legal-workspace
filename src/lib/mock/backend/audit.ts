import type { AuditApi } from "@/lib/api/contract";
import type { AuditEvent } from "@/lib/api/types";
import type { AuditRecord } from "../fixtures";
import { isUuid, requireCase } from "./access";
import { delay, fail, getState } from "./state";

function toEvent(row: AuditRecord): AuditEvent {
  const user = row.actor_user_id ? getState().users.find((u) => u.id === row.actor_user_id) : undefined;
  return {
    id: row.id,
    occurred_at: row.occurred_at,
    // audit.read is a partner permission, and partners may see members' emails (M1).
    actor: user ? { kind: "user", user: { id: user.id, display_name: user.display_name, email: user.email } } : { kind: "system" },
    case_id: row.case_id,
    action: row.action,
    outcome: row.outcome,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    document_id: row.document_id,
    branch_id: row.branch_id,
    revision_id: row.revision_id,
    details: { ...row.details },
  };
}

function timestamp(value: string | undefined, name: string): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) fail(422, "validation_error", `${name} is not a timestamp.`);
  return parsed;
}

/** AU1. Newest first; there is no write endpoint. */
export const mockAuditApi: AuditApi = {
  async list(caseId, query, options) {
    await delay(options?.signal);
    requireCase(caseId, "audit.read", "audit.read");
    const limit = Math.min(Math.max(query?.limit ?? 50, 1), 200);
    const offset = query?.cursor ? Number.parseInt(query.cursor, 10) : 0;
    if (!Number.isFinite(offset) || offset < 0) fail(400, "bad_request", "Invalid cursor.");
    if (query?.actor_id && !isUuid(query.actor_id)) fail(422, "validation_error", "actor_id is not a UUID.");
    if (query?.entity_id && !isUuid(query.entity_id)) fail(422, "validation_error", "entity_id is not a UUID.");
    const from = timestamp(query?.from, "from");
    const to = timestamp(query?.to, "to");

    const rows = getState()
      .audit.filter((row) => {
        if (row.case_id !== caseId) return false;
        if (query?.action && !row.action.startsWith(query.action)) return false;
        if (query?.outcome && row.outcome !== query.outcome) return false;
        if (query?.actor_id && row.actor_user_id !== query.actor_id) return false;
        if (query?.entity_type && row.entity_type !== query.entity_type) return false;
        if (query?.entity_id && row.entity_id !== query.entity_id) return false;
        const at = Date.parse(row.occurred_at);
        if (from !== null && at < from) return false;
        if (to !== null && at > to) return false;
        return true;
      })
      .sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at));

    const next = offset + limit;
    return { items: rows.slice(offset, next).map(toEvent), next_cursor: next < rows.length ? String(next) : null };
  },
};
