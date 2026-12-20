import { useEffect, useState, useSyncExternalStore } from "react";
import type { BranchRef } from "@/lib/api";
import { SyncClient, type SyncSnapshot } from "@/lib/sync/client";
import { restTransport } from "@/lib/sync/restTransport";
import { browserSyncStorage, tabClientId } from "@/lib/sync/storage";

/** Architecture §6.3: without the socket, a 2-second poll keeps everyone's changes in view. */
const POLL_MS = 2000;
const TYPING_PAUSE_MS = 700;

const noSubscription = () => () => undefined;
const noSnapshot = () => null;

/** One sync client per open branch, polled while the tab is visible. */
export function useBranchSync(
  ref: BranchRef,
  userId: string,
): { client: SyncClient | null; snapshot: SyncSnapshot | null } {
  const { caseId, documentId, branchId } = ref;
  const [client, setClient] = useState<SyncClient | null>(null);

  useEffect(() => {
    // Idle until there is a branch to open.
    if (!branchId) return;
    const created = new SyncClient({
      transport: restTransport({ caseId, documentId, branchId }),
      storage: browserSyncStorage(userId, branchId),
      clientId: tabClientId(),
      debounceMs: TYPING_PAUSE_MS,
    });
    setClient(created);
    void created.start();
    const tick = () => {
      if (document.visibilityState === "visible") void created.refresh();
    };
    const timer = setInterval(tick, POLL_MS);
    window.addEventListener("online", tick);
    document.addEventListener("visibilitychange", tick);
    // Leaving the page: send what is typed; anything unsent stays in this browser.
    const leave = () => void created.flush();
    window.addEventListener("pagehide", leave);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", tick);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("pagehide", leave);
      setClient(null);
      void created.flush().finally(() => created.dispose());
    };
  }, [caseId, documentId, branchId, userId]);

  const snapshot = useSyncExternalStore(
    client ? client.subscribe : noSubscription,
    client ? client.getSnapshot : noSnapshot,
    client ? client.getSnapshot : noSnapshot,
  );
  return { client, snapshot };
}
