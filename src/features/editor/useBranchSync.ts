import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { API_MODE, type BranchRef } from "@/lib/api";
import { SyncClient, type SyncSnapshot } from "@/lib/sync/client";
import { restTransport } from "@/lib/sync/restTransport";
import { browserSyncStorage, tabClientId } from "@/lib/sync/storage";
import { wsTransport, type WsSyncTransport } from "@/lib/sync/wsTransport";

/** Architecture §6.3: without the socket, a 2-second poll keeps everyone's changes in view. */
const FALLBACK_POLL_MS = 2000;
const TYPING_PAUSE_MS = 700;

const noSubscription = () => () => undefined;
const noSnapshot = () => null;

/** One sync client per open branch: native WebSocket in real mode with automatic REST fallback. */
export function useBranchSync(
  ref: BranchRef,
  userId: string,
): {
  client: SyncClient | null;
  snapshot: SyncSnapshot | null;
  /** Tells the other people in the draft which block the reader is in (`presence.cursor`). */
  setActiveBlock: (blockId: string | null) => void;
} {
  const { caseId, documentId, branchId } = ref;
  const [client, setClient] = useState<SyncClient | null>(null);
  const socketRef = useRef<WsSyncTransport | null>(null);
  // Throttled inside the transport. Without a socket (sample mode) there is no one to tell.
  const setActiveBlock = useCallback((blockId: string | null) => socketRef.current?.sendCursor(blockId), []);

  useEffect(() => {
    if (!branchId) return;
    const branchRef: BranchRef = { caseId, documentId, branchId };
    let created: SyncClient | null = null;
    let socketTransport: WsSyncTransport | null = null;

    if (API_MODE === "real") {
      socketTransport = wsTransport(branchRef, {
        onConnectionState: (state) => created?.setConnectionState(state),
        onReady: (copy, presence) => created?.applyReady(copy, presence),
        onPresence: (users) => created?.setPresence(users),
        onOpsApplied: (ev) => created?.applyRemoteOps(ev.working_version),
        onHeadMoved: (ev) =>
          created?.applyHeadMoved(
            ev.head_revision_id,
            ev.head_version,
            ev.saved_version,
            ev.working_version,
          ),
        onWorkingCopyReset: (ev) =>
          created?.applyWorkingCopyReset(
            ev.blocks,
            ev.head_revision_id,
            ev.head_version,
            ev.working_version,
            ev.saved_version,
          ),
        onRoleChanged: (ev) => created?.applyRoleChanged(ev.role, ev.mode),
        onAccessRevoked: () => created?.applyAccessRevoked(),
        // A refused handshake carries no readable reason: one REST read (B5) tells a lost
        // session (401) or lost access (404) from a network fault, even in a hidden tab.
        onHandshakeRefused: () => void created?.refresh(),
      });
    }

    socketRef.current = socketTransport;
    created = new SyncClient({
      transport: socketTransport ?? restTransport(branchRef),
      storage: browserSyncStorage(userId, branchId),
      clientId: tabClientId(),
      debounceMs: TYPING_PAUSE_MS,
    });
    setClient(created);
    void created.start();
    socketTransport?.start();

    // Poll every 2s whenever WebSocket is unavailable/disconnected (mock mode or fallback).
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      if (socketTransport?.isConnected) return;
      void created?.refresh();
    };
    const timer = setInterval(tick, FALLBACK_POLL_MS);
    const onOnline = () => {
      if (socketTransport?.isConnected) socketTransport.sendHello();
      else void created?.refresh();
    };
    const leave = () => void created?.flush();

    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("pagehide", leave);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("pagehide", leave);
      setClient(null);
      if (socketRef.current === socketTransport) socketRef.current = null;
      socketTransport?.dispose();
      void created?.flush().finally(() => created?.dispose());
    };
  }, [caseId, documentId, branchId, userId]);

  const snapshot = useSyncExternalStore(
    client ? client.subscribe : noSubscription,
    client ? client.getSnapshot : noSnapshot,
    client ? client.getSnapshot : noSnapshot,
  );
  return { client, snapshot, setActiveBlock };
}
