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
  /**
   * The server refused or dropped the handshake before the socket opened. A browser reports
   * every such failure as 1006, whatever close code the server chose (4401, 4404), so the
   * reason has to come from REST: the listener reads the working copy (B5) once.
   */
  onHandshakeRefused?: () => void;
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
  op: EditOp;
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
/** An open socket on which the server has not sent `ready` by now is closed and replaced. */
export const READY_TIMEOUT_MS = 8_000;
/** How often a `ping` is sent on an open socket. */
export const HEARTBEAT_INTERVAL_MS = PING_INTERVAL_MS;
/** After a `ping`, a socket that has sent nothing at all by now is taken to be dead. */
export const PONG_TIMEOUT_MS = 10_000;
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
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  let pongTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Set when a connection opened but proved unusable (no `ready`, or no answer to a ping).
   * The next connection is then not trusted, shown as live or used for edits until its
   * `ready` arrives, so a server that accepts and stays silent cannot flip the state.
   */
  let suspect = false;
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

  const clearWatchdogs = () => {
    if (readyTimer) {
      clearTimeout(readyTimer);
      readyTimer = null;
    }
    if (pongTimer) {
      clearTimeout(pongTimer);
      pongTimer = null;
    }
  };

  const clearTimers = () => {
    clearConnectTimer();
    clearCursorTimer();
    clearWatchdogs();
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

  /** Closes the socket for good and stops retrying; the screen's REST calls say why. */
  const stopForGood = () => {
    if (disposed || stoppedPermanently) return;
    stoppedPermanently = true;
    connected = false;
    clearTimers();
    if (socket) {
      const ws = socket;
      socket = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close(1000, "client_close");
      } catch {
        // ignore a socket that is already closing
      }
    }
    setState("closed");
  };

  /**
   * REST is where a refused handshake becomes readable: 401 means the session is gone
   * (the session layer signs the user out), 404 means the draft is not theirs to see.
   * Either way another socket would only be refused again, so retrying stops.
   */
  const viaRest = <T>(call: () => Promise<T>): Promise<T> =>
    call().catch((error: unknown) => {
      if (error instanceof ApiError && (error.status === 401 || error.status === 404)) {
        stopForGood();
      }
      throw error;
    });

  const restSubmit = (op: EditOp) => viaRest(() => fallback.submitOp(op));

  /** Ops still waiting for an `ack` go by REST with the same `op_id` (the server dedupes). */
  const resendPendingByRest = () => {
    for (const [opId, entry] of Array.from(pendingAcks.entries())) {
      clearTimeout(entry.timer);
      pendingAcks.delete(opId);
      restSubmit(entry.op).then(entry.resolve, entry.reject);
    }
  };

  /**
   * Gives up a socket that cannot be used: one that never opened, never sent `ready`, or
   * stopped answering. It is detached before it is closed, so it cannot report back or
   * start a second retry; REST carries on and one new socket follows after the backoff.
   */
  const abandon = (ws: WebSocket, reason: string, unresponsive: boolean) => {
    if (disposed || socket !== ws) return;
    socket = null;
    connected = false;
    clearConnectTimer();
    clearCursorTimer();
    clearWatchdogs();
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    // Must not stay open if it opens late.
    ws.onopen = () => {
      try {
        ws.close(1000, reason);
      } catch {
        // already closing
      }
    };
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      if (unresponsive) ws.close(1000, reason);
      else ws.close();
    } catch {
      // ignore a socket that cannot be closed while connecting
    }
    if (unresponsive) suspect = true;
    resendPendingByRest();
    attempts = Math.max(attempts, MAX_WS_FAILURES_BEFORE_FALLBACK - 1);
    scheduleReconnect();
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
      if (readyTimer) {
        clearTimeout(readyTimer);
        readyTimer = null;
      }
      if (suspect) {
        // The connection after an unusable one has now proved itself.
        suspect = false;
        connected = true;
        attempts = 0;
        setState("connected");
      }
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
    let opened = false;

    // A handshake that hangs (a proxy that swallows the upgrade) never fires onclose.
    // Give it up, show the REST fallback at once, and keep retrying with the usual backoff.
    clearConnectTimer();
    connectTimer = setTimeout(() => {
      connectTimer = null;
      if (opened) return;
      abandon(ws, "connect_timeout", false);
    }, CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      if (disposed || socket !== ws) {
        ws.close(1000);
        return;
      }
      opened = true;
      clearConnectTimer();
      sentBlock = null;
      if (!suspect) {
        connected = true;
        attempts = 0;
        setState("connected");
      }
      // The server sends `ready` straight after accepting. Without it the room was never
      // joined: nothing would arrive and nothing sent would be answered.
      clearWatchdogs();
      readyTimer = setTimeout(() => {
        readyTimer = null;
        abandon(ws, "ready_timeout", true);
      }, READY_TIMEOUT_MS);
      if (pingTimer) clearInterval(pingTimer);
      pingTimer = setInterval(() => {
        if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
        try {
          ws.send(JSON.stringify({ type: "ping" }));
        } catch {
          return;
        }
        // Heartbeat watchdog: any message at all counts as a sign of life.
        if (!pongTimer) {
          pongTimer = setTimeout(() => {
            pongTimer = null;
            abandon(ws, "pong_timeout", true);
          }, PONG_TIMEOUT_MS);
        }
      }, PING_INTERVAL_MS);
    };

    ws.onmessage = (event) => {
      if (socket !== ws) return;
      if (pongTimer) {
        clearTimeout(pongTimer);
        pongTimer = null;
      }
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
      clearWatchdogs();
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
      // Refused before it opened: the close code is unreadable here (always 1006), so
      // ask over REST, where a 401 or 404 ends the retries (see `viaRest`).
      if (!opened) events.onHandshakeRefused?.();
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
      const copy = await viaRest(() => fallback.fetchWorkingCopy());
      lastReadyCopy = copy;
      return copy;
    },
    submitOp(op: EditOp) {
      if (!connected || !socket || socket.readyState !== WebSocket.OPEN) {
        // Seamless REST fallback when WS is disconnected or blocked.
        return restSubmit(op);
      }
      return new Promise<OpResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingAcks.delete(op.op_id);
          // Fallback to REST on timeout preserving the exact same op_id for safe dedupe.
          restSubmit(op).then(resolve, reject);
        }, ACK_TIMEOUT_MS);
        pendingAcks.set(op.op_id, { op, resolve, reject, timer });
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
          restSubmit(op).then(resolve, reject);
        }
      });
    },
    dispose() {
      closeImmediate();
    },
  };
}
