import type { ReviewRef, ReviewsApi } from "../contract";
import { http } from "../http";
import type {
  CreateApprovalResponse,
  CreatePreviewResponse,
  ExecuteMergeResponse,
  GetPreviewResponse,
  ReviewDetail,
  ReviewHistoryItem,
  ReviewRequest,
  RevokeApprovalResponse,
  UpdateResolutionsResponse,
} from "../types";

const reviews = (caseId: string, documentId: string) =>
  `/cases/${encodeURIComponent(caseId)}/documents/${encodeURIComponent(documentId)}/reviews`;
const review = (ref: ReviewRef) => `${reviews(ref.caseId, ref.documentId)}/${encodeURIComponent(ref.reviewId)}`;

export const realReviewsApi: ReviewsApi = {
  async create(caseId, documentId, body, options) {
    const { data } = await http.post<ReviewRequest>(reviews(caseId, documentId), { body, ...options });
    return data;
  },
  async list(caseId, documentId, query, options) {
    const { data } = await http.get<{ items: ReviewRequest[] }>(reviews(caseId, documentId), {
      query: { state: query?.state, branch_id: query?.branch_id },
      ...options,
    });
    return data;
  },
  async get(ref, options) {
    const { data, etag } = await http.get<ReviewDetail>(review(ref), { ...options });
    return { data, etag };
  },
  async createPreview(ref, body, options) {
    const { data } = await http.post<CreatePreviewResponse>(`${review(ref)}/previews`, { body, ...options });
    return data;
  },
  async preview(ref, previewId, options) {
    const { data } = await http.get<GetPreviewResponse>(
      `${review(ref)}/previews/${encodeURIComponent(previewId)}`,
      { ...options },
    );
    return data;
  },
  async resolve(ref, previewId, body, options) {
    const { data } = await http.put<UpdateResolutionsResponse>(
      `${review(ref)}/previews/${encodeURIComponent(previewId)}/resolutions`,
      { body, ...options },
    );
    return data;
  },
  async submit(ref, body, options) {
    const { data } = await http.post<ReviewRequest>(`${review(ref)}/submit`, { body, ...options });
    return data;
  },
  async requestChanges(ref, body, options) {
    const { data } = await http.post<ReviewRequest>(`${review(ref)}/request-changes`, { body, ...options });
    return data;
  },
  async approve(ref, body, options) {
    const { data } = await http.post<CreateApprovalResponse>(`${review(ref)}/approvals`, { body, ...options });
    return data;
  },
  async revokeApproval(ref, approvalId, body, options) {
    const { data } = await http.post<RevokeApprovalResponse>(
      `${review(ref)}/approvals/${encodeURIComponent(approvalId)}/revoke`,
      { body, ...options },
    );
    return data;
  },
  async merge(ref, body, options) {
    const { data } = await http.post<ExecuteMergeResponse>(`${review(ref)}/merge`, { body, ...options });
    return data;
  },
  async history(ref, options) {
    const { data } = await http.get<{ items: ReviewHistoryItem[] }>(`${review(ref)}/history`, { ...options });
    return data;
  },
};
