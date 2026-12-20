// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { EvidenceEntry, EvidenceTable } from "@/lib/api/types";
import {
  buildCorrection,
  buildRows,
  correctionChain,
  evidenceStats,
  filterRows,
  formatValue,
  paiseToRupees,
  parseDays,
  rupeesToPaise,
} from "@/features/evidence/model";

const person = (name: string) => ({ id: name, display_name: name });
const entry = (id: string, over: Partial<EvidenceEntry>): EvidenceEntry => ({
  id,
  field_key: "liability_cap",
  kind: "extracted",
  value: { state: "value", amount_minor: 300_000_000, currency: "INR" },
  display_text: "INR 3,000,000",
  qualifier: "stated",
  source: { source_file_id: "f1", source_key: "SRC-AGREEMENT", revision_no: 1, is_latest: true, label: null, block_ordinal: 6, page: null, quote: "INR 3,000,000", quote_start: 70, quote_end: 83 },
  note: null,
  created_by: person("Maya"),
  supersedes_entry_id: null,
  approval: null,
  created_at: "2026-06-10T05:25:00Z",
  ...over,
});

describe("evidence values", () => {
  it("converts rupees to paise from the digits, not through a float", () => {
    expect(rupeesToPaise("4,000,000")).toBe(400_000_000);
    expect(rupeesToPaise("INR 4,000,000.5")).toBe(400_000_050);
    expect(rupeesToPaise("1250000.07")).toBe(125_000_007);
    expect(rupeesToPaise("0.29")).toBe(29);
    expect(rupeesToPaise("")).toBeNull();
    expect(rupeesToPaise("four million")).toBeNull();
    expect(rupeesToPaise("4,000,000.123")).toBeNull();
    expect(rupeesToPaise("-5")).toBeNull();
    expect(paiseToRupees(400_000_000)).toBe("4,000,000");
    expect(paiseToRupees(125_000_050)).toBe("1,250,000.50");
  });

  it("never turns an empty or unknown notice period into zero days", () => {
    expect(parseDays("")).toBeNull();
    expect(parseDays("unknown")).toBeNull();
    expect(parseDays("0")).toBe(0);
    expect(buildCorrection({ known: true, field: "notice_period", text: "" })).toMatchObject({ ok: false });
    expect(buildCorrection({ known: true, field: "notice_period", text: "0" })).toEqual({ ok: true, value: { state: "value", days: 0 }, displayText: "0 days" });
    expect(buildCorrection({ known: false, field: "notice_period", reason: "" })).toMatchObject({ ok: false });
    expect(buildCorrection({ known: false, field: "notice_period", reason: "stated_undecided" })).toEqual({
      ok: true,
      value: { state: "unknown", unknown_reason: "stated_undecided" },
      displayText: "Unknown (not agreed)",
    });
    expect(formatValue({ state: "unknown", unknown_reason: "clause_absent" })).toBe("Unknown: the file has no such clause");
    expect(formatValue({ state: "value", days: 0 })).toBe("0 days");
  });

  it("builds the value that belongs to the field", () => {
    expect(buildCorrection({ known: true, field: "liability_cap", text: "4,500,000" })).toEqual({
      ok: true,
      value: { state: "value", amount_minor: 450_000_000, currency: "INR" },
      displayText: "INR 4,500,000",
    });
    expect(buildCorrection({ known: true, field: "effective_date", text: "2026-07-01" })).toEqual({
      ok: true,
      value: { state: "value", date: "2026-07-01" },
      displayText: "1 July 2026",
    });
    expect(buildCorrection({ known: true, field: "effective_date", text: "2026-02-30" })).toMatchObject({ ok: false });
    expect(formatValue({ state: "value", date: "2026-06-15" })).toBe("15 June 2026");
    expect(formatValue({ state: "value", amount_minor: 300_000_000, currency: "INR" })).toBe("INR 3,000,000");
  });
});

describe("evidence rows", () => {
  const original = entry("e1", {});
  const correction = entry("e2", {
    kind: "correction",
    qualifier: null,
    source: null,
    note: "Board minute",
    supersedes_entry_id: "e1",
    created_by: person("Arjun"),
    value: { state: "value", amount_minor: 450_000_000, currency: "INR" },
    display_text: "INR 4,500,000",
    created_at: "2026-06-21T05:00:00Z",
    approval: { approved_by: person("Maya"), approved_at: "2026-06-22T05:00:00Z" },
  });
  const proposed = entry("e3", { qualifier: "proposed", value: { state: "value", amount_minor: 500_000_000, currency: "INR" }, source: { ...(original.source as NonNullable<EvidenceEntry["source"]>), source_file_id: "f2", is_latest: false, label: "Older version" } });
  const unknown = entry("e4", { field_key: "notice_period", value: { state: "unknown", unknown_reason: "clause_absent" }, display_text: "Unknown (clause absent)" });
  const table: EvidenceTable = {
    fields: [
      { field_key: "liability_cap", status: "conflict", entries: [original, proposed, correction] },
      { field_key: "notice_period", status: "unknown", entries: [unknown] },
    ],
  };
  const rows = buildRows(table);
  const name = (item: EvidenceEntry) => item.source?.source_key ?? "";

  it("keeps the original entry and links it to the correction that replaced it", () => {
    const first = rows.find((row) => row.entry.id === "e1");
    expect(first?.supersededBy?.id).toBe("e2");
    expect(first?.entry.value).toEqual({ state: "value", amount_minor: 300_000_000, currency: "INR" });
    expect(correctionChain(rows, "e2").map((row) => row.entry.id)).toEqual(["e1", "e2"]);
    expect(correctionChain(rows, "e1").map((row) => row.entry.id)).toEqual(["e1", "e2"]);
    const corrected = rows.find((row) => row.entry.id === "e2");
    expect([corrected?.updatedBy, corrected?.updatedAt]).toEqual(["Maya", "2026-06-22T05:00:00Z"]);
  });

  it("counts and flags what needs attention", () => {
    expect(evidenceStats(rows)).toEqual({ total: 4, extracted: 3, corrections: 1, pending: 2, approved: 1, attention: 3 });
    expect(rows.find((row) => row.entry.id === "e3")?.attention).toEqual([
      "Other sources give a different value",
      "Read from an older version of the file",
    ]);
    expect(rows.find((row) => row.entry.id === "e4")?.attention).toEqual(["The value is unknown"]);
    expect(rows.find((row) => row.entry.id === "e1")?.attention).toEqual([]);
  });

  it("filters by status, approval, source, person and text", () => {
    const idsOf = (filters: Parameters<typeof filterRows>[1]) => filterRows(rows, filters, name).map((row) => row.entry.id);
    expect(idsOf({ status: "correction" })).toEqual(["e2"]);
    expect(idsOf({ status: "superseded" })).toEqual(["e1"]);
    expect(idsOf({ approval: "approved" })).toEqual(["e2"]);
    expect(idsOf({ approval: "pending" })).toEqual(["e3", "e4"]);
    expect(idsOf({ source: "none" })).toEqual(["e2"]);
    expect(idsOf({ source: "f2" })).toEqual(["e3"]);
    expect(idsOf({ by: "Arjun" })).toEqual(["e2"]);
    expect(idsOf({ field: "notice_period" })).toEqual(["e4"]);
    expect(idsOf({ q: "board" })).toEqual(["e2"]);
    expect(idsOf({ q: "proposed" })).toEqual(["e3"]);
  });
});
