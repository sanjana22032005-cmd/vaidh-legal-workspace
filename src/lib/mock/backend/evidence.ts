/**
 * Evidence (E1–E5), mirroring files/evidence_service.py. Extracted values, lawyers'
 * corrections and the partner's approval stay separate: a correction never alters an
 * extracted entry, and approving one entry never approves another with the same value.
 */
import type { EvidenceApi } from "@/lib/api/contract";
import type { EvidenceEntry, EvidenceFieldKey, EvidenceFieldStatus, EvidenceValue, Uuid } from "@/lib/api/types";
import { uuid } from "@/lib/ids";
import type { EvidenceRecord } from "../fixtures";
import { idempotent, isUuid, notFound, requireCase, userRef } from "./access";
import { EXTRACTOR_VERSION, extractEvidence } from "./extractor";
import { isLatest } from "./files";
import { delay, fail, getState, mockNow, requireCsrf } from "./state";

const FIELD_ORDER: readonly EvidenceFieldKey[] = ["effective_date", "liability_cap", "notice_period"];
const UNKNOWN_REASONS = ["clause_absent", "stated_undecided"];

function valueOf(record: EvidenceRecord): EvidenceValue {
  if (record.value_state === "unknown") return { state: "unknown", unknown_reason: record.unknown_reason };
  if (record.field_key === "effective_date") return { state: "value", date: record.value_date };
  if (record.field_key === "liability_cap") {
    return { state: "value", amount_minor: record.value_amount_minor, currency: record.value_currency };
  }
  return { state: "value", days: record.value_days };
}

function signature(record: EvidenceRecord): string {
  return JSON.stringify(valueOf(record));
}

function toEntry(record: EvidenceRecord): EvidenceEntry {
  const file =
    record.kind === "extracted" && record.source_file_id
      ? getState().sources.find((source) => source.id === record.source_file_id && source.case_id === record.case_id)
      : undefined;
  const latest = file ? isLatest(file) : true;
  const approved = record.approved_by !== null && record.approved_at !== null && record.approval_revoked_at === null;
  return {
    id: record.id,
    field_key: record.field_key,
    kind: record.kind,
    value: valueOf(record),
    display_text: record.display_text,
    qualifier: record.qualifier,
    source: file
      ? {
          source_file_id: file.id,
          source_key: file.source_key,
          revision_no: file.revision_no,
          is_latest: latest,
          label: latest ? null : "Older version",
          block_ordinal: record.block_ordinal,
          page: file.blocks.find((block) => block.ordinal === record.block_ordinal)?.page ?? null,
          quote: record.quote,
          quote_start: record.quote_start,
          quote_end: record.quote_end,
        }
      : null,
    note: record.note,
    created_by: userRef(record.created_by),
    supersedes_entry_id: record.supersedes_entry_id,
    approval:
      approved && record.approved_by && record.approved_at
        ? { approved_by: userRef(record.approved_by), approved_at: record.approved_at }
        : null,
    created_at: record.created_at,
  };
}

function findEntry(caseId: Uuid, entryId: Uuid): EvidenceRecord {
  const record = isUuid(entryId)
    ? getState().evidence.find((entry) => entry.id === entryId && entry.case_id === caseId)
    : undefined;
  return record ?? notFound();
}

const isInt = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value);

export const mockEvidenceApi: EvidenceApi = {
  async table(caseId, options) {
    await delay(options?.signal);
    requireCase(caseId, "case.read");
    const entries = getState()
      .evidence.filter((entry) => entry.case_id === caseId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    const superseded = new Set(entries.flatMap((entry) => (entry.supersedes_entry_id ? [entry.supersedes_entry_id] : [])));
    return {
      fields: FIELD_ORDER.flatMap((field_key) => {
        const ofField = entries.filter((entry) => entry.field_key === field_key);
        if (ofField.length === 0) return [];
        // Only current entries with a known value decide the status; unknown never counts as a value.
        const known = new Set(
          ofField.filter((entry) => !superseded.has(entry.id) && entry.value_state === "value").map(signature),
        );
        const status: EvidenceFieldStatus = known.size === 0 ? "unknown" : known.size > 1 ? "conflict" : "single";
        return [{ field_key, status, entries: ofField.map(toEntry) }];
      }),
    };
  },

  async extract(caseId, sourceFileId, options) {
    await delay(options?.signal);
    const { user } = requireCase(caseId, "evidence.correct");
    requireCsrf();
    if (typeof sourceFileId !== "string" || !isUuid(sourceFileId)) {
      fail(422, "validation_error", "source_file_id must be a UUID.");
    }
    const state = getState();
    const file = state.sources.find((source) => source.id === sourceFileId && source.case_id === caseId) ?? notFound();
    const created: EvidenceRecord[] = [];
    let alreadyPresent = 0;
    for (const candidate of extractEvidence(file.blocks)) {
      // One row per locator: the same file version, field, extractor version, block and offset.
      const exists = state.evidence.some(
        (entry) =>
          entry.kind === "extracted" &&
          entry.source_file_id === file.id &&
          entry.field_key === candidate.field_key &&
          entry.extractor_version === EXTRACTOR_VERSION &&
          entry.block_ordinal === candidate.block_ordinal &&
          entry.quote_start === candidate.quote_start,
      );
      if (exists) {
        alreadyPresent++;
        continue;
      }
      const record: EvidenceRecord = {
        ...candidate,
        id: uuid(),
        case_id: caseId,
        kind: "extracted",
        source_file_id: file.id,
        extractor_version: EXTRACTOR_VERSION,
        note: null,
        created_by: user.id,
        supersedes_entry_id: null,
        approved_by: null,
        approved_at: null,
        approval_revoked_at: null,
        approval_revoked_by: null,
        created_at: mockNow(),
      };
      state.evidence.push(record);
      created.push(record);
    }
    return { created: created.map(toEntry), already_present: alreadyPresent };
  },

  async correct(caseId, body, options) {
    await delay(options.signal);
    const { user } = requireCase(caseId, "evidence.correct");
    requireCsrf();
    return idempotent(user.id, options.idempotencyKey, JSON.stringify(["evidence.correction", caseId, body]), async () => {
      const invalid = (message: string): never => fail(422, "validation_error", message);
      if (!FIELD_ORDER.includes(body.field_key)) invalid("Unknown field_key.");
      const displayText = typeof body.display_text === "string" ? body.display_text.trim() : "";
      const note = typeof body.note === "string" ? body.note.trim() : "";
      if (displayText.length < 1 || displayText.length > 200) invalid("display_text must be 1 to 200 characters.");
      if (note.length < 1 || note.length > 2000) invalid("A note of 1 to 2000 characters is required.");

      const value = body.value as Record<string, unknown>;
      const has = (key: string) => value[key] !== undefined && value[key] !== null;
      const record: EvidenceRecord = {
        id: uuid(),
        case_id: caseId,
        field_key: body.field_key,
        kind: "correction",
        value_state: "value",
        value_date: null,
        value_amount_minor: null,
        value_currency: null,
        value_days: null,
        unknown_reason: null,
        display_text: displayText,
        qualifier: null,
        source_file_id: null,
        block_ordinal: null,
        quote: null,
        quote_start: null,
        quote_end: null,
        extractor_version: null,
        note,
        created_by: user.id,
        supersedes_entry_id: body.supersedes_entry_id ?? null,
        approved_by: null,
        approved_at: null,
        approval_revoked_at: null,
        approval_revoked_by: null,
        created_at: "",
      };
      if (value["state"] === "unknown") {
        const reason = value["unknown_reason"];
        if (reason !== "clause_absent" && reason !== "stated_undecided") {
          invalid("unknown_reason is required when state is 'unknown'.");
        }
        record.value_state = "unknown";
        record.unknown_reason = UNKNOWN_REASONS.includes(reason as string) ? (reason as EvidenceRecord["unknown_reason"]) : null;
      } else if (value["state"] !== "value") {
        invalid("value.state must be 'value' or 'unknown'.");
      } else if (body.field_key === "effective_date") {
        const date = value["date"];
        if (typeof date !== "string" || has("amount_minor") || has("currency") || has("days")) {
          invalid("effective_date requires only 'date'.");
        }
        const parsed = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date as string);
        const check = parsed ? new Date(Date.UTC(Number(parsed[1]), Number(parsed[2]) - 1, Number(parsed[3]))) : null;
        if (!check || check.toISOString().slice(0, 10) !== date) invalid("date must be a calendar date (YYYY-MM-DD).");
        record.value_date = date as string;
      } else if (body.field_key === "liability_cap") {
        const currency = value["currency"];
        if (!isInt(value["amount_minor"]) || typeof currency !== "string" || currency.length !== 3 || has("date") || has("days")) {
          invalid("liability_cap requires 'amount_minor' and 'currency'.");
        }
        record.value_amount_minor = value["amount_minor"] as number;
        record.value_currency = (currency as string).toUpperCase();
      } else {
        const days = value["days"];
        if (!isInt(days) || days < 0 || has("date") || has("amount_minor") || has("currency")) {
          invalid("notice_period requires only 'days'.");
        }
        record.value_days = days as number;
      }

      const state = getState();
      if (record.supersedes_entry_id !== null) {
        const targetId = record.supersedes_entry_id;
        const target = isUuid(targetId)
          ? state.evidence.find((entry) => entry.id === targetId && entry.case_id === caseId && entry.field_key === body.field_key)
          : undefined;
        if (!target) notFound();
        const already = state.evidence.find((entry) => entry.supersedes_entry_id === targetId);
        if (already) {
          fail(409, "name_conflict", "That entry has already been superseded.", { current_entry_id: already.id });
        }
      }
      record.created_at = mockNow();
      state.evidence.push(record);
      return toEntry(record);
    });
  },

  async approve(caseId, entryId, options) {
    await delay(options?.signal);
    const { user } = requireCase(caseId, "evidence.approve");
    requireCsrf();
    const record = findEntry(caseId, entryId);
    // As in the backend: an entry that was ever approved cannot be approved a second time.
    if (record.approved_at !== null) {
      fail(409, "state_transition_invalid", "This evidence entry has already been approved.");
    }
    record.approved_by = user.id;
    record.approved_at = mockNow();
    return toEntry(record);
  },

  async revokeApproval(caseId, entryId, options) {
    await delay(options?.signal);
    const { user } = requireCase(caseId, "evidence.approve");
    requireCsrf();
    const record = findEntry(caseId, entryId);
    if (record.approved_at === null || record.approval_revoked_at !== null) {
      fail(409, "state_transition_invalid", "This evidence entry does not have an active approval to revoke.");
    }
    record.approval_revoked_at = mockNow();
    record.approval_revoked_by = user.id;
    return toEntry(record);
  },
};
