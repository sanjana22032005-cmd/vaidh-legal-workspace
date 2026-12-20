// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import type { Block, CreateApprovalRequest, MergePreview } from "@/lib/api/types";
import {
  AP_1,
  AP_2,
  B_CONF,
  B_LIAB,
  B_NOTE,
  BR_ARJUN,
  BR_MAIN,
  BR_NISHA,
  CASE_ACQ,
  CMT_1,
  DOC_AGR,
  MOCK_PASSWORD,
  MP_2,
  MP_3,
  R1,
  R2,
  R4,
  R5,
  RV_1,
  RV_2,
} from "@/lib/mock/fixtures";
import { mockApi, resetMockState } from "@/lib/mock/backend";
import { applyResolutions, findUniqueLca, threeWayMerge } from "@/lib/mock/merge-engine";
import { blockText } from "@/lib/sync/blocks";

const MAIN = { caseId: CASE_ACQ, documentId: DOC_AGR, branchId: BR_MAIN };
const ARJUN = { ...MAIN, branchId: BR_ARJUN };
const OPEN = { caseId: CASE_ACQ, documentId: DOC_AGR, reviewId: RV_2 };
const MERGED = { ...OPEN, reviewId: RV_1 };
const MISSING = "99999999-9999-4999-8999-999999999999";
let counter = 0;
const key = () => `rv-key-${++counter}`;
const signIn = (email: string) => mockApi.auth.login({ email, password: MOCK_PASSWORD });
const asMaya = () => signIn("maya@mehtarao.example");
const asArjun = () => signIn("arjun@mehtarao.example");
const asNisha = () => signIn("nisha@mehtarao.example");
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

const para = (block_id: string, text: string): Block => ({
  block_id,
  type: "paragraph",
  level: null,
  list: null,
  lang: null,
  runs: [{ text, bold: false, italic: false }],
});
const ids = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** What the partner echoes back when approving the preview they looked at. */
const approvalOf = (preview: MergePreview, stateVersion: number): CreateApprovalRequest => ({
  expected_state_version: stateVersion,
  preview_id: preview.id,
  resolution_version: preview.resolution_version,
  left_revision_id: preview.left_revision_id,
  right_revision_id: preview.right_revision_id,
  base_revision_id: preview.base_revision_id,
  result_hash: preview.result_hash ?? "0".repeat(64),
});

/** Saves main's pending edits as a version, which puts main and arjun's draft in conflict. */
async function saveMain() {
  const branch = await mockApi.branches.get(MAIN);
  return mockApi.branches.saveVersion(MAIN, { change_note: "Cap and confidentiality term", expected_head_version: branch.head_version }, { idempotencyKey: key() });
}

describe("three-way merge engine", () => {
  const base = [para(ids(1), "one"), para(ids(2), "two"), para(ids(3), "three")];
  const run = (left: Block[], right: Block[]) => threeWayMerge({ baseId: ids(90), leftId: ids(91), rightId: ids(92), base, left, right });

  it("merges changes to different paragraphs without a conflict", () => {
    const merged = run(
      [para(ids(1), "one (target)"), base[1] as Block, base[2] as Block],
      [base[0] as Block, base[1] as Block, para(ids(3), "three (source)"), para(ids(4), "four")],
    );
    expect(merged.conflicts).toEqual([]);
    expect(merged.autoMerged.map((item) => item.kind)).toEqual(["left_modified", "right_modified", "right_added"]);
    expect(merged.mergedBlocks.map(blockText)).toEqual(["one (target)", "two", "three (source)", "four"]);
    expect(applyResolutions(merged, {})?.map(blockText)).toEqual(["one (target)", "two", "three (source)", "four"]);
  });

  it("reports a conflict when both drafts change one paragraph differently, and one where one deletes it", () => {
    const merged = run(
      [para(ids(1), "one L"), base[2] as Block],
      [para(ids(1), "one R"), para(ids(2), "two R"), base[2] as Block],
    );
    expect(merged.conflicts.map((conflict) => [conflict.type, conflict.left && blockText(conflict.left), conflict.right && blockText(conflict.right)])).toEqual([
      ["modify_modify", "one L", "one R"],
      ["delete_modify", null, "two R"],
    ]);
    expect(applyResolutions(merged, {})).toBeNull();
    const [first, second] = merged.conflicts;
    const done = applyResolutions(merged, {
      [first?.conflict_id ?? ""]: { choice: "custom", chosen_block: para(ids(1), "one L and R") },
      [second?.conflict_id ?? ""]: { choice: "take_left", chosen_block: null },
    });
    expect(done?.map(blockText)).toEqual(["one L and R", "three"]);
  });

  it("treats the same edit on both sides as one change", () => {
    const merged = run([para(ids(1), "same"), base[1] as Block, base[2] as Block], [para(ids(1), "same"), base[1] as Block, base[2] as Block]);
    expect(merged.conflicts).toEqual([]);
    expect(merged.autoMerged).toEqual([{ block_id: ids(1), kind: "identical_edit", clause_heading: null }]);
  });

  it("finds one merge base, none, or refuses to guess between two", () => {
    const node = (id: number, parent: number | null, mergeParent: number | null = null) => ({
      id: ids(id),
      parent_revision_id: parent === null ? null : ids(parent),
      merge_parent_revision_id: mergeParent === null ? null : ids(mergeParent),
    });
    const simple = [node(1, null), node(2, 1), node(3, 1), node(4, 2, 3)];
    expect(findUniqueLca(simple, ids(2), ids(3))).toEqual({ lca: ids(1), candidates: [] });
    // After a merge, the merged-in head is the base, so nothing is applied twice.
    expect(findUniqueLca(simple, ids(4), ids(3))).toEqual({ lca: ids(3), candidates: [] });
    expect(findUniqueLca([node(1, null), node(2, null)], ids(1), ids(2))).toEqual({ lca: null, candidates: [] });
    const crissCross = [node(1, null), node(2, 1), node(3, 1), node(4, 2, 3), node(5, 3, 2)];
    expect(findUniqueLca(crissCross, ids(4), ids(5))).toEqual({ lca: null, candidates: [ids(2), ids(3)] });
  });
});

describe("reviews (V1–V5, V9)", () => {
  beforeEach(() => resetMockState({ latencyMs: 0 }));

  it("lists reviews with their state, and the merged one with its approvals and history", async () => {
    await asKabir();
    const list = await mockApi.reviews.list(CASE_ACQ, DOC_AGR);
    expect(list.items.map((item) => [item.id, item.state, item.state_version])).toEqual([
      [RV_2, "in_review", 2],
      [RV_1, "merged", 6],
    ]);
    expect((await mockApi.reviews.list(CASE_ACQ, DOC_AGR, { state: "merged" })).items.map((item) => item.id)).toEqual([RV_1]);
    expect((await mockApi.reviews.list(CASE_ACQ, DOC_AGR, { branch_id: BR_NISHA })).items.map((item) => item.id)).toEqual([RV_1]);

    const detail = await mockApi.reviews.get(MERGED);
    expect(detail.etag).toBe('"6"');
    expect(detail.data.review).toMatchObject({ merge_revision_id: R5, target_branch_id: BR_ARJUN, source_branch_id: BR_NISHA });
    expect(detail.data.current_preview_id).toBe(MP_2);
    expect(detail.data.approvals.map((item) => [item.id, item.status, item.status_reason, item.stale])).toEqual([
      [AP_2, "consumed", "merged", false],
      [AP_1, "superseded", "right_head_changed", false],
    ]);
    // The consumed approval's hash is the hash of the merged version.
    const r5 = await mockApi.documents.revision(CASE_ACQ, DOC_AGR, R5);
    expect(detail.data.approvals[0]?.result_hash).toBe(r5.content_hash);

    const history = await mockApi.reviews.history(MERGED);
    expect(history.items.map((item) => [item.from, item.to, item.actor.kind, item.cause])).toEqual([
      [null, "draft", "user", null],
      ["draft", "in_review", "user", null],
      ["in_review", "approved", "user", null],
      ["approved", "in_review", "system", "right_head_changed"],
      ["in_review", "approved", "user", null],
      ["approved", "merged", "user", null],
    ]);
  });

  it("creates a review once per pair of drafts", async () => {
    await asNisha();
    const body = { title: "Wording into main", description: "", target_branch_id: BR_MAIN, source_branch_id: BR_NISHA };
    const k = key();
    const created = await mockApi.reviews.create(CASE_ACQ, DOC_AGR, body, { idempotencyKey: k });
    expect(created).toMatchObject({ state: "draft", state_version: 1, requested_by: { display_name: "Nisha Verma" } });
    expect((await mockApi.reviews.create(CASE_ACQ, DOC_AGR, body, { idempotencyKey: k })).id).toBe(created.id);
    expect(await codeOf(mockApi.reviews.create(CASE_ACQ, DOC_AGR, body, { idempotencyKey: key() }))).toMatchObject({
      status: 409,
      code: "review_already_open",
      details: { review_id: created.id },
    });
    expect(await codeOf(mockApi.reviews.create(CASE_ACQ, DOC_AGR, { ...body, source_branch_id: BR_MAIN }, { idempotencyKey: key() }))).toMatchObject({ status: 422 });
    expect(await codeOf(mockApi.reviews.create(CASE_ACQ, DOC_AGR, { ...body, source_branch_id: MISSING }, { idempotencyKey: key() }))).toMatchObject({ status: 404 });
    expect(await codeOf(mockApi.reviews.create(CASE_ACQ, DOC_AGR, { ...body, title: "  " }, { idempotencyKey: key() }))).toMatchObject({ status: 422 });
    // A merged review does not block a new one for the same pair.
    const again = await mockApi.reviews.create(CASE_ACQ, DOC_AGR, { ...body, target_branch_id: BR_ARJUN }, { idempotencyKey: key() });
    expect(again.state).toBe("draft");
  });

  it("reviewers cannot open a review; they can send one back with a reason", async () => {
    await asKabir();
    const body = { title: "x", target_branch_id: BR_MAIN, source_branch_id: BR_NISHA };
    expect(await codeOf(mockApi.reviews.create(CASE_ACQ, DOC_AGR, body, { idempotencyKey: key() }))).toMatchObject({ status: 403, details: { required_permission: "review.request" } });
    expect(await codeOf(mockApi.reviews.requestChanges(OPEN, { expected_state_version: 2, reason: " " }))).toMatchObject({ status: 422, code: "reason_required" });
    expect(await codeOf(mockApi.reviews.requestChanges(OPEN, { expected_state_version: 1, reason: "Fraud carve-out needs a cap." }))).toMatchObject({
      status: 409,
      code: "state_version_mismatch",
      details: { current_state_version: 2 },
    });
    const sent = await mockApi.reviews.requestChanges(OPEN, { expected_state_version: 2, reason: "Fraud carve-out needs a cap." });
    expect(sent).toMatchObject({ state: "changes_requested", state_version: 3 });
    expect(await codeOf(mockApi.reviews.requestChanges(OPEN, { expected_state_version: 3, reason: "again" }))).toMatchObject({ status: 409, code: "state_transition_invalid" });
    expect(await codeOf(mockApi.reviews.submit(OPEN, { expected_state_version: 3 }))).toMatchObject({ status: 403, details: { required_permission: "review.request" } });

    // The requester sends the updated draft back for review.
    await asArjun();
    const resubmitted = await mockApi.reviews.submit(OPEN, { expected_state_version: 3, note: "Cap added" });
    expect(resubmitted).toMatchObject({ state: "in_review", state_version: 4 });
    const history = await mockApi.reviews.history(OPEN);
    expect(history.items.slice(-2).map((item) => [item.from, item.to, item.reason])).toEqual([
      ["in_review", "changes_requested", "Fraud carve-out needs a cap."],
      ["changes_requested", "in_review", "Cap added"],
    ]);
  });

  it("an editor cannot send back their own request; another editor can", async () => {
    await asArjun();
    expect(await codeOf(mockApi.reviews.requestChanges(OPEN, { expected_state_version: 2, reason: "self" }))).toMatchObject({ status: 403, code: "permission_denied" });
    await asNisha();
    expect((await mockApi.reviews.requestChanges(OPEN, { expected_state_version: 2, reason: "Please recheck the cap." })).state).toBe("changes_requested");
  });

  it("someone outside the case gets not found for every review call", async () => {
    await asLeena();
    const notFound = { status: 404, code: "not_found" };
    expect(await codeOf(mockApi.reviews.list(CASE_ACQ, DOC_AGR))).toMatchObject(notFound);
    expect(await codeOf(mockApi.reviews.get(OPEN))).toMatchObject(notFound);
    expect(await codeOf(mockApi.reviews.history(OPEN))).toMatchObject(notFound);
    expect(await codeOf(mockApi.reviews.preview(OPEN, MP_3))).toMatchObject(notFound);
    expect(await codeOf(mockApi.reviews.merge(OPEN, { approval_id: AP_1, expected_state_version: 2, expected_target_head_version: 1, expected_source_head_version: 3 }, { idempotencyKey: key() }))).toMatchObject(notFound);
    await asMaya();
    expect(await codeOf(mockApi.reviews.get({ ...OPEN, reviewId: MISSING }))).toMatchObject(notFound);
    expect(await codeOf(mockApi.reviews.preview(OPEN, MP_2))).toMatchObject(notFound);
  });
});

describe("merge preview and conflicts (X2–X4)", () => {
  beforeEach(() => resetMockState({ latencyMs: 0 }));

  it("the stored preview merges everything automatically while main has no saved changes", async () => {
    await asKabir();
    const { preview, result } = await mockApi.reviews.preview(OPEN, MP_3);
    expect(preview).toMatchObject({ left_revision_id: R1, right_revision_id: R5, base_revision_id: R1, conflicts: [], is_complete: true, resolution_version: 0 });
    expect(preview.auto_merged.map((item) => [item.block_id, item.kind])).toEqual([
      [B_LIAB, "right_modified"],
      [B_NOTE, "right_added"],
    ]);
    expect(result.result_hash).toBe((await mockApi.documents.revision(CASE_ACQ, DOC_AGR, R5)).content_hash);
    // Reviewers read previews; preparing one needs doc.edit.
    expect(await codeOf(mockApi.reviews.createPreview(OPEN, {}))).toMatchObject({ status: 403, details: { required_permission: "doc.edit" } });
  });

  it("X2 returns the stored preview for unchanged drafts and warns about unsaved edits", async () => {
    await asArjun();
    const same = await mockApi.reviews.createPreview(OPEN, { expected_target_head_version: 1, expected_source_head_version: 3 });
    expect(same.preview.id).toBe(MP_3);
    expect(same.warnings.map((warning) => warning.code)).toEqual(["target_working_copy_dirty"]);
    expect(await codeOf(mockApi.reviews.createPreview(OPEN, { expected_target_head_version: 9 }))).toMatchObject({
      status: 409,
      code: "head_version_mismatch",
      details: { current_head_version: 1 },
    });
    expect(await codeOf(mockApi.reviews.createPreview(MERGED, {}))).toMatchObject({ status: 409, code: "state_transition_invalid" });
  });

  it("the merged review's preview shows the liability conflict and how it was resolved", async () => {
    await asKabir();
    const { preview, result } = await mockApi.reviews.preview(MERGED, MP_2);
    expect(preview.conflicts).toHaveLength(1);
    const [conflict] = preview.conflicts;
    expect(conflict).toMatchObject({ block_id: B_LIAB, type: "modify_modify", clause_heading: "2. Liability cap" });
    expect(blockText(conflict?.left as Block)).toContain("INR 4,000,000.");
    expect(blockText(conflict?.right as Block)).toContain("excluding liability for fraud");
    expect(blockText(conflict?.base as Block)).toContain("INR 3,000,000");
    expect(preview.resolutions[conflict?.conflict_id ?? ""]).toMatchObject({ choice: "custom", retained_comment_ids: expect.arrayContaining([CMT_1]) });
    expect(preview.auto_merged).toEqual([{ block_id: B_NOTE, kind: "right_added", clause_heading: "2. Liability cap" }]);
    expect(result.is_complete).toBe(true);
  });

  it("a saved change on main puts the drafts in conflict; the old preview is outdated and the new one must be resolved", async () => {
    await asArjun();
    await saveMain();
    expect(await codeOf(mockApi.reviews.resolve(OPEN, MP_3, { expected_resolution_version: 0, resolutions: [{ conflict_id: MISSING, choice: "take_left", reason: "r" }] }, { idempotencyKey: key() }))).toMatchObject({
      status: 409,
      code: "preview_outdated",
    });
    const { preview, warnings } = await mockApi.reviews.createPreview(OPEN, {});
    expect(preview.id).not.toBe(MP_3);
    expect(warnings).toEqual([]);
    expect(preview.is_complete).toBe(false);
    expect(preview.result_hash).toBeNull();
    expect(preview.conflicts.map((conflict) => [conflict.block_id, conflict.type])).toEqual([[B_LIAB, "modify_modify"]]);
    // Maya's confidentiality edit on main and Nisha's note on the source merge by themselves.
    expect(preview.auto_merged.map((item) => [item.block_id, item.kind])).toEqual([
      [B_CONF, "left_modified"],
      [B_NOTE, "right_added"],
    ]);
    const fetched = await mockApi.reviews.preview(OPEN, preview.id);
    expect(fetched.result).toEqual({ is_complete: false, result_hash: null, content: null });
    expect((await mockApi.reviews.get(OPEN)).data.current_preview_id).toBe(preview.id);

    const conflict = preview.conflicts[0];
    if (!conflict) throw new Error("no conflict");
    const send = (body: Parameters<typeof mockApi.reviews.resolve>[2]) => mockApi.reviews.resolve(OPEN, preview.id, body, { idempotencyKey: key() });
    expect(await codeOf(send({ expected_resolution_version: 0, resolutions: [{ conflict_id: conflict.conflict_id, choice: "take_right", reason: "  " }] }))).toMatchObject({ status: 422, code: "reason_required" });
    expect(await codeOf(send({ expected_resolution_version: 0, resolutions: [{ conflict_id: conflict.conflict_id, choice: "custom", reason: "r" }] }))).toMatchObject({ status: 422, code: "validation_error" });
    expect(await codeOf(send({ expected_resolution_version: 0, resolutions: [{ conflict_id: MISSING, choice: "take_right", reason: "r" }] }))).toMatchObject({ status: 404 });

    const done = await send({ expected_resolution_version: 0, resolutions: [{ conflict_id: conflict.conflict_id, choice: "take_right", reason: "The carve-out was agreed in the earlier review." }] });
    expect(done.preview).toMatchObject({ resolution_version: 1, is_complete: true });
    expect(done.preview.resolutions[conflict.conflict_id]).toMatchObject({ choice: "take_right", reason: "The carve-out was agreed in the earlier review." });
    expect(done.invalidated_approval_id).toBeNull();
    expect(done.review).toEqual({ state: "in_review", state_version: 2 });
    const result = await mockApi.reviews.preview(OPEN, preview.id);
    const liability = result.result.content?.find((block) => block.block_id === B_LIAB);
    expect(liability && blockText(liability)).toContain("excluding liability for fraud");
    expect(result.result.content?.find((block) => block.block_id === B_CONF)?.runs[0]?.text).toContain("three years");

    // Someone who still holds version 0 of the resolutions is told to reload.
    expect(await codeOf(send({ expected_resolution_version: 0, resolutions: [{ conflict_id: conflict.conflict_id, choice: "take_left", reason: "late" }] }))).toMatchObject({
      status: 409,
      code: "resolution_version_stale",
      details: { current_resolution_version: 1 },
    });
    // Reviewers cannot resolve.
    await asKabir();
    expect(await codeOf(send({ expected_resolution_version: 1, resolutions: [{ conflict_id: conflict.conflict_id, choice: "delete", reason: "x" }] }))).toMatchObject({ status: 403, details: { required_permission: "doc.edit" } });
  });
});

describe("partner approval and merge (V6–V8)", () => {
  beforeEach(() => resetMockState({ latencyMs: 0 }));

  it("only a partner approves, and never while a conflict is unresolved", async () => {
    await asArjun();
    const complete = (await mockApi.reviews.preview(OPEN, MP_3)).preview;
    expect(await codeOf(mockApi.reviews.approve(OPEN, approvalOf(complete, 2), { idempotencyKey: key() }))).toMatchObject({ status: 403, details: { required_permission: "review.approve" } });
    await asKabir();
    expect(await codeOf(mockApi.reviews.approve(OPEN, approvalOf(complete, 2), { idempotencyKey: key() }))).toMatchObject({ status: 403 });

    await asArjun();
    await saveMain();
    const conflicted = (await mockApi.reviews.createPreview(OPEN, {})).preview;
    await asMaya();
    expect(await codeOf(mockApi.reviews.approve(OPEN, approvalOf(conflicted, 2), { idempotencyKey: key() }))).toMatchObject({ status: 409, code: "conflicts_unresolved" });
  });

  it("refuses an approval of drafts that changed since the partner looked, and says what moved", async () => {
    await asMaya();
    const seen = (await mockApi.reviews.preview(OPEN, MP_3)).preview;
    await saveMain();
    const stale = await codeOf(mockApi.reviews.approve(OPEN, approvalOf(seen, 2), { idempotencyKey: key() }));
    expect(stale).toMatchObject({ status: 409, code: "stale_approval", details: { mismatches: ["left_head_changed"] } });
    expect((stale.details["current"] as { preview_id: string }).preview_id).toBe(MP_3);
    expect((await mockApi.reviews.get(OPEN)).data.review.state).toBe("in_review");
  });

  it("a new saved version or a changed resolution retires the approval and returns the review to in review", async () => {
    await asMaya();
    const preview = (await mockApi.reviews.preview(OPEN, MP_3)).preview;
    const k = key();
    const approved = await mockApi.reviews.approve(OPEN, { ...approvalOf(preview, 2), comment: "Approved." }, { idempotencyKey: k });
    expect(approved.review).toEqual({ state: "approved", state_version: 3 });
    expect(approved.approval).toMatchObject({ status: "active", stale: false, left_revision_id: R1, right_revision_id: R5 });
    // The same action repeated returns the same approval; a second approval is refused.
    expect((await mockApi.reviews.approve(OPEN, { ...approvalOf(preview, 2), comment: "Approved." }, { idempotencyKey: k })).approval.id).toBe(approved.approval.id);
    expect(await codeOf(mockApi.reviews.approve(OPEN, approvalOf(preview, 3), { idempotencyKey: key() }))).toMatchObject({ status: 409, code: "state_transition_invalid" });

    const saved = await saveMain();
    expect(saved.superseded_approval_ids).toEqual([approved.approval.id]);
    const detail = (await mockApi.reviews.get(OPEN)).data;
    expect(detail.review).toMatchObject({ state: "in_review", state_version: 4 });
    expect(detail.approvals[0]).toMatchObject({ status: "superseded", status_reason: "left_head_changed", stale: false });
    expect((await mockApi.reviews.history(OPEN)).items.at(-1)).toMatchObject({ from: "approved", to: "in_review", actor: { kind: "system" }, cause: "left_head_changed" });
    // The retired approval can never be used to merge.
    expect(await codeOf(mockApi.reviews.merge(OPEN, { approval_id: approved.approval.id, expected_state_version: 4, expected_target_head_version: 2, expected_source_head_version: 3 }, { idempotencyKey: key() }))).toMatchObject({
      status: 409,
      code: "state_transition_invalid",
    });
  });

  it("a partner can withdraw an approval", async () => {
    await asMaya();
    const preview = (await mockApi.reviews.preview(OPEN, MP_3)).preview;
    const { approval } = await mockApi.reviews.approve(OPEN, approvalOf(preview, 2), { idempotencyKey: key() });
    await asArjun();
    expect(await codeOf(mockApi.reviews.revokeApproval(OPEN, approval.id, { expected_state_version: 3 }))).toMatchObject({ status: 403, details: { required_permission: "review.approve" } });
    await asMaya();
    const revoked = await mockApi.reviews.revokeApproval(OPEN, approval.id, { expected_state_version: 3, reason: "Need client confirmation." });
    expect(revoked.approval).toMatchObject({ status: "revoked", status_reason: "manual_revoke" });
    expect(revoked.review).toMatchObject({ state: "in_review", state_version: 4 });
    expect(await codeOf(mockApi.reviews.revokeApproval(OPEN, approval.id, { expected_state_version: 4 }))).toMatchObject({ status: 409, code: "approval_not_active" });
  });

  it("the merge is refused while main has unsaved edits, and nothing changes", async () => {
    await asMaya();
    const preview = (await mockApi.reviews.preview(OPEN, MP_3)).preview;
    const { approval } = await mockApi.reviews.approve(OPEN, approvalOf(preview, 2), { idempotencyKey: key() });
    const before = await mockApi.branches.get(MAIN);
    const body = { approval_id: approval.id, expected_state_version: 3, expected_target_head_version: 1, expected_source_head_version: 3 };
    expect(await codeOf(mockApi.reviews.merge(OPEN, body, { idempotencyKey: key() }))).toMatchObject({
      status: 409,
      code: "working_copy_dirty",
      details: { branch_id: BR_MAIN, working_version: 3, saved_version: 1 },
    });
    expect(await mockApi.branches.get(MAIN)).toEqual(before);
    const detail = (await mockApi.reviews.get(OPEN)).data;
    expect(detail.review).toMatchObject({ state: "approved", state_version: 3 });
    expect(detail.approvals[0]?.status).toBe("active");
    expect((await mockApi.documents.versions(CASE_ACQ, DOC_AGR)).items).toHaveLength(5);
    // Editors cannot merge at all.
    await asArjun();
    expect(await codeOf(mockApi.reviews.merge(OPEN, body, { idempotencyKey: key() }))).toMatchObject({ status: 403, details: { required_permission: "review.approve" } });
  });

  it("merges atomically after the conflict is resolved and approved; a repeat does not merge twice", async () => {
    await asArjun();
    await saveMain();
    const { preview } = await mockApi.reviews.createPreview(OPEN, {});
    const conflict = preview.conflicts[0];
    if (!conflict) throw new Error("no conflict");
    const resolved = await mockApi.reviews.resolve(
      OPEN,
      preview.id,
      { expected_resolution_version: 0, resolutions: [{ conflict_id: conflict.conflict_id, choice: "take_right", reason: "Agreed in the earlier review." }] },
      { idempotencyKey: key() },
    );

    await asMaya();
    const { approval, review } = await mockApi.reviews.approve(OPEN, approvalOf(resolved.preview, 2), { idempotencyKey: key() });
    const body = { approval_id: approval.id, expected_state_version: review.state_version, expected_target_head_version: 2, expected_source_head_version: 3 };
    expect(await codeOf(mockApi.reviews.merge(OPEN, { ...body, expected_state_version: 2 }, { idempotencyKey: key() }))).toMatchObject({ status: 409, code: "state_version_mismatch" });
    expect(await codeOf(mockApi.reviews.merge(OPEN, { ...body, expected_source_head_version: 9 }, { idempotencyKey: key() }))).toMatchObject({ status: 409, code: "head_version_mismatch" });

    const k = key();
    const merged = await mockApi.reviews.merge(OPEN, body, { idempotencyKey: k });
    expect(merged.review).toMatchObject({ state: "merged", state_version: 4, merged_by: { display_name: "Maya Sen" } });
    expect(merged.approval).toMatchObject({ status: "consumed", status_reason: "merged", merge_revision_id: merged.merge_revision.id });
    expect(merged.merge_revision).toMatchObject({
      revision_no: 7,
      kind: "merge",
      branch_name: "main",
      parent_revision_id: preview.left_revision_id,
      merge_parent_revision_id: R5,
      content_hash: approval.result_hash,
      change_note: "Merge 'arjun-liability-cap' into 'main'",
    });
    expect(merged.target_branch).toMatchObject({ id: BR_MAIN, head_revision_id: merged.merge_revision.id, head_version: 3, dirty: false });
    // The open comments on the source draft come along to main.
    expect(merged.carried_comment_ids.length).toBeGreaterThan(0);
    const carried = await mockApi.comments.list(MAIN);
    expect(carried.items.filter((comment) => comment.review_request_id === RV_2).map((comment) => comment.id).sort()).toEqual([...merged.carried_comment_ids].sort());

    // Main now has the merged text, and the source draft is untouched.
    const working = await mockApi.branches.workingCopy(MAIN);
    const liability = working.blocks.find((block) => block.block_id === B_LIAB);
    expect(liability && blockText(liability)).toContain("excluding liability for fraud");
    expect((await mockApi.branches.get(ARJUN)).head_revision_id).toBe(R5);

    // Same key: the first result again. A different key: already merged.
    const replay = await mockApi.reviews.merge(OPEN, body, { idempotencyKey: k });
    expect(replay.merge_revision.id).toBe(merged.merge_revision.id);
    expect((await mockApi.documents.versions(CASE_ACQ, DOC_AGR)).items).toHaveLength(7);
    expect(await codeOf(mockApi.reviews.merge(OPEN, body, { idempotencyKey: key() }))).toMatchObject({
      status: 409,
      code: "already_merged",
      details: { merge_revision_id: merged.merge_revision.id },
    });
    expect(await codeOf(mockApi.reviews.createPreview(OPEN, {}))).toMatchObject({ status: 409, code: "state_transition_invalid" });

    const list = await mockApi.reviews.list(CASE_ACQ, DOC_AGR, { state: "merged" });
    expect(list.items.map((item) => item.id).sort()).toEqual([RV_1, RV_2].sort());
    expect((await mockApi.reviews.history(OPEN)).items.at(-1)).toMatchObject({ from: "approved", to: "merged" });
    // A later review between the same drafts starts from the merged-in version, so nothing is applied twice.
    expect((await mockApi.branches.get(MAIN)).open_reviews).toEqual([]);
  });

  it("uses R2 and R4's shared starting point R1 for the earlier merge", async () => {
    await asKabir();
    const { preview } = await mockApi.reviews.preview(MERGED, MP_2);
    expect([preview.left_revision_id, preview.right_revision_id, preview.base_revision_id]).toEqual([R2, R4, R1]);
  });
});
