"""Pure deterministic diff, LCA lookup, and block-level three-way merge engine."""

from __future__ import annotations

import copy
import difflib
import hashlib
import json
import re
import uuid
from dataclasses import dataclass
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.documents.blocks import (
    block_plain_text,
    blocks_equal,
    canonicalize_block,
    compute_content_hash,
    strip_rev,
)

ENGINE_VERSION = "vaidh-merge-v1"
_WORD_TOKEN_RE = re.compile(r"\S+|\s+")
_CONFLICT_NS = uuid.UUID("a4b9c1f0-5a2d-4c8f-9e12-3f71d08e2001")


def compute_inputs_hash(
    left_revision_id: uuid.UUID,
    right_revision_id: uuid.UUID,
    base_revision_id: uuid.UUID,
    engine_version: str = ENGINE_VERSION,
) -> str:
    payload = json.dumps(
        {
            "left": str(left_revision_id),
            "right": str(right_revision_id),
            "base": str(base_revision_id),
            "engine": engine_version,
        },
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _deterministic_conflict_id(
    block_id: str, conflict_type: str, base_id: uuid.UUID, left_id: uuid.UUID, right_id: uuid.UUID
) -> str:
    key = f"{base_id}:{left_id}:{right_id}:{block_id}:{conflict_type}"
    return str(uuid.uuid5(_CONFLICT_NS, key))


def _heading_map(blocks: list[dict[str, Any]]) -> dict[str, str | None]:
    """Map each block_id to its nearest preceding heading text (clause label)."""
    result: dict[str, str | None] = {}
    current: str | None = None
    for b in blocks:
        bid = b["block_id"]
        if b.get("type") == "heading":
            current = block_plain_text(b).strip() or None
            result[bid] = current
        else:
            result[bid] = current
    return result


def compute_word_diff(before_text: str, after_text: str) -> list[dict[str, str]]:
    """Compute word-level equal/delete/insert operations preserving whitespace."""
    a_tokens = _WORD_TOKEN_RE.findall(before_text)
    b_tokens = _WORD_TOKEN_RE.findall(after_text)
    matcher = difflib.SequenceMatcher(a=a_tokens, b=b_tokens, autojunk=False)
    ops: list[dict[str, str]] = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            ops.append({"op": "equal", "text": "".join(a_tokens[i1:i2])})
        elif tag == "delete":
            ops.append({"op": "delete", "text": "".join(a_tokens[i1:i2])})
        elif tag == "insert":
            ops.append({"op": "insert", "text": "".join(b_tokens[j1:j2])})
        elif tag == "replace":
            ops.append({"op": "delete", "text": "".join(a_tokens[i1:i2])})
            ops.append({"op": "insert", "text": "".join(b_tokens[j1:j2])})
    return ops


def _moved_block_ids(base_order: list[str], side_order: list[str]) -> set[str]:
    """Identify shared block IDs whose relative order changed (outside the LCS)."""
    base_set = set(base_order)
    side_set = set(side_order)
    common_base = [bid for bid in base_order if bid in side_set]
    common_side = [bid for bid in side_order if bid in base_set]
    if common_base == common_side:
        return set()
    matcher = difflib.SequenceMatcher(a=common_base, b=common_side, autojunk=False)
    stable: set[str] = set()
    for block in matcher.get_matching_blocks():
        for k in range(block.size):
            stable.add(common_base[block.a + k])
    return set(common_base) - stable


def _relative_move_signature(order: list[str], bid: str, shared: set[str]) -> str | None:
    """Return the nearest preceding shared block_id (or None if at start)."""
    try:
        idx = order.index(bid)
    except ValueError:
        return None
    for j in range(idx - 1, -1, -1):
        if order[j] in shared:
            return order[j]
    return "__START__"


def diff_revisions(
    from_blocks_raw: list[dict[str, Any]],
    to_blocks_raw: list[dict[str, Any]],
) -> tuple[dict[str, int], list[dict[str, Any]]]:
    """Two-way block- and word-level diff matched by stable block_id (X1)."""
    from_blocks = strip_rev(from_blocks_raw)
    to_blocks = strip_rev(to_blocks_raw)
    from_map = {b["block_id"]: (i, b) for i, b in enumerate(from_blocks)}
    to_map = {b["block_id"]: (i, b) for i, b in enumerate(to_blocks)}
    from_headings = _heading_map(from_blocks)
    to_headings = _heading_map(to_blocks)
    moved_ids = _moved_block_ids(
        [b["block_id"] for b in from_blocks],
        [b["block_id"] for b in to_blocks],
    )

    summary = {"added": 0, "deleted": 0, "modified": 0, "moved": 0, "unchanged": 0}
    changes: list[dict[str, Any]] = []

    # Process deletions in `from` order.
    for _idx, b in enumerate(from_blocks):
        bid = b["block_id"]
        if bid not in to_map:
            summary["deleted"] += 1
            changes.append(
                {
                    "block_id": bid,
                    "change": "deleted",
                    "clause_heading": from_headings.get(bid),
                    "before": b,
                    "after": None,
                    "word_diff": None,
                    "moved": None,
                }
            )

    # Process `to` order for added, modified, moved, unchanged.
    for to_idx, b in enumerate(to_blocks):
        bid = b["block_id"]
        if bid not in from_map:
            summary["added"] += 1
            changes.append(
                {
                    "block_id": bid,
                    "change": "added",
                    "clause_heading": to_headings.get(bid),
                    "before": None,
                    "after": b,
                    "word_diff": None,
                    "moved": None,
                }
            )
            continue

        from_idx, before_b = from_map[bid]
        is_mod = not blocks_equal(before_b, b)
        is_moved = bid in moved_ids
        if is_mod:
            summary["modified"] += 1
            changes.append(
                {
                    "block_id": bid,
                    "change": "modified",
                    "clause_heading": to_headings.get(bid) or from_headings.get(bid),
                    "before": before_b,
                    "after": b,
                    "word_diff": compute_word_diff(block_plain_text(before_b), block_plain_text(b)),
                    "moved": (
                        {"from_index": from_idx, "to_index": to_idx} if is_moved else None
                    ),
                }
            )
        elif is_moved:
            summary["moved"] += 1
            changes.append(
                {
                    "block_id": bid,
                    "change": "moved",
                    "clause_heading": to_headings.get(bid) or from_headings.get(bid),
                    "before": before_b,
                    "after": b,
                    "word_diff": None,
                    "moved": {"from_index": from_idx, "to_index": to_idx},
                }
            )
        else:
            summary["unchanged"] += 1

    return summary, changes


async def find_unique_lca(
    session: AsyncSession,
    *,
    case_id: uuid.UUID,
    document_id: uuid.UUID,
    left_revision_id: uuid.UUID,
    right_revision_id: uuid.UUID,
) -> tuple[uuid.UUID | None, list[uuid.UUID]]:
    """Find the unique lowest common ancestor over parent_revision_id and merge_parent_revision_id.

    Returns:
      - (lca_id, []) when a unique LCA exists.
      - (None, []) when no common ancestor exists (merge_base_not_found).
      - (None, [cand1, cand2, ...]) when multiple maximal common ancestors exist (criss-cross).
    """
    sql = text(
        """
        WITH RECURSIVE
        left_anc(id) AS (
            SELECT id FROM revisions
            WHERE id = :left_id AND case_id = :case_id AND document_id = :doc_id
            UNION
            SELECT p.parent_id
            FROM left_anc la
            JOIN revisions r
              ON r.id = la.id AND r.case_id = :case_id AND r.document_id = :doc_id
            CROSS JOIN LATERAL (
                VALUES (r.parent_revision_id), (r.merge_parent_revision_id)
            ) AS p(parent_id)
            WHERE p.parent_id IS NOT NULL
        ),
        right_anc(id) AS (
            SELECT id FROM revisions
            WHERE id = :right_id AND case_id = :case_id AND document_id = :doc_id
            UNION
            SELECT p.parent_id
            FROM right_anc ra
            JOIN revisions r
              ON r.id = ra.id AND r.case_id = :case_id AND r.document_id = :doc_id
            CROSS JOIN LATERAL (
                VALUES (r.parent_revision_id), (r.merge_parent_revision_id)
            ) AS p(parent_id)
            WHERE p.parent_id IS NOT NULL
        ),
        common(id) AS (
            SELECT id FROM left_anc
            INTERSECT
            SELECT id FROM right_anc
        ),
        -- Reachable strict ancestors of any common node
        strict_anc_of_common(id, origin) AS (
            SELECT p.parent_id, c.id
            FROM common c
            JOIN revisions r
              ON r.id = c.id AND r.case_id = :case_id AND r.document_id = :doc_id
            CROSS JOIN LATERAL (
                VALUES (r.parent_revision_id), (r.merge_parent_revision_id)
            ) AS p(parent_id)
            WHERE p.parent_id IS NOT NULL
            UNION
            SELECT p.parent_id, s.origin
            FROM strict_anc_of_common s
            JOIN revisions r
              ON r.id = s.id AND r.case_id = :case_id AND r.document_id = :doc_id
            CROSS JOIN LATERAL (
                VALUES (r.parent_revision_id), (r.merge_parent_revision_id)
            ) AS p(parent_id)
            WHERE p.parent_id IS NOT NULL
        )
        SELECT c.id
        FROM common c
        WHERE NOT EXISTS (
            SELECT 1 FROM strict_anc_of_common s
            JOIN common c2 ON c2.id = s.origin
            WHERE s.id = c.id AND s.origin <> c.id
        )
        ORDER BY c.id
        """
    )
    rows = (
        await session.execute(
            sql,
            {
                "case_id": case_id,
                "doc_id": document_id,
                "left_id": left_revision_id,
                "right_id": right_revision_id,
            },
        )
    ).all()
    candidates = [r.id for r in rows]
    if len(candidates) == 1:
        return candidates[0], []
    return None, candidates


@dataclass(frozen=True, slots=True)
class MergeComputation:
    """Deterministic output of the three-way merge engine."""

    merged_blocks: list[dict[str, Any]]
    conflicts: list[dict[str, Any]]
    auto_merged: list[dict[str, Any]]


def _insert_after(
    order: list[str],
    anchor: str | None,
    block_id: str,
) -> None:
    if block_id in order:
        return
    if anchor is None:
        order.insert(0, block_id)
        return
    try:
        idx = order.index(anchor)
        order.insert(idx + 1, block_id)
    except ValueError:
        order.append(block_id)


def _find_prev_present(side_order: list[str], bid: str, present: set[str]) -> str | None:
    try:
        idx = side_order.index(bid)
    except ValueError:
        return None
    for j in range(idx - 1, -1, -1):
        if side_order[j] in present:
            return side_order[j]
    return None


def three_way_merge(
    *,
    base_revision_id: uuid.UUID,
    left_revision_id: uuid.UUID,
    right_revision_id: uuid.UUID,
    base_blocks_raw: list[dict[str, Any]],
    left_blocks_raw: list[dict[str, Any]],
    right_blocks_raw: list[dict[str, Any]],
) -> MergeComputation:
    """Pure deterministic block-level three-way merge matched by stable block_id."""
    base_blocks = strip_rev(base_blocks_raw)
    left_blocks = strip_rev(left_blocks_raw)
    right_blocks = strip_rev(right_blocks_raw)

    base_map = {b["block_id"]: b for b in base_blocks}
    left_map = {b["block_id"]: b for b in left_blocks}
    right_map = {b["block_id"]: b for b in right_blocks}

    base_order = [b["block_id"] for b in base_blocks]
    left_order = [b["block_id"] for b in left_blocks]
    right_order = [b["block_id"] for b in right_blocks]

    headings_left = _heading_map(left_blocks)
    headings_right = _heading_map(right_blocks)
    headings_base = _heading_map(base_blocks)

    left_moved = _moved_block_ids(base_order, left_order)
    right_moved = _moved_block_ids(base_order, right_order)
    shared_all = set(base_order) & set(left_order) & set(right_order)

    resolved_content: dict[str, dict[str, Any]] = {}
    deleted_ids: set[str] = set()
    conflicts: list[dict[str, Any]] = []
    auto_merged: list[dict[str, Any]] = []
    conflict_content_ids: set[str] = set()
    move_winner: dict[str, str] = {}  # block_id -> 'left' | 'right'

    # 1. Inspect every block that existed in base.
    for bid in base_order:
        b_blk = base_map[bid]
        l_blk = left_map.get(bid)
        r_blk = right_map.get(bid)
        heading = headings_left.get(bid) or headings_right.get(bid) or headings_base.get(bid)

        l_del = l_blk is None
        r_del = r_blk is None
        l_mod = (not l_del) and (not blocks_equal(b_blk, l_blk))
        r_mod = (not r_del) and (not blocks_equal(b_blk, r_blk))
        l_mov = (not l_del) and (bid in left_moved)
        r_mov = (not r_del) and (bid in right_moved)

        # Delete cases
        if l_del and r_del:
            deleted_ids.add(bid)
            auto_merged.append(
                {"block_id": bid, "kind": "both_deleted", "clause_heading": heading}
            )
            continue
        if l_del and r_mod:
            conflict_content_ids.add(bid)
            resolved_content[bid] = copy.deepcopy(r_blk)  # placeholder until resolved
            conflicts.append(
                {
                    "conflict_id": _deterministic_conflict_id(
                        bid, "delete_modify", base_revision_id, left_revision_id, right_revision_id
                    ),
                    "block_id": bid,
                    "type": "delete_modify",
                    "clause_heading": heading,
                    "base": b_blk,
                    "left": None,
                    "right": r_blk,
                }
            )
            continue
        if r_del and l_mod:
            conflict_content_ids.add(bid)
            resolved_content[bid] = copy.deepcopy(l_blk)
            conflicts.append(
                {
                    "conflict_id": _deterministic_conflict_id(
                        bid, "modify_delete", base_revision_id, left_revision_id, right_revision_id
                    ),
                    "block_id": bid,
                    "type": "modify_delete",
                    "clause_heading": heading,
                    "base": b_blk,
                    "left": l_blk,
                    "right": None,
                }
            )
            continue
        if l_del:
            deleted_ids.add(bid)
            auto_merged.append(
                {"block_id": bid, "kind": "left_deleted", "clause_heading": heading}
            )
            continue
        if r_del:
            deleted_ids.add(bid)
            auto_merged.append(
                {"block_id": bid, "kind": "right_deleted", "clause_heading": heading}
            )
            continue

        # Both exist: resolve content.
        assert l_blk is not None and r_blk is not None
        if l_mod and r_mod:
            if blocks_equal(l_blk, r_blk):
                resolved_content[bid] = copy.deepcopy(l_blk)
                auto_merged.append(
                    {"block_id": bid, "kind": "identical_edit", "clause_heading": heading}
                )
            else:
                conflict_content_ids.add(bid)
                resolved_content[bid] = copy.deepcopy(l_blk)
                conflicts.append(
                    {
                        "conflict_id": _deterministic_conflict_id(
                            bid,
                            "modify_modify",
                            base_revision_id,
                            left_revision_id,
                            right_revision_id,
                        ),
                        "block_id": bid,
                        "type": "modify_modify",
                        "clause_heading": heading,
                        "base": b_blk,
                        "left": l_blk,
                        "right": r_blk,
                    }
                )
        elif l_mod:
            resolved_content[bid] = copy.deepcopy(l_blk)
            auto_merged.append(
                {"block_id": bid, "kind": "left_modified", "clause_heading": heading}
            )
        elif r_mod:
            resolved_content[bid] = copy.deepcopy(r_blk)
            auto_merged.append(
                {"block_id": bid, "kind": "right_modified", "clause_heading": heading}
            )
        else:
            resolved_content[bid] = copy.deepcopy(b_blk)

        # Resolve move separately so one side moving + other side editing both apply cleanly!
        if l_mov and r_mov:
            l_sig = _relative_move_signature(left_order, bid, shared_all)
            r_sig = _relative_move_signature(right_order, bid, shared_all)
            if l_sig == r_sig:
                move_winner[bid] = "left"
                auto_merged.append(
                    {"block_id": bid, "kind": "identical_move", "clause_heading": heading}
                )
            else:
                conflicts.append(
                    {
                        "conflict_id": _deterministic_conflict_id(
                            bid, "move_move", base_revision_id, left_revision_id, right_revision_id
                        ),
                        "block_id": bid,
                        "type": "move_move",
                        "clause_heading": heading,
                        "base": b_blk,
                        "left": l_blk,
                        "right": r_blk,
                        "left_after": None if l_sig == "__START__" else l_sig,
                        "right_after": None if r_sig == "__START__" else r_sig,
                    }
                )
                move_winner[bid] = "left"
        elif l_mov:
            move_winner[bid] = "left"
            auto_merged.append(
                {"block_id": bid, "kind": "left_moved", "clause_heading": heading}
            )
        elif r_mov:
            move_winner[bid] = "right"
            auto_merged.append(
                {"block_id": bid, "kind": "right_moved", "clause_heading": heading}
            )

    # 2. Compute merged block ordering starting from non-deleted base blocks.
    merged_order = [bid for bid in base_order if bid not in deleted_ids]

    # Apply moves deterministically.
    for bid, side in move_winner.items():
        if bid not in merged_order:
            continue
        side_order = left_order if side == "left" else right_order
        merged_order.remove(bid)
        anchor = _find_prev_present(side_order, bid, set(merged_order))
        _insert_after(merged_order, anchor, bid)

    # 3. Insert newly added blocks from left, then right (identical new IDs deduped).
    new_left = [bid for bid in left_order if bid not in base_map]
    new_right = [bid for bid in right_order if bid not in base_map]

    for bid in new_left:
        l_blk = left_map[bid]
        r_blk = right_map.get(bid)
        heading = headings_left.get(bid)
        if r_blk is not None and not blocks_equal(l_blk, r_blk):
            conflict_content_ids.add(bid)
            conflicts.append(
                {
                    "conflict_id": _deterministic_conflict_id(
                        bid, "modify_modify", base_revision_id, left_revision_id, right_revision_id
                    ),
                    "block_id": bid,
                    "type": "modify_modify",
                    "clause_heading": heading,
                    "base": None,
                    "left": l_blk,
                    "right": r_blk,
                }
            )
        else:
            auto_merged.append(
                {"block_id": bid, "kind": "left_added", "clause_heading": heading}
            )
        resolved_content[bid] = copy.deepcopy(l_blk)
        anchor = _find_prev_present(left_order, bid, set(merged_order))
        _insert_after(merged_order, anchor, bid)

    for bid in new_right:
        if bid in left_map:
            continue
        r_blk = right_map[bid]
        heading = headings_right.get(bid)
        resolved_content[bid] = copy.deepcopy(r_blk)
        auto_merged.append(
            {"block_id": bid, "kind": "right_added", "clause_heading": heading}
        )
        anchor = _find_prev_present(right_order, bid, set(merged_order))
        _insert_after(merged_order, anchor, bid)

    merged_blocks = [resolved_content[bid] for bid in merged_order if bid in resolved_content]
    return MergeComputation(
        merged_blocks=merged_blocks,
        conflicts=conflicts,
        auto_merged=auto_merged,
    )


def apply_resolutions(
    computation: MergeComputation,
    resolutions: dict[str, dict[str, Any]],
) -> tuple[bool, list[dict[str, Any]] | None, str | None]:
    """Apply conflict resolutions to a MergeComputation.

    Returns (is_complete, result_content, result_hash).
    Only populates content & hash when EVERY conflict has a valid resolution.
    """
    if not computation.conflicts:
        content = strip_rev(computation.merged_blocks)
        return True, content, compute_content_hash(content)

    for conflict in computation.conflicts:
        cid = conflict["conflict_id"]
        if cid not in resolutions:
            return False, None, None

    result = copy.deepcopy(computation.merged_blocks)
    by_id = {b["block_id"]: b for b in result}
    order = [b["block_id"] for b in result]

    for conflict in computation.conflicts:
        cid = conflict["conflict_id"]
        res = resolutions[cid]
        choice = res["choice"]
        bid = conflict["block_id"]
        ctype = conflict["type"]

        if ctype == "move_move":
            if choice == "take_left":
                anchor = conflict.get("left_after")
                if bid in order:
                    order.remove(bid)
                    _insert_after(order, anchor, bid)
            elif choice == "take_right":
                anchor = conflict.get("right_after")
                if bid in order:
                    order.remove(bid)
                    _insert_after(order, anchor, bid)
            elif choice == "delete":
                if bid in order:
                    order.remove(bid)
                by_id.pop(bid, None)
            elif choice == "custom":
                chosen = canonicalize_block(res["chosen_block"], keep_rev=False)
                by_id[chosen["block_id"]] = chosen
                if chosen["block_id"] != bid and bid in order:
                    idx = order.index(bid)
                    order[idx] = chosen["block_id"]
                    by_id.pop(bid, None)
            continue

        if choice == "delete":
            if bid in order:
                order.remove(bid)
            by_id.pop(bid, None)
        elif choice == "take_left":
            chosen = conflict.get("left")
            if chosen is None:
                if bid in order:
                    order.remove(bid)
                by_id.pop(bid, None)
            else:
                by_id[bid] = canonicalize_block(chosen, keep_rev=False)
                if bid not in order:
                    order.append(bid)
        elif choice == "take_right":
            chosen = conflict.get("right")
            if chosen is None:
                if bid in order:
                    order.remove(bid)
                by_id.pop(bid, None)
            else:
                by_id[bid] = canonicalize_block(chosen, keep_rev=False)
                if bid not in order:
                    order.append(bid)
        elif choice == "custom":
            chosen = canonicalize_block(res["chosen_block"], keep_rev=False)
            by_id[bid] = chosen
            if bid not in order:
                order.append(bid)

    final_blocks = strip_rev([by_id[bid] for bid in order if bid in by_id])
    return True, final_blocks, compute_content_hash(final_blocks)
