import type { BranchRef, BranchesApi, CommentsApi, DocumentsApi } from "../contract";
import { http } from "../http";
import type {
  Comment,
  DiffResponse,
  Page,
  RestoreRevisionResponse,
  Revision,
  VersionTimelineItem,
  Branch,
  BranchDetail,
  CreateDocumentResponse,
  DocumentDetail,
  EditConflictGroup,
  OpResult,
  ResolveEditConflictResponse,
  SaveVersionResponse,
  WorkingCopy,
} from "../types";

const doc = (caseId: string, documentId: string) =>
  `/cases/${encodeURIComponent(caseId)}/documents/${encodeURIComponent(documentId)}`;
const branch = (ref: BranchRef) =>
  `${doc(ref.caseId, ref.documentId)}/branches/${encodeURIComponent(ref.branchId)}`;

export const realDocumentsApi: DocumentsApi = {
  async create(caseId, body, options) {
    const { data } = await http.post<CreateDocumentResponse>(
      `/cases/${encodeURIComponent(caseId)}/documents`,
      { body, ...options },
    );
    return data;
  },
  async get(caseId, documentId, options) {
    const { data } = await http.get<DocumentDetail>(doc(caseId, documentId), { ...options });
    return data;
  },
  async versions(caseId, documentId, query, options) {
    const { data } = await http.get<Page<VersionTimelineItem>>(`${doc(caseId, documentId)}/versions`, {
      query: { branch_id: query?.branch_id, kind: query?.kind, limit: query?.limit, cursor: query?.cursor },
      ...options,
    });
    return { items: data.items, next_cursor: data.next_cursor ?? null };
  },
  async revision(caseId, documentId, revisionId, options) {
    const { data } = await http.get<Revision>(
      `${doc(caseId, documentId)}/revisions/${encodeURIComponent(revisionId)}`,
      { ...options },
    );
    return data;
  },
  async exportRevision(caseId, documentId, revisionId, options) {
    const res = await http.getBinary(
      `${doc(caseId, documentId)}/revisions/${encodeURIComponent(revisionId)}/export`,
      { query: { format: "docx" }, ...options },
    );
    return { blob: res.blob, media_type: res.contentType, revision_hash: res.headers.get("X-Revision-Hash") };
  },
  async diff(caseId, documentId, query, options) {
    const { data } = await http.get<DiffResponse>(`${doc(caseId, documentId)}/diff`, {
      query: { from: query.from, to: query.to },
      ...options,
    });
    return data;
  },
};

export const realBranchesApi: BranchesApi = {
  async list(caseId, documentId, options) {
    const { data } = await http.get<{ items: Branch[] }>(`${doc(caseId, documentId)}/branches`, {
      ...options,
    });
    return data;
  },
  async create(caseId, documentId, body, options) {
    const { data } = await http.post<Branch>(`${doc(caseId, documentId)}/branches`, { body, ...options });
    return data;
  },
  async restore(ref, body, options) {
    const { data } = await http.post<RestoreRevisionResponse>(`${branch(ref)}/restore`, { body, ...options });
    return data;
  },
  async get(ref, options) {
    const { data } = await http.get<BranchDetail>(branch(ref), { ...options });
    return data;
  },
  async saveVersion(ref, body, options) {
    const { data } = await http.post<SaveVersionResponse>(`${branch(ref)}/revisions`, {
      body,
      ...options,
    });
    return data;
  },
  async workingCopy(ref, options) {
    const { data } = await http.get<WorkingCopy>(`${branch(ref)}/working-copy`, { ...options });
    return data;
  },
  async submitOp(ref, op, options) {
    const { data } = await http.post<OpResult>(`${branch(ref)}/ops`, { body: op, ...options });
    return data;
  },
  async editConflicts(ref, query, options) {
    const { data } = await http.get<{ items: EditConflictGroup[] }>(`${branch(ref)}/edit-conflicts`, {
      query: { status: query?.status },
      ...options,
    });
    return data;
  },
  async resolveEditConflict(ref, opId, body, options) {
    const { data } = await http.post<ResolveEditConflictResponse>(
      `${branch(ref)}/edit-conflicts/${encodeURIComponent(opId)}/resolve`,
      { body, ...options },
    );
    return data;
  },
};

export const realCommentsApi: CommentsApi = {
  async list(ref, query, options) {
    const { data } = await http.get<{ items: Comment[] }>(`${branch(ref)}/comments`, {
      query: {
        status: query?.status,
        block_id: query?.block_id,
        anchor_status: query?.anchor_status,
        review_request_id: query?.review_request_id,
      },
      ...options,
    });
    return data;
  },
  async create(ref, body, options) {
    const { data } = await http.post<Comment>(`${branch(ref)}/comments`, { body, ...options });
    return data;
  },
  async setStatus(ref, commentId, status, options) {
    const { data } = await http.patch<Comment>(`${branch(ref)}/comments/${encodeURIComponent(commentId)}`, {
      body: { status },
      ...options,
    });
    return data;
  },
};
