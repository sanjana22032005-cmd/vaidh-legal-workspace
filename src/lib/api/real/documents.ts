import type { BranchRef, BranchesApi, DocumentsApi } from "../contract";
import { http } from "../http";
import type {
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
};

export const realBranchesApi: BranchesApi = {
  async list(caseId, documentId, options) {
    const { data } = await http.get<{ items: Branch[] }>(`${doc(caseId, documentId)}/branches`, {
      ...options,
    });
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
