/**
 * Appends to the sample audit log. Rows are never changed or removed, and `details`
 * carries IDs, versions, counts and reason codes only (schema: `audit_log`).
 */
import type { Uuid } from "@/lib/api/types";
import { uuid } from "@/lib/ids";
import type { AuditRecord } from "../fixtures";
import { getState, mockNow } from "./state";

export interface AuditInput {
  case_id: Uuid;
  /** null for something the system did. */
  actor_user_id: Uuid | null;
  action: string;
  outcome?: string;
  entity_type: string;
  entity_id: Uuid | null;
  document_id?: Uuid | null;
  branch_id?: Uuid | null;
  revision_id?: Uuid | null;
  details?: Record<string, unknown>;
}

export function recordAudit(input: AuditInput): AuditRecord {
  const row: AuditRecord = {
    id: uuid(),
    occurred_at: mockNow(),
    case_id: input.case_id,
    actor_user_id: input.actor_user_id,
    action: input.action,
    outcome: input.outcome ?? "success",
    entity_type: input.entity_type,
    entity_id: input.entity_id,
    document_id: input.document_id ?? null,
    branch_id: input.branch_id ?? null,
    revision_id: input.revision_id ?? null,
    details: input.details ?? {},
  };
  getState().audit.push(row);
  return row;
}
