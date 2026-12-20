/**
 * Unsent work, kept in the browser so it survives a lost connection or a closed tab
 * (architecture §6.2). It holds document text, so it is cleared on sign-out.
 */
import type { Block, EditOp, WorkingBlock } from "@/lib/api/types";
import { uuid } from "@/lib/ids";

export interface PersistedSync {
  /** The working copy the unsent work is based on, with each block's `rev`. */
  shadow: WorkingBlock[];
  version: number;
  /** The op waiting for its acknowledgement. Resent with the same op_id. */
  pending: EditOp | null;
  /** The editor's content, including edits not yet put into an op. */
  local: Block[];
}

export interface SyncStorage {
  load(): PersistedSync | null;
  save(value: PersistedSync): void;
  clear(): void;
}

const PREFIX = "vaidh.sync.v1.";
const CLIENT_ID_KEY = "vaidh.sync.client_id";

export function browserSyncStorage(userId: string, branchId: string): SyncStorage {
  const key = `${PREFIX}${userId}.${branchId}`;
  return {
    load() {
      try {
        const raw = localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as PersistedSync) : null;
      } catch {
        return null;
      }
    },
    save(value) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch {
        // Storage full or unavailable: the work stays in memory for this tab.
      }
    },
    clear() {
      try {
        localStorage.removeItem(key);
      } catch {
        // nothing to clear
      }
    },
  };
}

/** Removes every user's unsent work from this browser. Called on sign-out. */
export function clearAllSyncStorage(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(PREFIX)) localStorage.removeItem(key);
    }
  } catch {
    // storage unavailable
  }
}

/** One ID per tab, sent as `client_id` on every op. */
export function tabClientId(): string {
  try {
    const existing = sessionStorage.getItem(CLIENT_ID_KEY);
    if (existing) return existing;
    const created = uuid();
    sessionStorage.setItem(CLIENT_ID_KEY, created);
    return created;
  } catch {
    return uuid();
  }
}
