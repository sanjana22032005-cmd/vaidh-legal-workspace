/**
 * Mock only: a port of the backend's deterministic block-level three-way merge
 * (merge/engine.py in docs/specs/BACKEND_REFERENCE_STAGE5_6.md) so the sample services return
 * the same conflicts, automatic merges and combined text the FastAPI backend would.
 * The app itself never merges: it shows what X2–X4 return. Pure; no state, no React.
 *
 * "left" is the target branch head, "right" the source branch head.
 */
import type { AutoMergedBlock, Block, MergeConflict, StoredResolution, Uuid } from "@/lib/api/types";
import { sameBlock, stripRev } from "@/lib/sync/blocks";
import { lcs } from "./backend/diff";

export interface RevisionNode {
  id: Uuid;
  parent_revision_id: Uuid | null;
  merge_parent_revision_id: Uuid | null;
}

/** A stable UUID-shaped ID for a conflict, from its inputs (the backend uses a UUIDv5). */
export function conflictId(blockId: Uuid, type: string, baseId: Uuid, leftId: Uuid, rightId: Uuid): Uuid {
  const key = `${baseId}:${leftId}:${rightId}:${blockId}:${type}`;
  const words = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b];
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    for (let w = 0; w < words.length; w++) {
      words[w] = Math.imul((words[w] ?? 0) ^ (code + w * 31), 0x01000193 + w * 2) >>> 0;
      words[w] = (((words[w] ?? 0) << 13) | ((words[w] ?? 0) >>> 19)) >>> 0;
    }
  }
  const hex = words.map((word) => word.toString(16).padStart(8, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function ancestors(byId: ReadonlyMap<Uuid, RevisionNode>, start: Uuid): Set<Uuid> {
  const seen = new Set<Uuid>();
  const queue = [start];
  while (queue.length > 0) {
    const id = queue.pop() as Uuid;
    const node = byId.get(id);
    if (!node || seen.has(id)) continue;
    seen.add(id);
    if (node.parent_revision_id) queue.push(node.parent_revision_id);
    if (node.merge_parent_revision_id) queue.push(node.merge_parent_revision_id);
  }
  return seen;
}

/**
 * The lowest common ancestor over both parent links. `lca` is null when there is none
 * (candidates empty) or more than one (criss-cross history; candidates lists them).
 * Nothing is guessed.
 */
export function findUniqueLca(
  revisions: readonly RevisionNode[],
  leftId: Uuid,
  rightId: Uuid,
): { lca: Uuid | null; candidates: Uuid[] } {
  const byId = new Map(revisions.map((revision) => [revision.id, revision]));
  const right = ancestors(byId, rightId);
  const common = [...ancestors(byId, leftId)].filter((id) => right.has(id));
  const maximal = common
    .filter((id) => !common.some((other) => other !== id && ancestors(byId, other).has(id)))
    .sort();
  const [only] = maximal;
  return maximal.length === 1 && only ? { lca: only, candidates: [] } : { lca: null, candidates: maximal };
}

export interface MergeComputation {
  mergedBlocks: Block[];
  conflicts: MergeConflict[];
  autoMerged: AutoMergedBlock[];
}

function headingMap(blocks: readonly Block[]): Map<Uuid, string | null> {
  const result = new Map<Uuid, string | null>();
  let current: string | null = null;
  for (const block of blocks) {
    if (block.type === "heading") current = block.runs.map((run) => run.text).join("").trim() || null;
    result.set(block.block_id, current);
  }
  return result;
}

/** Shared block IDs whose relative order changed. */
function movedIds(baseOrder: readonly Uuid[], sideOrder: readonly Uuid[]): Set<Uuid> {
  const baseSet = new Set(baseOrder);
  const sideSet = new Set(sideOrder);
  const commonBase = baseOrder.filter((id) => sideSet.has(id));
  const commonSide = sideOrder.filter((id) => baseSet.has(id));
  const stable = new Set(lcs(commonBase, commonSide).map(([i]) => commonBase[i]));
  return new Set(commonBase.filter((id) => !stable.has(id)));
}

const START = "__START__";

function moveSignature(order: readonly Uuid[], id: Uuid, shared: ReadonlySet<Uuid>): string | null {
  const index = order.indexOf(id);
  if (index < 0) return null;
  for (let j = index - 1; j >= 0; j--) {
    const candidate = order[j];
    if (candidate !== undefined && shared.has(candidate)) return candidate;
  }
  return START;
}

function insertAfter(order: Uuid[], anchor: Uuid | null, id: Uuid): void {
  if (order.includes(id)) return;
  if (anchor === null) {
    order.unshift(id);
    return;
  }
  const index = order.indexOf(anchor);
  if (index < 0) order.push(id);
  else order.splice(index + 1, 0, id);
}

function previousPresent(sideOrder: readonly Uuid[], id: Uuid, present: ReadonlySet<Uuid>): Uuid | null {
  const index = sideOrder.indexOf(id);
  for (let j = index - 1; j >= 0; j--) {
    const candidate = sideOrder[j];
    if (candidate !== undefined && present.has(candidate)) return candidate;
  }
  return null;
}

export function threeWayMerge(input: {
  baseId: Uuid;
  leftId: Uuid;
  rightId: Uuid;
  base: readonly Block[];
  left: readonly Block[];
  right: readonly Block[];
}): MergeComputation {
  const base = input.base.map(stripRev);
  const left = input.left.map(stripRev);
  const right = input.right.map(stripRev);
  const baseMap = new Map(base.map((block) => [block.block_id, block]));
  const leftMap = new Map(left.map((block) => [block.block_id, block]));
  const rightMap = new Map(right.map((block) => [block.block_id, block]));
  const baseOrder = base.map((block) => block.block_id);
  const leftOrder = left.map((block) => block.block_id);
  const rightOrder = right.map((block) => block.block_id);
  const headings = { left: headingMap(left), right: headingMap(right), base: headingMap(base) };
  const leftMoved = movedIds(baseOrder, leftOrder);
  const rightMoved = movedIds(baseOrder, rightOrder);
  const shared = new Set(baseOrder.filter((id) => leftMap.has(id) && rightMap.has(id)));

  const resolved = new Map<Uuid, Block>();
  const deleted = new Set<Uuid>();
  const conflicts: MergeConflict[] = [];
  const autoMerged: AutoMergedBlock[] = [];
  const moveWinner = new Map<Uuid, "left" | "right">();
  const cid = (blockId: Uuid, type: string) => conflictId(blockId, type, input.baseId, input.leftId, input.rightId);
  const auto = (block_id: Uuid, kind: string, clause_heading: string | null) =>
    autoMerged.push({ block_id, kind, clause_heading });

  for (const id of baseOrder) {
    const b = baseMap.get(id) as Block;
    const l = leftMap.get(id) ?? null;
    const r = rightMap.get(id) ?? null;
    const heading = headings.left.get(id) ?? headings.right.get(id) ?? headings.base.get(id) ?? null;
    const lMod = l !== null && !sameBlock(b, l);
    const rMod = r !== null && !sameBlock(b, r);

    if (!l && !r) {
      deleted.add(id);
      auto(id, "both_deleted", heading);
      continue;
    }
    if (!l && r && rMod) {
      resolved.set(id, r);
      conflicts.push({ conflict_id: cid(id, "delete_modify"), block_id: id, type: "delete_modify", clause_heading: heading, base: b, left: null, right: r });
      continue;
    }
    if (!r && l && lMod) {
      resolved.set(id, l);
      conflicts.push({ conflict_id: cid(id, "modify_delete"), block_id: id, type: "modify_delete", clause_heading: heading, base: b, left: l, right: null });
      continue;
    }
    if (!l) {
      deleted.add(id);
      auto(id, "left_deleted", heading);
      continue;
    }
    if (!r) {
      deleted.add(id);
      auto(id, "right_deleted", heading);
      continue;
    }

    if (lMod && rMod) {
      resolved.set(id, l);
      if (sameBlock(l, r)) auto(id, "identical_edit", heading);
      else conflicts.push({ conflict_id: cid(id, "modify_modify"), block_id: id, type: "modify_modify", clause_heading: heading, base: b, left: l, right: r });
    } else if (lMod) {
      resolved.set(id, l);
      auto(id, "left_modified", heading);
    } else if (rMod) {
      resolved.set(id, r);
      auto(id, "right_modified", heading);
    } else {
      resolved.set(id, b);
    }

    // A move is settled separately, so one draft moving a clause and the other editing it both apply.
    const lMov = leftMoved.has(id);
    const rMov = rightMoved.has(id);
    if (lMov && rMov) {
      const lSig = moveSignature(leftOrder, id, shared);
      const rSig = moveSignature(rightOrder, id, shared);
      moveWinner.set(id, "left");
      if (lSig === rSig) auto(id, "identical_move", heading);
      else {
        conflicts.push({
          conflict_id: cid(id, "move_move"),
          block_id: id,
          type: "move_move",
          clause_heading: heading,
          base: b,
          left: l,
          right: r,
          left_after: lSig === START ? null : lSig,
          right_after: rSig === START ? null : rSig,
        });
      }
    } else if (lMov) {
      moveWinner.set(id, "left");
      auto(id, "left_moved", heading);
    } else if (rMov) {
      moveWinner.set(id, "right");
      auto(id, "right_moved", heading);
    }
  }

  const order = baseOrder.filter((id) => !deleted.has(id));
  for (const [id, side] of moveWinner) {
    const index = order.indexOf(id);
    if (index < 0) continue;
    order.splice(index, 1);
    insertAfter(order, previousPresent(side === "left" ? leftOrder : rightOrder, id, new Set(order)), id);
  }

  for (const id of leftOrder) {
    if (baseMap.has(id)) continue;
    const l = leftMap.get(id) as Block;
    const r = rightMap.get(id);
    const heading = headings.left.get(id) ?? null;
    if (r && !sameBlock(l, r)) {
      conflicts.push({ conflict_id: cid(id, "modify_modify"), block_id: id, type: "modify_modify", clause_heading: heading, base: null, left: l, right: r });
    } else {
      auto(id, "left_added", heading);
    }
    resolved.set(id, l);
    insertAfter(order, previousPresent(leftOrder, id, new Set(order)), id);
  }
  for (const id of rightOrder) {
    if (baseMap.has(id) || leftMap.has(id)) continue;
    resolved.set(id, rightMap.get(id) as Block);
    auto(id, "right_added", headings.right.get(id) ?? null);
    insertAfter(order, previousPresent(rightOrder, id, new Set(order)), id);
  }

  return {
    mergedBlocks: order.flatMap((id) => {
      const block = resolved.get(id);
      return block ? [block] : [];
    }),
    conflicts,
    autoMerged,
  };
}

/** The combined text, or null while any conflict has no resolution. */
export function applyResolutions(
  computation: MergeComputation,
  resolutions: Readonly<Record<Uuid, Pick<StoredResolution, "choice" | "chosen_block">>>,
): Block[] | null {
  if (computation.conflicts.some((conflict) => !resolutions[conflict.conflict_id])) return null;
  const byId = new Map(computation.mergedBlocks.map((block) => [block.block_id, block]));
  const order = computation.mergedBlocks.map((block) => block.block_id);
  const remove = (id: Uuid) => {
    const index = order.indexOf(id);
    if (index >= 0) order.splice(index, 1);
    byId.delete(id);
  };
  const place = (id: Uuid, block: Block) => {
    byId.set(id, stripRev(block));
    if (!order.includes(id)) order.push(id);
  };

  for (const conflict of computation.conflicts) {
    const resolution = resolutions[conflict.conflict_id];
    if (!resolution) return null;
    const id = conflict.block_id;
    const custom = resolution.chosen_block;
    if (conflict.type === "move_move") {
      if (resolution.choice === "delete") remove(id);
      else if (resolution.choice === "custom" && custom) byId.set(id, stripRev({ ...custom, block_id: id }));
      else if (order.includes(id)) {
        const anchor = (resolution.choice === "take_left" ? conflict.left_after : conflict.right_after) ?? null;
        order.splice(order.indexOf(id), 1);
        insertAfter(order, anchor, id);
      }
      continue;
    }
    if (resolution.choice === "delete") remove(id);
    else if (resolution.choice === "custom" && custom) place(id, { ...custom, block_id: id });
    else {
      const chosen = resolution.choice === "take_left" ? conflict.left : conflict.right;
      if (chosen) place(id, chosen);
      else remove(id);
    }
  }
  return order.flatMap((id) => {
    const block = byId.get(id);
    return block ? [block] : [];
  });
}
