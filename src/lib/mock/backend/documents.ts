/**
 * Documents (D1, D2) and branches with live editing (B1, B3–B8), following the per-block
 * rules of architecture §6.1: a change applies when the block has not changed on the
 * server since `base_rev` (or the content is identical); otherwise it is a conflict and
 * both versions are kept. Nothing is merged inside a block.
 */
import type { BranchRef, BranchesApi, DocumentsApi } from "@/lib/api/contract";
import {
  isMoveConflictYours,
  type Block,
  type Branch,
  Document,
  EditChange,
  EditOp,
  OpConflict,
  OpResult,
  RevisionSummary,
  Uuid,
  WorkingBlock,
} from "@/lib/api/types";
import { uuid } from "@/lib/ids";
import { applyChange, sameBlock, stripRev } from "@/lib/sync/blocks";
import type { BranchRecord, DocumentRecord, EditOpRecord, RevisionRecord } from "../fixtures";
import { idempotent, isUuid, notFound, requireCase, userRef } from "./access";
import { recomputeAnchors } from "./anchors";
import { filesReady, sha256Hex, toSourceFile } from "./files";
import { ROLE_PERMISSIONS } from "./permissions";
import { openReviewIds, supersedeForMovedHead } from "./approvals";
import { delay, fail, getState, mockNow, requireCsrf } from "./state";

const MAX_OP_BYTES = 256 * 1024;
const MAX_OP_CHANGES = 200;
const BLOCK_TYPES = new Set(["paragraph", "heading", "list_item"]);
const BRANCH_NIL_CLIENT = "00000000-0000-0000-0000-000000000000";

/** Schema §2.5: SHA-256 of the canonical serialisation of the blocks without `rev`. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(typeof value === "string" ? value.normalize("NFC") : value);
}

export function contentHash(blocks: readonly Block[]): Promise<string> {
  return sha256Hex(new TextEncoder().encode(canonical(blocks.map(stripRev))));
}

async function hashed(revision: RevisionRecord): Promise<RevisionRecord> {
  if (!revision.content_hash) revision.content_hash = await contentHash(revision.content);
  return revision;
}

export function toDocument(record: DocumentRecord): Document {
  return {
    id: record.id,
    case_id: record.case_id,
    folder_path: record.folder_path,
    title: record.title,
    origin_source_file_id: record.origin_source_file_id,
    created_by: userRef(record.created_by),
    created_at: record.created_at,
  };
}

export function toBranch(record: BranchRecord): Branch {
  return {
    id: record.id,
    document_id: record.document_id,
    name: record.name,
    is_default: record.is_default,
    created_from_revision_id: record.created_from_revision_id,
    head_revision_id: record.head_revision_id,
    head_version: record.head_version,
    working_version: record.working_version,
    saved_version: record.saved_version,
    dirty: record.working_version > record.saved_version,
    created_by: userRef(record.created_by),
    created_at: record.created_at,
  };
}

export async function toRevisionSummary(record: RevisionRecord): Promise<RevisionSummary> {
  const revision = await hashed(record);
  return {
    id: revision.id,
    document_id: revision.document_id,
    revision_no: revision.revision_no,
    kind: revision.kind,
    branch_name: revision.branch_name,
    author: userRef(revision.author_id),
    change_note: revision.change_note,
    content_hash: revision.content_hash,
    parent_revision_id: revision.parent_revision_id,
    merge_parent_revision_id: revision.merge_parent_revision_id,
    restored_from_revision_id: revision.restored_from_revision_id,
    created_at: revision.created_at,
  };
}

/** A document in another case is the same 404 as one that does not exist. */
export function findDocument(caseId: Uuid, documentId: Uuid): DocumentRecord {
  const record = isUuid(documentId)
    ? getState().documents.find((d) => d.id === documentId && d.case_id === caseId)
    : undefined;
  return record ?? notFound();
}

export function findBranch(ref: BranchRef): BranchRecord {
  findDocument(ref.caseId, ref.documentId);
  const record = isUuid(ref.branchId)
    ? getState().branches.find((b) => b.id === ref.branchId && b.document_id === ref.documentId)
    : undefined;
  return record ?? notFound();
}

export function headRevision(branch: BranchRecord): RevisionRecord {
  const revision = getState().revisions.find((r) => r.id === branch.head_revision_id);
  if (!revision) fail(500, "internal_error", "Head revision missing.");
  return revision;
}

function validBlock(block: unknown, blockId: Uuid): block is Block {
  if (!block || typeof block !== "object") return false;
  const b = block as Partial<Block>;
  return (
    b.block_id === blockId &&
    typeof b.type === "string" &&
    BLOCK_TYPES.has(b.type) &&
    Array.isArray(b.runs) &&
    b.runs.every((run) => run && typeof run.text === "string" && typeof run.bold === "boolean" && typeof run.italic === "boolean") &&
    (b.type !== "heading" || (typeof b.level === "number" && b.level >= 1 && b.level <= 6)) &&
    (b.type !== "list_item" || (!!b.list && typeof b.list.kind === "string" && typeof b.list.depth === "number"))
  );
}

function validateOp(op: EditOp): void {
  if (op.changes.length > MAX_OP_CHANGES || JSON.stringify(op).length > MAX_OP_BYTES) {
    fail(413, "payload_too_large", "An edit may hold at most 200 changes and 256 KB.");
  }
  const ok =
    isUuid(op.client_id) &&
    isUuid(op.op_id) &&
    Number.isInteger(op.base_version) &&
    op.changes.length > 0 &&
    op.changes.every(
      (change) =>
        isUuid(change.block_id) &&
        Number.isInteger(change.base_rev) &&
        (change.action === "delete" ||
          change.action === "move" ||
          ((change.action === "update" || change.action === "insert") && validBlock(change.block, change.block_id))),
    );
  if (!ok) fail(422, "validation_error", "Invalid block structure.");
}

/** Applies an op to a branch under the §6.1 rules and records it. */
function applyOp(branch: BranchRecord, op: EditOp, authorId: Uuid, origin: EditOpRecord["origin"]): EditOpRecord {
  // Every change is judged against the block revs as they were before this op.
  const before = new Map(branch.working_content.map((block) => [block.block_id, block]));
  const next = branch.working_version + 1;
  let content: WorkingBlock[] = branch.working_content;
  const applied: Uuid[] = [];
  const conflicts: OpConflict[] = [];
  const refused = new Set<Uuid>();
  const conflict = (change: EditChange, theirs: WorkingBlock | null, yours: Block | null) => {
    if (refused.has(change.block_id)) return;
    refused.add(change.block_id);
    conflicts.push({ block_id: change.block_id, reason: "block_changed", theirs, yours });
  };

  for (const change of op.changes) {
    const server = before.get(change.block_id);
    if (refused.has(change.block_id)) continue;
    if (change.action === "insert") {
      if (server) {
        if (!sameBlock(server, change.block)) conflict(change, server, change.block);
        continue;
      }
    } else if (change.action === "update") {
      if (!server) {
        conflict(change, null, change.block); // update vs delete
        continue;
      }
      if (sameBlock(server, change.block)) {
        applied.push(change.block_id);
        continue;
      }
      if (server.rev > change.base_rev) {
        conflict(change, server, change.block);
        continue;
      }
    } else if (change.action === "delete") {
      if (!server) {
        applied.push(change.block_id); // delete vs delete: nothing to do
        continue;
      }
      if (server.rev > change.base_rev) {
        conflict(change, server, null); // delete vs update
        continue;
      }
    } else {
      if (!server || server.rev > change.base_rev) {
        conflict(change, server ?? null, server ? stripRev(server) : null);
        continue;
      }
    }
    content = applyChange(content, change, next);
    applied.push(change.block_id);
  }

  const changed = content !== branch.working_content;
  if (changed) {
    branch.working_content = content;
    branch.working_version = next;
  }
  const record: EditOpRecord = {
    case_id: branch.case_id,
    document_id: branch.document_id,
    branch_id: branch.id,
    client_id: op.client_id,
    op_id: op.op_id,
    origin,
    author_id: authorId,
    base_version: op.base_version,
    applied_version: changed ? next : null,
    status: conflicts.length > 0 ? "conflicted" : "applied",
    changes: op.changes,
    applied_block_ids: [...new Set(applied)],
    conflicts,
    resolution: null,
    created_at: mockNow(),
  };
  getState().editOps.push(record);
  return record;
}

function opResult(record: EditOpRecord, branch: BranchRecord, duplicate: boolean): OpResult {
  return {
    status: record.conflicts.length > 0 ? "conflicted" : "applied",
    duplicate,
    applied_version: record.applied_version,
    // A replay returns the original result unchanged.
    working_version: duplicate ? (record.applied_version ?? record.base_version) : branch.working_version,
    applied_block_ids: record.applied_block_ids,
    conflicts: record.conflicts,
  };
}

export const mockDocumentsApi: Pick<DocumentsApi, "create" | "get"> = {
  async create(caseId, body, options) {
    await delay(options.signal);
    const { user } = requireCase(caseId, "doc.edit");
    requireCsrf();
    return idempotent(user.id, options.idempotencyKey, JSON.stringify([caseId, body]), async () => {
      const title = body.title.trim();
      if (!title) fail(422, "validation_error", "A title is required.", { fields: { title: "required" } });
      const state = getState();
      const taken = state.documents.some(
        (d) => d.case_id === caseId && d.folder_path === body.folder_path && d.title.toLowerCase() === title.toLowerCase(),
      );
      if (taken) fail(409, "name_conflict", "A draft with this title already exists in the folder.");

      let content: Block[] = [];
      let origin: Uuid | null = null;
      let note = "";
      if (body.mode === "import") {
        await filesReady();
        const source = isUuid(body.source_file_id)
          ? state.sources.find((s) => s.id === body.source_file_id && s.case_id === caseId)
          : undefined;
        if (!source) notFound();
        if (source.blocks.length === 0) fail(422, "corrupt_file", "The file cannot be turned into a draft.");
        origin = source.id;
        note = `Imported from ${source.original_filename}`;
        content = source.blocks.map((block) => ({
          block_id: uuid(),
          type: block.heading ? "heading" : "paragraph",
          level: block.heading ? (block.ordinal === 0 ? 1 : 2) : null,
          list: null,
          lang: null,
          runs: [{ text: block.text, bold: false, italic: false }],
        }));
      }

      const now = mockNow();
      const document: DocumentRecord = {
        id: uuid(),
        case_id: caseId,
        folder_path: body.folder_path,
        title,
        origin_source_file_id: origin,
        created_by: user.id,
        created_at: now,
      };
      const revision: RevisionRecord = {
        id: uuid(),
        case_id: caseId,
        document_id: document.id,
        revision_no: 1,
        kind: "import",
        branch_name: "main",
        author_id: user.id,
        change_note: note,
        parent_revision_id: null,
        merge_parent_revision_id: null,
        restored_from_revision_id: null,
        content,
        content_hash: "",
        created_at: now,
      };
      const branch: BranchRecord = {
        id: uuid(),
        case_id: caseId,
        document_id: document.id,
        name: "main",
        is_default: true,
        created_from_revision_id: revision.id,
        head_revision_id: revision.id,
        head_version: 1,
        working_content: content.map((block) => ({ ...block, rev: 1 })),
        working_version: 1,
        saved_version: 1,
        created_by: user.id,
        created_at: now,
      };
      state.documents.push(document);
      state.revisions.push(revision);
      state.branches.push(branch);
      return {
        document: toDocument(document),
        main_branch: toBranch(branch),
        initial_revision: await toRevisionSummary(revision),
      };
    });
  },

  async get(caseId, documentId, options) {
    await delay(options?.signal);
    requireCase(caseId, "case.read");
    const document = findDocument(caseId, documentId);
    const state = getState();
    let origin = null;
    if (document.origin_source_file_id) {
      await filesReady();
      const source = state.sources.find((s) => s.id === document.origin_source_file_id);
      origin = source ? toSourceFile(source) : null;
    }
    return {
      document: toDocument(document),
      branches: state.branches.filter((b) => b.document_id === document.id).map(toBranch),
      origin,
    };
  },
};

export const mockBranchesApi: Omit<BranchesApi, "create" | "restore"> = {
  async list(caseId, documentId, options) {
    await delay(options?.signal);
    requireCase(caseId, "case.read");
    const document = findDocument(caseId, documentId);
    return { items: getState().branches.filter((b) => b.document_id === document.id).map(toBranch) };
  },

  async get(ref, options) {
    await delay(options?.signal);
    requireCase(ref.caseId, "case.read");
    const branch = findBranch(ref);
    return {
      ...toBranch(branch),
      open_edit_conflicts: getState().editOps.filter((op) => op.branch_id === branch.id && op.status === "conflicted").length,
      open_reviews: openReviewIds(branch.id),
    };
  },

  async saveVersion(ref, body, options) {
    await delay(options.signal);
    const { user } = requireCase(ref.caseId, "doc.edit");
    requireCsrf();
    const branch = findBranch(ref);
    // A clean working copy creates nothing, whatever the key: double-clicks make no empty versions.
    if (branch.working_version === branch.saved_version) {
      return {
        unchanged: true,
        revision: await toRevisionSummary(headRevision(branch)),
        branch: toBranch(branch),
        superseded_approval_ids: [],
      };
    }
    return idempotent(user.id, options.idempotencyKey, JSON.stringify([ref, body]), async () => {
      if (!Number.isInteger(body.expected_head_version)) {
        fail(422, "validation_error", "expected_head_version is required.");
      }
      if (body.expected_head_version !== branch.head_version) {
        fail(409, "head_version_mismatch", "The branch has a newer saved version.", {
          current_head_version: branch.head_version,
          current_head_revision_id: branch.head_revision_id,
        });
      }
      const state = getState();
      const revision: RevisionRecord = {
        id: uuid(),
        case_id: branch.case_id,
        document_id: branch.document_id,
        revision_no: Math.max(0, ...state.revisions.filter((r) => r.document_id === branch.document_id).map((r) => r.revision_no)) + 1,
        kind: "checkpoint",
        branch_name: branch.name,
        author_id: user.id,
        change_note: body.change_note,
        parent_revision_id: branch.head_revision_id,
        merge_parent_revision_id: null,
        restored_from_revision_id: null,
        content: branch.working_content.map(stripRev),
        content_hash: "",
        created_at: mockNow(),
      };
      state.revisions.push(revision);
      branch.head_revision_id = revision.id;
      branch.head_version += 1;
      branch.saved_version = branch.working_version;
      recomputeAnchors(branch.id, revision);
      return {
        unchanged: false,
        revision: await toRevisionSummary(revision),
        branch: toBranch(branch),
        superseded_approval_ids: supersedeForMovedHead(branch.id),
      };
    });
  },

  async workingCopy(ref, options) {
    await delay(options?.signal);
    const { membership } = requireCase(ref.caseId, "case.read");
    const branch = findBranch(ref);
    return {
      branch: toBranch(branch),
      blocks: branch.working_content.map((block) => ({ ...block })),
      working_version: branch.working_version,
      saved_version: branch.saved_version,
      head_revision_id: branch.head_revision_id,
      mode: ROLE_PERMISSIONS[membership.role].includes("doc.edit") ? "edit" : "read",
      role: membership.role,
      membership_version: membership.membership_version,
    };
  },

  async submitOp(ref, op, options) {
    await delay(options?.signal);
    // A non-member gets 404 and a reviewer 403; in both cases nothing is stored.
    const { user } = requireCase(ref.caseId, "doc.edit");
    requireCsrf();
    const branch = findBranch(ref);
    validateOp(op);
    const existing = getState().editOps.find(
      (record) => record.branch_id === branch.id && record.client_id === op.client_id && record.op_id === op.op_id,
    );
    if (existing) return opResult(existing, branch, true);
    return opResult(applyOp(branch, op, user.id, "client"), branch, false);
  },

  async editConflicts(ref, query, options) {
    await delay(options?.signal);
    requireCase(ref.caseId, "case.read");
    const branch = findBranch(ref);
    const status = query?.status ?? "conflicted";
    const items = getState()
      .editOps.filter((op) => op.branch_id === branch.id && op.conflicts.length > 0 && op.status === status)
      .map((op) => ({
        op_id: op.op_id,
        author: userRef(op.author_id),
        created_at: op.created_at,
        status,
        conflicts: op.conflicts.map(({ block_id, theirs, yours }) => ({ block_id, theirs, yours })),
      }));
    return { items };
  },

  async resolveEditConflict(ref, opId, body, options) {
    await delay(options?.signal);
    const { user } = requireCase(ref.caseId, "doc.edit");
    requireCsrf();
    const branch = findBranch(ref);
    const record = isUuid(opId)
      ? getState().editOps.find((op) => op.branch_id === branch.id && op.op_id === opId && op.conflicts.length > 0)
      : undefined;
    if (!record) notFound();
    if (record.status !== "conflicted") {
      fail(409, "state_transition_invalid", "This conflict is already resolved.");
    }
    const byBlock = new Map(body.resolutions.map((r) => [r.block_id, r]));
    const complete =
      record.conflicts.every((c) => byBlock.has(c.block_id)) &&
      body.resolutions.every(
        (r) =>
          record.conflicts.some((c) => c.block_id === r.block_id) &&
          (r.choice === "theirs" || r.choice === "yours" || (r.choice === "custom" && validBlock(r.block, r.block_id))),
      );
    if (!complete) fail(422, "validation_error", "Choose an outcome for every block in the conflict.");

    const changes: EditChange[] = [];
    for (const conflict of record.conflicts) {
      const current = branch.working_content.find((b) => b.block_id === conflict.block_id) ?? null;
      const seen = conflict.theirs;
      const changedAgain = current === null ? seen !== null : seen === null || current.rev !== seen.rev;
      if (changedAgain) {
        // The retained "theirs" follows the block, so the next read shows the newest wording.
        conflict.theirs = current;
        fail(409, "edit_conflict_changed", "The block changed again.", { block_id: conflict.block_id, theirs: current });
      }
      const resolution = byBlock.get(conflict.block_id);
      if (!resolution || resolution.choice === "theirs") continue;
      const rawWanted = resolution.choice === "custom" ? resolution.block : conflict.yours;
      const wanted = isMoveConflictYours(rawWanted) ? null : rawWanted;
      if (isMoveConflictYours(rawWanted)) {
        if (current) {
          changes.push({
            block_id: conflict.block_id,
            action: "move",
            base_rev: current.rev,
            after_block_id: rawWanted.after_block_id,
          });
        }
      } else if (wanted && current) {
        changes.push({ block_id: conflict.block_id, action: "update", base_rev: current.rev, block: stripRev(wanted) });
      } else if (wanted) {
        changes.push({ block_id: conflict.block_id, action: "insert", after_block_id: branch.working_content.at(-1)?.block_id ?? null, base_rev: 0, block: stripRev(wanted) });
      } else if (current) {
        changes.push({ block_id: conflict.block_id, action: "delete", base_rev: current.rev });
      }
    }

    // Applied as a server-recorded op; the original op keeps both versions.
    let appliedVersion: number | null = null;
    if (changes.length > 0) {
      const applied = applyOp(
        branch,
        { client_id: BRANCH_NIL_CLIENT, op_id: uuid(), base_version: branch.working_version, changes },
        user.id,
        "conflict_resolution",
      );
      appliedVersion = applied.applied_version;
    }
    const choices = new Set(body.resolutions.map((r) => r.choice));
    record.status = "resolved";
    record.resolution = choices.size === 1 && choices.has("theirs") ? "kept_theirs" : choices.size === 1 && choices.has("yours") ? "kept_yours" : "custom";
    return {
      op_id: record.op_id,
      status: "resolved",
      resolution: record.resolution,
      applied_version: appliedVersion,
      working_version: branch.working_version,
    };
  },
};
