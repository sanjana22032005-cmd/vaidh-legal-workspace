/**
 * X1: two-way diff of two saved revisions. Blocks are matched by `block_id`, so a clause
 * that moved without being edited is "moved", never "deleted plus added". Words are
 * compared inside a modified block.
 */
import type { Block, DiffChange } from "@/lib/api/types";
import { blockText, sameBlock } from "@/lib/sync/blocks";
import { lcs, wordDiff } from "@/lib/textDiff";

export { lcs, wordDiff };

/** The heading a block sits under: the nearest heading at or before it. */
function headingAt(content: readonly Block[], index: number): string | null {
  for (let i = index; i >= 0; i--) {
    const block = content[i];
    if (block?.type === "heading") return blockText(block) || null;
  }
  return null;
}

export function diffRevisions(
  from: readonly Block[],
  to: readonly Block[],
): { summary: { added: number; deleted: number; modified: number; moved: number; unchanged: number }; changes: DiffChange[] } {
  const fromIndex = new Map(from.map((block, index) => [block.block_id, index]));
  const toIndex = new Map(to.map((block, index) => [block.block_id, index]));
  // Blocks present on both sides that kept their relative order did not move.
  const commonFrom = from.filter((block) => toIndex.has(block.block_id)).map((block) => block.block_id);
  const commonTo = to.filter((block) => fromIndex.has(block.block_id)).map((block) => block.block_id);
  const inPlace = new Set(lcs(commonFrom, commonTo).map(([i]) => commonFrom[i]));

  const summary = { added: 0, deleted: 0, modified: 0, moved: 0, unchanged: 0 };
  const changes: DiffChange[] = [];
  to.forEach((after, index) => {
    const was = fromIndex.get(after.block_id);
    if (was === undefined) {
      summary.added++;
      changes.push({ block_id: after.block_id, change: "added", clause_heading: headingAt(to, index), before: null, after, word_diff: null, moved: null });
      return;
    }
    const before = from[was] as Block;
    const moved = inPlace.has(after.block_id) ? null : { from_index: was, to_index: index };
    if (!sameBlock(before, after)) {
      summary.modified++;
      changes.push({
        block_id: after.block_id,
        change: "modified",
        clause_heading: headingAt(to, index),
        before,
        after,
        word_diff: wordDiff(blockText(before), blockText(after)),
        moved,
      });
    } else if (moved) {
      summary.moved++;
      changes.push({ block_id: after.block_id, change: "moved", clause_heading: headingAt(to, index), before, after, word_diff: null, moved });
    } else {
      summary.unchanged++;
    }
  });
  from.forEach((before, index) => {
    if (toIndex.has(before.block_id)) return;
    summary.deleted++;
    changes.push({ block_id: before.block_id, change: "deleted", clause_heading: headingAt(from, index), before, after: null, word_diff: null, moved: null });
  });
  return { summary, changes };
}
