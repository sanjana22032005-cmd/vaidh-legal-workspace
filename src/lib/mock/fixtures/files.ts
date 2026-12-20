/**
 * Mock source files and documents from VAIDH_DATABASE_SCHEMA_FINAL.md §6.2 and §6.3.
 * From the schema: which files exist, their case, group, key, version, filename and folder,
 * and the quoted sentences (effective dates, liability caps, notice period) with their ordinals.
 * Illustrative: display names other than "Acquisition agreement", every other sentence,
 * UUIDs, upload dates and uploaders. File bytes and hashes are generated from this text.
 */
import type { IsoTimestamp, Uuid } from "@/lib/api/types";
import { CASE_ACQ, CASE_MAL, CASE_RES, U_ARJUN, U_LEENA, U_MAYA } from "./identity";

const id = (suffix: string): Uuid => `019b3c00-0000-7000-8000-00000000${suffix}`;

export const SF_AGR1 = id("0101");
export const SF_AGR2 = id("0102");
export const SF_TERMS = id("0103");
export const SF_NOTE = id("0104");
export const SF_DD = id("0105");
export const SF_AMD = id("0106");
export const SF_CLOSE = id("0107");
export const SF_ARA = id("0108");
export const SF_MAL = id("0109");
export const DOC_AGR = id("0201");
/** Evidence entries E1 and E4 (schema §6.2), referenced by the reference check's impact list. */
export const EV_E1 = id("0301");
export const EV_E4 = id("0304");

export const PDF = "application/pdf";
export const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export interface MockBlock {
  ordinal: number;
  page: number | null;
  heading_path: string | null;
  text: string;
  /** Mock-only: this block is a heading line. Not part of the API shape. */
  heading?: boolean;
}

export interface SourceSeed {
  id: Uuid;
  case_id: Uuid;
  source_group_id: Uuid;
  source_key: string | null;
  revision_no: number;
  replaces_file_id: Uuid | null;
  display_name: string;
  folder_path: string;
  original_filename: string;
  media_type: string;
  uploaded_by: Uuid;
  created_at: IsoTimestamp;
  blocks: MockBlock[];
}

export interface DocumentRecord {
  id: Uuid;
  case_id: Uuid;
  folder_path: string;
  title: string;
  origin_source_file_id: Uuid | null;
  created_by: Uuid;
  created_at: IsoTimestamp;
}

/** Title, opening paragraphs, then numbered sections: ordinals run in reading order from 0. */
function blocks(
  title: string,
  opening: string[],
  sections: [heading: string, ...paragraphs: string[]][],
  paged: boolean,
): MockBlock[] {
  const out: MockBlock[] = [];
  const page = paged ? 1 : null;
  const push = (text: string, heading_path: string | null, heading = false) =>
    out.push({ ordinal: out.length, page, heading_path, text, ...(heading ? { heading } : {}) });
  push(title, null, true);
  for (const text of opening) push(text, null);
  for (const [heading, ...paragraphs] of sections) {
    push(heading, heading, true);
    for (const text of paragraphs) push(text, heading);
  }
  return out;
}

const PARTIES =
  "This agreement is made between Sahyadri Components Private Limited (the Seller) and the Buyer named in Schedule 1.";
const RECITAL =
  "The Seller has agreed to sell, and the Buyer has agreed to buy, the business described in Schedule 2 on the terms set out below.";
const CONFIDENTIALITY =
  "Each party shall keep the terms of this agreement and all information received from the other party confidential, and shall not disclose them without prior written consent.";

export const sourceSeeds: readonly SourceSeed[] = [
  {
    id: SF_AGR1,
    case_id: CASE_ACQ,
    source_group_id: SF_AGR1,
    source_key: "SRC-AGREEMENT",
    revision_no: 1,
    replaces_file_id: null,
    display_name: "Acquisition agreement",
    folder_path: "Agreements",
    original_filename: "01_acquisition_agreement_v1.docx",
    media_type: DOCX,
    uploaded_by: U_MAYA,
    created_at: "2026-06-10T05:10:00Z",
    blocks: blocks(
      "Acquisition Agreement",
      [PARTIES, RECITAL],
      [
        ["1. Effective date", "This agreement takes effect on 15 June 2026."],
        [
          "2. Liability cap",
          "The Seller's aggregate liability under this agreement shall not exceed INR 3,000,000. This amount is subject to negotiation and partner review.",
        ],
        ["3. Confidentiality", CONFIDENTIALITY],
      ],
      false,
    ),
  },
  {
    id: SF_AGR2,
    case_id: CASE_ACQ,
    source_group_id: SF_AGR1,
    source_key: "SRC-AGREEMENT",
    revision_no: 2,
    replaces_file_id: SF_AGR1,
    display_name: "Acquisition agreement",
    folder_path: "Agreements",
    original_filename: "07_acquisition_agreement_v2.docx",
    media_type: DOCX,
    uploaded_by: U_ARJUN,
    created_at: "2026-06-19T09:45:00Z",
    blocks: blocks(
      "Acquisition Agreement",
      [PARTIES, RECITAL],
      [
        ["1. Effective date", "This agreement takes effect on 1 July 2026."],
        ["2. Confidentiality", CONFIDENTIALITY],
        [
          "3. Liability cap",
          "The Seller's aggregate liability under this agreement shall not exceed INR 4,000,000. This cap applies to all claims taken together.",
        ],
        [
          "4. Notice period",
          "Either party may terminate this agreement by giving at least 30 calendar days' written notice to the other party.",
        ],
      ],
      false,
    ),
  },
  {
    id: SF_TERMS,
    case_id: CASE_ACQ,
    source_group_id: SF_TERMS,
    source_key: "SRC-TERMS",
    revision_no: 1,
    replaces_file_id: null,
    display_name: "Commercial terms",
    folder_path: "Sources",
    original_filename: "02_commercial_terms.pdf",
    media_type: PDF,
    uploaded_by: U_MAYA,
    created_at: "2026-06-10T05:14:00Z",
    blocks: blocks(
      "Commercial Terms",
      [
        "This note records the commercial position of the business team for the Sahyadri acquisition.",
        "It is a working paper and does not amend the acquisition agreement.",
      ],
      [
        ["1. Effective date", "The business team proposes 1 July 2026 as the effective date."],
        ["2. Liability", "The business team proposes INR 5,000,000 as the Seller's liability cap."],
        ["3. Notice period", "No notice period has been agreed."],
      ],
      true,
    ),
  },
  {
    id: SF_NOTE,
    case_id: CASE_ACQ,
    source_group_id: SF_NOTE,
    source_key: "SRC-CLIENT-NOTE",
    revision_no: 1,
    replaces_file_id: null,
    display_name: "Bilingual client note",
    folder_path: "Sources",
    original_filename: "03_bilingual_client_note.docx",
    media_type: DOCX,
    uploaded_by: U_ARJUN,
    created_at: "2026-06-11T06:30:00Z",
    blocks: blocks(
      "Client Note",
      ["The client has asked that the agreement take effect from 1 July 2026."],
      [["Hindi", "ग्राहक चाहता है कि समझौता 1 जुलाई 2026 से लागू हो।"]],
      false,
    ),
  },
  {
    id: SF_DD,
    case_id: CASE_ACQ,
    source_group_id: SF_DD,
    source_key: "SRC-DILIGENCE",
    revision_no: 1,
    replaces_file_id: null,
    display_name: "Due diligence note",
    folder_path: "Sources",
    original_filename: "04_due_diligence_note.pdf",
    media_type: PDF,
    uploaded_by: U_ARJUN,
    created_at: "2026-06-11T06:42:00Z",
    blocks: blocks(
      "Due Diligence Note",
      ["This note summarises the points raised during due diligence on the Seller."],
      [
        [
          "1. Corporate records",
          "The Seller's statutory registers were inspected and found to be up to date.",
        ],
        [
          "2. Open points",
          "Two supplier contracts require consent before they can be assigned to the Buyer.",
        ],
      ],
      true,
    ),
  },
  {
    id: SF_AMD,
    case_id: CASE_ACQ,
    source_group_id: SF_AMD,
    source_key: "SRC-AMENDMENTS",
    revision_no: 1,
    replaces_file_id: null,
    display_name: "Requested amendments",
    folder_path: "Sources",
    original_filename: "05_requested_amendments.docx",
    media_type: DOCX,
    uploaded_by: U_ARJUN,
    created_at: "2026-06-19T08:20:00Z",
    blocks: blocks(
      "Requested Amendments",
      ["The client requests the following changes to the acquisition agreement."],
      [
        ["1. Liability cap", "Raise the Seller's liability cap to INR 4,000,000."],
        ["2. Notice period", "Add a notice period for termination."],
      ],
      false,
    ),
  },
  {
    id: SF_CLOSE,
    case_id: CASE_ACQ,
    source_group_id: SF_CLOSE,
    source_key: "SRC-CLOSING",
    revision_no: 1,
    replaces_file_id: null,
    display_name: "Closing checklist",
    folder_path: "Sources",
    original_filename: "06_closing_checklist.pdf",
    media_type: PDF,
    uploaded_by: U_MAYA,
    created_at: "2026-06-12T04:55:00Z",
    blocks: blocks(
      "Closing Checklist",
      ["Items to be completed before closing."],
      [
        ["1. Documents", "Signed acquisition agreement.", "Board resolutions of both parties."],
        ["2. Payments", "Confirmation of the purchase price transfer."],
      ],
      true,
    ),
  },
  {
    id: SF_ARA,
    case_id: CASE_RES,
    source_group_id: SF_ARA,
    source_key: "SRC-ARAVALI-BRIEF",
    revision_no: 1,
    replaces_file_id: null,
    display_name: "Aravali restricted dispute",
    folder_path: "Restricted",
    original_filename: "08_aravali_restricted_dispute.pdf",
    media_type: PDF,
    uploaded_by: U_MAYA,
    created_at: "2026-06-12T05:20:00Z",
    blocks: blocks(
      "Aravali Research: Dispute Brief",
      ["This brief is restricted to the members of this case."],
      [
        [
          "1. Background",
          "The dispute concerns the ownership of research results produced under a joint project.",
        ],
      ],
      true,
    ),
  },
  {
    id: SF_MAL,
    case_id: CASE_MAL,
    source_group_id: SF_MAL,
    source_key: "SRC-MALABAR-AGREEMENT",
    revision_no: 1,
    replaces_file_id: null,
    display_name: "Malabar supplier agreement",
    folder_path: "",
    original_filename: "09_malabar_supplier_agreement.docx",
    media_type: DOCX,
    uploaded_by: U_LEENA,
    created_at: "2026-06-12T07:05:00Z",
    blocks: blocks(
      "Supplier Agreement",
      ["This agreement is made between Malabar Trading and the Supplier named in Schedule 1."],
      [
        [
          "1. Supply",
          "The Supplier shall supply the goods listed in Schedule 2 on the agreed delivery dates.",
        ],
      ],
      false,
    ),
  },
];

export const documentSeeds: readonly DocumentRecord[] = [
  {
    id: DOC_AGR,
    case_id: CASE_ACQ,
    folder_path: "Drafts",
    title: "Acquisition agreement (working draft)",
    origin_source_file_id: SF_AGR1,
    created_by: U_MAYA,
    created_at: "2026-06-15T05:00:00Z",
  },
];

/** Where evidence entries point (schema §6.2). The evidence stage adds the entries themselves. */
export const evidenceLocators: readonly {
  id: Uuid;
  source_file_id: Uuid;
  block_ordinal: number;
}[] = [
  { id: EV_E1, source_file_id: SF_AGR1, block_ordinal: 4 },
  { id: EV_E4, source_file_id: SF_AGR1, block_ordinal: 6 },
];
