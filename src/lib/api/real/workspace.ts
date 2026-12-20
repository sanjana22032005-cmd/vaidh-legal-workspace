import type { WorkspaceApi } from "../contract";
import { http } from "../http";
import type { Page, SearchHit, WorkspaceResponse } from "../types";

const base = (caseId: string) => `/cases/${encodeURIComponent(caseId)}`;

export const realWorkspaceApi: WorkspaceApi = {
  async get(caseId, query, options) {
    const { data } = await http.get<WorkspaceResponse>(`${base(caseId)}/workspace`, {
      query: { folder_path: query?.folder_path },
      ...options,
    });
    return data;
  },
  async search(caseId, query, options) {
    const { data } = await http.get<Page<SearchHit>>(`${base(caseId)}/search`, {
      query: { q: query.q, scope: query.scope, limit: query.limit },
      ...options,
    });
    return data;
  },
};
