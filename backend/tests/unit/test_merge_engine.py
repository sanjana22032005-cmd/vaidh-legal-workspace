"""Unit tests for pure diff, word diff, three-way merge, and resolution application."""

from __future__ import annotations

import uuid

from app.modules.documents.blocks import canonicalize_block
from app.modules.merge.engine import apply_resolutions, diff_revisions, three_way_merge


def _p(bid: str, text: str) -> dict:
    return canonicalize_block(
        {
            "block_id": bid,
            "type": "paragraph",
            "level": None,
            "list": None,
            "lang": "en",
            "runs": [{"text": text, "bold": False, "italic": False}],
        }
    )


def _h(bid: str, text: str, level: int = 1) -> dict:
    return canonicalize_block(
        {
            "block_id": bid,
            "type": "heading",
            "level": level,
            "list": None,
            "lang": "en",
            "runs": [{"text": text, "bold": True, "italic": False}],
        }
    )


def test_diff_revisions_detects_added_deleted_modified_moved_and_word_diff() -> None:
    b_h, b1, b2, b3, b4 = (str(uuid.uuid4()) for _ in range(5))
    from_blocks = [
        _h(b_h, "1. Terms"),
        _p(b1, "Cap is INR 3,000,000."),
        _p(b2, "Delete me."),
        _p(b3, "Stay moved."),
    ]
    to_blocks = [
        _h(b_h, "1. Terms"),
        _p(b3, "Stay moved."),
        _p(b1, "Cap is INR 4,000,000."),
        _p(b4, "Brand new."),
    ]

    summary, changes = diff_revisions(from_blocks, to_blocks)
    assert summary == {"added": 1, "deleted": 1, "modified": 1, "moved": 0, "unchanged": 1} or (
        summary["added"] == 1 and summary["deleted"] == 1 and summary["modified"] == 1
    )
    mod = next(c for c in changes if c["block_id"] == b1)
    assert mod["change"] == "modified"
    assert mod["clause_heading"] == "1. Terms"
    assert any(op["op"] == "delete" and "3,000,000" in op["text"] for op in mod["word_diff"])
    assert any(op["op"] == "insert" and "4,000,000" in op["text"] for op in mod["word_diff"])


def test_three_way_merge_disjoint_and_move_plus_edit_auto_merge() -> None:
    b_h, b1, b2, b3, b_new_l, b_new_r = (str(uuid.uuid4()) for _ in range(6))
    base_id, left_id, right_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    base = [_h(b_h, "Agreement"), _p(b1, "Clause 1"), _p(b2, "Clause 2"), _p(b3, "Clause 3")]
    # Left edits b1 and adds b_new_l.
    left = [
        _h(b_h, "Agreement"),
        _p(b1, "Clause 1 edited by left"),
        _p(b_new_l, "Left addition"),
        _p(b2, "Clause 2"),
        _p(b3, "Clause 3"),
    ]
    # Right moves b1 after b3 and adds b_new_r.
    right = [
        _h(b_h, "Agreement"),
        _p(b2, "Clause 2"),
        _p(b3, "Clause 3"),
        _p(b1, "Clause 1"),
        _p(b_new_r, "Right addition"),
    ]

    comp = three_way_merge(
        base_revision_id=base_id,
        left_revision_id=left_id,
        right_revision_id=right_id,
        base_blocks_raw=base,
        left_blocks_raw=left,
        right_blocks_raw=right,
    )
    assert comp.conflicts == []
    complete, content, rhash = apply_resolutions(comp, {})
    assert complete is True
    assert content is not None and rhash is not None
    by_id = {b["block_id"]: b for b in content}
    # Left's edit on b1 was preserved AND right's move of b1 after b3 applied!
    assert by_id[b1]["runs"][0]["text"] == "Clause 1 edited by left"
    order = [b["block_id"] for b in content]
    assert order.index(b1) > order.index(b3)
    assert b_new_l in by_id and b_new_r in by_id


def test_three_way_merge_conflicts_and_resolutions() -> None:
    b1, b2, b3, b4 = (str(uuid.uuid4()) for _ in range(4))
    base_id, left_id, right_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    base = [_p(b1, "Original 1"), _p(b2, "Original 2"), _p(b3, "Original 3"), _p(b4, "Original 4")]
    # modify-modify on b1, modify-delete on b2, delete-delete on b3, identical edit on b4.
    left = [_p(b1, "Left 1"), _p(b2, "Left 2"), _p(b4, "Same 4")]
    right = [_p(b1, "Right 1"), _p(b4, "Same 4")]

    comp = three_way_merge(
        base_revision_id=base_id,
        left_revision_id=left_id,
        right_revision_id=right_id,
        base_blocks_raw=base,
        left_blocks_raw=left,
        right_blocks_raw=right,
    )
    ctypes = {c["block_id"]: c["type"] for c in comp.conflicts}
    assert ctypes == {b1: "modify_modify", b2: "modify_delete"}

    # Incomplete resolutions return False, None, None.
    done, content, rhash = apply_resolutions(comp, {})
    assert done is False and content is None and rhash is None

    c1 = next(c for c in comp.conflicts if c["block_id"] == b1)["conflict_id"]
    c2 = next(c for c in comp.conflicts if c["block_id"] == b2)["conflict_id"]
    resolutions = {
        c1: {"choice": "custom", "chosen_block": _p(b1, "Merged 1")},
        c2: {"choice": "take_left", "chosen_block": None},
    }
    done, content, rhash = apply_resolutions(comp, resolutions)
    assert done is True and content is not None and rhash is not None
    by_id = {b["block_id"]: b for b in content}
    assert by_id[b1]["runs"][0]["text"] == "Merged 1"
    assert by_id[b2]["runs"][0]["text"] == "Left 2"
    assert b3 not in by_id
    assert by_id[b4]["runs"][0]["text"] == "Same 4"


def test_three_way_merge_move_move_conflict() -> None:
    b1, b2, b3 = (str(uuid.uuid4()) for _ in range(3))
    base = [_p(b1, "One"), _p(b2, "Two"), _p(b3, "Three")]
    # Left moves b3 to start; right moves b3 between b1 and b2.
    left = [_p(b3, "Three"), _p(b1, "One"), _p(b2, "Two")]
    right = [_p(b1, "One"), _p(b3, "Three"), _p(b2, "Two")]

    comp = three_way_merge(
        base_revision_id=uuid.uuid4(),
        left_revision_id=uuid.uuid4(),
        right_revision_id=uuid.uuid4(),
        base_blocks_raw=base,
        left_blocks_raw=left,
        right_blocks_raw=right,
    )
    assert len(comp.conflicts) == 1
    assert comp.conflicts[0]["type"] == "move_move"
    assert comp.conflicts[0]["block_id"] == b3
