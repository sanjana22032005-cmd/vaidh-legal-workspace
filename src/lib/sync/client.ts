/**
 * Block-level sync between the editor and a branch's working copy (architecture §6).
 * Framework-free: no React, no router. The server is authoritative; this client only
 * decides what to send and never merges text inside a block.
 *
 *  - `shadow`: the working copy as the server last confirmed it, each block with its `rev`.
 *  - `local`:  what is in the editor.
 *  - `pending`: the one op waiting for its acknowledgement; resent with the same op_id.
 */
import { hasCode, isApiError } from "@/lib/api/errors";
import type {
  Block,
  Branch,
  CaseRole,
  EditOp,
  OpConflict,
  OpResult,
  WorkingBlock,
  WorkingCopy,
} from "@/lib/api/types";
import { uuid } from "@/lib/ids";
import { applyChange, diffBlocks, placeAfter, sameBlock, sameBlocks, stripRev } from "./blocks";
import { collapsePresence, samePresence, type PresenceEntry } from "./presence";
import type { SyncStorage } from "./storage";
import type { SyncTransport } from "./transport";

/** Why syncing stopped for good on this screen. The local text stays visible, read-only. */
export type SyncStop = "read_only" | "access_lost" | "rejected";

export interface SyncSnapshot {
  phase: "loading" | "ready" | "failed";
  loadError: unknown;
  /** `read` for reviewers, and after editing rights are lost. */
  mode: "edit" | "read";
  role: CaseRole | null;
  online: boolean;
  /** `saved`: everything typed is on the server. */
  sync: "saved" | "unsent" | "sending";
  stopped: SyncStop | null;
  /** True when text in the editor could not be stored (after `stopped`). */
  notSaved: boolean;
  branch: Branch | null;
  workingVersion: number;
  savedVersion: number;
  /** Working copy has changes that are not in a saved version yet. */
  dirty: boolean;
  /** Blocks the server refused during this session (both sides are kept on the server). */
  conflicts: OpConflict[];
  /** Unsent edits found in this browser from an earlier session were sent on open. */
  recovered: boolean;
  /** People in the draft, pushed by the collaboration WebSocket (ephemeral): one entry per person. */
  presence: PresenceEntry[];
  /** Connection mode for live status display. */
  connection: "connecting" | "connected" | "reconnecting" | "fallback" | "closed";
}

export interface SyncClientOptions {
  transport: SyncTransport;
  storage: SyncStorage;
  clientId: string;
  /** Pause after the last keystroke before sending. 0 = only on flush(). */
  debounceMs?: number;
}

const MAX_CHANGES = 200; // B6: an op with more than 200 changes is refused with 413.

export class SyncClient {
  private shadow: WorkingBlock[] = [];
  private local: Block[] = [];
  private pending: EditOp | null = null;
  private version = 0;
  private sending: Promise<void> | null = null;
  private refreshing: Promise<void> | null = null;
  private needsRefresh = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private snapshot: SyncSnapshot = {
    phase: "loading",
    loadError: null,
    mode: "read",
    role: null,
    online: true,
    sync: "saved",
    stopped: null,
    notSaved: false,
    branch: null,
    workingVersion: 0,
    savedVersion: 0,
    dirty: false,
    conflicts: [],
    recovered: false,
    presence: [],
    connection: "closed",
  };
  private readonly stateListeners = new Set<() => void>();
  private readonly remoteListeners = new Set<(blocks: Block[]) => void>();

  constructor(private readonly options: SyncClientOptions) {}

  // ---- observation ----

  getSnapshot = (): SyncSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  };

  /** Called when the editor's content must be replaced (other people's changes, conflicts). */
  onRemoteContent(listener: (blocks: Block[]) => void): () => void {
    this.remoteListeners.add(listener);
    return () => this.remoteListeners.delete(listener);
  }

  getBlocks(): Block[] {
    return this.local;
  }

  private patch(next: Partial<SyncSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...next };
    for (const listener of this.stateListeners) listener();
  }

  private emitRemote(): void {
    for (const listener of this.remoteListeners) listener(this.local);
  }

  private hasUnsent(): boolean {
    return this.pending !== null || diffBlocks(this.shadow, this.local).length > 0;
  }

  private persist(): void {
    if (this.snapshot.stopped) return;
    if (this.hasUnsent()) {
      this.options.storage.save({
        shadow: this.shadow,
        version: this.version,
        pending: this.pending,
        local: this.local,
      });
    } else {
      this.options.storage.clear();
    }
  }

  private updateSyncState(): void {
    const sync = this.sending ? "sending" : this.hasUnsent() ? "unsent" : "saved";
    if (sync !== this.snapshot.sync) this.patch({ sync });
  }

  // ---- lifecycle ----

  /** Opens the branch: B5, then any unsent work left in this browser is sent first. */
  async start(): Promise<void> {
    this.patch({ phase: "loading", loadError: null });
    const saved = this.options.storage.load();
    let copy: WorkingCopy;
    try {
      copy = await this.options.transport.fetchWorkingCopy();
    } catch (error) {
      if (this.disposed) return;
      this.patch({ phase: "failed", loadError: error });
      return;
    }
    if (this.disposed) return;

    const unsent = saved && (saved.pending !== null || diffBlocks(saved.shadow, saved.local).length > 0);
    if (saved && unsent) {
      // Unsent work is sent as it was written, against the revs it was based on:
      // the server decides per block whether it still applies (§6.2 step 3).
      this.shadow = saved.shadow;
      this.version = saved.version;
      this.pending = saved.pending;
      this.local = saved.local;
      this.adoptMeta(copy);
      this.patch({ phase: "ready", recovered: true });
      this.updateSyncState();
      await this.flush();
      await this.refresh();
      return;
    }
    this.options.storage.clear();
    this.shadow = copy.blocks;
    this.local = copy.blocks.map(stripRev);
    this.version = copy.working_version;
    this.adoptMeta(copy);
    this.patch({ phase: "ready" });
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.stateListeners.clear();
    this.remoteListeners.clear();
  }

  private adoptMeta(copy: WorkingCopy): void {
    this.patch({
      mode: this.snapshot.stopped ? "read" : copy.mode,
      role: copy.role,
      branch: copy.branch,
      workingVersion: copy.working_version,
      savedVersion: copy.saved_version,
      dirty: copy.working_version > copy.saved_version,
      online: true,
    });
  }

  // ---- local edits ----

  /** The editor's content changed. */
  setLocal(blocks: Block[]): void {
    if (this.snapshot.stopped || this.snapshot.mode === "read") return;
    if (sameBlocks(blocks, this.local)) return;
    this.local = blocks;
    this.persist();
    this.updateSyncState();
    const delay = this.options.debounceMs ?? 0;
    if (delay > 0) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.flush(), delay);
    }
  }

  /**
   * Sends everything that is unsent, one op at a time, until the server has it all.
   * Resolves to true when nothing is left unsent.
   */
  async flush(): Promise<boolean> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    while (!this.disposed && !this.snapshot.stopped) {
      if (this.sending) {
        await this.sending;
        continue;
      }
      if (!this.pending) {
        const changes = diffBlocks(this.shadow, this.local).slice(0, MAX_CHANGES);
        if (changes.length === 0) break;
        this.pending = {
          client_id: this.options.clientId,
          op_id: uuid(),
          base_version: this.version,
          changes,
        };
        this.persist();
      }
      const ok = await this.sendPending();
      if (!ok) break;
    }
    this.updateSyncState();
    return !this.hasUnsent();
  }

  private async sendPending(): Promise<boolean> {
    const op = this.pending;
    if (!op) return true;
    let ok = false;
    this.sending = (async () => {
      try {
        const result = await this.options.transport.submitOp(op);
        if (this.disposed) return;
        this.acknowledge(op, result);
        ok = true;
      } catch (error) {
        if (this.disposed) return;
        this.handleSendError(error);
      }
    })();
    this.updateSyncState();
    await this.sending;
    this.sending = null;
    if (this.needsRefresh && !this.disposed) {
      this.needsRefresh = false;
      void this.refresh();
    }
    return ok;
  }

  /** The ack: applied blocks join the shadow; refused blocks show the server's version. */
  private acknowledge(op: EditOp, result: OpResult): void {
    const applied = new Set(result.applied_block_ids);
    const stamp = result.applied_version ?? result.working_version;
    for (const change of op.changes) {
      if (applied.has(change.block_id)) this.shadow = applyChange(this.shadow, change, stamp);
    }

    let editorChanged = false;
    for (const conflict of result.conflicts) {
      // Not applied. "Yours" is retained on the server (B7) and shown in the conflict
      // panel; the editor goes back to the server's text so it is not sent again.
      const id = conflict.block_id;
      const before = this.shadow.findIndex((block) => block.block_id === id);
      const anchor = before > 0 ? (this.shadow[before - 1]?.block_id ?? null) : null;
      if (conflict.theirs) {
        const theirs = conflict.theirs;
        this.shadow =
          before >= 0
            ? this.shadow.map((block) => (block.block_id === id ? theirs : block))
            : [...this.shadow, theirs];
        this.local = this.local.some((block) => block.block_id === id)
          ? this.local.map((block) => (block.block_id === id ? stripRev(theirs) : block))
          : placeAfter(this.local, stripRev(theirs), anchor);
      } else {
        this.shadow = this.shadow.filter((block) => block.block_id !== id);
        this.local = this.local.filter((block) => block.block_id !== id);
      }
      editorChanged = true;
    }

    // If anyone else changed the branch in between, detect the gap and fetch the
    // authoritative working copy right after sendPending() finishes.
    const prevVersion = this.version;
    const ackedVersion = result.working_version;
    const sawGap =
      ackedVersion > prevVersion + 1 ||
      (result.applied_version !== null && result.applied_version > prevVersion + 1);
    if (sawGap) {
      this.needsRefresh = true;
    }
    this.version = ackedVersion;
    this.pending = null;
    this.persist();
    this.patch({
      online: true,
      workingVersion: result.working_version,
      dirty: result.working_version > this.snapshot.savedVersion,
      conflicts: result.duplicate
        ? this.snapshot.conflicts
        : [...this.snapshot.conflicts, ...result.conflicts],
    });
    if (editorChanged) this.emitRemote();
  }

  private handleSendError(error: unknown): void {
    if (hasCode(error, "network_error")) {
      // Offline: the op stays in browser storage and is resent with the same op_id.
      this.patch({ online: false });
      return;
    }
    if (hasCode(error, "unauthenticated")) return; // the session layer takes over
    // Refused, and nothing was stored on the server (§6.2 step 6). Keep the text on screen.
    const stopped: SyncStop = hasCode(error, "permission_denied")
      ? "read_only"
      : hasCode(error, "not_found")
        ? "access_lost"
        : "rejected";
    this.options.storage.clear();
    this.patch({ stopped, mode: "read", notSaved: true, loadError: isApiError(error) ? error : null });
  }

  // ---- server changes ----

  /**
   * Reads the working copy again (B5): after an ack, on reconnect and on every poll.
   * There is no log to replay, so the whole copy is merged in block by block.
   */
  async refresh(): Promise<void> {
    if (this.disposed || this.snapshot.phase !== "ready" || this.snapshot.stopped === "access_lost") return;
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      // Resend first, so an op is never left behind a newer copy.
      if (this.pending && !this.sending) await this.flush();
      if (this.sending) await this.sending;
      let copy: WorkingCopy;
      try {
        copy = await this.options.transport.fetchWorkingCopy();
      } catch (error) {
        if (this.disposed) return;
        if (hasCode(error, "network_error")) this.patch({ online: false });
        else if (hasCode(error, "not_found")) {
          this.patch({ stopped: "access_lost", mode: "read", notSaved: this.hasUnsent() });
        }
        return;
      }
      if (this.disposed) return;
      // Edits typed while the request was in flight are kept: see rebase().
      if (this.pending || this.sending) {
        this.needsRefresh = true;
        return;
      }
      this.rebase(copy);
      // Back online with unsent edits: send them.
      if (this.hasUnsent() && copy.mode === "edit" && !this.snapshot.stopped) void this.flush();
    })();
    try {
      await this.refreshing;
    } finally {
      this.refreshing = null;
    }
  }

  /**
   * Adopts the server's copy while keeping unsent local edits. A block edited locally
   * keeps its old shadow entry (and `rev`), so the edit is sent against the rev it was
   * based on and the server reports a conflict if someone else changed that block.
   */
  private rebase(copy: WorkingCopy): void {
    const unsent = diffBlocks(this.shadow, this.local);
    const editorBefore = this.local;
    if (unsent.length === 0) {
      this.shadow = copy.blocks;
      this.local = copy.blocks.map(stripRev);
    } else {
      const touched = new Set(
        unsent.filter((change) => change.action !== "insert").map((change) => change.block_id),
      );
      const old = this.shadow;
      let shadow = copy.blocks.map((block) => old.find((b) => touched.has(b.block_id) && b.block_id === block.block_id) ?? block);
      for (const id of touched) {
        if (shadow.some((block) => block.block_id === id)) continue;
        // Removed on the server but edited here: keep it so the server can report the conflict.
        const at = old.findIndex((block) => block.block_id === id);
        const kept = old[at];
        if (kept) shadow = placeAfter(shadow, kept, at > 0 ? (old[at - 1]?.block_id ?? null) : null);
      }
      let local: WorkingBlock[] = shadow;
      for (const change of unsent) local = applyChange(local, change, 0);
      this.shadow = shadow;
      this.local = local.map(stripRev);
    }
    this.version = copy.working_version;
    this.adoptMeta(copy);
    this.persist();
    this.updateSyncState();
    if (!sameBlocks(editorBefore, this.local)) this.emitRemote();
  }

  /** A conflict was resolved (B8) or dismissed: forget the session note for those blocks. */
  clearConflicts(): void {
    if (this.snapshot.conflicts.length > 0) this.patch({ conflicts: [] });
  }

  /** True when the block's text in the editor is the same as the server's. Used by tests. */
  isBlockSynced(blockId: string): boolean {
    const a = this.shadow.find((block) => block.block_id === blockId);
    const b = this.local.find((block) => block.block_id === blockId);
    return a !== undefined && b !== undefined && sameBlock(a, b);
  }

  // ---- WebSocket push handlers (keep unsent local edits intact) ----

  setConnectionState(connection: SyncSnapshot["connection"]): void {
    const online = connection === "connected" || connection === "fallback" || connection === "connecting";
    this.patch({ connection, online });
  }

  /** Takes the server's per-connection list; keeps one entry per person. */
  setPresence(presence: readonly PresenceEntry[]): void {
    const people = collapsePresence(presence);
    if (!samePresence(people, this.snapshot.presence)) this.patch({ presence: people });
  }

  applyReady(copy: WorkingCopy, presence: readonly PresenceEntry[]): void {
    this.setPresence(presence);
    if (this.snapshot.phase === "ready" && !this.pending && !this.sending) {
      this.rebase(copy);
      if (this.hasUnsent() && copy.mode === "edit" && !this.snapshot.stopped) void this.flush();
    }
  }

  applyRemoteOps(workingVersion: number): void {
    if (this.disposed || this.snapshot.phase !== "ready") return;
    if (workingVersion <= this.version) return;
    if (this.pending || this.sending) {
      this.needsRefresh = true;
      return;
    }
    void this.refresh();
  }

  applyHeadMoved(headRevisionId: string, headVersion: number, savedVersion: number, workingVersion: number): void {
    const branch = this.snapshot.branch
      ? {
          ...this.snapshot.branch,
          head_revision_id: headRevisionId,
          head_version: headVersion,
          saved_version: savedVersion,
          working_version: workingVersion,
          dirty: workingVersion > savedVersion,
        }
      : null;
    this.patch({
      branch,
      savedVersion,
      workingVersion: Math.max(this.snapshot.workingVersion, workingVersion),
      dirty: Math.max(this.snapshot.workingVersion, workingVersion) > savedVersion,
    });
  }

  applyWorkingCopyReset(
    blocks: WorkingBlock[],
    headRevisionId: string,
    headVersion: number,
    workingVersion: number,
    savedVersion: number,
  ): void {
    if (this.disposed || this.snapshot.phase !== "ready") return;
    const branch = this.snapshot.branch
      ? {
          ...this.snapshot.branch,
          head_revision_id: headRevisionId,
          head_version: headVersion,
          working_version: workingVersion,
          saved_version: savedVersion,
          dirty: workingVersion > savedVersion,
        }
      : this.snapshot.branch;
    if (!branch) return;
    this.rebase({
      branch,
      blocks,
      working_version: workingVersion,
      saved_version: savedVersion,
      head_revision_id: headRevisionId,
      mode: this.snapshot.mode,
      role: this.snapshot.role ?? "reviewer",
      membership_version: 1,
    });
  }

  applyRoleChanged(role: CaseRole, mode: "edit" | "read"): void {
    if (this.disposed) return;
    // Editing rights returned after a live demotion that lost no text: editing resumes
    // without a reload. A stop that lost text, or any other stop, stays as it is.
    if (mode === "edit" && this.snapshot.stopped === "read_only" && !this.snapshot.notSaved) {
      this.patch({ role, mode: "edit", stopped: null });
      void this.refresh();
      return;
    }
    const stopped: SyncStop | null =
      mode === "read" && this.snapshot.mode === "edit" ? "read_only" : this.snapshot.stopped;
    const notSaved = mode === "read" ? this.hasUnsent() : this.snapshot.notSaved;
    this.patch({ role, mode: stopped ? "read" : mode, stopped, notSaved });
  }

  applyAccessRevoked(): void {
    // Keep unsent local text visible read-only as "not saved" (do not clear screen).
    this.options.storage.clear();
    this.patch({
      stopped: "access_lost",
      mode: "read",
      notSaved: this.hasUnsent(),
      connection: "closed",
    });
  }
}
