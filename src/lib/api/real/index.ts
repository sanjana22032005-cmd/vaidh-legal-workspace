import type { VaidhApi } from "../contract";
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
  workspace: realWorkspaceApi,
  sources: realSourcesApi,
  documents: realDocumentsApi,
  branches: realBranchesApi,
  comments: realCommentsApi,
  evidence: realEvidenceApi,
  reviews: realReviewsApi,
  system: realSystemApi,
};
