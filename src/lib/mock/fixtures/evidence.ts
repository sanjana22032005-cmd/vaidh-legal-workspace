/**
 * Mock evidence entries from VAIDH_DATABASE_SCHEMA_FINAL.md §6.2 (E1, E2, E4, E5, E7, E8, E10).
 * From the schema: which file each finding comes from, its field, value, qualifier and
 * locator, and Arjun's correction E10 with its note. The extracted entries are produced by
 * running the mock's port of the extractor over the sample files, so they carry exactly the
 * quote and offsets a real run would. E3, E6 and E9 (acquisition agreement, version 2) are
 * left out on purpose: running extraction on that file creates them.
 * Illustrative: UUIDs, timestamps and who ran the two seeded extractions.
 */
import type { EvidenceFieldKey, EvidenceQualifier, IsoTimestamp, UnknownReason, Uuid } from "@/lib/api/types";
import { EV_E1, EV_E4, SF_AGR1, SF_TERMS } from "./files";
import { CASE_ACQ, U_ARJUN, U_MAYA } from "./identity";

const id = (suffix: string): Uuid => `019b3c00-0000-7000-8000-00000000${suffix}`;

export const EV_E2 = id("0302");
export const EV_E5 = id("0305");
export const EV_E7 = id("0307");
export const EV_E8 = id("0308");
export const EV_E10 = id("0310");

export interface EvidenceRecord {
  id: Uuid;
  case_id: Uuid;
  field_key: EvidenceFieldKey;
  kind: "extracted" | "correction";
  value_state: "value" | "unknown";
  value_date: string | null;
  /** Paise. */
  value_amount_minor: number | null;
  value_currency: string | null;
  value_days: number | null;
  unknown_reason: UnknownReason | null;
  display_text: string;
  qualifier: EvidenceQualifier | null;
  source_file_id: Uuid | null;
  block_ordinal: number | null;
  quote: string | null;
  quote_start: number | null;
  quote_end: number | null;
  extractor_version: string | null;
  note: string | null;
  created_by: Uuid;
  supersedes_entry_id: Uuid | null;
  approved_by: Uuid | null;
  approved_at: IsoTimestamp | null;
  approval_revoked_at: IsoTimestamp | null;
  approval_revoked_by: Uuid | null;
  created_at: IsoTimestamp;
}

/** Extractions that have already been run in the sample case, with the schema's entry IDs. */
export const extractionSeeds: readonly {
  source_file_id: Uuid;
  created_by: Uuid;
  created_at: IsoTimestamp;
  ids: Record<EvidenceFieldKey, Uuid>;
}[] = [
  {
    source_file_id: SF_AGR1,
    created_by: U_MAYA,
    created_at: "2026-06-10T05:25:00Z",
    ids: { effective_date: EV_E1, liability_cap: EV_E4, notice_period: EV_E7 },
  },
  {
    source_file_id: SF_TERMS,
    created_by: U_MAYA,
    created_at: "2026-06-10T05:31:00Z",
    ids: { effective_date: EV_E2, liability_cap: EV_E5, notice_period: EV_E8 },
  },
];

/** E10: Arjun's correction. A second supplier of INR 4,000,000; not approved. */
export const correctionSeeds: readonly EvidenceRecord[] = [
  {
    id: EV_E10,
    case_id: CASE_ACQ,
    field_key: "liability_cap",
    kind: "correction",
    value_state: "value",
    value_date: null,
    value_amount_minor: 400_000_000,
    value_currency: "INR",
    value_days: null,
    unknown_reason: null,
    display_text: "INR 4,000,000",
    qualifier: null,
    source_file_id: null,
    block_ordinal: null,
    quote: null,
    quote_start: null,
    quote_end: null,
    extractor_version: null,
    note: "Client change request of 19 June",
    created_by: U_ARJUN,
    supersedes_entry_id: null,
    approved_by: null,
    approved_at: null,
    approval_revoked_at: null,
    approval_revoked_by: null,
    created_at: "2026-06-19T10:05:00Z",
  },
];
