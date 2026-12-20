/**
 * Mock comments from VAIDH_DATABASE_SCHEMA_FINAL.md §6.3 (CMT-1 to CMT-4).
 * From the schema: branch, anchor revision, block, status, anchor status, who wrote CMT-1 to
 * CMT-3, the quoted passages, the reply link and the carried-over link. CMT-1's wording is the
 * example in API contracts CM2.
 * Illustrative: UUIDs, timestamps, the wording of CMT-2 to CMT-4, and the author of CMT-4
 * (taken to be the author of the comment it was carried from).
 */
import type { AnchorStatus, CommentQuote, CommentStatus, IsoTimestamp, Uuid } from "@/lib/api/types";
import { BR_ARJUN, BR_NISHA, B_LIAB, R2, R3, R5 } from "./documents";
import { DOC_AGR } from "./files";
import { CASE_ACQ, U_KABIR, U_MAYA, U_NISHA } from "./identity";

const id = (suffix: string): Uuid => `019b3c00-0000-7000-8000-00000000${suffix}`;

export const CMT_1 = id("0601");
export const CMT_2 = id("0602");
export const CMT_3 = id("0603");
export const CMT_4 = id("0604");

export interface CommentRecord {
  id: Uuid;
  case_id: Uuid;
  document_id: Uuid;
  branch_id: Uuid;
  anchor_revision_id: Uuid;
  block_id: Uuid;
  quote: CommentQuote | null;
  parent_comment_id: Uuid | null;
  body: string;
  status: CommentStatus;
  resolved_by: Uuid | null;
  resolved_at: IsoTimestamp | null;
  anchor_status: AnchorStatus;
  unresolved_since_revision_id: Uuid | null;
  carried_from_comment_id: Uuid | null;
  review_request_id: Uuid | null;
  author_id: Uuid;
  created_at: IsoTimestamp;
}

const LIAB = "The Seller's aggregate liability under this agreement shall not exceed ";

/** A quote selector with its offsets and up to 32 characters of context either side. */
function quoteIn(text: string, passage: string): CommentQuote {
  const start = text.indexOf(passage);
  return {
    text: passage,
    start,
    end: start + passage.length,
    prefix: text.slice(Math.max(0, start - 32), start),
    suffix: text.slice(start + passage.length, start + passage.length + 32),
  };
}

const comment = (
  cid: Uuid,
  branch_id: Uuid,
  anchor_revision_id: Uuid,
  author_id: Uuid,
  body: string,
  created_at: IsoTimestamp,
  extra: Partial<CommentRecord> = {},
): CommentRecord => ({
  id: cid,
  case_id: CASE_ACQ,
  document_id: DOC_AGR,
  branch_id,
  anchor_revision_id,
  block_id: B_LIAB,
  quote: null,
  parent_comment_id: null,
  body,
  status: "open",
  resolved_by: null,
  resolved_at: null,
  anchor_status: "attached",
  unresolved_since_revision_id: null,
  carried_from_comment_id: null,
  review_request_id: null,
  author_id,
  created_at,
  ...extra,
});

const fraud = quoteIn(`${LIAB}INR 4,000,000, excluding liability for fraud.`, "excluding liability for fraud");

export const commentSeeds: readonly CommentRecord[] = [
  comment(CMT_1, BR_ARJUN, R2, U_KABIR, "Please confirm this against the client's 19 June request.", "2026-06-21T08:10:00Z", {
    quote: quoteIn(`${LIAB}INR 4,000,000.`, "INR 4,000,000"),
  }),
  comment(CMT_2, BR_ARJUN, R2, U_MAYA, "Confirmed. The client's email of 19 June asks for a cap of INR 4,000,000.", "2026-06-21T09:02:00Z", {
    parent_comment_id: CMT_1,
  }),
  comment(CMT_3, BR_NISHA, R3, U_NISHA, "Is a carve-out for fraud acceptable to the Buyer? It was not in the first draft.", "2026-06-20T06:40:00Z", {
    quote: fraud,
  }),
  comment(CMT_4, BR_ARJUN, R5, U_NISHA, "Is a carve-out for fraud acceptable to the Buyer? It was not in the first draft.", "2026-06-22T07:00:00Z", {
    quote: fraud,
    carried_from_comment_id: CMT_3,
  }),
];
