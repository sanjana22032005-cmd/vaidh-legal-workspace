/**
 * Comments (CM1–CM3). A comment belongs to a branch and is anchored to a stable block ID in
 * a saved revision. Reviewers hold `doc.comment`, so they can comment, resolve and reopen.
 */
import type { CommentsApi } from "@/lib/api/contract";
import type { Comment, Uuid } from "@/lib/api/types";
import { uuid } from "@/lib/ids";
import { blockText } from "@/lib/sync/blocks";
import type { BranchRecord, CommentRecord, RevisionRecord } from "../fixtures";
import { idempotent, isUuid, notFound, requireCase, userRef } from "./access";
import { findBranch } from "./documents";
import { delay, fail, getState, mockNow, requireCsrf } from "./state";

const MAX_BODY = 10_000;

function toComment(record: CommentRecord): Comment {
  return {
    id: record.id,
    document_id: record.document_id,
    branch_id: record.branch_id,
    anchor_revision_id: record.anchor_revision_id,
    block_id: record.block_id,
    quote: record.quote ? { ...record.quote } : null,
    parent_comment_id: record.parent_comment_id,
    body: record.body,
    status: record.status,
    anchor_status: record.anchor_status,
    unresolved_since_revision_id: record.unresolved_since_revision_id,
    carried_from_comment_id: record.carried_from_comment_id,
    review_request_id: record.review_request_id,
    author: userRef(record.author_id),
    resolved_by: record.resolved_by ? userRef(record.resolved_by) : null,
    resolved_at: record.resolved_at,
    created_at: record.created_at,
  };
}

/** The saved revisions this branch is built on: its head and everything the head descends from. */
function branchRevisions(branch: BranchRecord): Map<Uuid, RevisionRecord> {
  const all = new Map(getState().revisions.filter((r) => r.document_id === branch.document_id).map((r) => [r.id, r]));
  const reached = new Map<Uuid, RevisionRecord>();
  const queue = [branch.head_revision_id];
  for (let id = queue.pop(); id; id = queue.pop()) {
    const revision = all.get(id);
    if (!revision || reached.has(id)) continue;
    reached.set(id, revision);
    if (revision.parent_revision_id) queue.push(revision.parent_revision_id);
    if (revision.merge_parent_revision_id) queue.push(revision.merge_parent_revision_id);
  }
  return reached;
}

export const mockCommentsApi: CommentsApi = {
  async list(ref, query, options) {
    await delay(options?.signal);
    requireCase(ref.caseId, "case.read");
    const branch = findBranch(ref);
    const items = getState()
      .comments.filter(
        (c) =>
          c.branch_id === branch.id &&
          (!query?.status || c.status === query.status) &&
          (!query?.block_id || c.block_id === query.block_id) &&
          (!query?.anchor_status || c.anchor_status === query.anchor_status) &&
          (!query?.review_request_id || c.review_request_id === query.review_request_id),
      )
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map(toComment);
    return { items };
  },

  async create(ref, body, options) {
    await delay(options.signal);
    const { user } = requireCase(ref.caseId, "doc.comment");
    requireCsrf();
    const branch = findBranch(ref);
    return idempotent(user.id, options.idempotencyKey, JSON.stringify(["comment", ref, body]), async () => {
      const text = typeof body.body === "string" ? body.body : "";
      if (text.trim().length < 1 || text.length > MAX_BODY) {
        fail(422, "validation_error", "A comment of 1 to 10,000 characters is required.", { fields: { body: "invalid" } });
      }
      // Revision and parent must be in this document and branch.
      const revision = isUuid(body.anchor_revision_id) ? branchRevisions(branch).get(body.anchor_revision_id) : undefined;
      if (!revision) notFound();
      const state = getState();
      const parentId = body.parent_comment_id ?? null;
      const parent = parentId ? state.comments.find((c) => c.id === parentId && c.branch_id === branch.id) : undefined;
      if (parentId && !parent) notFound();
      const block = revision.content.find((b) => b.block_id === body.block_id);
      if (!block) fail(422, "validation_error", "The paragraph is not in that version.", { fields: { block_id: "invalid" } });
      // Replies share the parent's block.
      if (parent && parent.block_id !== body.block_id) {
        fail(422, "validation_error", "A reply belongs to the same paragraph as the comment it answers.");
      }
      const quote = body.quote ?? null;
      if (quote) {
        const length = blockText(block).length;
        const ok =
          Number.isInteger(quote.start) && Number.isInteger(quote.end) &&
          quote.start >= 0 && quote.end > quote.start && quote.end <= length;
        if (!ok) fail(422, "validation_error", "The selected passage is outside the paragraph.", { fields: { quote: "invalid" } });
      }
      const record: CommentRecord = {
        id: uuid(),
        case_id: branch.case_id,
        document_id: branch.document_id,
        branch_id: branch.id,
        anchor_revision_id: revision.id,
        block_id: block.block_id,
        quote: quote ? { text: quote.text, start: quote.start, end: quote.end, prefix: quote.prefix ?? "", suffix: quote.suffix ?? "" } : null,
        parent_comment_id: parentId,
        body: text,
        status: "open",
        resolved_by: null,
        resolved_at: null,
        anchor_status: "attached",
        unresolved_since_revision_id: null,
        carried_from_comment_id: null,
        review_request_id: body.review_request_id ?? null,
        author_id: user.id,
        created_at: mockNow(),
      };
      state.comments.push(record);
      return toComment(record);
    });
  },

  async setStatus(ref, commentId, status, options) {
    await delay(options?.signal);
    const { user } = requireCase(ref.caseId, "doc.comment");
    requireCsrf();
    const branch = findBranch(ref);
    const record = isUuid(commentId)
      ? getState().comments.find((c) => c.id === commentId && c.branch_id === branch.id)
      : undefined;
    if (!record) notFound();
    if (status !== "open" && status !== "resolved") fail(422, "validation_error", "Status must be open or resolved.");
    // Setting the current status changes nothing.
    if (record.status !== status) {
      record.status = status;
      record.resolved_by = status === "resolved" ? user.id : null;
      record.resolved_at = status === "resolved" ? mockNow() : null;
    }
    return toComment(record);
  },
};
