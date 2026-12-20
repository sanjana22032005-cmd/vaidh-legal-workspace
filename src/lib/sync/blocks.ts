/**
 * The canonical block model (API contracts §3, schema §2.5) and its two-way mapping to
 * the editor's document. Every block keeps its `block_id` through edits, saves and merges.
 */
import type { Block, BlockList, EditChange, Run, WorkingBlock } from "@/lib/api/types";
import { uuid } from "@/lib/ids";

/** Structurally the editor's JSON document (TipTap JSONContent), without depending on it. */
export interface DocNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  text?: string;
  marks?: { type: string }[];
}

export const NODE_PARAGRAPH = "paragraph";
export const NODE_HEADING = "heading";
export const NODE_LIST_ITEM = "listItem";
export const LIST_BULLET = "bullet";
export const LIST_NUMBERED = "ordered";

/** Adjacent runs with the same formatting are one run; empty runs are dropped. */
export function normaliseRuns(runs: readonly Run[]): Run[] {
  const out: Run[] = [];
  for (const run of runs) {
    if (run.text === "") continue;
    const last = out.at(-1);
    if (last && last.bold === run.bold && last.italic === run.italic) last.text += run.text;
    else out.push({ text: run.text, bold: run.bold, italic: run.italic });
  }
  return out;
}

export function blockText(block: Pick<Block, "runs">): string {
  return block.runs.map((run) => run.text).join("");
}

/** A block without the working copy's `rev`, in a fixed key order. */
export function stripRev(block: Block | WorkingBlock): Block {
  return {
    block_id: block.block_id,
    type: block.type,
    level: block.level ?? null,
    list: block.list ? { kind: block.list.kind, depth: block.list.depth } : null,
    lang: block.lang ?? null,
    runs: normaliseRuns(block.runs),
  };
}

/** Same content (type, level, list, language and text with formatting); `rev` is ignored. */
export function sameBlock(a: Block, b: Block): boolean {
  return JSON.stringify(stripRev(a)) === JSON.stringify(stripRev(b));
}

export function sameBlocks(a: readonly Block[], b: readonly Block[]): boolean {
  return a.length === b.length && a.every((block, i) => {
    const other = b[i];
    return other !== undefined && sameBlock(block, other);
  });
}

function runsToNodes(runs: readonly Run[]): DocNode[] {
  return normaliseRuns(runs).map((run) => {
    const marks = [
      ...(run.bold ? [{ type: "bold" }] : []),
      ...(run.italic ? [{ type: "italic" }] : []),
    ];
    return { type: "text", text: run.text, ...(marks.length > 0 ? { marks } : {}) };
  });
}

export function blockToNode(block: Block): DocNode {
  const content = runsToNodes(block.runs);
  const base = { blockId: block.block_id, lang: block.lang ?? null };
  const body = content.length > 0 ? { content } : {};
  if (block.type === "heading") {
    return { type: NODE_HEADING, attrs: { ...base, level: block.level ?? 1 }, ...body };
  }
  if (block.type === "list_item") {
    return {
      type: NODE_LIST_ITEM,
      attrs: { ...base, kind: block.list?.kind ?? LIST_BULLET, depth: block.list?.depth ?? 0 },
      ...body,
    };
  }
  return { type: NODE_PARAGRAPH, attrs: base, ...body };
}

/** Blocks → editor document. An empty draft gets one empty paragraph to type into. */
export function blocksToDoc(blocks: readonly Block[]): DocNode {
  const content =
    blocks.length > 0
      ? blocks.map(blockToNode)
      : [{ type: NODE_PARAGRAPH, attrs: { blockId: uuid(), lang: null } }];
  return { type: "doc", content };
}

function nodeRuns(node: DocNode): Run[] {
  return normaliseRuns(
    (node.content ?? []).flatMap((child) => {
      if (child.type !== "text" || typeof child.text !== "string") return [];
      const marks = new Set((child.marks ?? []).map((mark) => mark.type));
      return [{ text: child.text.normalize("NFC"), bold: marks.has("bold"), italic: marks.has("italic") }];
    }),
  );
}

export function nodeToBlock(node: DocNode): Block {
  const attrs = node.attrs ?? {};
  const block_id = typeof attrs["blockId"] === "string" && attrs["blockId"] ? attrs["blockId"] : uuid();
  const lang = typeof attrs["lang"] === "string" && attrs["lang"] ? attrs["lang"] : null;
  const runs = nodeRuns(node);
  if (node.type === NODE_HEADING) {
    const level = typeof attrs["level"] === "number" ? attrs["level"] : 1;
    return { block_id, type: "heading", level, list: null, lang, runs };
  }
  if (node.type === NODE_LIST_ITEM) {
    const rawKind = typeof attrs["kind"] === "string" ? attrs["kind"] : LIST_BULLET;
    const normalizedKind = rawKind === "numbered" || rawKind === "ordered" ? LIST_NUMBERED : LIST_BULLET;
    const list: BlockList = {
      kind: normalizedKind,
      depth: typeof attrs["depth"] === "number" ? attrs["depth"] : 0,
    };
    return { block_id, type: "list_item", level: null, list, lang, runs };
  }
  return { block_id, type: "paragraph", level: null, list: null, lang, runs };
}

/** Editor document → blocks, in reading order. */
export function docToBlocks(doc: DocNode): Block[] {
  return (doc.content ?? []).map(nodeToBlock);
}

/** Puts `block` straight after `afterId` (null = first; an unknown anchor = last). */
export function placeAfter<T extends { block_id: string }>(list: readonly T[], block: T, afterId: string | null): T[] {
  const out = list.filter((item) => item.block_id !== block.block_id);
  if (afterId === null) return [block, ...out];
  const at = out.findIndex((item) => item.block_id === afterId);
  if (at < 0) return [...out, block];
  return [...out.slice(0, at + 1), block, ...out.slice(at + 1)];
}

/** Indices of one longest increasing subsequence of `values`. */
function longestIncreasing(values: readonly number[]): Set<number> {
  const tails: number[] = [];
  const previous: number[] = new Array<number>(values.length).fill(-1);
  values.forEach((value, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((values[tails[mid] ?? 0] ?? 0) < value) lo = mid + 1;
      else hi = mid;
    }
    previous[i] = lo > 0 ? (tails[lo - 1] ?? -1) : -1;
    tails[lo] = i;
  });
  const keep = new Set<number>();
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i] ?? -1) keep.add(i);
  return keep;
}

/**
 * The per-block changes that turn `base` (what the server is believed to hold) into
 * `local` (what is in the editor). `base_rev` is the `rev` each change was based on;
 * the server uses it to decide between applying a change and reporting a conflict.
 */
export function diffBlocks(base: readonly WorkingBlock[], local: readonly Block[]): EditChange[] {
  const baseById = new Map(base.map((block) => [block.block_id, block]));
  const localIds = new Set(local.map((block) => block.block_id));
  const changes: EditChange[] = [];

  for (const block of base) {
    if (!localIds.has(block.block_id)) {
      changes.push({ block_id: block.block_id, action: "delete", base_rev: block.rev });
    }
  }

  // Blocks present on both sides keep their place unless their relative order changed.
  const basePosition = new Map(
    base.filter((block) => localIds.has(block.block_id)).map((block, i) => [block.block_id, i]),
  );
  const common = local.filter((block) => baseById.has(block.block_id));
  const inPlace = longestIncreasing(common.map((block) => basePosition.get(block.block_id) ?? 0));
  const moved = new Set(common.filter((_, i) => !inPlace.has(i)).map((block) => block.block_id));

  let previousId: string | null = null;
  for (const block of local) {
    const before = baseById.get(block.block_id);
    if (!before) {
      changes.push({
        block_id: block.block_id,
        action: "insert",
        after_block_id: previousId,
        base_rev: 0,
        block: stripRev(block),
      });
    } else {
      if (!sameBlock(before, block)) {
        changes.push({ block_id: block.block_id, action: "update", base_rev: before.rev, block: stripRev(block) });
      }
      if (moved.has(block.block_id)) {
        changes.push({ block_id: block.block_id, action: "move", after_block_id: previousId, base_rev: before.rev });
      }
    }
    previousId = block.block_id;
  }
  return changes;
}

/** Applies one accepted change to a working copy, stamping the block with `version`. */
export function applyChange(blocks: readonly WorkingBlock[], change: EditChange, version: number): WorkingBlock[] {
  switch (change.action) {
    case "delete":
      return blocks.filter((block) => block.block_id !== change.block_id);
    case "update":
      return blocks.map((block) =>
        block.block_id === change.block_id ? { ...stripRev(change.block), rev: version } : block,
      );
    case "insert":
      return placeAfter(blocks, { ...stripRev(change.block), rev: version }, change.after_block_id);
    case "move": {
      const block = blocks.find((item) => item.block_id === change.block_id);
      return block ? placeAfter(blocks, { ...block, rev: version }, change.after_block_id) : [...blocks];
    }
  }
}
