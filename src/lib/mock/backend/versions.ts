/**
 * Saved versions: timeline (D3), one revision (D4), DOCX export (D5), diff (X1),
 * a new branch from a saved revision (B2) and restore (RS1). Revisions are never edited:
 * restore appends a new one whose content equals an earlier one.
 */
import type { BranchesApi, DocumentsApi } from "@/lib/api/contract";
import type { RevisionKind, Uuid } from "@/lib/api/types";
import { uuid } from "@/lib/ids";
import { blockText } from "@/lib/sync/blocks";
import type { BranchRecord, RevisionRecord } from "../fixtures";
import { idempotent, isUuid, notFound, requireCase } from "./access";
import { recomputeAnchors } from "./anchors";
import { diffRevisions } from "./diff";
import { contentHash, findBranch, findDocument, headRevision, toBranch, toRevisionSummary } from "./documents";
import { buildDocx } from "./sample-files";
import { delay, fail, getState, mockNow, requireCsrf } from "./state";

const KINDS: readonly RevisionKind[] = ["import", "checkpoint", "restore", "merge", "ai_accept"];
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** A revision of another document is the same 404 as one that does not exist. */
function findRevision(documentId: Uuid, revisionId: Uuid): RevisionRecord {
  const record = isUuid(revisionId)
    ? getState().revisions.find((r) => r.id === revisionId && r.document_id === documentId)
    : undefined;
  return record ?? notFound();
}

function revisionsOf(documentId: Uuid): RevisionRecord[] {
  return getState().revisions.filter((r) => r.document_id === documentId);
}

export const mockVersionsApi: Pick<DocumentsApi, "versions" | "revision" | "exportRevision" | "diff"> = {
  async versions(caseId, documentId, query, options) {
    await delay(options?.signal);
    requireCase(caseId, "case.read");
    const document = findDocument(caseId, documentId);
    const limit = query?.limit ?? 50;
    const offset = query?.cursor === undefined ? 0 : Number(query.cursor);
    if (
      !Number.isInteger(limit) || limit < 1 || limit > 200 ||
      !Number.isInteger(offset) || offset < 0 ||
      (query?.kind !== undefined && !KINDS.includes(query.kind))
    ) {
      fail(422, "validation_error", "Invalid query.");
    }
    const all = revisionsOf(document.id);
    let list: RevisionRecord[];
    if (query?.branch_id !== undefined) {
      // That branch's own history: the first-parent chain from its head.
      const branch = findBranch({ caseId, documentId, branchId: query.branch_id });
      const byId = new Map(all.map((r) => [r.id, r]));
      list = [];
      for (let at = byId.get(branch.head_revision_id); at; at = at.parent_revision_id ? byId.get(at.parent_revision_id) : undefined) {
        list.push(at);
      }
    } else {
      list = [...all].sort((a, b) => b.revision_no - a.revision_no);
    }
    if (query?.kind) list = list.filter((r) => r.kind === query.kind);
    const branches = getState().branches.filter((b) => b.document_id === document.id);
    const page = list.slice(offset, offset + limit);
    return {
      items: await Promise.all(
        page.map(async (record) => ({
          revision: await toRevisionSummary(record),
          is_head_of: branches.filter((b) => b.head_revision_id === record.id).map((b) => b.id),
        })),
      ),
      next_cursor: offset + limit < list.length ? String(offset + limit) : null,
    };
  },

  async revision(caseId, documentId, revisionId, options) {
    await delay(options?.signal);
    requireCase(caseId, "case.read");
    const document = findDocument(caseId, documentId);
    const record = findRevision(document.id, revisionId);
    return { ...(await toRevisionSummary(record)), content: record.content.map((block) => ({ ...block })) };
  },

  async exportRevision(caseId, documentId, revisionId, options) {
    await delay(options?.signal);
    requireCase(caseId, "case.read");
    const document = findDocument(caseId, documentId);
    const record = findRevision(document.id, revisionId);
    // Mock only: plain paragraphs and headings. The backend's DOCX keeps bold, italic and lists.
    const bytes = buildDocx(
      record.content.map((block, ordinal) => ({
        ordinal,
        page: null,
        heading_path: null,
        text: blockText(block),
        heading: block.type === "heading",
      })),
    );
    return {
      blob: new Blob([bytes as BlobPart], { type: DOCX }),
      media_type: DOCX,
      revision_hash: await contentHash(record.content),
    };
  },

  async diff(caseId, documentId, query, options) {
    await delay(options?.signal);
    requireCase(caseId, "case.read");
    const document = findDocument(caseId, documentId);
    const from = findRevision(document.id, query.from);
    const to = findRevision(document.id, query.to);
    if (from.id === to.id) fail(422, "validation_error", "Choose two different versions.");
    return {
      from: await toRevisionSummary(from),
      to: await toRevisionSummary(to),
      ...diffRevisions(from.content, to.content),
    };
  },
};

export const mockBranchVersionsApi: Pick<BranchesApi, "create" | "restore"> = {
  async create(caseId, documentId, body, options) {
    await delay(options.signal);
    const { user } = requireCase(caseId, "doc.edit");
    requireCsrf();
    const document = findDocument(caseId, documentId);
    return idempotent(user.id, options.idempotencyKey, JSON.stringify(["branch", documentId, body]), async () => {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (name.length < 1 || name.length > 120) {
        fail(422, "validation_error", "A branch name of 1 to 120 characters is required.", { fields: { name: "invalid" } });
      }
      const from = findRevision(document.id, body.from_revision_id);
      const state = getState();
      // Unique per document, compared without case (the column is citext).
      if (state.branches.some((b) => b.document_id === document.id && b.name.toLowerCase() === name.toLowerCase())) {
        fail(409, "name_conflict", "A branch with this name already exists in the draft.");
      }
      const branch: BranchRecord = {
        id: uuid(),
        case_id: caseId,
        document_id: document.id,
        name,
        is_default: false,
        created_from_revision_id: from.id,
        head_revision_id: from.id,
        head_version: 1,
        working_content: from.content.map((block) => ({ ...block, rev: 1 })),
        working_version: 1,
        saved_version: 1,
        created_by: user.id,
        created_at: mockNow(),
      };
      state.branches.push(branch);
      return toBranch(branch);
    });
  },

  async restore(ref, body, options) {
    await delay(options.signal);
    const { user } = requireCase(ref.caseId, "doc.edit");
    requireCsrf();
    const branch = findBranch(ref);
    return idempotent(user.id, options.idempotencyKey, JSON.stringify(["restore", ref, body]), async () => {
      const note = body.change_note ?? "";
      if (!Number.isInteger(body.expected_head_version) || body.expected_head_version < 1 || note.length > 500) {
        fail(422, "validation_error", "Invalid restore request.");
      }
      const source = findRevision(branch.document_id, body.source_revision_id);
      if (body.expected_head_version !== branch.head_version) {
        fail(409, "head_version_mismatch", "The branch has a newer saved version.", {
          current_head_version: branch.head_version,
          current_head_revision_id: branch.head_revision_id,
        });
      }
      if (branch.working_version > branch.saved_version) {
        fail(409, "working_copy_dirty", "The branch has changes that are not in a saved version.");
      }
      const head = headRevision(branch);
      if (source.id === head.id || (await contentHash(source.content)) === (await contentHash(head.content))) {
        fail(409, "already_current", "The branch already has this content.");
      }
      const state = getState();
      const revision: RevisionRecord = {
        id: uuid(),
        case_id: branch.case_id,
        document_id: branch.document_id,
        revision_no: Math.max(0, ...revisionsOf(branch.document_id).map((r) => r.revision_no)) + 1,
        kind: "restore",
        branch_name: branch.name,
        author_id: user.id,
        change_note: note,
        parent_revision_id: head.id,
        merge_parent_revision_id: null,
        restored_from_revision_id: source.id,
        content: source.content.map((block) => ({ ...block })),
        content_hash: "",
        created_at: mockNow(),
      };
      state.revisions.push(revision);
      branch.head_revision_id = revision.id;
      branch.head_version += 1;
      // The working copy is reset to the restored content.
      branch.working_version += 1;
      branch.working_content = revision.content.map((block) => ({ ...block, rev: branch.working_version }));
      branch.saved_version = branch.working_version;
      recomputeAnchors(branch.id, revision);
      return {
        revision: await toRevisionSummary(revision),
        branch: toBranch(branch),
        restored_from_revision_id: source.id,
        // Approvals arrive with the review stage; none exist in the sample data yet.
        superseded_approval_ids: [],
      };
    });
  },
};
