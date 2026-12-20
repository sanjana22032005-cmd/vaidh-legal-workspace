/**
 * Word-level comparison of two texts. Used to mark what differs between two wordings on
 * screen (and by the sample services to answer X1). It only describes text; it decides nothing.
 */
import type { WordDiffOp } from "@/lib/api/types";

/** Longest common subsequence, as index pairs. */
export function lcs<T>(a: readonly T[], b: readonly T[]): [number, number][] {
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
