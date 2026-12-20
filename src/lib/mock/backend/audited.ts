/**
 * Records the main state-changing actions of the earlier sample services in the audit log
 * without changing those services: each wrapped call adds one row after it succeeds.
 * Action names are the backend's (see docs/specs/BACKEND_REFERENCE_STAGE5_6.md).
 */
import type { BranchesApi, CommentsApi, DocumentsApi, EvidenceApi, ReviewsApi, SourcesApi } from "@/lib/api/contract";
import { recordAudit, type AuditInput } from "./auditLog";
import { currentUser } from "./state";

type Row = Omit<AuditInput, "actor_user_id">;

function after<A extends unknown[], R>(call: (...args: A) => Promise<R>, describe: (result: R, ...args: A) => Row | null) {
  return async (...args: A): Promise<R> => {
    const result = await call(...args);
    const row = describe(result, ...args);
    const actor = currentUser();
    if (row && actor) recordAudit({ ...row, actor_user_id: actor.id });
    return result;
  };
}

export function auditedSources(api: SourcesApi): SourcesApi {
  return {
    ...api,
    upload: after(api.upload, ({ source_file }, caseId) => ({
      case_id: caseId,
      action: "source.upload",
      entity_type: "source_file",
      entity_id: source_file.id,
      details: { source_group_id: source_file.source_group_id, revision_no: source_file.revision_no },
    })),
    replace: after(api.replace, ({ source_file }, caseId) => ({
      case_id: caseId,
      action: "source.upload_revision",
      entity_type: "source_file",
      entity_id: source_file.id,
      details: { source_group_id: source_file.source_group_id, revision_no: source_file.revision_no },
    })),
    content: after(api.content, (_result, caseId, fileId, disposition) =>
      disposition === "attachment"
        ? { case_id: caseId, action: "source.downloaded", entity_type: "source_file", entity_id: fileId, details: {} }
        : null,
    ),
  };
}

export function auditedDocuments(api: DocumentsApi): DocumentsApi {
  return {
    ...api,
    create: after(api.create, ({ document, initial_revision }, caseId, body) => ({
      case_id: caseId,
      action: "document.create",
      entity_type: "document",
      entity_id: document.id,
      document_id: document.id,
      revision_id: initial_revision.id,
      details: { mode: body.mode, source_file_id: document.origin_source_file_id },
    })),
    exportRevision: after(api.exportRevision, (_result, caseId, documentId, revisionId) => ({
      case_id: caseId,
      action: "document.export",
      entity_type: "revision",
      entity_id: revisionId,
      document_id: documentId,
      revision_id: revisionId,
      details: { format: "docx" },
    })),
  };
}

export function auditedBranches(api: BranchesApi): BranchesApi {
  return {
    ...api,
    create: after(api.create, (branch, caseId, documentId) => ({
      case_id: caseId,
      action: "branch.create",
      entity_type: "branch",
      entity_id: branch.id,
      document_id: documentId,
      branch_id: branch.id,
      revision_id: branch.created_from_revision_id,
      details: { from_revision_id: branch.created_from_revision_id },
    })),
    saveVersion: after(api.saveVersion, ({ unchanged, revision, superseded_approval_ids }, ref) =>
      unchanged
        ? null
        : {
            case_id: ref.caseId,
            action: "revision.save",
            entity_type: "revision",
            entity_id: revision.id,
            document_id: ref.documentId,
            branch_id: ref.branchId,
            revision_id: revision.id,
            details: { revision_no: revision.revision_no, kind: revision.kind, approvals_superseded: superseded_approval_ids.length },
          },
    ),
    restore: after(api.restore, ({ revision, restored_from_revision_id, superseded_approval_ids }, ref) => ({
      case_id: ref.caseId,
      action: "revision.restore",
      entity_type: "revision",
      entity_id: revision.id,
      document_id: ref.documentId,
      branch_id: ref.branchId,
      revision_id: revision.id,
      details: { revision_no: revision.revision_no, restored_from_revision_id, approvals_superseded: superseded_approval_ids.length },
    })),
    resolveEditConflict: after(api.resolveEditConflict, (_result, ref, opId, body) => ({
      case_id: ref.caseId,
      action: "edit.resolve_conflict",
      entity_type: "edit_op",
      entity_id: opId,
      document_id: ref.documentId,
      branch_id: ref.branchId,
      details: { blocks: body.resolutions.length },
    })),
  };
}

export function auditedComments(api: CommentsApi): CommentsApi {
  return {
    ...api,
    create: after(api.create, (comment, ref) => ({
      case_id: ref.caseId,
      action: "comment.create",
      entity_type: "comment",
      entity_id: comment.id,
      document_id: ref.documentId,
      branch_id: ref.branchId,
      revision_id: comment.anchor_revision_id,
      details: { block_id: comment.block_id, reply: comment.parent_comment_id !== null },
    })),
    setStatus: after(api.setStatus, (comment, ref) => ({
      case_id: ref.caseId,
      action: "comment.update",
      entity_type: "comment",
      entity_id: comment.id,
      document_id: ref.documentId,
      branch_id: ref.branchId,
      details: { status: comment.status },
    })),
  };
}

export function auditedEvidence(api: EvidenceApi): EvidenceApi {
  return {
    ...api,
    extract: after(api.extract, ({ created, already_present }, caseId, sourceFileId) => ({
      case_id: caseId,
      action: "evidence.extracted",
      entity_type: "source_file",
      entity_id: sourceFileId,
      details: { created: created.length, existing: already_present },
    })),
    correct: after(api.correct, (entry, caseId) => ({
      case_id: caseId,
      action: "evidence.corrected",
      entity_type: "evidence_entry",
      entity_id: entry.id,
      details: { field_key: entry.field_key, supersedes_entry_id: entry.supersedes_entry_id },
    })),
    approve: after(api.approve, (entry, caseId) => ({
      case_id: caseId,
      action: "evidence.approved",
      entity_type: "evidence_entry",
      entity_id: entry.id,
      details: { field_key: entry.field_key },
    })),
    revokeApproval: after(api.revokeApproval, (entry, caseId) => ({
      case_id: caseId,
      action: "evidence.approval_revoked",
      entity_type: "evidence_entry",
      entity_id: entry.id,
      details: { field_key: entry.field_key },
    })),
  };
}

export function auditedReviews(api: ReviewsApi): ReviewsApi {
  const review = (ref: { caseId: string; documentId: string; reviewId: string }) => ({
    case_id: ref.caseId,
    entity_type: "review_request",
    entity_id: ref.reviewId,
    document_id: ref.documentId,
  });
  return {
    ...api,
    create: after(api.create, (created, caseId, documentId) => ({
      case_id: caseId,
      action: "review.created",
      entity_type: "review_request",
      entity_id: created.id,
      document_id: documentId,
      details: { target_branch_id: created.target_branch_id, source_branch_id: created.source_branch_id },
    })),
    createPreview: after(api.createPreview, ({ preview }, ref) => ({
      ...review(ref),
      action: "merge.preview_created",
      entity_type: "merge_preview",
      entity_id: preview.id,
      details: {
        review_request_id: ref.reviewId,
        left_revision_id: preview.left_revision_id,
        right_revision_id: preview.right_revision_id,
        base_revision_id: preview.base_revision_id,
        conflicts: preview.conflicts.length,
      },
    })),
    resolve: after(api.resolve, ({ preview, invalidated_approval_id }, ref) => ({
      ...review(ref),
      action: "merge.resolutions_updated",
      entity_type: "merge_preview",
      entity_id: preview.id,
      details: { review_request_id: ref.reviewId, resolution_version: preview.resolution_version, invalidated_approval_id },
    })),
    submit: after(api.submit, (updated, ref) => ({
      ...review(ref),
      action: "review.submitted",
      details: { state: updated.state, state_version: updated.state_version },
    })),
    requestChanges: after(api.requestChanges, (updated, ref) => ({
      ...review(ref),
      action: "review.changes_requested",
      details: { state: updated.state, state_version: updated.state_version },
    })),
    approve: after(api.approve, ({ approval }, ref) => ({
      ...review(ref),
      action: "review.approved",
      entity_type: "approval",
      entity_id: approval.id,
      details: {
        review_request_id: ref.reviewId,
        preview_id: approval.preview_id,
        resolution_version: approval.resolution_version,
        left_revision_id: approval.left_revision_id,
        right_revision_id: approval.right_revision_id,
      },
    })),
    revokeApproval: after(api.revokeApproval, ({ approval }, ref) => ({
      ...review(ref),
      action: "review.approval_revoked",
      entity_type: "approval",
      entity_id: approval.id,
      details: { review_request_id: ref.reviewId },
    })),
    merge: after(api.merge, ({ approval, merge_revision, target_branch, carried_comment_ids }, ref) => ({
      ...review(ref),
      action: "merge.executed",
      branch_id: target_branch.id,
      revision_id: merge_revision.id,
      details: {
        approval_id: approval.id,
        merge_revision_id: merge_revision.id,
        preview_id: approval.preview_id,
        carried_comments: carried_comment_ids.length,
      },
    })),
  };
}
