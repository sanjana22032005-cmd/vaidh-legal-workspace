import type { AiApi, BranchRef } from "../contract";
import { http } from "../http";
import type {
  AcceptAiProposalResponse,
  AiContextItem,
  AiTaskRequest,
  AiStatusResponse,
} from "../types";

const caseAi = (caseId: string) => `/cases/${encodeURIComponent(caseId)}/ai`;
const branchAi = (ref: BranchRef) =>
  `/cases/${encodeURIComponent(ref.caseId)}/documents/${encodeURIComponent(ref.documentId)}/branches/${encodeURIComponent(ref.branchId)}/ai`;

export const realAiApi: AiApi = {
  async status(caseId, options) {
    const { data } = await http.get<AiStatusResponse>(`${caseAi(caseId)}/status`, { ...options });
    return data;
  },
  async createRequest(ref, body, options) {
    const { data } = await http.post<AiTaskRequest>(`${branchAi(ref)}/requests`, { body, ...options });
    return data;
  },
  async getRequest(caseId, requestId, options) {
    const { data } = await http.get<AiTaskRequest>(
      `${caseAi(caseId)}/requests/${encodeURIComponent(requestId)}`,
      { ...options },
    );
    return data;
  },
  async listRequests(caseId, query, options) {
    const { data } = await http.get<{ items: AiTaskRequest[] }>(`${caseAi(caseId)}/requests`, {
      ...(query ? { query } : {}),
      ...options,
    });
    return data;
  },
  async cancelRequest(caseId, requestId, options) {
    const { data } = await http.post<AiTaskRequest>(
      `${caseAi(caseId)}/requests/${encodeURIComponent(requestId)}/cancel`,
      { ...options },
    );
    return data;
  },
  async retryRequest(caseId, requestId, options) {
    const { data } = await http.post<AiTaskRequest>(
      `${caseAi(caseId)}/requests/${encodeURIComponent(requestId)}/retry`,
      { ...options },
    );
    return data;
  },
  async acceptProposal(caseId, requestId, body, options) {
    const { data } = await http.post<AcceptAiProposalResponse>(
      `${caseAi(caseId)}/requests/${encodeURIComponent(requestId)}/accept`,
      { body, ...options },
    );
    return data;
  },
  async rejectProposal(caseId, requestId, body, options) {
    const { data } = await http.post<AiTaskRequest>(
      `${caseAi(caseId)}/requests/${encodeURIComponent(requestId)}/reject`,
      { body, ...options },
    );
    return data;
  },
  async listContextItems(caseId, options) {
    const { data } = await http.get<{ items: AiContextItem[] }>(
      `${caseAi(caseId)}/context-items`,
      { ...options },
    );
    return data;
  },
  async createContextItem(caseId, body, options) {
    const { data } = await http.post<AiContextItem>(`${caseAi(caseId)}/context-items`, {
      body,
      ...options,
    });
    return data;
  },
  async deleteContextItem(caseId, itemId, options) {
    await http.delete(`${caseAi(caseId)}/context-items/${encodeURIComponent(itemId)}`, {
      ...options,
    });
  },
  async demoControl(caseId, requestId, action, options) {
    const { data } = await http.post<{ delivered: boolean }>(
      `${caseAi(caseId)}/requests/${encodeURIComponent(requestId)}/demo`,
      { body: { action }, ...options },
    );
    return data;
  },
};
