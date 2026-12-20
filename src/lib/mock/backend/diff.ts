/**
 * X1: two-way diff of two saved revisions. Blocks are matched by `block_id`, so a clause
 * that moved without being edited is "moved", never "deleted plus added". Words are
 * compared inside a modified block.
 */
import type { Block, DiffChange, WordDiffOp } from "@/lib/api/types";
import { blockText, sameBlock } from "@/lib/sync/blocks";

/** Longest common subsequence, as index pairs. */
function lcs<T>(a: readonly T[], b: readonly T[]): [number, number][] {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const table = new Uint32Array(rows * cols);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * cols + j] =
        a[i] === b[j]
          ? (table[(i + 1) * cols + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * cols + j] ?? 0, table[i * cols + j + 1] ?? 0);
    }
  }
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if ((table[(i + 1) * cols + j] ?? 0) >= (table[i * cols + j + 1] ?? 0)) i++;
    else j++;
  }
  return pairs;
}

export function wordDiff(before: string, after: string): WordDiffOp[] {
  const a = before.split(/(\s+)/).filter(Boolean);
  const b = after.split(/(\s+)/).filter(Boolean);
  const ops: WordDiffOp[] = [];
  const push = (op: WordDiffOp["op"], text: string) => {
    if (!text) return;
    const last = ops.at(-1);
    if (last && last.op === op) last.text += text;
    else ops.push({ op, text });
  };
  let i = 0;
  let j = 0;
  for (const [x, y] of [...lcs(a, b), [a.length, b.length] as [number, number]]) {
    push("delete", a.slice(i, x).join(""));
    push("insert", b.slice(j, y).join(""));
    if (x < a.length) push("equal", a[x] ?? "");
    i = x + 1;
    j = y + 1;
  }
  return ops;
}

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
