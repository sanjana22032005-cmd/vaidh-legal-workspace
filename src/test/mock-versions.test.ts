// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import type { Block, EditOp } from "@/lib/api/types";
import {
  B_CONF,
  B_LIAB,
  B_NOTE,
  BR_ARJUN,
  BR_MAIN,
  BR_NISHA,
  CASE_ACQ,
  CASE_RES,
  CMT_1,
  CMT_2,
  CMT_4,
  DOC_AGR,
  MOCK_PASSWORD,
  R1,
  R2,
  R3,
  R4,
  R5,
} from "@/lib/mock/fixtures";
import { mockApi, resetMockState } from "@/lib/mock/backend";
import { diffRevisions, wordDiff } from "@/lib/mock/backend/diff";
import { blockText } from "@/lib/sync/blocks";

const MAIN = { caseId: CASE_ACQ, documentId: DOC_AGR, branchId: BR_MAIN };
const ARJUN = { ...MAIN, branchId: BR_ARJUN };
const NISHA = { ...MAIN, branchId: BR_NISHA };
const MISSING = "99999999-9999-4999-8999-999999999999";
let counter = 0;
const key = () => `key-${++counter}`;
const opId = () => `22222222-2222-4222-8222-${String(++counter).padStart(12, "0")}`;

async function signIn(email: string) {
  await mockApi.auth.login({ email, password: MOCK_PASSWORD });
}
const asArjun = () => signIn("arjun@mehtarao.example");
const asKabir = () => signIn("kabir@reviewer.example");

async function codeOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return { status: error.status, code: error.code, details: error.details };
    throw error;
  }
  throw new Error("expected the call to fail");
}

const para = (block_id: string, text: string): Block => ({
  block_id,
  type: "paragraph",
  level: null,
  list: null,
  lang: null,
  runs: [{ text, bold: false, italic: false }],
});

const op = (base_version: number, changes: EditOp["changes"]): EditOp => ({
  client_id: "11111111-1111-4111-8111-111111111111",
  op_id: opId(),
  base_version,
  changes,
});

describe("version history (D3, D4, D5)", () => {
  beforeEach(() => resetMockState({ latencyMs: 0 }));

  it("lists every saved version across branches, newest first, and says which branch each is the latest of", async () => {
    await asKabir();
    const { items, next_cursor } = await mockApi.documents.versions(CASE_ACQ, DOC_AGR);
    expect(items.map((i) => i.revision.revision_no)).toEqual([5, 4, 3, 2, 1]);
    expect(next_cursor).toBeNull();
    expect(items.map((i) => i.is_head_of)).toEqual([[BR_ARJUN], [BR_NISHA], [], [], [BR_MAIN]]);
    const merge = items[0]?.revision;
    expect(merge).toMatchObject({ kind: "merge", parent_revision_id: R2, merge_parent_revision_id: R4, author: { display_name: "Maya Sen" } });
  });

  it("gives one branch's own history as the first-parent chain from its head", async () => {
    await asArjun();
    const ids = async (branch_id: string) =>
      (await mockApi.documents.versions(CASE_ACQ, DOC_AGR, { branch_id })).items.map((i) => i.revision.id);
    expect(await ids(BR_ARJUN)).toEqual([R5, R2, R1]);
    expect(await ids(BR_NISHA)).toEqual([R4, R3, R1]);
    expect(await ids(BR_MAIN)).toEqual([R1]);
    expect(await codeOf(mockApi.documents.versions(CASE_ACQ, DOC_AGR, { branch_id: MISSING }))).toMatchObject({ status: 404 });
  });

  it("filters by kind and pages with a cursor", async () => {
    await asArjun();
    const checkpoints = await mockApi.documents.versions(CASE_ACQ, DOC_AGR, { kind: "checkpoint" });
    expect(checkpoints.items.map((i) => i.revision.revision_no)).toEqual([4, 3, 2]);
    const first = await mockApi.documents.versions(CASE_ACQ, DOC_AGR, { limit: 2 });
    expect(first.items.map((i) => i.revision.revision_no)).toEqual([5, 4]);
    expect(first.next_cursor).not.toBeNull();
    const rest = await mockApi.documents.versions(CASE_ACQ, DOC_AGR, { limit: 2, cursor: first.next_cursor ?? "" });
    expect(rest.items.map((i) => i.revision.revision_no)).toEqual([3, 2]);
    expect(await codeOf(mockApi.documents.versions(CASE_ACQ, DOC_AGR, { limit: 500 }))).toMatchObject({ status: 422 });
  });

  it("opens a saved version with its full text, and never one from another case", async () => {
    await asArjun();
    const r2 = await mockApi.documents.revision(CASE_ACQ, DOC_AGR, R2);
    expect(r2.revision_no).toBe(2);
    expect(blockText(r2.content.find((b) => b.block_id === B_LIAB) as Block)).toContain("INR 4,000,000.");
    expect(await codeOf(mockApi.documents.revision(CASE_RES, DOC_AGR, R2))).toMatchObject({ status: 404, code: "not_found" });
    expect(await codeOf(mockApi.documents.revision(CASE_ACQ, DOC_AGR, MISSING))).toMatchObject({ status: 404 });
  });

  it("exports a saved version as a DOCX with the version's hash", async () => {
    await asKabir();
    const file = await mockApi.documents.exportRevision(CASE_ACQ, DOC_AGR, R5);
    const bytes = new Uint8Array(await file.blob.arrayBuffer());
    expect([bytes[0], bytes[1]]).toEqual([0x50, 0x4b]); // a zip container
    expect(file.media_type).toContain("wordprocessingml");
    expect(file.revision_hash).toBe((await mockApi.documents.revision(CASE_ACQ, DOC_AGR, R5)).content_hash);
  });
});

describe("comparing two saved versions (X1)", () => {
  beforeEach(() => resetMockState({ latencyMs: 0 }));

  it("shows the liability cap change between version 1 and version 2 word by word", async () => {
    await asKabir();
    const diff = await mockApi.documents.diff(CASE_ACQ, DOC_AGR, { from: R1, to: R2 });
    expect(diff.summary).toMatchObject({ added: 0, deleted: 0, modified: 1, moved: 0 });
    expect(diff.changes).toHaveLength(1);
    const change = diff.changes[0];
    expect(change).toMatchObject({ block_id: B_LIAB, change: "modified" });
    expect(change?.word_diff?.filter((w) => w.op !== "equal")).toEqual([
      { op: "delete", text: expect.stringContaining("3,000,000") },
      { op: "insert", text: expect.stringContaining("4,000,000") },
    ]);
    expect(change?.clause_heading).toBeTruthy();
  });

  it("counts the added drafting note between version 2 and version 5", async () => {
    await asKabir();
    const diff = await mockApi.documents.diff(CASE_ACQ, DOC_AGR, { from: R2, to: R5 });
    expect(diff.summary).toMatchObject({ added: 1, modified: 1, deleted: 0 });
    expect(diff.changes.find((c) => c.change === "added")?.block_id).toBe(B_NOTE);
  });

  it("refuses to compare a version with itself or with a version of nothing", async () => {
    await asArjun();
    expect(await codeOf(mockApi.documents.diff(CASE_ACQ, DOC_AGR, { from: R1, to: R1 }))).toMatchObject({ status: 422 });
    expect(await codeOf(mockApi.documents.diff(CASE_ACQ, DOC_AGR, { from: R1, to: MISSING }))).toMatchObject({ status: 404 });
  });

  it("reports a clause that moved without being edited as moved, not as deleted plus added", () => {
    const a = para("a", "One");
    const b = para("b", "Two");
    const c = para("c", "Three");
    const { summary, changes } = diffRevisions([a, b, c], [c, a, b]);
    expect(summary).toEqual({ added: 0, deleted: 0, modified: 0, moved: 1, unchanged: 2 });
    expect(changes).toEqual([expect.objectContaining({ block_id: "c", change: "moved", moved: { from_index: 2, to_index: 0 } })]);
  });

  it("puts a word diff back together into both texts", () => {
    const before = "shall not exceed INR 3,000,000. This amount is subject to review.";
    const after = "shall not exceed INR 4,000,000.";
    const ops = wordDiff(before, after);
    expect(ops.filter((o) => o.op !== "insert").map((o) => o.text).join("")).toBe(before);
    expect(ops.filter((o) => o.op !== "delete").map((o) => o.text).join("")).toBe(after);
  });
});

describe("branches from a saved version (B2)", () => {
  beforeEach(() => resetMockState({ latencyMs: 0 }));

  it("starts a branch from a saved version without creating a version or touching the source branch", async () => {
    await asArjun();
    const created = await mockApi.branches.create(CASE_ACQ, DOC_AGR, { name: "arjun-notice-period", from_revision_id: R4 }, { idempotencyKey: key() });
    expect(created).toMatchObject({
      name: "arjun-notice-period",
      is_default: false,
      created_from_revision_id: R4,
      head_revision_id: R4,
      head_version: 1,
      dirty: false,
      created_by: { display_name: "Arjun Rao" },
    });
    const copy = await mockApi.branches.workingCopy({ ...MAIN, branchId: created.id });
    expect(copy.blocks.map((b) => b.block_id)).toEqual((await mockApi.documents.revision(CASE_ACQ, DOC_AGR, R4)).content.map((b) => b.block_id));
    expect((await mockApi.documents.versions(CASE_ACQ, DOC_AGR)).items).toHaveLength(5);
    expect((await mockApi.branches.get(NISHA)).head_revision_id).toBe(R4);
    expect((await mockApi.branches.list(CASE_ACQ, DOC_AGR)).items).toHaveLength(4);
  });

  it("creates the branch once when the same request is sent twice", async () => {
    await asArjun();
    const options = { idempotencyKey: key() };
    const body = { name: "retry-me", from_revision_id: R1 };
    const first = await mockApi.branches.create(CASE_ACQ, DOC_AGR, body, options);
    const again = await mockApi.branches.create(CASE_ACQ, DOC_AGR, body, options);
    expect(again.id).toBe(first.id);
    expect((await mockApi.branches.list(CASE_ACQ, DOC_AGR)).items).toHaveLength(4);
  });

  it("refuses a name already used in the draft, an empty name and a version of another draft", async () => {
    await asArjun();
    const create = (name: string, from = R1) =>
      codeOf(mockApi.branches.create(CASE_ACQ, DOC_AGR, { name, from_revision_id: from }, { idempotencyKey: key() }));
    expect(await create("Main")).toMatchObject({ status: 409, code: "name_conflict" });
    expect(await create("   ")).toMatchObject({ status: 422, code: "validation_error" });
    expect(await create("x".repeat(121))).toMatchObject({ status: 422 });
    expect(await create("fine", MISSING)).toMatchObject({ status: 404, code: "not_found" });
  });

  it("does not let a reviewer create a branch or restore a version, naming doc.edit", async () => {
    await asKabir();
    const denied = { status: 403, code: "permission_denied", details: { required_permission: "doc.edit" } };
    expect(await codeOf(mockApi.branches.create(CASE_ACQ, DOC_AGR, { name: "kabir", from_revision_id: R1 }, { idempotencyKey: key() }))).toMatchObject(denied);
    expect(await codeOf(mockApi.branches.restore(ARJUN, { source_revision_id: R2, expected_head_version: 3 }, { idempotencyKey: key() }))).toMatchObject(denied);
    expect((await mockApi.branches.list(CASE_ACQ, DOC_AGR)).items).toHaveLength(3);
  });

  it("answers someone outside the case with a 404 for every version and branch call", async () => {
    await signIn("leena@iyermenon.example");
    const notFound = { status: 404, code: "not_found" };
    expect(await codeOf(mockApi.documents.versions(CASE_ACQ, DOC_AGR))).toMatchObject(notFound);
    expect(await codeOf(mockApi.documents.diff(CASE_ACQ, DOC_AGR, { from: R1, to: R2 }))).toMatchObject(notFound);
    expect(await codeOf(mockApi.documents.exportRevision(CASE_ACQ, DOC_AGR, R1))).toMatchObject(notFound);
    expect(await codeOf(mockApi.branches.create(CASE_ACQ, DOC_AGR, { name: "x", from_revision_id: R1 }, { idempotencyKey: key() }))).toMatchObject(notFound);
    expect(await codeOf(mockApi.comments.list(ARJUN))).toMatchObject(notFound);
  });
});

describe("restoring an earlier version (RS1)", () => {
  beforeEach(() => resetMockState({ latencyMs: 0 }));

  it("adds a new version with the earlier text and leaves every earlier version unchanged", async () => {
    await asArjun();
    const before = (await mockApi.documents.versions(CASE_ACQ, DOC_AGR)).items.map((i) => [i.revision.id, i.revision.content_hash]);
    const result = await mockApi.branches.restore(
      ARJUN,
      { source_revision_id: R2, expected_head_version: 3, change_note: "Restore the version before the fraud carve-out" },
      { idempotencyKey: key() },
    );
    expect(result.revision).toMatchObject({
      revision_no: 6,
      kind: "restore",
      branch_name: "arjun-liability-cap",
      parent_revision_id: R5,
      restored_from_revision_id: R2,
      change_note: "Restore the version before the fraud carve-out",
    });
    expect(result.restored_from_revision_id).toBe(R2);
    expect(result.branch).toMatchObject({ head_revision_id: result.revision.id, head_version: 4, dirty: false });
    expect(result.revision.content_hash).toBe((await mockApi.documents.revision(CASE_ACQ, DOC_AGR, R2)).content_hash);

    const copy = await mockApi.branches.workingCopy(ARJUN);
    expect(copy.blocks.some((b) => b.block_id === B_NOTE)).toBe(false);
    expect(blockText(copy.blocks.find((b) => b.block_id === B_LIAB) as Block)).toMatch(/INR 4,000,000\.$/);

    const after = (await mockApi.documents.versions(CASE_ACQ, DOC_AGR)).items;
    expect(after).toHaveLength(6);
    expect(after.slice(1).map((i) => [i.revision.id, i.revision.content_hash])).toEqual(before);
    expect(after[0]?.is_head_of).toEqual([BR_ARJUN]);
  });

  it("restores once when the same request is sent twice", async () => {
    await asArjun();
    const options = { idempotencyKey: key() };
    const body = { source_revision_id: R2, expected_head_version: 3 };
    const first = await mockApi.branches.restore(ARJUN, body, options);
    const again = await mockApi.branches.restore(ARJUN, body, options);
    expect(again.revision.id).toBe(first.revision.id);
    expect((await mockApi.documents.versions(CASE_ACQ, DOC_AGR)).items).toHaveLength(6);
  });

  it("refuses when the branch has unsaved changes, a newer version, or already has that text", async () => {
    await asArjun();
    const restore = (ref: typeof MAIN, source: string, expected: number) =>
      codeOf(mockApi.branches.restore(ref, { source_revision_id: source, expected_head_version: expected }, { idempotencyKey: key() }));
    // main is 3 / 1: it has changes that are not in a saved version.
    expect(await restore(MAIN, R2, 1)).toMatchObject({ status: 409, code: "working_copy_dirty" });
    expect(await restore(ARJUN, R2, 2)).toMatchObject({ status: 409, code: "head_version_mismatch", details: { current_head_version: 3 } });
    expect(await restore(ARJUN, R5, 3)).toMatchObject({ status: 409, code: "already_current" });
    // Version 4 has the same text as version 5 (the merge took it unchanged).
    expect(await restore(ARJUN, R4, 3)).toMatchObject({ status: 409, code: "already_current" });
    expect(await restore(ARJUN, MISSING, 3)).toMatchObject({ status: 404 });
    expect((await mockApi.documents.versions(CASE_ACQ, DOC_AGR)).items).toHaveLength(5);
  });
});

describe("comments (CM1–CM3)", () => {
  beforeEach(() => resetMockState({ latencyMs: 0 }));

  it("lists a branch's comments with replies, quotes and carried-over comments", async () => {
    await asArjun();
    const { items } = await mockApi.comments.list(ARJUN);
    expect(items.map((c) => c.id)).toEqual([CMT_1, CMT_2, CMT_4]);
    expect(items[0]).toMatchObject({
      author: { display_name: "Kabir Das" },
      block_id: B_LIAB,
      status: "open",
      anchor_status: "attached",
      quote: { text: "INR 4,000,000" },
    });
    const revision = await mockApi.documents.revision(CASE_ACQ, DOC_AGR, R2);
    const text = blockText(revision.content.find((b) => b.block_id === B_LIAB) as Block);
    expect(text.slice(items[0]?.quote?.start, items[0]?.quote?.end)).toBe("INR 4,000,000");
    expect(items[1]).toMatchObject({ parent_comment_id: CMT_1, quote: null });
    expect(items[2]?.carried_from_comment_id).toBeTruthy();
    expect((await mockApi.comments.list(MAIN)).items).toEqual([]);
    expect((await mockApi.comments.list(ARJUN, { status: "resolved" })).items).toEqual([]);
  });

  it("lets a reviewer comment on a paragraph, reply, resolve and reopen", async () => {
    await asKabir();
    const created = await mockApi.comments.create(
      NISHA,
      { anchor_revision_id: R4, block_id: B_NOTE, body: "Thirty days is usual for notice." },
      { idempotencyKey: key() },
    );
    expect(created).toMatchObject({ status: "open", anchor_status: "attached", quote: null, author: { display_name: "Kabir Das" }, branch_id: BR_NISHA });
    const reply = await mockApi.comments.create(
      NISHA,
      { anchor_revision_id: R4, block_id: B_NOTE, parent_comment_id: created.id, body: "Adding that." },
      { idempotencyKey: key() },
    );
    expect(reply.parent_comment_id).toBe(created.id);

    const resolved = await mockApi.comments.setStatus(NISHA, created.id, "resolved");
    expect(resolved).toMatchObject({ status: "resolved", resolved_by: { display_name: "Kabir Das" } });
    expect(resolved.resolved_at).toBeTruthy();
    // Setting the current status again changes nothing.
    expect(await mockApi.comments.setStatus(NISHA, created.id, "resolved")).toEqual(resolved);
    expect(await mockApi.comments.setStatus(NISHA, created.id, "open")).toMatchObject({ status: "open", resolved_by: null, resolved_at: null });
  });

  it("stores a comment once when the same request is sent twice, and refuses the key for a different comment", async () => {
    await asArjun();
    const options = { idempotencyKey: key() };
    const body = { anchor_revision_id: R1, block_id: B_CONF, body: "Three years or five?" };
    const first = await mockApi.comments.create(MAIN, body, options);
    expect((await mockApi.comments.create(MAIN, body, options)).id).toBe(first.id);
    expect((await mockApi.comments.list(MAIN)).items).toHaveLength(1);
    expect(await codeOf(mockApi.comments.create(MAIN, { ...body, body: "Different" }, options))).toMatchObject({ status: 422, code: "idempotency_key_reuse" });
    expect(await codeOf(mockApi.comments.create(MAIN, body, { idempotencyKey: "" }))).toMatchObject({ status: 400, code: "idempotency_key_required" });
  });

  it("refuses an empty comment, a paragraph that is not in the version, a passage outside it and a foreign parent", async () => {
    await asArjun();
    const create = (ref: typeof MAIN, body: Parameters<typeof mockApi.comments.create>[1]) =>
      codeOf(mockApi.comments.create(ref, body, { idempotencyKey: key() }));
    expect(await create(MAIN, { anchor_revision_id: R1, block_id: B_LIAB, body: "  " })).toMatchObject({ status: 422 });
    expect(await create(MAIN, { anchor_revision_id: R1, block_id: B_LIAB, body: "x".repeat(10_001) })).toMatchObject({ status: 422 });
    // The drafting note does not exist in version 1.
    expect(await create(MAIN, { anchor_revision_id: R1, block_id: B_NOTE, body: "Note" })).toMatchObject({ status: 422 });
    expect(await create(MAIN, { anchor_revision_id: R1, block_id: B_LIAB, body: "Q", quote: { text: "x", start: 5, end: 5000 } })).toMatchObject({ status: 422 });
    // Version 3 is not part of main, and CMT-1 belongs to another branch.
    expect(await create(MAIN, { anchor_revision_id: R3, block_id: B_LIAB, body: "Elsewhere" })).toMatchObject({ status: 404 });
    expect(await create(MAIN, { anchor_revision_id: R1, block_id: B_LIAB, parent_comment_id: CMT_1, body: "Reply" })).toMatchObject({ status: 404 });
    expect(await codeOf(mockApi.comments.setStatus(MAIN, CMT_1, "resolved"))).toMatchObject({ status: 404 });
    expect((await mockApi.comments.list(MAIN)).items).toEqual([]);
  });

  it("keeps a comment with its last-known quote when its paragraph is deleted, marked as no longer attached", async () => {
    await asArjun();
    const copy = await mockApi.branches.workingCopy(ARJUN);
    const liab = copy.blocks.find((b) => b.block_id === B_LIAB);
    await mockApi.branches.submitOp(ARJUN, op(copy.working_version, [{ block_id: B_LIAB, action: "delete", base_rev: liab?.rev ?? 0 }]));
    // Nothing changes until a version is saved.
    expect((await mockApi.comments.list(ARJUN)).items.every((c) => c.anchor_status === "attached")).toBe(true);
    const saved = await mockApi.branches.saveVersion(ARJUN, { change_note: "Remove the cap", expected_head_version: 3 }, { idempotencyKey: key() });
    const { items } = await mockApi.comments.list(ARJUN);
    expect(items.map((c) => c.anchor_status)).toEqual(["block_unresolved", "block_unresolved", "block_unresolved"]);
    expect(items[0]).toMatchObject({ id: CMT_1, unresolved_since_revision_id: saved.revision.id, quote: { text: "INR 4,000,000" }, status: "open" });
    expect((await mockApi.comments.list(ARJUN, { anchor_status: "block_unresolved" })).items).toHaveLength(3);
    // A reply to a comment whose paragraph is gone still reaches it.
    const reply = await mockApi.comments.create(ARJUN, { anchor_revision_id: R2, block_id: B_LIAB, parent_comment_id: CMT_1, body: "Noted." }, { idempotencyKey: key() });
    expect(reply.parent_comment_id).toBe(CMT_1);
    expect(CMT_2 && CMT_4).toBeTruthy();
  });

  it("keeps comments attached when their paragraph only moves", async () => {
    await asArjun();
    const copy = await mockApi.branches.workingCopy(ARJUN);
    const liab = copy.blocks.find((b) => b.block_id === B_LIAB);
    await mockApi.branches.submitOp(ARJUN, op(copy.working_version, [{ block_id: B_LIAB, action: "move", after_block_id: copy.blocks.at(-1)?.block_id ?? null, base_rev: liab?.rev ?? 0 }]));
    const saved = await mockApi.branches.saveVersion(ARJUN, { change_note: "Move the cap to the end", expected_head_version: 3 }, { idempotencyKey: key() });
    expect((await mockApi.comments.list(ARJUN)).items.every((c) => c.anchor_status === "attached")).toBe(true);
    const diff = await mockApi.documents.diff(CASE_ACQ, DOC_AGR, { from: R5, to: saved.revision.id });
    expect(diff.summary).toMatchObject({ moved: 1, added: 0, deleted: 0, modified: 0 });
  });
});
