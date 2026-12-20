import type { EditOp, OpResult, WorkingCopy } from "@/lib/api/types";

/**
 * How the sync client reaches the server. The REST transport (B5 + B6 with polling) is
 * the complete Level 1 of the architecture's fallback ladder (§6.3). A WebSocket
 * transport would add push and presence behind this same interface; it is not built
 * because the message payloads are not specified (docs/specs/WEBSOCKET_NOTES.md).
 */
export interface SyncTransport {
  fetchWorkingCopy(): Promise<WorkingCopy>;
  submitOp(op: EditOp): Promise<OpResult>;
}
