import type { CasesApi } from "../contract";
import { http } from "../http";
import type { CaseDetail, CaseSummary, CreateCaseResponse, Page } from "../types";

export const realCasesApi: CasesApi = {
  async list(query, options) {
    const { data } = await http.get<Page<CaseSummary>>("/cases", {
      query: { status: query?.status, limit: query?.limit, cursor: query?.cursor },
      ...options,
    });
    return data;
  },
  async create(body, options) {
    const { data } = await http.post<CreateCaseResponse>("/cases", { body, ...options });
    return data;
  },
  async get(caseId, options) {
    const { data, etag } = await http.get<CaseDetail>(`/cases/${encodeURIComponent(caseId)}`, {
      ...options,
    });
    return { data, etag };
  },
  async update(caseId, body, { ifMatch, ...options }) {
    const { data, etag } = await http.patch<CaseDetail>(`/cases/${encodeURIComponent(caseId)}`, {
      body,
      ...(ifMatch ? { ifMatch } : {}),
      ...options,
    });
    return { data, etag };
  },
};
