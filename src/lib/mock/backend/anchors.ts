/**
 * Schema §3.4 (`comments`, Integrity): on every new revision of a branch, each comment's
 * `anchor_status` is recomputed by testing whether its block is in that revision. A deleted
 * block flips its comments to `block_unresolved`, keeping the last-known quote.
 *
 * `passage_unresolved` is in the enum but the documents do not say when it applies. The mock
 * uses it when the block is still there and the quoted passage is no longer in its text.
 */
import type { Uuid } from "@/lib/api/types";
import { blockText } from "@/lib/sync/blocks";
import type { RevisionRecord } from "../fixtures";
import { getState } from "./state";

export function recomputeAnchors(branchId: Uuid, revision: RevisionRecord): void {
  const blocks = new Map(revision.content.map((block) => [block.block_id, block]));
  for (const comment of getState().comments) {
    if (comment.branch_id !== branchId) continue;
    const block = blocks.get(comment.block_id);
    const next = !block
      ? "block_unresolved"
      : comment.quote && !blockText(block).includes(comment.quote.text)
        ? "passage_unresolved"
        : "attached";
    if (next === "attached") {
      comment.unresolved_since_revision_id = null;
    } else if (comment.anchor_status !== next) {
      comment.unresolved_since_revision_id = revision.id;
    }
    comment.anchor_status = next;
  }
}
