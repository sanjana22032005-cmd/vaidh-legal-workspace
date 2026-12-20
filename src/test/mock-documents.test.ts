// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import type { Block, EditOp } from "@/lib/api/types";
import {
  B_CONF,
  B_LIAB,
  BR_ARJUN,
  BR_MAIN,
  CASE_ACQ,
  CASE_RES,
  DOC_AGR,
  MOCK_PASSWORD,
  OP_3,
  SF_AGR1,
  SF_ARA,
} from "@/lib/mock/fixtures";
import { mockApi, resetMockState } from "@/lib/mock/backend";
import { isMoveConflictYours } from "@/lib/api";
import { blockText } from "@/lib/sync/blocks";

const MAIN = { caseId: CASE_ACQ, documentId: DOC_AGR, branchId: BR_MAIN };
const CLIENT = "11111111-1111-4111-8111-111111111111";
let opCounter = 0;
const opId = () => `22222222-2222-4222-8222-${String(++opCounter).padStart(12, "0")}`;

async function signIn(email: string) {
  await mockApi.auth.login({ email, password: MOCK_PASSWORD });
}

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

const update = (block: Block, base_rev: number, base_version: number): EditOp => ({
  client_id: CLIENT,
  op_id: opId(),
  base_version,
  changes: [{ block_id: block.block_id, action: "update", base_rev, block }],
});

async function textOf(blockId: string) {
  const copy = await mockApi.branches.workingCopy(MAIN);
  const block = copy.blocks.find((b) => b.block_id === blockId);
  return block ? { text: blockText(block), rev: block.rev } : null;
}

describe("mock documents and live editing follow the contracts", () => {
  beforeEach(() => resetMockState({ latencyMs: 0 }));

  it("opens main as the schema describes it: working 3, saved 1, so it has unsaved changes", async () => {
    await signIn("arjun@mehtarao.example");
    const copy = await mockApi.branches.workingCopy(MAIN);
    expect([copy.working_version, copy.saved_version, copy.branch.dirty]).toEqual([3, 1, true]);
    expect(copy.mode).toBe("edit");
    expect(await textOf(B_LIAB)).toEqual({ text: expect.stringContaining("INR 4,000,000."), rev: 2 });
    expect((await textOf(B_CONF))?.rev).toBe(3);

    const detail = await mockApi.documents.get(CASE_ACQ, DOC_AGR);
    expect(detail.branches.map((b) => b.name).sort()).toEqual(["arjun-liability-cap", "main", "nisha-liability-wording"]);
    expect(detail.origin?.id).toBe(SF_AGR1);
  });

  it("gives a reviewer the working copy in read mode and refuses their edit, naming doc.edit", async () => {
    await signIn("kabir@reviewer.example");
    expect((await mockApi.branches.workingCopy(MAIN)).mode).toBe("read");
    const refused = await codeOf(mockApi.branches.submitOp(MAIN, update(para(B_LIAB, "Reviewer text"), 2, 3)));
    expect(refused).toMatchObject({ status: 403, code: "permission_denied", details: { required_permission: "doc.edit" } });
    expect(await codeOf(mockApi.branches.saveVersion(MAIN, { change_note: "x", expected_head_version: 1 }, { idempotencyKey: "k" }))).toMatchObject({ status: 403 });
    expect((await mockApi.branches.workingCopy(MAIN)).working_version).toBe(3);
  });

  it("answers someone outside the case with the same 404 as a missing draft", async () => {
    await signIn("leena@iyermenon.example");
    const outsider = await codeOf(mockApi.branches.workingCopy(MAIN));
    const missing = await codeOf(mockApi.branches.workingCopy({ ...MAIN, branchId: "99999999-9999-4999-8999-999999999999" }));
    expect(outsider).toMatchObject({ status: 404, code: "not_found" });
    expect(outsider.code).toBe(missing.code);
    expect(await codeOf(mockApi.branches.submitOp(MAIN, update(para(B_LIAB, "x"), 2, 3)))).toMatchObject({ status: 404 });
  });

  it("does not reach a branch through another case", async () => {
    await signIn("maya@mehtarao.example");
    expect(await codeOf(mockApi.branches.workingCopy({ ...MAIN, caseId: CASE_RES }))).toMatchObject({ status: 404, code: "not_found" });
    expect(await codeOf(mockApi.documents.get(CASE_RES, DOC_AGR))).toMatchObject({ status: 404 });
  });

  it("applies an edit based on the current rev and stamps the block with the new version", async () => {
    await signIn("arjun@mehtarao.example");
    const result = await mockApi.branches.submitOp(MAIN, update(para(B_LIAB, "Cap is INR 4,500,000."), 2, 3));
    expect(result).toMatchObject({ status: "applied", duplicate: false, applied_version: 4, working_version: 4, applied_block_ids: [B_LIAB], conflicts: [] });
    expect(await textOf(B_LIAB)).toEqual({ text: "Cap is INR 4,500,000.", rev: 4 });
  });

  it("refuses an edit based on an older rev, applies nothing and keeps both texts", async () => {
    await signIn("arjun@mehtarao.example");
    const result = await mockApi.branches.submitOp(MAIN, update(para(B_LIAB, "Cap is INR 3,750,000."), 1, 1));
    expect(result.status).toBe("conflicted");
    expect(result.applied_version).toBeNull();
    expect(result.applied_block_ids).toEqual([]);
    expect(blockText(result.conflicts[0]?.theirs ?? { runs: [] })).toContain("INR 4,000,000.");
    const yours = result.conflicts[0]?.yours ?? null;
    expect(blockText(!isMoveConflictYours(yours) && yours ? yours : { runs: [] })).toBe("Cap is INR 3,750,000.");
    expect((await textOf(B_LIAB))?.text).toContain("INR 4,000,000.");
    expect((await mockApi.branches.workingCopy(MAIN)).working_version).toBe(3);

    const kept = await mockApi.branches.editConflicts(MAIN);
    expect(kept.items).toHaveLength(2); // Nisha's from the sample data, and this one
    expect((await mockApi.branches.get(MAIN)).open_edit_conflicts).toBe(2);
  });

  it("applies the blocks that are free in the same op as a refused one", async () => {
    await signIn("arjun@mehtarao.example");
    const op: EditOp = {
      client_id: CLIENT,
      op_id: opId(),
      base_version: 1,
      changes: [
        { block_id: B_LIAB, action: "update", base_rev: 1, block: para(B_LIAB, "Stale") },
        { block_id: B_CONF, action: "update", base_rev: 3, block: para(B_CONF, "Fresh") },
      ],
    };
    const result = await mockApi.branches.submitOp(MAIN, op);
    expect(result).toMatchObject({ status: "conflicted", applied_version: 4, applied_block_ids: [B_CONF] });
    expect((await textOf(B_CONF))?.text).toBe("Fresh");
  });

  it("returns the original result for a repeated op_id and applies it once", async () => {
    await signIn("arjun@mehtarao.example");
    const op = update(para(B_CONF, "Confidential for five years."), 3, 3);
    const first = await mockApi.branches.submitOp(MAIN, op);
    const again = await mockApi.branches.submitOp(MAIN, op);
    expect(first.duplicate).toBe(false);
    expect(again).toMatchObject({ duplicate: true, applied_version: 4, status: "applied" });
    expect((await mockApi.branches.workingCopy(MAIN)).working_version).toBe(4);
  });

  it("treats delete against delete as nothing to do, and update against delete as a conflict", async () => {
    await signIn("arjun@mehtarao.example");
    const del = (): EditOp => ({ client_id: CLIENT, op_id: opId(), base_version: 3, changes: [{ block_id: B_CONF, action: "delete", base_rev: 3 }] });
    expect((await mockApi.branches.submitOp(MAIN, del())).applied_version).toBe(4);
    const second = await mockApi.branches.submitOp(MAIN, del());
    expect(second).toMatchObject({ status: "applied", applied_version: null, working_version: 4 });
    const late = await mockApi.branches.submitOp(MAIN, update(para(B_CONF, "Late edit"), 3, 3));
    expect(late.status).toBe("conflicted");
    expect(late.conflicts[0]?.theirs).toBeNull();
  });

  it("rejects an op with more than 200 changes or a malformed block", async () => {
    await signIn("arjun@mehtarao.example");
    const many: EditOp = {
      client_id: CLIENT,
      op_id: opId(),
      base_version: 3,
      changes: Array.from({ length: 201 }, (_, i) => {
        const id = `33333333-3333-4333-8333-${String(i).padStart(12, "0")}`;
        return { block_id: id, action: "insert" as const, after_block_id: null, base_rev: 0, block: para(id, "x") };
      }),
    };
    expect(await codeOf(mockApi.branches.submitOp(MAIN, many))).toMatchObject({ status: 413, code: "payload_too_large" });
    const bad = update({ ...para(B_LIAB, "x"), type: "table" as Block["type"] }, 2, 3);
    expect(await codeOf(mockApi.branches.submitOp(MAIN, bad))).toMatchObject({ status: 422, code: "validation_error" });
  });

  it("saves a version once: the head moves, the branch is clean, a second save creates nothing", async () => {
    await signIn("maya@mehtarao.example");
    const saved = await mockApi.branches.saveVersion(MAIN, { change_note: "Cap and confidentiality", expected_head_version: 1 }, { idempotencyKey: "save-1" });
    expect(saved.unchanged).toBe(false);
    expect(saved.revision).toMatchObject({ revision_no: 6, kind: "checkpoint", branch_name: "main", change_note: "Cap and confidentiality" });
    expect(saved.revision.content_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(saved.branch).toMatchObject({ head_version: 2, working_version: 3, saved_version: 3, dirty: false, head_revision_id: saved.revision.id });

    const again = await mockApi.branches.saveVersion(MAIN, { change_note: "Again", expected_head_version: 2 }, { idempotencyKey: "save-2" });
    expect(again.unchanged).toBe(true);
    expect(again.revision.id).toBe(saved.revision.id);
  });

  it("refuses to save over a head someone else moved, and says where the head is now", async () => {
    await signIn("maya@mehtarao.example");
    const stale = await codeOf(mockApi.branches.saveVersion(MAIN, { change_note: "Late", expected_head_version: 7 }, { idempotencyKey: "save-3" }));
    expect(stale).toMatchObject({ status: 409, code: "head_version_mismatch", details: { current_head_version: 1 } });
    expect((await mockApi.branches.workingCopy(MAIN)).branch.dirty).toBe(true);
  });

  it("resolves Nisha's conflict with her wording as a recorded change, once", async () => {
    await signIn("nisha@mehtarao.example");
    const before = await mockApi.branches.editConflicts(MAIN);
    expect(before.items).toHaveLength(1);
    expect(before.items[0]).toMatchObject({ op_id: OP_3, author: { display_name: expect.stringContaining("Nisha") } });

    const result = await mockApi.branches.resolveEditConflict(MAIN, OP_3, { resolutions: [{ block_id: B_LIAB, choice: "yours" }] });
    expect(result).toMatchObject({ status: "resolved", resolution: "kept_yours", applied_version: 4, working_version: 4 });
    expect(await textOf(B_LIAB)).toEqual({ text: expect.stringContaining("INR 3,500,000."), rev: 4 });
    expect((await mockApi.branches.editConflicts(MAIN)).items).toHaveLength(0);
    expect((await mockApi.branches.editConflicts(MAIN, { status: "resolved" })).items).toHaveLength(1);

    const twice = await codeOf(mockApi.branches.resolveEditConflict(MAIN, OP_3, { resolutions: [{ block_id: B_LIAB, choice: "theirs" }] }));
    expect(twice).toMatchObject({ status: 409, code: "state_transition_invalid" });
  });

  it("keeping the current text changes nothing in the draft", async () => {
    await signIn("nisha@mehtarao.example");
    const result = await mockApi.branches.resolveEditConflict(MAIN, OP_3, { resolutions: [{ block_id: B_LIAB, choice: "theirs" }] });
    expect(result).toMatchObject({ resolution: "kept_theirs", applied_version: null, working_version: 3 });
  });

  it("will not resolve against text that changed again, and reports the new text", async () => {
    await signIn("nisha@mehtarao.example");
    await mockApi.branches.submitOp(MAIN, update(para(B_LIAB, "Cap is INR 5,000,000."), 2, 3));
    const refused = await codeOf(mockApi.branches.resolveEditConflict(MAIN, OP_3, { resolutions: [{ block_id: B_LIAB, choice: "yours" }] }));
    expect(refused).toMatchObject({ status: 409, code: "edit_conflict_changed" });
    expect(blockText((refused.details as { theirs: Block }).theirs)).toBe("Cap is INR 5,000,000.");
    expect((await textOf(B_LIAB))?.text).toBe("Cap is INR 5,000,000.");
  });

  it("creates a draft from a source file with revision 1 and a clean main branch", async () => {
    await signIn("arjun@mehtarao.example");
    const body = { mode: "import" as const, source_file_id: SF_AGR1, title: "Second draft", folder_path: "Drafts" };
    const created = await mockApi.documents.create(CASE_ACQ, body, { idempotencyKey: "doc-1" });
    expect(created.initial_revision).toMatchObject({ revision_no: 1, kind: "import", parent_revision_id: null });
    expect(created.main_branch).toMatchObject({ name: "main", is_default: true, head_version: 1, working_version: 1, saved_version: 1, dirty: false });
    expect(created.document.origin_source_file_id).toBe(SF_AGR1);
    const copy = await mockApi.branches.workingCopy({ caseId: CASE_ACQ, documentId: created.document.id, branchId: created.main_branch.id });
    expect(copy.blocks.length).toBeGreaterThan(5);
    expect(new Set(copy.blocks.map((b) => b.block_id)).size).toBe(copy.blocks.length);

    const replay = await mockApi.documents.create(CASE_ACQ, body, { idempotencyKey: "doc-1" });
    expect(replay.document.id).toBe(created.document.id);
    expect(await codeOf(mockApi.documents.create(CASE_ACQ, body, { idempotencyKey: "doc-2" }))).toMatchObject({ status: 409, code: "name_conflict" });
    expect((await mockApi.workspace.get(CASE_ACQ)).documents).toHaveLength(2);
  });

  it("will not import a file from another case, and a reviewer cannot create a draft", async () => {
    await signIn("maya@mehtarao.example");
    const other = await codeOf(mockApi.documents.create(CASE_ACQ, { mode: "import", source_file_id: SF_ARA, title: "Borrowed", folder_path: "" }, { idempotencyKey: "doc-3" }));
    expect(other).toMatchObject({ status: 404, code: "not_found" });
    await mockApi.auth.logout();
    await signIn("kabir@reviewer.example");
    const reviewer = await codeOf(mockApi.documents.create(CASE_ACQ, { mode: "blank", title: "Mine", folder_path: "" }, { idempotencyKey: "doc-4" }));
    expect(reviewer).toMatchObject({ status: 403, details: { required_permission: "doc.edit" } });
  });

  it("keeps branches apart: editing main leaves another branch untouched", async () => {
    await signIn("arjun@mehtarao.example");
    await mockApi.branches.submitOp(MAIN, update(para(B_LIAB, "Only on main."), 2, 3));
    const other = await mockApi.branches.workingCopy({ ...MAIN, branchId: BR_ARJUN });
    expect(blockText(other.blocks.find((b) => b.block_id === B_LIAB) ?? { runs: [] })).toContain("excluding liability for fraud");
    expect(other.branch.dirty).toBe(false);
  });
});
