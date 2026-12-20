import type { EditOp, OpResult, WorkingCopy } from "@/lib/api/types";

/**
 * How the sync client reaches the server. The REST transport (B5 + B6 with polling) is
 * the complete Level 1 of the architecture's fallback ladder (§6.3). The WebSocket
 * transport (`wsTransport.ts`, real mode only) adds push and presence behind this same
 * interface, with the payloads in docs/specs/WEBSOCKET_NOTES.md.
 */
export interface SyncTransport {
  fetchWorkingCopy(): Promise<WorkingCopy>;
  submitOp(op: EditOp): Promise<OpResult>;
}
