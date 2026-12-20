// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import {
  CASE_ACQ,
  CASE_RES,
  MOCK_PASSWORD,
  SF_AGR1,
  SF_AGR2,
  SF_ARA,
  SF_TERMS,
} from "@/lib/mock/fixtures";
import { mockApi, resetMockState } from "@/lib/mock/backend";
import { buildDocx } from "@/lib/mock/backend/sample-files";

async function signIn(email: string) {
  await mockApi.auth.login({ email, password: MOCK_PASSWORD });
}

async function codeOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError)
      return { status: error.status, code: error.code, details: error.details };
    throw error;
  }
  throw new Error("expected the call to fail");
}

function docx(name: string, paragraphs: string[]): File {
  const bytes = buildDocx(
    paragraphs.map((text, ordinal) => ({ ordinal, page: null, heading_path: null, text })),
  );
  return new File([bytes as BlobPart], name);
}

const meta = { folder_path: "Sources", display_name: "Side letter" };

describe("mock workspace and sources follow the contracts", () => {
  beforeEach(() => resetMockState({ latencyMs: 0 }));

  it("lists only the latest version of each file, with its version count", async () => {
    await signIn("nisha@mehtarao.example");
    const { sources, documents } = await mockApi.workspace.get(CASE_ACQ);
    const agreement = sources.find((s) => s.source_key === "SRC-AGREEMENT");
    expect(agreement?.id).toBe(SF_AGR2);
    expect(agreement?.revision_count).toBe(2);
    expect(sources.some((s) => s.id === SF_AGR1)).toBe(false);
    expect(sources).toHaveLength(6);
    expect(documents).toHaveLength(1);
  });

  it("labels a replaced version Older version by derivation", async () => {
    await signIn("nisha@mehtarao.example");
    const { versions } = await mockApi.sources.versions(CASE_ACQ, SF_AGR1);
    expect(versions.map((v) => [v.revision_no, v.is_latest, v.label])).toEqual([
      [2, true, null],
      [1, false, "Older version"],
    ]);
  });

  it("gives a non-member the same 404 for a restricted file as for a missing one", async () => {
    await signIn("nisha@mehtarao.example");
    const restricted = await codeOf(mockApi.sources.content(CASE_RES, SF_ARA, "inline"));
    const crossCase = await codeOf(mockApi.sources.content(CASE_ACQ, SF_ARA, "inline"));
    const missing = await codeOf(
      mockApi.sources.content(CASE_ACQ, "019b3c00-0000-7000-8000-00000000ffff", "inline"),
    );
    expect(restricted).toMatchObject({ status: 404, code: "not_found" });
    expect(crossCase).toEqual(restricted);
    expect(missing).toEqual(restricted);
  });

  it("refuses an upload from a reviewer, naming case.upload", async () => {
    await signIn("kabir@reviewer.example");
    const denied = await codeOf(
      mockApi.sources.upload(
        CASE_ACQ,
        { file: docx("a.docx", ["x"]), metadata: meta },
        { idempotencyKey: "k1" },
      ),
    );
    expect(denied).toMatchObject({ status: 403, code: "permission_denied" });
    expect(denied.details).toEqual({ required_permission: "case.upload" });
  });

  it("accepts a DOCX, parses its text and replays the same Idempotency-Key", async () => {
    await signIn("arjun@mehtarao.example");
    const input = {
      file: docx("side_letter.docx", ["First paragraph.", "Second paragraph."]),
      metadata: meta,
    };
    const first = await mockApi.sources.upload(CASE_ACQ, input, { idempotencyKey: "k1" });
    const replay = await mockApi.sources.upload(CASE_ACQ, input, { idempotencyKey: "k1" });
    expect(first.parse).toEqual({ blocks: 2, pages: null });
    expect(replay.source_file.id).toBe(first.source_file.id);
    expect((await mockApi.workspace.get(CASE_ACQ)).sources).toHaveLength(7);

    const reuse = await codeOf(
      mockApi.sources.upload(
        CASE_ACQ,
        { ...input, metadata: { ...meta, display_name: "Other" } },
        { idempotencyKey: "k1" },
      ),
    );
    expect(reuse).toMatchObject({ status: 422, code: "idempotency_key_reuse" });
  });

  it("rejects other file types and a name already used in the folder", async () => {
    await signIn("arjun@mehtarao.example");
    const text = await codeOf(
      mockApi.sources.upload(
        CASE_ACQ,
        { file: new File(["hello"], "notes.txt"), metadata: meta },
        { idempotencyKey: "k1" },
      ),
    );
    expect(text).toMatchObject({ status: 415, code: "unsupported_media_type" });
    const fake = await codeOf(
      mockApi.sources.upload(
        CASE_ACQ,
        { file: new File(["hello"], "notes.pdf"), metadata: meta },
        { idempotencyKey: "k2" },
      ),
    );
    expect(fake).toMatchObject({ status: 415, code: "unsupported_media_type" });
    const clash = await codeOf(
      mockApi.sources.upload(
        CASE_ACQ,
        {
          file: docx("x.docx", ["x"]),
          metadata: { folder_path: "Sources", display_name: "Commercial terms" },
        },
        { idempotencyKey: "k3" },
      ),
    );
    expect(clash).toMatchObject({ status: 409, code: "name_conflict" });
  });

  it("only lets the latest version be replaced", async () => {
    await signIn("arjun@mehtarao.example");
    const stale = await codeOf(
      mockApi.sources.replace(
        CASE_ACQ,
        SF_AGR1,
        { file: docx("v3.docx", ["x"]), metadata: { replaces_file_id: SF_AGR1 } },
        { idempotencyKey: "k1" },
      ),
    );
    expect(stale).toMatchObject({ status: 409, code: "stale_replace_target" });
    expect(stale.details).toEqual({ latest_file_id: SF_AGR2 });

    const ok = await mockApi.sources.replace(
      CASE_ACQ,
      SF_AGR1,
      { file: docx("v3.docx", ["x"]), metadata: { replaces_file_id: SF_AGR2 } },
      { idempotencyKey: "k2" },
    );
    expect(ok.source_file.revision_no).toBe(3);
    expect(ok.previous.label).toBe("Older version");
  });

  it("treats a moved but unchanged clause as valid and a changed one as needing review", async () => {
    await signIn("nisha@mehtarao.example");
    const check = await mockApi.sources.referenceCheck(CASE_ACQ, SF_AGR2, SF_AGR1);
    const byFrom = new Map(check.mappings.map((m) => [m.from_ordinal, m]));
    expect(byFrom.get(8)).toMatchObject({ to_ordinal: 6, match: "exact", verdict: "valid" });
    expect(byFrom.get(6)).toMatchObject({
      to_ordinal: 8,
      match: "similar",
      verdict: "needs_review",
    });
    expect(check.unmatched_new).toEqual([{ ordinal: 10, heading: "4. Notice period" }]);
    expect(check.impact.entries_to_review).toHaveLength(2);
  });

  it("searches inside the case only and marks hits in older versions", async () => {
    await signIn("nisha@mehtarao.example");
    const hits = await mockApi.workspace.search(CASE_ACQ, { q: "INR 3,000,000" });
    expect(hits.items).toHaveLength(1);
    expect(hits.items[0]).toMatchObject({
      kind: "source",
      source_file_id: SF_AGR1,
      block_ordinal: 6,
      label: "Older version",
    });
    const [start, end] = hits.items[0]?.highlights[0] ?? [0, 0];
    expect(hits.items[0]?.snippet.slice(start, end)).toBe("INR 3,000,000");
    expect((await mockApi.workspace.search(CASE_ACQ, { q: "Aravali" })).items).toHaveLength(0);
    expect(await codeOf(mockApi.workspace.search(CASE_ACQ, { q: "a" }))).toMatchObject({
      status: 422,
    });
  });

  it("serves a generated PDF for a seeded PDF file", async () => {
    await signIn("nisha@mehtarao.example");
    const content = await mockApi.sources.content(CASE_ACQ, SF_TERMS, "inline");
    expect(content.media_type).toBe("application/pdf");
    expect(await content.blob.slice(0, 5).text()).toBe("%PDF-");
    expect(await codeOf(mockApi.sources.content(CASE_ACQ, SF_AGR2, "inline"))).toMatchObject({
      status: 400,
    });
  });
});
