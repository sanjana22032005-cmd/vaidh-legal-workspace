/**
 * In-memory VaidhApi. Returns the same status codes and error codes as the contracts
 * (uniform 404, 403 naming the permission, 409 clashes) so screens behave the same
 * against the FastAPI backend. Only lib/api/index.ts imports this.
 */
import type { VaidhApi } from "@/lib/api/contract";
import { mockActivityApi, mockAuditApi } from "./audit";
import { auditedBranches, auditedComments, auditedDocuments, auditedEvidence, auditedReviews, auditedSources } from "./audited";
import { mockAiApi } from "./ai";
import { mockAuthApi } from "./auth";
import { mockInvitationsApi } from "./invitations";
import { mockMembersApi } from "./members";
import { mockCasesApi } from "./cases";
import { mockCommentsApi } from "./comments";
import { mockBranchesApi, mockDocumentsApi } from "./documents";
import { mockEvidenceApi } from "./evidence";
import { mockReviewsApi } from "./reviews";
import { mockSourcesApi } from "./sources";
import { delay } from "./state";
import { mockBranchVersionsApi, mockVersionsApi } from "./versions";
import { mockWorkspaceApi } from "./workspace";

export const mockApi: VaidhApi = {
  auth: mockAuthApi,
  cases: mockCasesApi,
  members: mockMembersApi,
  invitations: mockInvitationsApi,
  audit: mockAuditApi,
  activity: mockActivityApi,
  workspace: mockWorkspaceApi,
  sources: auditedSources(mockSourcesApi),
  documents: auditedDocuments({ ...mockDocumentsApi, ...mockVersionsApi }),
  branches: auditedBranches({ ...mockBranchesApi, ...mockBranchVersionsApi }),
  comments: auditedComments(mockCommentsApi),
  evidence: auditedEvidence(mockEvidenceApi),
  reviews: auditedReviews(mockReviewsApi),
  ai: mockAiApi,
  system: {
    async health(options) {
      await delay(options?.signal);
      return { status: "ok" };
    },
  },
};

export { resetMockState } from "./state";
