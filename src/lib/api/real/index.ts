import type { VaidhApi } from "../contract";
import { realActivityApi, realAuditApi, realInvitationsApi, realMembersApi } from "./access";
import { realAiApi } from "./ai";
import { realAuthApi } from "./auth";
import { realCasesApi } from "./cases";
import { realBranchesApi, realCommentsApi, realDocumentsApi } from "./documents";
import { realEvidenceApi } from "./evidence";
import { realReviewsApi } from "./reviews";
import { realSourcesApi } from "./sources";
import { realSystemApi } from "./system";
import { realWorkspaceApi } from "./workspace";

export const realApi: VaidhApi = {
  auth: realAuthApi,
  cases: realCasesApi,
  members: realMembersApi,
  invitations: realInvitationsApi,
  audit: realAuditApi,
  activity: realActivityApi,
  workspace: realWorkspaceApi,
  sources: realSourcesApi,
  documents: realDocumentsApi,
  branches: realBranchesApi,
  comments: realCommentsApi,
  evidence: realEvidenceApi,
  reviews: realReviewsApi,
  ai: realAiApi,
  system: realSystemApi,
};
