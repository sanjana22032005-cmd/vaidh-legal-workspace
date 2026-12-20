import { api, type BranchRef } from "@/lib/api";
import type { SyncTransport } from "./transport";

/** REST transport: GET {BR}/working-copy (B5) and POST {BR}/ops (B6). */
export function restTransport(ref: BranchRef): SyncTransport {
  return {
    fetchWorkingCopy: () => api.branches.workingCopy(ref),
    submitOp: (op) => api.branches.submitOp(ref, op),
  };
}
