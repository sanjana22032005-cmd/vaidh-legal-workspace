// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import type { MergeConflict, MergePreview } from "@/lib/api/types";
import { conflictCounts, customBlock, describeProblem, previewOutdated, waitingOnMe } from "@/features/reviews/model";

const fail = (code: string, details: Record<string, unknown> = {}) => new ApiError({ status: 409, code, details });
const block = (text: string) => ({ block_id: "b1", type: "list_item" as const, level: null, list: { kind: "bullet", depth: 1 }, lang: null, runs: [{ text, bold: true, italic: false }] });
const conflict: MergeConflict = { conflict_id: "c1", block_id: "b1", type: "modify_modify", clause_heading: "2. Liability cap", base: block("base"), left: block("left"), right: block("right") };

describe("review problems", () => {
  it("names the way out of each merge refusal", () => {
    expect(describeProblem(fail("preview_outdated")).recovery).toBe("new_preview");
    expect(describeProblem(fail("resolution_version_stale")).recovery).toBe("reload");
    expect(describeProblem(fail("conflicts_unresolved")).recovery).toBe("resolve");
    expect(describeProblem(fail("already_merged")).recovery).toBe("open_merge");
    expect(describeProblem(fail("working_copy_dirty")).recovery).toBe("save_target");
    expect(describeProblem(fail("review_already_open")).recovery).toBe("open_existing");
    expect(describeProblem(fail("merge_base_ambiguous", { candidate_revision_ids: ["aaaaaaaa-1", "bbbbbbbb-2"] }))).toMatchObject({
      recovery: null,
      details: ["Candidate version aaaaaaaa", "Candidate version bbbbbbbb"],
    });
  });

  it("says what moved when an approval is stale", () => {
    const problem = describeProblem(fail("stale_approval", { mismatches: ["left_head_changed", "result_changed"] }));
    expect(problem.details).toEqual(["The target draft has a newer saved version", "The combined text changed"]);
    expect(problem.message).toContain("nothing was merged");
  });
});

describe("review derivations", () => {
  const preview = { conflicts: [conflict, { ...conflict, conflict_id: "c2" }], resolutions: { c1: { choice: "take_left", chosen_block: null, reason: "r", resolved_by: "u", retained_comment_ids: [] } } } as unknown as MergePreview;

  it("counts resolved and unresolved conflicts", () => {
    expect(conflictCounts(preview)).toEqual({ total: 2, resolved: 1, unresolved: 1 });
    expect(conflictCounts(null)).toEqual({ total: 0, resolved: 0, unresolved: 0 });
  });

  it("knows a preview is outdated once either draft has a newer saved version", () => {
    const made = { left_revision_id: "L", right_revision_id: "R" };
    expect(previewOutdated(made, { head_revision_id: "L" }, { head_revision_id: "R" })).toBe(false);
    expect(previewOutdated(made, { head_revision_id: "L2" }, { head_revision_id: "R" })).toBe(true);
    expect(previewOutdated(made, { head_revision_id: "L" }, { head_revision_id: "R2" })).toBe(true);
  });

  it("keeps the paragraph's identity and list level for custom wording", () => {
    expect(customBlock(conflict, "new wording")).toEqual({ ...block("x"), runs: [{ text: "new wording", bold: false, italic: false }] });
    expect(customBlock({ ...conflict, left: null, right: null, base: null }, "x")).toBeNull();
  });

  it("works out who a review is waiting on from the server's permissions", () => {
    const arjun = { id: "arjun", role: "editor" as const, permissions: ["review.request", "review.request_changes"] as const };
    const maya = { id: "maya", role: "partner" as const, permissions: ["review.request", "review.request_changes", "review.approve"] as const };
    const kabir = { id: "kabir", role: "reviewer" as const, permissions: ["review.request_changes"] as const };
    const review = (state: "draft" | "in_review" | "changes_requested" | "approved" | "merged") => ({ state, requested_by: { id: "arjun", display_name: "Arjun" } });
    expect(waitingOnMe(review("in_review"), arjun)).toBe(false);
    expect(waitingOnMe(review("in_review"), kabir)).toBe(true);
    expect(waitingOnMe(review("in_review"), maya)).toBe(true);
    expect(waitingOnMe(review("changes_requested"), arjun)).toBe(true);
    expect(waitingOnMe(review("changes_requested"), maya)).toBe(false);
    expect(waitingOnMe(review("approved"), maya)).toBe(true);
    expect(waitingOnMe(review("approved"), arjun)).toBe(false);
    expect(waitingOnMe(review("merged"), maya)).toBe(false);
  });
});
