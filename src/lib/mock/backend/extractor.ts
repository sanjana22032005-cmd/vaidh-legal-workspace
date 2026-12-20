/**
 * Mock only: a port of the backend's deterministic, rule-based extractors
 * (files/evidence_extractor.py in docs/specs/BACKEND_REFERENCE_STAGE5_6.md), so E2 on the
 * sample files returns what the FastAPI backend would. No model is involved and nothing is
 * guessed: an undecided or absent notice period is "unknown", never 0.
 */
import type { EvidenceFieldKey, EvidenceQualifier, UnknownReason } from "@/lib/api/types";

export const EXTRACTOR_VERSION = "1.0.0";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const DATE_RE = () => new RegExp(`\\b(\\d{1,2})\\s+(${MONTHS.join("|")})\\s+(\\d{4})\\b`, "gi");
const INR_RE = () => /\bINR\s+([\d,]+(?:\.\d{1,2})?)\b/gi;
const DAYS_RE = () => /\b(\d+)\s+(?:calendar\s+)?days?\b/gi;
const UNDECIDED_NOTICE_RE =
  /no\s+notice\s+period\s+has\s+been\s+agreed|notice\s+period\s+(?:is\s+)?(?:not\s+agreed|undecided|to\s+be\s+determined)/i;

export interface ExtractedCandidate {
  field_key: EvidenceFieldKey;
  value_state: "value" | "unknown";
  display_text: string;
  qualifier: EvidenceQualifier;
  value_date: string | null;
  value_amount_minor: number | null;
  value_currency: string | null;
  value_days: number | null;
  unknown_reason: UnknownReason | null;
  block_ordinal: number | null;
  quote: string | null;
  quote_start: number | null;
  quote_end: number | null;
}

const EMPTY = {
  value_date: null,
  value_amount_minor: null,
  value_currency: null,
  value_days: null,
  unknown_reason: null,
} as const;

/** "3,000,000.50" → 300000050, without passing through a float. */
function toMinor(raw: string): number | null {
  const [whole = "", fraction = ""] = raw.replace(/,/g, "").split(".");
  if (!/^\d+$/.test(whole) || !/^\d{0,2}$/.test(fraction)) return null;
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, "0") || "0");
  return Number.isSafeInteger(minor) ? minor : null;
}

function isoDate(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function extractEvidence(
  blocks: readonly { ordinal: number; text: string; heading_path: string | null }[],
): ExtractedCandidate[] {
  const candidates: ExtractedCandidate[] = [];
  let foundNotice = false;

  for (const block of blocks) {
    const { ordinal, text } = block;
    const low = text.toLowerCase();
    const qualifier: EvidenceQualifier = `${block.heading_path ?? ""} ${text}`.toLowerCase().includes("propos")
      ? "proposed"
      : "stated";
    const located = (match: RegExpExecArray) => ({
      block_ordinal: ordinal,
      quote: match[0],
      quote_start: match.index,
      quote_end: match.index + match[0].length,
    });

    const isMetaDate = low.includes("source issued") || low.includes("prepared by");
    if (!isMetaDate && (low.includes("effective date") || low.includes("takes effect"))) {
      for (const match of text.matchAll(DATE_RE())) {
        const date = isoDate(Number(match[3]), MONTHS.indexOf((match[2] ?? "").toLowerCase()) + 1, Number(match[1]));
        if (!date) continue;
        candidates.push({ ...EMPTY, field_key: "effective_date", value_state: "value", value_date: date, display_text: match[0], qualifier, ...located(match) });
      }
    }

    if (low.includes("liability")) {
      for (const match of text.matchAll(INR_RE())) {
        const amount = toMinor(match[1] ?? "");
        if (amount === null) continue;
        candidates.push({ ...EMPTY, field_key: "liability_cap", value_state: "value", value_amount_minor: amount, value_currency: "INR", display_text: `INR ${match[1]}`, qualifier, ...located(match) });
      }
    }

    const undecided = UNDECIDED_NOTICE_RE.exec(text);
    if (undecided) {
      foundNotice = true;
      candidates.push({ ...EMPTY, field_key: "notice_period", value_state: "unknown", unknown_reason: "stated_undecided", display_text: "Unknown (not agreed)", qualifier: "stated", ...located(undecided) });
    } else if (low.includes("notice")) {
      for (const match of text.matchAll(DAYS_RE())) {
        foundNotice = true;
        const days = Number(match[1]);
        candidates.push({ ...EMPTY, field_key: "notice_period", value_state: "value", value_days: days, display_text: `${days} days`, qualifier, ...located(match) });
      }
    }
  }

  if (!foundNotice) {
    candidates.push({ ...EMPTY, field_key: "notice_period", value_state: "unknown", unknown_reason: "clause_absent", display_text: "Unknown (clause absent)", qualifier: "stated", block_ordinal: null, quote: null, quote_start: null, quote_end: null });
  }
  return candidates;
}
