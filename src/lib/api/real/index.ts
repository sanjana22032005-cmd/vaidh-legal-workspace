import type { VaidhApi } from "../contract";
import { realAuthApi } from "./auth";
import { realCasesApi } from "./cases";
import { realSystemApi } from "./system";

export const realApi: VaidhApi = {
  auth: realAuthApi,
  cases: realCasesApi,
  system: realSystemApi,
};
