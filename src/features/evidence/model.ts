/**
 * Pure helpers for the evidence screens: turning the E1 table into rows, formatting values
 * and converting what a lawyer types into the backend's units. No React, no router.
 *
 * Three rules run through all of it: an unknown value is never shown or sent as 0; money
 * is kept in paise (integer minor units) and never passes through a float; and the
 * proposed/stated qualifier of an extracted value is always carried along.
 */
import type {
  EvidenceEntry,
  EvidenceFieldKey,
  EvidenceFieldStatus,
  EvidenceTable,
  EvidenceValue,
  EvidenceValueInput,
  UnknownReason,
} from "@/lib/api";
import { formatMoney } from "@/lib/format";

export const FIELD_KEYS: readonly EvidenceFieldKey[] = ["effective_date", "liability_cap", "notice_period"];

const FIELD_LABEL: Record<string, string> = {
  effective_date: "Effective date",
  liability_cap: "Liability cap",
  notice_period: "Notice period",
};
/** A field the app does not know yet is shown as sent. */
export const fieldLabel = (key: string): string => FIELD_LABEL[key] ?? key;

export const UNKNOWN_REASON_LABEL: Record<UnknownReason, string> = {
  clause_absent: "the file has no such clause",
  stated_undecided: "the file says it is not agreed",
};

export const FIELD_STATUS_LABEL: Record<EvidenceFieldStatus, string> = {
  single: "One value",
  conflict: "Sources disagree",
  unknown: "Unknown",
};

export const isUnknown = (value: EvidenceValue): value is Extract<EvidenceValue, { state: "unknown" }> =>
  value.state === "unknown";

/** "2026-06-15" → "15 June 2026", read as a calendar date (no time zone shift). */
export function formatIsoDate(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  const value = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return value.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

export const formatDays = (days: number): string => `${days} ${days === 1 ? "day" : "days"}`;

/** The value in words. Unknown is always spelled out, with its reason. */
export function formatValue(value: EvidenceValue): string {
  if (isUnknown(value)) {
    const reason = value.unknown_reason ? UNKNOWN_REASON_LABEL[value.unknown_reason] : null;
    return reason ? `Unknown: ${reason}` : "Unknown";
  }
  if ("date" in value) return value.date ? formatIsoDate(value.date) : "No value";
  if ("amount_minor" in value) {
    return value.amount_minor !== null && value.currency
      ? formatMoney({ amount_minor: value.amount_minor, currency: value.currency })
      : "No value";
  }
  if ("days" in value) return value.days !== null ? formatDays(value.days) : "No value";
  return "No value";
}

export function sameValue(a: EvidenceValue, b: EvidenceValue): boolean {
  if (isUnknown(a) || isUnknown(b)) return isUnknown(a) && isUnknown(b) && a.unknown_reason === b.unknown_reason;
  return formatValue(a) === formatValue(b);
}

/**
 * Rupees as typed ("4,000,000" or "4000000.50") → paise. Null when it is not an amount.
 * Works on the digits, so 0.1 + 0.2 style float errors cannot occur.
 */
export function rupeesToPaise(input: string): number | null {
  const cleaned = input.trim().replace(/^(INR|Rs\.?|₹)\s*/i, "").replace(/,/g, "");
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const paise = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0") || "0");
  return Number.isSafeInteger(paise) ? paise : null;
}

/** Paise → the text of an amount field: 400000000 → "4,000,000", 125000050 → "1,250,000.50". */
export function paiseToRupees(paise: number): string {
  const whole = Math.trunc(paise / 100).toLocaleString("en-US");
  const rest = paise % 100;
  return rest === 0 ? whole : `${whole}.${String(rest).padStart(2, "0")}`;
}

export function isCalendarDate(input: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toISOString().slice(0, 10) === input;
}

/** Whole days, zero allowed. Empty or anything else is not a number of days: it never becomes 0. */
export function parseDays(input: string): number | null {
  const trimmed = input.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  return Number(trimmed);
}

export type CorrectionDraft =
  | { known: true; field: EvidenceFieldKey; text: string }
  | { known: false; field: EvidenceFieldKey; reason: UnknownReason | "" };

/** What a correction form holds → the E3 `value` and `display_text`, or the reason it is not valid. */
export function buildCorrection(
  draft: CorrectionDraft,
): { ok: true; value: EvidenceValueInput; displayText: string } | { ok: false; error: string } {
  if (!draft.known) {
    if (draft.reason === "") return { ok: false, error: "Say why the value is unknown." };
    return {
      ok: true,
      value: { state: "unknown", unknown_reason: draft.reason },
      displayText: draft.reason === "clause_absent" ? "Unknown (clause absent)" : "Unknown (not agreed)",
    };
  }
  if (draft.field === "effective_date") {
    if (!isCalendarDate(draft.text)) return { ok: false, error: "Enter a full date." };
    return { ok: true, value: { state: "value", date: draft.text }, displayText: formatIsoDate(draft.text) };
  }
  if (draft.field === "liability_cap") {
    const paise = rupeesToPaise(draft.text);
    if (paise === null) return { ok: false, error: "Enter an amount in rupees, such as 4,000,000." };
    return {
      ok: true,
      value: { state: "value", amount_minor: paise, currency: "INR" },
      displayText: formatMoney({ amount_minor: paise, currency: "INR" }),
    };
  }
  const days = parseDays(draft.text);
  if (days === null) {
    return { ok: false, error: "Enter a whole number of days. If the period is not known, choose Unknown instead." };
  }
  return { ok: true, value: { state: "value", days }, displayText: formatDays(days) };
}

export interface EvidenceRow {
  entry: EvidenceEntry;
  fieldStatus: EvidenceFieldStatus;
  /** A later correction replaces this entry. It stays on record. */
  supersededBy: EvidenceEntry | null;
  /** The entry this correction replaces. */
  supersedes: EvidenceEntry | null;
  /** Why someone should look at it; empty when nothing stands out. */
  attention: string[];
  /** The latest of when it was added and when it was approved. */
  updatedAt: string;
  updatedBy: string;
}

export function buildRows(table: EvidenceTable): EvidenceRow[] {
  const all = table.fields.flatMap((field) => field.entries);
  const byId = new Map(all.map((entry) => [entry.id, entry]));
  const replacedBy = new Map(all.flatMap((entry) => (entry.supersedes_entry_id ? [[entry.supersedes_entry_id, entry] as const] : [])));
  return table.fields.flatMap((field) =>
    field.entries.map((entry): EvidenceRow => {
      const supersededBy = replacedBy.get(entry.id) ?? null;
      const attention: string[] = [];
      if (!supersededBy) {
        if (isUnknown(entry.value)) attention.push("The value is unknown");
        else if (field.status === "conflict") attention.push("Other sources give a different value");
        if (entry.source && !entry.source.is_latest) attention.push("Read from an older version of the file");
      }
      const approvedLater = entry.approval && entry.approval.approved_at > entry.created_at;
      return {
        entry,
        fieldStatus: field.status,
        supersededBy,
        supersedes: entry.supersedes_entry_id ? (byId.get(entry.supersedes_entry_id) ?? null) : null,
        attention,
        updatedAt: approvedLater && entry.approval ? entry.approval.approved_at : entry.created_at,
        updatedBy: approvedLater && entry.approval ? entry.approval.approved_by.display_name : entry.created_by.display_name,
      };
    }),
  );
}

/** From the first entry to the latest correction of it, oldest first. */
export function correctionChain(rows: readonly EvidenceRow[], entryId: string): EvidenceRow[] {
  const byId = new Map(rows.map((row) => [row.entry.id, row]));
  let first = byId.get(entryId);
  if (!first) return [];
  const seen = new Set<string>();
  while (first.supersedes && !seen.has(first.entry.id)) {
    seen.add(first.entry.id);
    const earlier = byId.get(first.supersedes.id);
    if (!earlier) break;
    first = earlier;
  }
  const chain: EvidenceRow[] = [];
  for (let at: EvidenceRow | undefined = first; at && !chain.includes(at); at = at.supersededBy ? byId.get(at.supersededBy.id) : undefined) {
    chain.push(at);
  }
  return chain;
}

export interface EvidenceStats {
  total: number;
  extracted: number;
  corrections: number;
  pending: number;
  approved: number;
  attention: number;
}

export function evidenceStats(rows: readonly EvidenceRow[]): EvidenceStats {
  const current = rows.filter((row) => !row.supersededBy);
  return {
    total: rows.length,
    extracted: rows.filter((row) => row.entry.kind === "extracted").length,
    corrections: rows.filter((row) => row.entry.kind === "correction").length,
    pending: current.filter((row) => !row.entry.approval).length,
    approved: rows.filter((row) => row.entry.approval).length,
    attention: current.filter((row) => row.attention.length > 0).length,
  };
}

export type EvidenceStatusFilter = "extracted" | "correction" | "current" | "superseded" | "attention";
export type ApprovalFilter = "approved" | "pending";

export interface EvidenceFilters {
  field?: string;
  status?: EvidenceStatusFilter;
  approval?: ApprovalFilter;
  /** A source file ID, or "none" for corrections. */
  source?: string;
  /** User ID of who added or approved it. */
  by?: string;
  /** YYYY-MM-DD, inclusive, in the reader's time zone. */
  from?: string;
  to?: string;
  q?: string;
}

const localDay = (iso: string): string => {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

export function filterRows(rows: readonly EvidenceRow[], filters: EvidenceFilters, sourceName: (entry: EvidenceEntry) => string): EvidenceRow[] {
  const q = filters.q?.trim().toLowerCase() ?? "";
  return rows.filter((row) => {
    const { entry } = row;
    if (filters.field && entry.field_key !== filters.field) return false;
    if (filters.status === "extracted" && entry.kind !== "extracted") return false;
    if (filters.status === "correction" && entry.kind !== "correction") return false;
    if (filters.status === "current" && row.supersededBy) return false;
    if (filters.status === "superseded" && !row.supersededBy) return false;
    if (filters.status === "attention" && row.attention.length === 0) return false;
    if (filters.approval === "approved" && !entry.approval) return false;
    if (filters.approval === "pending" && (entry.approval || row.supersededBy)) return false;
    if (filters.source === "none" ? entry.source !== null : filters.source && entry.source?.source_file_id !== filters.source) return false;
    if (filters.by && entry.created_by.id !== filters.by && entry.approval?.approved_by.id !== filters.by) return false;
    const day = localDay(row.updatedAt);
    if (filters.from && day < filters.from) return false;
    if (filters.to && day > filters.to) return false;
    if (q) {
      const haystack = [
        fieldLabel(entry.field_key),
        formatValue(entry.value),
        entry.display_text,
        entry.qualifier ?? "",
        entry.source?.quote ?? "",
        entry.note ?? "",
        sourceName(entry),
        entry.created_by.display_name,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}
