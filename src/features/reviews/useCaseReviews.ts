import { api, type Approval, type Branch, type Document, type MergePreview, type ReviewRequest } from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";

export interface DraftWithBranches {
  document: Document;
  branches: Branch[];
}

/** One review with what the dashboard and the merge history show beside it. */
export interface ReviewItem {
  document: Document;
  review: ReviewRequest;
  target: Branch | undefined;
  source: Branch | undefined;
  /** Newest first (V3). */
  approvals: Approval[];
  /** The current merge preview (X3), when one has been prepared. */
  preview: MergePreview | null;
}

export interface CaseReviews {
  drafts: DraftWithBranches[];
  items: ReviewItem[];
  /** "Version 5" for a saved version of a draft; a short ID when the number is not known. */
  versionName: (documentId: string, revisionId: string) => string;
}

/**
 * Every review in a case. The API lists reviews per draft (V2) and has no case-wide list,
 * so this reads the case's drafts (W1), then each draft's branches (B1), versions (D3) and
 * reviews (V2), and for each review its approvals (V3) and current preview (X3).
 */
export function useCaseReviews(caseId: string) {
  return useAsync(async (signal): Promise<CaseReviews> => {
    const workspace = await api.workspace.get(caseId, {}, { signal });
    const numbers = new Map<string, number>();
    const perDraft = await Promise.all(
      workspace.documents.map(async (document) => {
        const [branches, reviews, versions] = await Promise.all([
          api.branches.list(caseId, document.id, { signal }),
          api.reviews.list(caseId, document.id, {}, { signal }),
          api.documents.versions(caseId, document.id, { limit: 200 }, { signal }),
        ]);
        for (const { revision } of versions.items) numbers.set(revision.id, revision.revision_no);
        const items = await Promise.all(
          reviews.items.map(async (review): Promise<ReviewItem> => {
            const ref = { caseId, documentId: document.id, reviewId: review.id };
            const { data } = await api.reviews.get(ref, { signal });
            const preview = data.current_preview_id ? (await api.reviews.preview(ref, data.current_preview_id, { signal })).preview : null;
            return {
              document,
              review: data.review,
              target: branches.items.find((branch) => branch.id === review.target_branch_id),
              source: branches.items.find((branch) => branch.id === review.source_branch_id),
              approvals: data.approvals,
              preview,
            };
          }),
        );
        return { draft: { document, branches: branches.items }, items };
      }),
    );
    return {
      drafts: perDraft.map((entry) => entry.draft),
      items: perDraft
        .flatMap((entry) => entry.items)
        .sort((a, b) => b.review.updated_at.localeCompare(a.review.updated_at)),
      versionName: (_documentId, revisionId) => {
        const number = numbers.get(revisionId);
        return number !== undefined ? `Version ${number}` : `Version ${revisionId.slice(0, 8)}`;
      },
    };
  }, [caseId]);
}
