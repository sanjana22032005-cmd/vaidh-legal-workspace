import { describe, expect, it } from "vitest";
import { buildThreads, filterThreads, openCountsByBlock } from "@/features/comments/threads";
import type { Comment } from "@/lib/api";

const comment = (id: string, created_at: string, extra: Partial<Comment> = {}): Comment => ({
  id,
  document_id: "d",
  branch_id: "b",
  anchor_revision_id: "r",
  block_id: "block-1",
  quote: null,
  parent_comment_id: null,
  body: id,
  status: "open",
  anchor_status: "attached",
  unresolved_since_revision_id: null,
  carried_from_comment_id: null,
  review_request_id: null,
  author: { id: "u", display_name: "U" },
  resolved_by: null,
  resolved_at: null,
  created_at,
  ...extra,
});

describe("comment threads", () => {
  const list = [
    comment("reply-2", "2026-06-21T10:00:00Z", { parent_comment_id: "root-1" }),
    comment("root-2", "2026-06-21T09:30:00Z", { block_id: "block-2", status: "resolved" }),
    comment("root-1", "2026-06-21T08:00:00Z"),
    comment("reply-1", "2026-06-21T09:00:00Z", { parent_comment_id: "root-1" }),
    comment("root-3", "2026-06-21T11:00:00Z", { anchor_status: "block_unresolved", block_id: "block-3" }),
    comment("root-4", "2026-06-21T12:00:00Z"),
  ];

  it("puts replies under the comment they answer, oldest first", () => {
    const threads = buildThreads(list);
    expect(threads.map((t) => t.root.id)).toEqual(["root-1", "root-2", "root-3", "root-4"]);
    expect(threads[0]?.replies.map((r) => r.id)).toEqual(["reply-1", "reply-2"]);
  });

  it("keeps a reply whose parent is missing instead of dropping it", () => {
    const threads = buildThreads([comment("orphan", "2026-06-21T08:00:00Z", { parent_comment_id: "gone" })]);
    expect(threads.map((t) => t.root.id)).toEqual(["orphan"]);
  });

  it("filters by the thread's status", () => {
    const threads = buildThreads(list);
    expect(filterThreads(threads, "open").map((t) => t.root.id)).toEqual(["root-1", "root-3", "root-4"]);
    expect(filterThreads(threads, "resolved").map((t) => t.root.id)).toEqual(["root-2"]);
    expect(filterThreads(threads, "all")).toHaveLength(4);
  });

  it("counts open threads per paragraph, leaving out resolved ones and removed paragraphs", () => {
    expect(openCountsByBlock(buildThreads(list))).toEqual({ "block-1": 2 });
  });
});
