import type { EvidenceApi } from "../contract";
import { http } from "../http";
import type { EvidenceEntry, EvidenceTable, ExtractEvidenceResponse } from "../types";

const base = (caseId: string) => `/cases/${encodeURIComponent(caseId)}/evidence`;
const entry = (caseId: string, entryId: string) => `${base(caseId)}/entries/${encodeURIComponent(entryId)}`;

export const realEvidenceApi: EvidenceApi = {
  async table(caseId, options) {
    const { data } = await http.get<EvidenceTable>(base(caseId), { ...options });
    return data;
  },
  async extract(caseId, sourceFileId, options) {
    const { data } = await http.post<ExtractEvidenceResponse>(`${base(caseId)}/extract`, {
      body: { source_file_id: sourceFileId },
      ...options,
    });
    return data;
  },
  async correct(caseId, body, options) {
    const { data } = await http.post<EvidenceEntry>(`${base(caseId)}/corrections`, { body, ...options });
    return data;
  },
  async approve(caseId, entryId, options) {
    const { data } = await http.post<EvidenceEntry>(`${entry(caseId, entryId)}/approve`, { ...options });
    return data;
  },
  async revokeApproval(caseId, entryId, options) {
    const { data } = await http.post<EvidenceEntry>(`${entry(caseId, entryId)}/revoke-approval`, { ...options });
    return data;
  },
};
