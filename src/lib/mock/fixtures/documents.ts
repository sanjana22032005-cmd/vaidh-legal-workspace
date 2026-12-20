/**
 * Mock revisions, branches and edit ops from VAIDH_DATABASE_SCHEMA_FINAL.md §6.3.
 * From the schema: R1–R5 (number, kind, branch, author, note, parents), the three branches
 * with their heads and version counters, OP-1 to OP-3 with the INR 4,000,000 / INR 3,500,000
 * conflict on the liability sentence, and the liability wordings of R1–R5.
 * Illustrative: UUIDs, timestamps, the wording of Maya's confidentiality edit (OP-2) and of
 * Nisha's drafting note. Content hashes are computed from the content, so they do not match
 * the schema's abbreviated ones.
 */
import type { Block, EditChange, IsoTimestamp, OpConflict, RevisionKind, Uuid, WorkingBlock } from "@/lib/api/types";
import { DOC_AGR, SF_AGR1, sourceSeeds } from "./files";
import { CASE_ACQ, U_ARJUN, U_MAYA, U_NISHA } from "./identity";

const id = (suffix: string): Uuid => `019b3c00-0000-7000-8000-00000000${suffix}`;

export const R1 = id("0401");
export const R2 = id("0402");
export const R3 = id("0403");
export const R4 = id("0404");
export const R5 = id("0405");
export const BR_MAIN = id("0411");
export const BR_ARJUN = id("0412");
export const BR_NISHA = id("0413");
export const OP_1 = id("0421");
export const OP_2 = id("0422");
export const OP_3 = id("0423");
const C_ARJUN_1 = id("0431");
const C_MAYA_1 = id("0432");
const C_NISHA_1 = id("0433");
/** Block IDs follow the ordinal of the imported file's blocks. */
const blockId = (ordinal: number): Uuid => id(`05${String(ordinal).padStart(2, "0")}`);
/** The liability sentence. One ID through R1–R5. */
export const B_LIAB = blockId(6);
export const B_CONF = blockId(8);
export const B_NOTE = id("0550");

export interface RevisionRecord {
  id: Uuid;
  case_id: Uuid;
  document_id: Uuid;
  revision_no: number;
  kind: RevisionKind;
  branch_name: string;
  author_id: Uuid;
  change_note: string;
  parent_revision_id: Uuid | null;
  merge_parent_revision_id: Uuid | null;
  restored_from_revision_id: Uuid | null;
  content: Block[];
  /** Filled in when first read. */
  content_hash: string;
  created_at: IsoTimestamp;
}

export interface BranchRecord {
  id: Uuid;
  case_id: Uuid;
  document_id: Uuid;
  name: string;
  is_default: boolean;
  created_from_revision_id: Uuid;
  head_revision_id: Uuid;
  head_version: number;
  working_content: WorkingBlock[];
  working_version: number;
  saved_version: number;
  created_by: Uuid;
  created_at: IsoTimestamp;
}

export interface EditOpRecord {
  case_id: Uuid;
  document_id: Uuid;
  branch_id: Uuid;
  client_id: Uuid;
  op_id: Uuid;
  origin: "client" | "conflict_resolution";
  author_id: Uuid;
  base_version: number;
  applied_version: number | null;
  status: "applied" | "conflicted" | "resolved";
  changes: EditChange[];
  applied_block_ids: Uuid[];
  conflicts: OpConflict[];
  resolution: "kept_theirs" | "kept_yours" | "custom" | null;
  created_at: IsoTimestamp;
}

const paragraph = (block_id: Uuid, text: string): Block => ({
  block_id,
  type: "paragraph",
  level: null,
  list: null,
  lang: null,
  runs: [{ text, bold: false, italic: false }],
});

const imported: Block[] = (sourceSeeds.find((seed) => seed.id === SF_AGR1)?.blocks ?? []).map((block) =>
  block.heading
    ? {
        block_id: blockId(block.ordinal),
        type: "heading",
        level: block.ordinal === 0 ? 1 : 2,
        list: null,
        lang: null,
        runs: [{ text: block.text, bold: false, italic: false }],
      }
    : paragraph(blockId(block.ordinal), block.text),
);

const LIAB = "The Seller's aggregate liability under this agreement shall not exceed ";
const liab = (rest: string) => paragraph(B_LIAB, LIAB + rest);
const withBlock = (content: Block[], block: Block): Block[] =>
  content.map((item) => (item.block_id === block.block_id ? block : item));
const after = (content: Block[], anchor: Uuid, block: Block): Block[] =>
  content.flatMap((item) => (item.block_id === anchor ? [item, block] : [item]));
const at = (content: Block[], rev: (block: Block) => number): WorkingBlock[] =>
  content.map((block) => ({ ...block, rev: rev(block) }));

const r1 = imported;
const r2 = withBlock(r1, liab("INR 4,000,000."));
const r3 = after(
  withBlock(r1, liab("INR 4,000,000, excluding liability for fraud.")),
  B_LIAB,
  paragraph(B_NOTE, "Drafting note: the notice peroid for claims under this clause is still to be agreed."),
);
const noteFixed = paragraph(B_NOTE, "Drafting note: the notice period for claims under this clause is still to be agreed.");
const r4 = withBlock(r3, noteFixed);
const r5 = r4;

const CONF_EDIT = paragraph(
  B_CONF,
  "Each party shall keep the terms of this agreement and all information received from the other party confidential for three years after completion, and shall not disclose them without prior written consent.",
);

const revision = (
  rid: Uuid,
  revision_no: number,
  kind: RevisionKind,
  branch_name: string,
  author_id: Uuid,
  change_note: string,
  parent_revision_id: Uuid | null,
  merge_parent_revision_id: Uuid | null,
  content: Block[],
  created_at: IsoTimestamp,
): RevisionRecord => ({
  id: rid,
  case_id: CASE_ACQ,
  document_id: DOC_AGR,
  revision_no,
  kind,
  branch_name,
  author_id,
  change_note,
  parent_revision_id,
  merge_parent_revision_id,
  restored_from_revision_id: null,
  content,
  content_hash: "",
  created_at,
});

export const revisionSeeds: readonly RevisionRecord[] = [
  revision(R1, 1, "import", "main", U_MAYA, "Imported from 01_acquisition_agreement_v1.docx", null, null, r1, "2027-06-15T05:00:00Z"),
  revision(R2, 2, "checkpoint", "arjun-liability-cap", U_ARJUN, "Liability cap to INR 4,000,000", R1, null, r2, "2027-06-19T10:30:00Z"),
  revision(R3, 3, "checkpoint", "nisha-liability-wording", U_NISHA, "Fraud carve-out; drafting note on notice", R1, null, r3, "2027-06-20T06:15:00Z"),
  revision(R4, 4, "checkpoint", "nisha-liability-wording", U_NISHA, "Fix typo in drafting note", R3, null, r4, "2027-06-22T05:40:00Z"),
  revision(R5, 5, "merge", "arjun-liability-cap", U_MAYA, "Merge nisha-liability-wording into arjun-liability-cap", R2, R4, r5, "2027-06-22T07:00:00Z"),
];

const branch = (
  bid: Uuid,
  name: string,
  head_revision_id: Uuid,
  head_version: number,
  working_content: WorkingBlock[],
  working_version: number,
  saved_version: number,
  created_by: Uuid,
  created_at: IsoTimestamp,
): BranchRecord => ({
  id: bid,
  case_id: CASE_ACQ,
  document_id: DOC_AGR,
  name,
  is_default: name === "main",
  created_from_revision_id: R1,
  head_revision_id,
  head_version,
  working_content,
  working_version,
  saved_version,
  created_by,
  created_at,
});

const mainWorking = at(withBlock(withBlock(r1, liab("INR 4,000,000.")), CONF_EDIT), (block) =>
  block.block_id === B_LIAB ? 2 : block.block_id === B_CONF ? 3 : 1,
);

export const branchSeeds: readonly BranchRecord[] = [
  // main: 3 / 1, so it has changes that are not in a saved version.
  branch(BR_MAIN, "main", R1, 1, mainWorking, 3, 1, U_MAYA, "2027-06-15T05:00:00Z"),
  branch(BR_ARJUN, "arjun-liability-cap", R5, 3, at(r5, (b) => (b.block_id === B_LIAB || b.block_id === B_NOTE ? 5 : 1)), 5, 5, U_ARJUN, "2027-06-19T09:50:00Z"),
  branch(BR_NISHA, "nisha-liability-wording", R4, 3, at(r4, (b) => (b.block_id === B_NOTE ? 4 : b.block_id === B_LIAB ? 2 : 1)), 4, 4, U_NISHA, "2027-06-20T05:30:00Z"),
];

const op = (
  op_id: Uuid,
  client_id: Uuid,
  author_id: Uuid,
  base_version: number,
  applied_version: number | null,
  block: Block,
  conflicts: OpConflict[],
  created_at: IsoTimestamp,
): EditOpRecord => ({
  case_id: CASE_ACQ,
  document_id: DOC_AGR,
  branch_id: BR_MAIN,
  client_id,
  op_id,
  origin: "client",
  author_id,
  base_version,
  applied_version,
  status: conflicts.length > 0 ? "conflicted" : "applied",
  changes: [{ block_id: block.block_id, action: "update", base_rev: 1, block }],
  applied_block_ids: conflicts.length > 0 ? [] : [block.block_id],
  conflicts,
  resolution: null,
  created_at,
});

/** The offline scenario on main: Nisha's INR 3,500,000 arrives after Arjun's INR 4,000,000. */
export const editOpSeeds: readonly EditOpRecord[] = [
  op(OP_1, C_ARJUN_1, U_ARJUN, 1, 2, liab("INR 4,000,000."), [], "2027-06-23T05:05:00Z"),
  op(OP_2, C_MAYA_1, U_MAYA, 2, 3, CONF_EDIT, [], "2027-06-23T05:20:00Z"),
  op(
    OP_3,
    C_NISHA_1,
    U_NISHA,
    1,
    null,
    liab("INR 3,500,000."),
    [{ block_id: B_LIAB, reason: "block_changed", theirs: { ...liab("INR 4,000,000."), rev: 2 }, yours: liab("INR 3,500,000.") }],
    "2027-06-23T06:10:00Z",
  ),
];
