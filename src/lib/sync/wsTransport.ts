/**
 * Native FastAPI WebSocket transport implementing the verified VAIDH collaboration protocol
 * with automatic fallback to REST (B5/B6), jittered exponential backoff reconnect,
 * live presence, head-move/reset handling, and immediate revocation/logout shutdown.
 */
import type { BranchRef } from "@/lib/api";
import { API_BASE_URL } from "@/lib/api/config";
import { ApiError } from "@/lib/api/errors";
import { notifyUnauthenticated } from "@/lib/api/http";
import type {
  CaseRole,
  EditChange,
  EditOp,
  OpResult,
  WorkingBlock,
  WorkingCopy,
} from "@/lib/api/types";
import type { PresenceEntry } from "./presence";
import { restTransport } from "./restTransport";
import type { SyncTransport } from "./transport";

/** One connection in the room, as the server lists it (see `presence.ts` for people). */
export type PresenceUser = PresenceEntry;

export type WsConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "fallback"
  | "closed";

export interface WsOpsAppliedEvent {
  branch_id: string;
  op_id: string;
  author: { id: string; display_name: string };
  working_version: number;
  applied_block_ids: string[];
  changes: EditChange[];
}

export interface WsWorkingCopyResetEvent {
  branch_id: string;
  head_revision_id: string;
  head_version: number;
  working_version: number;
  saved_version: number;
  blocks: WorkingBlock[];
  reason: string;
}

export interface WsHeadMovedEvent {
  branch_id: string;
  head_revision_id: string;
  head_version: number;
  saved_version: number;
  working_version: number;
}

export interface WsRoleChangedEvent {
  case_id: string;
  role: CaseRole;
  mode: "edit" | "read";
  membership_version: number;
}

export interface WsTransportEvents {
  onConnectionState?: (state: WsConnectionState) => void;
  onReady?: (copy: WorkingCopy, presence: PresenceUser[]) => void;
  onPresence?: (users: PresenceUser[]) => void;
  onOpsApplied?: (event: WsOpsAppliedEvent) => void;
  onHeadMoved?: (event: WsHeadMovedEvent) => void;
  onWorkingCopyReset?: (event: WsWorkingCopyResetEvent) => void;
  onRoleChanged?: (event: WsRoleChangedEvent) => void;
  onAccessRevoked?: () => void;
  onSessionRevoked?: () => void;
}

export interface WsSyncTransport extends SyncTransport {
  readonly isConnected: boolean;
  start(): void;
  sendHello(): void;
  sendCursor(blockId: string | null): void;
  dispose(): void;
}

const activeClosers = new Set<() => void>();

/** Close every active branch WebSocket immediately (called on logout). */
export function closeAllCollaborationSockets(): void {
  for (const close of Array.from(activeClosers)) {
    close();
  }
}

export function buildWsUrl(ref: BranchRef): string {
  const path = `${API_BASE_URL}/ws/cases/${encodeURIComponent(ref.caseId)}/documents/${encodeURIComponent(ref.documentId)}/branches/${encodeURIComponent(ref.branchId)}`;
  if (/^https?:\/\//i.test(path)) {
    return path.replace(/^http/i, "ws");
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${path}`;
}

interface PendingAck {
  resolve: (result: OpResult) => void;
  reject: (err: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 8_000;
const ACK_TIMEOUT_MS = 10_000;
const PING_INTERVAL_MS = 25_000;
const MAX_WS_FAILURES_BEFORE_FALLBACK = 3;
/** A handshake that has neither opened nor failed by now is abandoned (REST carries on). */
export const CONNECT_TIMEOUT_MS = 8_000;
/** At most one `presence.cursor` per interval; the newest position wins. */
export const CURSOR_MIN_INTERVAL_MS = 400;

export function wsTransport(
  ref: BranchRef,
  events: WsTransportEvents = {},
): WsSyncTransport {
  const fallback = restTransport(ref);
  let socket: WebSocket | null = null;
  let disposed = false;
  let stoppedPermanently = false;
  let connected = false;
  let attempts = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  let cursorTimer: ReturnType<typeof setTimeout> | null = null;
  /** The block the reader is in, whether or not the server has been told yet. */
  let wantedBlock: string | null = null;
  /** What this connection last told the server; a new connection starts with no position. */
  let sentBlock: string | null = null;
  let lastCursorAt = 0;
  let lastReadyCopy: WorkingCopy | null = null;
  const pendingAcks = new Map<string, PendingAck>();

  const setState = (state: WsConnectionState) => {
    events.onConnectionState?.(state);
  };

  const clearConnectTimer = () => {
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
  };

  const clearCursorTimer = () => {
    if (cursorTimer) {
      clearTimeout(cursorTimer);
      cursorTimer = null;
    }
  };

  const flushCursor = () => {
    cursorTimer = null;
    if (!connected || socket?.readyState !== WebSocket.OPEN) return;
    if (wantedBlock === sentBlock) return;
    socket.send(JSON.stringify({ type: "presence.cursor", block_id: wantedBlock }));
    sentBlock = wantedBlock;
    lastCursorAt = Date.now();
  };

  /** Sends the wanted position now, or once the interval since the last send has passed. */
  const scheduleCursor = () => {
    if (cursorTimer || wantedBlock === sentBlock) return;
    const wait = lastCursorAt + CURSOR_MIN_INTERVAL_MS - Date.now();
    if (wait <= 0) flushCursor();
    else cursorTimer = setTimeout(flushCursor, wait);
  };

  const clearTimers = () => {
    clearConnectTimer();
    clearCursorTimer();
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
  };

  const rejectAllPending = (err: unknown) => {
    for (const [opId, entry] of pendingAcks.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      pendingAcks.delete(opId);
    }
  };

  const scheduleReconnect = () => {
    if (disposed || stoppedPermanently || reconnectTimer) return;
    attempts += 1;
    if (attempts >= MAX_WS_FAILURES_BEFORE_FALLBACK) {
      setState("fallback");
    } else {
      setState("reconnecting");
    }
    const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (attempts - 1));
    const jitter = Math.floor(Math.random() * 0.3 * exp);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      openSocket();
    }, exp + jitter);
  };

  const handleMessage = (raw: string) => {
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed !== "object" || parsed === null) return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    const type = msg["type"];
    if (type === "pong") return;

    if (type === "ready") {
      const branchId = String(msg["branch_id"] ?? ref.branchId);
      const docId = String(msg["document_id"] ?? ref.documentId);
      const headRevId = String(msg["head_revision_id"] ?? "");
      const headVer = Number(msg["head_version"] ?? 1);
      const workingVer = Number(msg["working_version"] ?? 1);
      const savedVer = Number(msg["saved_version"] ?? 1);
      const role = (msg["role"] as CaseRole) ?? "reviewer";
      const mode = msg["mode"] === "edit" ? "edit" : "read";
      const mv = Number(msg["membership_version"] ?? 1);
      const blocks = Array.isArray(msg["blocks"]) ? (msg["blocks"] as WorkingBlock[]) : [];
      const presence = Array.isArray(msg["presence"])
        ? (msg["presence"] as PresenceUser[])
        : [];
      const copy: WorkingCopy = {
        branch: lastReadyCopy
          ? {
              // `ready` carries the current head: a version saved while this tab was
              // disconnected must not leave the old head on the branch record.
              ...lastReadyCopy.branch,
              head_revision_id: headRevId,
              head_version: headVer,
              working_version: workingVer,
              saved_version: savedVer,
              dirty: workingVer > savedVer,
            }
          : {
              id: branchId,
              document_id: docId,
              name: "",
              is_default: false,
              created_from_revision_id: headRevId,
              head_revision_id: headRevId,
              head_version: headVer,
              working_version: workingVer,
              saved_version: savedVer,
              dirty: workingVer > savedVer,
              created_by: { id: "", display_name: "" },
              created_at: new Date().toISOString(),
            },
        blocks,
        working_version: workingVer,
        saved_version: savedVer,
        head_revision_id: headRevId,
        mode,
        role,
        membership_version: mv,
      };
      lastReadyCopy = copy;
      events.onReady?.(copy, presence);
      events.onPresence?.(presence);
      // The server knows no position for a new connection: tell it where the reader is.
      scheduleCursor();
      return;
    }

    if (type === "presence.updated") {
      const users = Array.isArray(msg["users"]) ? (msg["users"] as PresenceUser[]) : [];
      events.onPresence?.(users);
      return;
    }

    if (type === "ack") {
      const opId = typeof msg["op_id"] === "string" ? msg["op_id"] : null;
      if (!opId) return;
      const waiter = pendingAcks.get(opId);
      if (!waiter) return;
      clearTimeout(waiter.timer);
      pendingAcks.delete(opId);
      waiter.resolve({
        status: msg["status"] === "conflicted" ? "conflicted" : "applied",
        duplicate: Boolean(msg["duplicate"]),
        applied_version:
          typeof msg["applied_version"] === "number" ? msg["applied_version"] : null,
        working_version: Number(msg["working_version"] ?? 0),
        applied_block_ids: Array.isArray(msg["applied_block_ids"])
          ? (msg["applied_block_ids"] as string[])
          : [],
        conflicts: Array.isArray(msg["conflicts"])
          ? (msg["conflicts"] as OpResult["conflicts"])
          : [],
      });
      return;
    }

    if (type === "nack") {
      const opId = typeof msg["op_id"] === "string" ? msg["op_id"] : null;
      const rawCode = typeof msg["code"] === "string" ? msg["code"] : "internal_error";
      const message = typeof msg["message"] === "string" ? msg["message"] : undefined;
      const status =
        rawCode === "session_invalid"
          ? 401
          : rawCode === "read_only"
            ? 403
            : rawCode === "access_revoked"
              ? 404
              : 422;
      const code =
        rawCode === "session_invalid"
          ? "unauthenticated"
          : rawCode === "read_only"
            ? "permission_denied"
            : rawCode === "access_revoked"
              ? "not_found"
              : rawCode;
      const err = new ApiError({ status, code, message });
      if (opId && pendingAcks.has(opId)) {
        const waiter = pendingAcks.get(opId)!;
        clearTimeout(waiter.timer);
        pendingAcks.delete(opId);
        waiter.reject(err);
      }
      if (rawCode === "session_invalid") {
        stoppedPermanently = true;
        notifyUnauthenticated();
        events.onSessionRevoked?.();
      } else if (rawCode === "access_revoked") {
        stoppedPermanently = true;
        events.onAccessRevoked?.();
      }
      return;
    }

    if (type === "ops.applied") {
      events.onOpsApplied?.(msg as unknown as WsOpsAppliedEvent);
      return;
    }

    if (type === "branch.head_moved") {
      events.onHeadMoved?.(msg as unknown as WsHeadMovedEvent);
      return;
    }

    if (type === "working_copy.reset") {
      events.onWorkingCopyReset?.(msg as unknown as WsWorkingCopyResetEvent);
      return;
    }

    if (type === "role.changed") {
      events.onRoleChanged?.(msg as unknown as WsRoleChangedEvent);
      return;
    }

    if (type === "access.revoked") {
      stoppedPermanently = true;
      rejectAllPending(
        new ApiError({
          status: 404,
          code: "not_found",
          message: "Access to this case has been revoked.",
        }),
      );
      events.onAccessRevoked?.();
      return;
    }

    if (type === "session.revoked") {
      stoppedPermanently = true;
      rejectAllPending(
        new ApiError({
          status: 401,
          code: "unauthenticated",
          message: "Your session has ended.",
        }),
      );
      notifyUnauthenticated();
      events.onSessionRevoked?.();
    }
  };

  const openSocket = () => {
    if (disposed || stoppedPermanently) return;
    if (typeof WebSocket === "undefined") {
      setState("fallback");
      return;
    }
    // After repeated failures the state stays "fallback" while retries continue quietly.
    setState(
      attempts === 0
        ? "connecting"
        : attempts >= MAX_WS_FAILURES_BEFORE_FALLBACK
          ? "fallback"
          : "reconnecting",
    );
    let ws: WebSocket;
    try {
      ws = new WebSocket(buildWsUrl(ref));
    } catch {
      scheduleReconnect();
      return;
    }
    socket = ws;

    // A handshake that hangs (a proxy that swallows the upgrade) never fires onclose.
    // Give it up, show the REST fallback at once, and keep retrying with the usual backoff.
    clearConnectTimer();
    connectTimer = setTimeout(() => {
      connectTimer = null;
      if (disposed || socket !== ws || connected) return;
      socket = null;
      // The abandoned socket must not report back, and must not stay open if it opens late.
      ws.onopen = () => {
        try {
          ws.close(1000, "connect_timeout");
        } catch {
          // already closing
        }
      };
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // ignore a socket that cannot be closed while connecting
      }
      attempts = Math.max(attempts, MAX_WS_FAILURES_BEFORE_FALLBACK - 1);
      scheduleReconnect();
    }, CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      if (disposed || socket !== ws) {
        ws.close(1000);
        return;
      }
      clearConnectTimer();
      connected = true;
      attempts = 0;
      sentBlock = null;
      setState("connected");
      if (pingTimer) clearInterval(pingTimer);
      pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, PING_INTERVAL_MS);
    };

    ws.onmessage = (event) => {
      if (typeof event.data === "string") handleMessage(event.data);
    };

    ws.onerror = () => {
      // onclose handles backoff & REST fallback uniformly.
    };

    ws.onclose = (event) => {
      // A late close from a socket that was already replaced changes nothing.
      if (socket !== ws && socket !== null) return;
      socket = null;
      connected = false;
      clearConnectTimer();
      clearCursorTimer();
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      rejectAllPending(
        new ApiError({ status: 0, code: "network_error", message: "WebSocket disconnected." }),
      );
      if (disposed) return;

      if (event.code === 4401) {
        stoppedPermanently = true;
        setState("closed");
        notifyUnauthenticated();
        events.onSessionRevoked?.();
        return;
      }
      if (event.code === 4403 || event.code === 4404) {
        stoppedPermanently = true;
        setState("closed");
        events.onAccessRevoked?.();
        return;
      }
      if (event.code === 1000) {
        setState("closed");
        return;
      }
      scheduleReconnect();
    };
  };

  const closeImmediate = () => {
    disposed = true;
    stoppedPermanently = true;
    connected = false;
    clearTimers();
    activeClosers.delete(closeImmediate);
    rejectAllPending(
      new ApiError({ status: 0, code: "network_error", message: "Connection closed." }),
    );
    if (socket) {
      const ws = socket;
      socket = null;
      try {
        ws.close(1000, "client_close");
      } catch {
        // ignore already-closing socket
      }
    }
    setState("closed");
  };

  return {
    get isConnected() {
      return connected && socket?.readyState === WebSocket.OPEN;
    },
    start() {
      activeClosers.add(closeImmediate);
      openSocket();
    },
    sendHello() {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "hello" }));
      }
    },
    sendCursor(blockId) {
      // Remembered while disconnected and sent after the next `ready`.
      wantedBlock = blockId;
      scheduleCursor();
    },
    async fetchWorkingCopy() {
      const copy = await fallback.fetchWorkingCopy();
      lastReadyCopy = copy;
      return copy;
    },
    submitOp(op: EditOp) {
      if (!connected || !socket || socket.readyState !== WebSocket.OPEN) {
        // Seamless REST fallback when WS is disconnected or blocked.
        return fallback.submitOp(op);
      }
      return new Promise<OpResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingAcks.delete(op.op_id);
          // Fallback to REST on timeout preserving the exact same op_id for safe dedupe.
          fallback.submitOp(op).then(resolve, reject);
        }, ACK_TIMEOUT_MS);
        pendingAcks.set(op.op_id, { resolve, reject, timer });
        try {
          socket!.send(
            JSON.stringify({
              type: "ops.submit",
              client_id: op.client_id,
              op_id: op.op_id,
              base_version: op.base_version,
              changes: op.changes,
            }),
          );
        } catch {
          clearTimeout(timer);
          pendingAcks.delete(op.op_id);
          fallback.submitOp(op).then(resolve, reject);
        }
      });
    },
    dispose() {
      closeImmediate();
    },
  };
}
