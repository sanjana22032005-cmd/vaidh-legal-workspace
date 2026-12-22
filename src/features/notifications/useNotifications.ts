import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useMe } from "@/features/auth/session";
import { notifications as source, type AppNotification } from "@/lib/notifications";
import { unreadCount, withAllRead, withRead } from "./model";

interface Snapshot {
  userId: string | null;
  status: "idle" | "loading" | "ready" | "error";
  items: AppNotification[];
  error: unknown;
}

/** One copy for the whole app, so the bell and the page always agree. */
let snapshot: Snapshot = { userId: null, status: "idle", items: [], error: null };
const listeners = new Set<() => void>();
let generation = 0;

function set(next: Snapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const read = () => snapshot;

async function load(userId: string) {
  const mine = ++generation;
  set({ userId, status: "loading", items: snapshot.userId === userId ? snapshot.items : [], error: null });
  try {
    const items = await source.list(userId);
    if (mine === generation) set({ userId, status: "ready", items, error: null });
  } catch (error) {
    if (mine === generation) set({ userId, status: "error", items: [], error });
  }
}

/** Tests: forget the shared copy. */
export function resetNotificationStore(): void {
  generation++;
  snapshot = { userId: null, status: "idle", items: [], error: null };
}

export function useNotifications() {
  const me = useMe();
  const userId = me.user.id;
  const state = useSyncExternalStore(subscribe, read, read);
  const mine = state.userId === userId;

  useEffect(() => {
    if (source.available && (snapshot.userId !== userId || snapshot.status === "idle")) void load(userId);
  }, [userId]);

  const reload = useCallback(() => void load(userId), [userId]);

  /** Marks read at once; if it cannot be recorded, the list is read again. Returns whether it held. */
  const markRead = useCallback(
    async (id: string): Promise<boolean> => {
      if (snapshot.userId !== userId) return false;
      set({ ...snapshot, items: withRead(snapshot.items, id) });
      try {
        await source.markRead(userId, id);
        return true;
      } catch {
        void load(userId);
        return false;
      }
    },
    [userId],
  );

  const markAllRead = useCallback(async (): Promise<boolean> => {
    if (snapshot.userId !== userId) return false;
    set({ ...snapshot, items: withAllRead(snapshot.items) });
    try {
      await source.markAllRead(userId);
      return true;
    } catch {
      void load(userId);
      return false;
    }
  }, [userId]);

  const markUnread = useCallback(
    async (id: string): Promise<boolean> => {
      if (snapshot.userId !== userId || !source.markUnread) return false;
      set({
        ...snapshot,
        items: snapshot.items.map((item) => (item.id === id ? { ...item, read: false } : item)),
      });
      try {
        await source.markUnread(userId, id);
        return true;
      } catch {
        void load(userId);
        return false;
      }
    },
    [userId],
  );

  const remove = useCallback(
    async (id: string): Promise<boolean> => {
      if (snapshot.userId !== userId || !source.remove) return false;
      set({
        ...snapshot,
        items: snapshot.items.filter((item) => item.id !== id),
      });
      try {
        await source.remove(userId, id);
        return true;
      } catch {
        void load(userId);
        return false;
      }
    },
    [userId],
  );

  const items = mine ? state.items : [];
  return {
    available: source.available,
    isSample: Boolean(source.isSample),
    canMarkUnread: Boolean(source.markUnread),
    canDelete: Boolean(source.remove),
    status: !source.available ? ("ready" as const) : mine && state.status !== "idle" ? state.status : ("loading" as const),
    items,
    unread: unreadCount(items),
    error: mine ? state.error : null,
    reload,
    markRead,
    markUnread,
    markAllRead,
    remove,
  };
}
