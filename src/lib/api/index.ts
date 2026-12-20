/**
 * The single entry point to the API. Features import `api` from here and nothing
 * from real/ or lib/mock directly, so one env variable (VITE_API_MODE) swaps them.
 */
import { demoAccounts, demoPassword } from "@/lib/mock/demo-accounts";
import { mockApi } from "@/lib/mock/backend";
import { API_MODE } from "./config";
import type { VaidhApi } from "./contract";
import { realApi } from "./real";

export const api: VaidhApi = API_MODE === "real" ? realApi : mockApi;

/** Sign-in hints for the login screen. Present in mock mode only; null against the real backend. */
export const mockSignInHints =
  API_MODE === "real" ? null : { accounts: demoAccounts, password: demoPassword };

export { API_MODE } from "./config";
export { onUnauthenticated } from "./http";
export { ApiError, isApiError, hasCode, describeError } from "./errors";
export type { ApiErrorCode, ErrorCode } from "./errors";
export { isMoveConflictYours } from "./types";
export type * from "./contract";
export type * from "./types";
