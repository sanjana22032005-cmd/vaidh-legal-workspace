import type { VaidhApi } from "../contract";
import { realAuthApi } from "./auth";
import { realCasesApi } from "./cases";
import { realSourcesApi } from "./sources";
import { realSystemApi } from "./system";
import { realWorkspaceApi } from "./workspace";

export const realApi: VaidhApi = {
  auth: realAuthApi,
  cases: realCasesApi,
  workspace: realWorkspaceApi,
  sources: realSourcesApi,
  system: realSystemApi,
};
