// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import type { EvidenceEntry, EvidenceTable } from "@/lib/api/types";
import { CASE_ACQ, CASE_RES, EV_E1, EV_E4, EV_E10, EV_E7, MOCK_PASSWORD, SF_AGR1, SF_AGR2, SF_ARA, SF_TERMS } from "@/lib/mock/fixtures";
import { mockApi, resetMockState } from "@/lib/mock/backend";
import { extractEvidence } from "@/lib/mock/backend/extractor";

let counter = 0;
const key = () => `ev-key-${++counter}`;
const signIn = (email: string) => mockApi.auth.login({ email, password: MOCK_PASSWORD });
const asMaya = () => signIn("maya@mehtarao.example");
const asArjun = () => signIn("arjun@mehtarao.example");
const asKabir = () => signIn("kabir@reviewer.example");
const asLeena = () => signIn("leena@iyermenon.example");

async function codeOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return { status: error.status, code: error.code, details: error.details };
    throw error;
  }
  throw new Error("expected the call to fail");
}

const field = (table: EvidenceTable, key: string) => {
  const found = table.fields.find((item) => item.field_key === key);
  if (!found) throw new Error(`no ${key}`);
  return found;
};
const entry = (table: EvidenceTable, id: string): EvidenceEntry => {
  const found = table.fields.flatMap((item) => item.entries).find((item) => item.id === id);
  if (!found) throw new Error(`no entry ${id}`);
  return found;
};

describe("evidence (E1–E5)", () => {
  beforeEach(() => resetMockState({ latencyMs: 0 }));

  it("E1 lists every supplier per field with conflict and unknown shown as such", async () => {
    await asKabir();
    const table = await mockApi.evidence.table(CASE_ACQ);
    expect(table.fields.map((item) => [item.field_key, item.status, item.entries.length])).toEqual([
      ["effective_date", "conflict", 2],
      ["liability_cap", "conflict", 3],
      ["notice_period", "unknown", 2],
    ]);
    const e1 = entry(table, EV_E1);
    expect(e1.value).toEqual({ state: "value", date: "2026-06-15" });
    expect(e1.source).toMatchObject({ source_file_id: SF_AGR1, block_ordinal: 4, quote: "15 June 2026", is_latest: false, label: "Older version" });
  });

  it("stores the liability cap in paise and keeps proposed apart from stated", async () => {
    await asArjun();
    const table = await mockApi.evidence.table(CASE_ACQ);
    expect(entry(table, EV_E4)).toMatchObject({ value: { state: "value", amount_minor: 300_000_000, currency: "INR" }, qualifier: "stated" });
    const proposed = field(table, "liability_cap").entries.find((item) => item.source?.source_file_id === SF_TERMS);
    expect(proposed).toMatchObject({ value: { amount_minor: 500_000_000, currency: "INR" }, qualifier: "proposed", display_text: "INR 5,000,000" });
    const date = field(table, "effective_date").entries.find((item) => item.source?.source_file_id === SF_TERMS);
    expect(date?.qualifier).toBe("proposed");
  });

  it("an unknown notice period is unknown with its reason, never zero days", async () => {
    await asArjun();
    const table = await mockApi.evidence.table(CASE_ACQ);
    const absent = entry(table, EV_E7);
    expect(absent.value).toEqual({ state: "unknown", unknown_reason: "clause_absent" });
    expect(absent.value).not.toHaveProperty("days");
    expect(absent.source).toMatchObject({ block_ordinal: null, quote: null });
    const undecided = field(table, "notice_period").entries.find((item) => item.source?.source_file_id === SF_TERMS);
    expect(undecided?.value).toEqual({ state: "unknown", unknown_reason: "stated_undecided" });
    expect(undecided?.source?.quote).toBe("No notice period has been agreed");
  });

  it("the extractor reads paise exactly, a real zero-day notice as 0, and skips impossible dates", () => {
    const found = extractEvidence([
      { ordinal: 0, heading_path: null, text: "The liability cap is INR 1,250,000.50 in total." },
      { ordinal: 1, heading_path: null, text: "Notice of 0 days is required." },
      { ordinal: 2, heading_path: "Proposal", text: "This agreement takes effect on 31 February 2026 or 1 March 2026." },
    ]);
    expect(found.find((item) => item.field_key === "liability_cap")?.value_amount_minor).toBe(125_000_050);
    expect(found.find((item) => item.field_key === "notice_period")).toMatchObject({ value_state: "value", value_days: 0, unknown_reason: null });
    const dates = found.filter((item) => item.field_key === "effective_date");
    expect(dates.map((item) => [item.value_date, item.qualifier])).toEqual([["2026-03-01", "proposed"]]);
  });

  it("E2 returns the created entries, and a second run on the same file creates nothing", async () => {
    await asArjun();
    const first = await mockApi.evidence.extract(CASE_ACQ, SF_AGR2);
    expect(first.already_present).toBe(0);
    expect(first.created.map((item) => [item.field_key, item.display_text, item.qualifier, item.source?.block_ordinal])).toEqual([
      ["effective_date", "1 July 2026", "stated", 4],
      ["liability_cap", "INR 4,000,000", "stated", 8],
      ["notice_period", "30 days", "stated", 10],
    ]);
    expect(first.created[2]?.value).toEqual({ state: "value", days: 30 });
    const again = await mockApi.evidence.extract(CASE_ACQ, SF_AGR2);
    expect(again).toEqual({ created: [], already_present: 3 });
    const seeded = await mockApi.evidence.extract(CASE_ACQ, SF_AGR1);
    expect(seeded).toEqual({ created: [], already_present: 3 });
    const table = await mockApi.evidence.table(CASE_ACQ);
    expect(table.fields.flatMap((item) => item.entries)).toHaveLength(10);
    // With a 30-day value now known, the notice period is no longer "unknown".
    expect(field(table, "notice_period").status).toBe("single");
  });

  it("E2 needs evidence.correct and a file of this case", async () => {
    await asKabir();
    expect(await codeOf(mockApi.evidence.extract(CASE_ACQ, SF_AGR2))).toMatchObject({ status: 403, details: { required_permission: "evidence.correct" } });
    await asMaya();
    expect(await codeOf(mockApi.evidence.extract(CASE_ACQ, SF_ARA))).toMatchObject({ status: 404, code: "not_found" });
  });

  it("E3 adds a correction beside the extracted entry, which stays as it was", async () => {
    await asArjun();
    const before = entry(await mockApi.evidence.table(CASE_ACQ), EV_E4);
    const body = {
      field_key: "liability_cap" as const,
      value: { state: "value" as const, amount_minor: 450_000_000, currency: "inr" },
      display_text: "INR 4,500,000",
      note: "Board minute of 21 June",
      supersedes_entry_id: EV_E4,
    };
    const k = key();
    const created = await mockApi.evidence.correct(CASE_ACQ, body, { idempotencyKey: k });
    expect(created).toMatchObject({ kind: "correction", qualifier: null, source: null, approval: null, supersedes_entry_id: EV_E4, note: "Board minute of 21 June" });
    expect(created.value).toEqual({ state: "value", amount_minor: 450_000_000, currency: "INR" });
    // The same action retried returns the same entry.
    expect((await mockApi.evidence.correct(CASE_ACQ, body, { idempotencyKey: k })).id).toBe(created.id);
    const table = await mockApi.evidence.table(CASE_ACQ);
    expect(entry(table, EV_E4)).toEqual(before);
    expect(field(table, "liability_cap").entries).toHaveLength(4);
    // An entry can be superseded once.
    expect(await codeOf(mockApi.evidence.correct(CASE_ACQ, body, { idempotencyKey: key() }))).toMatchObject({
      status: 409,
      code: "name_conflict",
      details: { current_entry_id: created.id },
    });
  });

  it("E3 refuses a value that does not fit the field, an unknown without a reason, and an empty note", async () => {
    await asArjun();
    const send = (body: unknown) => codeOf(mockApi.evidence.correct(CASE_ACQ, body as never, { idempotencyKey: key() }));
    const base = { display_text: "x", note: "why", supersedes_entry_id: null };
    expect(await send({ ...base, field_key: "notice_period", value: { state: "value", amount_minor: 1, currency: "INR" } })).toMatchObject({ status: 422 });
    expect(await send({ ...base, field_key: "notice_period", value: { state: "value", days: -1 } })).toMatchObject({ status: 422 });
    expect(await send({ ...base, field_key: "notice_period", value: { state: "unknown" } })).toMatchObject({ status: 422 });
    expect(await send({ ...base, field_key: "effective_date", value: { state: "value", date: "2026-02-31" } })).toMatchObject({ status: 422 });
    expect(await send({ ...base, note: "  ", field_key: "notice_period", value: { state: "value", days: 30 } })).toMatchObject({ status: 422 });
    const zero = await mockApi.evidence.correct(
      CASE_ACQ,
      { ...base, field_key: "notice_period", value: { state: "value", days: 0 }, display_text: "0 days" },
      { idempotencyKey: key() },
    );
    expect(zero.value).toEqual({ state: "value", days: 0 });
    const unknown = await mockApi.evidence.correct(
      CASE_ACQ,
      { ...base, field_key: "notice_period", value: { state: "unknown", unknown_reason: "stated_undecided" }, display_text: "Unknown" },
      { idempotencyKey: key() },
    );
    expect(unknown.value).toEqual({ state: "unknown", unknown_reason: "stated_undecided" });
  });

  it("reviewers cannot correct, editors cannot approve or revoke", async () => {
    await asKabir();
    const body = { field_key: "notice_period" as const, value: { state: "value" as const, days: 30 }, display_text: "30 days", note: "n", supersedes_entry_id: null };
    expect(await codeOf(mockApi.evidence.correct(CASE_ACQ, body, { idempotencyKey: key() }))).toMatchObject({ status: 403, details: { required_permission: "evidence.correct" } });
    expect(await codeOf(mockApi.evidence.approve(CASE_ACQ, EV_E10))).toMatchObject({ status: 403, details: { required_permission: "evidence.approve" } });
    await asArjun();
    expect(await codeOf(mockApi.evidence.approve(CASE_ACQ, EV_E10))).toMatchObject({ status: 403, details: { required_permission: "evidence.approve" } });
    expect(await codeOf(mockApi.evidence.revokeApproval(CASE_ACQ, EV_E10))).toMatchObject({ status: 403 });
  });

  it("a partner approves one entry only, and can withdraw the approval", async () => {
    await asMaya();
    const approved = await mockApi.evidence.approve(CASE_ACQ, EV_E10);
    expect(approved.approval?.approved_by.display_name).toBe("Maya Sen");
    const table = await mockApi.evidence.table(CASE_ACQ);
    expect(field(table, "liability_cap").entries.filter((item) => item.approval).map((item) => item.id)).toEqual([EV_E10]);
    expect(await codeOf(mockApi.evidence.approve(CASE_ACQ, EV_E10))).toMatchObject({ status: 409, code: "state_transition_invalid" });
    const revoked = await mockApi.evidence.revokeApproval(CASE_ACQ, EV_E10);
    expect(revoked.approval).toBeNull();
    expect(await codeOf(mockApi.evidence.revokeApproval(CASE_ACQ, EV_E10))).toMatchObject({ status: 409, code: "state_transition_invalid" });
    expect(await codeOf(mockApi.evidence.revokeApproval(CASE_ACQ, EV_E4))).toMatchObject({ status: 409, code: "state_transition_invalid" });
  });

  it("someone outside the case gets the same not found for every evidence call", async () => {
    await asLeena();
    const notFound = { status: 404, code: "not_found" };
    expect(await codeOf(mockApi.evidence.table(CASE_ACQ))).toMatchObject(notFound);
    expect(await codeOf(mockApi.evidence.extract(CASE_ACQ, SF_AGR2))).toMatchObject(notFound);
    expect(await codeOf(mockApi.evidence.approve(CASE_ACQ, EV_E10))).toMatchObject(notFound);
    await asKabir();
    expect(await codeOf(mockApi.evidence.table(CASE_RES))).toMatchObject(notFound);
  });
});
