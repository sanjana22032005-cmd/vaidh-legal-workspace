/** Groups a branch's comments (CM1) into threads: a comment with its replies, oldest first. */
import type { Comment } from "@/lib/api";

export interface CommentThread {
  root: Comment;
  replies: Comment[];
}

export type ThreadFilter = "open" | "resolved" | "all";

export function buildThreads(comments: readonly Comment[]): CommentThread[] {
  const byTime = [...comments].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const ids = new Set(byTime.map((comment) => comment.id));
  const threads = new Map<string, CommentThread>();
  // A reply whose parent is not in the list is shown as a thread of its own rather than dropped.
  for (const comment of byTime) {
    if (!comment.parent_comment_id || !ids.has(comment.parent_comment_id)) {
      threads.set(comment.id, { root: comment, replies: [] });
    }
  }
  for (const comment of byTime) {
    if (threads.has(comment.id)) continue;
    // A reply to a reply joins the thread that reply belongs to.
    let parent = comment.parent_comment_id;
    const seen = new Set<string>();
    while (parent && !threads.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      parent = byTime.find((c) => c.id === parent)?.parent_comment_id ?? null;
    }
    const thread = parent ? threads.get(parent) : undefined;
    if (thread) thread.replies.push(comment);
    else threads.set(comment.id, { root: comment, replies: [] });
  }
  return [...threads.values()];
}

export function filterThreads(threads: readonly CommentThread[], filter: ThreadFilter): CommentThread[] {
  return filter === "all" ? [...threads] : threads.filter((thread) => thread.root.status === filter);
}

/** Open threads per paragraph, for the markers in the draft. Comments whose paragraph is gone are left out. */
export function openCountsByBlock(threads: readonly CommentThread[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { root } of threads) {
    if (root.status !== "open" || root.anchor_status === "block_unresolved") continue;
    counts[root.block_id] = (counts[root.block_id] ?? 0) + 1;
  }
  return counts;
}
