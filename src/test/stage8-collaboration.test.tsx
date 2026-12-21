/**
 * Stage 8 follow-up: live role changes, cursor presence, the connection timeout and
 * one-entry-per-person presence. Driven by a fake socket and stubbed case reads;
 * nothing here talks to a backend.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/nav/AppLink", () => ({
  AppLink: ({ children }: { children: unknown }) => <a href="/">{children as never}</a>,
  useCurrentPath: () => "/",
}));

import { CaseLayout, ROLE_REFRESH_RETRY_MS, useCan, useCase } from "@/features/cases/CaseLayout";
import {
  api,
  type CaseDetail,
  type CasePermission,
  type CaseRole,
  type WorkingBlock,
  type WorkingCopy,
} from "@/lib/api";
import { ApiError } from "@/lib/api/errors";
import { SyncClient } from "@/lib/sync/client";
import { blocksWithPeople, collapsePresence, type PresenceEntry } from "@/lib/sync/presence";
import type { SyncStorage } from "@/lib/sync/storage";
import {
  CONNECT_TIMEOUT_MS,
  CURSOR_MIN_INTERVAL_MS,
  closeAllCollaborationSockets,
  wsTransport,
} from "@/lib/sync/wsTransport";

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  closedWith: number | undefined | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  constructor(public readonly url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  message(payload: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
  close(code?: number, reason = "") {
    this.closedWith = code;
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code: code ?? 1005, reason });
  }
  cursors(): (string | null)[] {
    return this.sent
      .map((raw) => JSON.parse(raw) as { type: string; block_id?: string | null })
      .filter((msg) => msg.type === "presence.cursor")
      .map((msg) => msg.block_id ?? null);
  }
}

const ref = { caseId: "c1", documentId: "d1", branchId: "b1" };
const last = () => FakeSocket.instances.at(-1)!;
const READY = {
  type: "ready",
  branch_id: "b1",
  document_id: "d1",
  head_revision_id: "r1",
  head_version: 1,
  working_version: 1,
  saved_version: 1,
  role: "editor",
  mode: "edit",
  membership_version: 1,
  blocks: [],
  presence: [],
};

function useFakeSockets() {
  beforeEach(() => {
    FakeSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.useFakeTimers();
  });
  afterEach(() => {
    closeAllCollaborationSockets();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
}

// ---------------------------------------------------------------------------------------
// 4. One entry per person
// ---------------------------------------------------------------------------------------

const MAYA = "u-maya";
const ARJUN = "u-arjun";
const entry = (
  user_id: string,
  name: string,
  role: CaseRole,
  block: string | null = null,
): PresenceEntry => ({
  user_id,
  display_name: name,
  role,
  active_block_id: block,
});

describe("presence: one entry per person", () => {
  it("lists a person once when they have the draft open in two tabs", () => {
    const people = collapsePresence([
      entry(ARJUN, "Arjun Rao", "editor"),
      entry(MAYA, "Maya Sen", "partner"),
      entry(ARJUN, "Arjun Rao", "editor"),
    ]);
    expect(people.map((p) => p.user_id)).toEqual([ARJUN, MAYA]);
  });

  it("keeps the person while one of their tabs is still connected, and drops them after the last", () => {
    const twoTabs = [
      entry(MAYA, "Maya Sen", "partner"),
      entry(ARJUN, "Arjun Rao", "editor"),
      entry(MAYA, "Maya Sen", "partner"),
    ];
    expect(collapsePresence(twoTabs).map((p) => p.user_id)).toEqual([MAYA, ARJUN]);
    // Maya's first tab closes: the server lists the remaining connections.
    expect(collapsePresence(twoTabs.slice(1)).map((p) => p.user_id)).toEqual([ARJUN, MAYA]);
    // Her second tab closes as well.
    expect(collapsePresence(twoTabs.slice(1, 2)).map((p) => p.user_id)).toEqual([ARJUN]);
  });

  it("shows the position from the tab that reports one, and the newest role", () => {
    const [maya] = collapsePresence([
      entry(MAYA, "Maya Sen", "editor", "blk-7"),
      entry(MAYA, "Maya Sen", "partner", null),
    ]);
    expect(maya).toEqual(entry(MAYA, "Maya Sen", "partner", "blk-7"));
    const [moved] = collapsePresence([
      entry(MAYA, "Maya Sen", "partner", "blk-7"),
      entry(MAYA, "Maya Sen", "partner", "blk-9"),
    ]);
    expect(moved?.active_block_id).toBe("blk-9");
  });

  it("ignores entries without a user ID", () => {
    expect(
      collapsePresence([
        { ...entry("", "Nobody", "reviewer") },
        entry(MAYA, "Maya Sen", "partner"),
      ]),
    ).toHaveLength(1);
  });

  it("marks only blocks other people are in, never the reader's own", () => {
    const people = collapsePresence([
      entry(ARJUN, "Arjun Rao", "editor", "blk-1"),
      entry(MAYA, "Maya Sen", "partner", "blk-1"),
      entry("u-kabir", "Kabir Das", "reviewer", "blk-2"),
      entry("u-idle", "Idle Person", "reviewer", null),
    ]);
    expect(blocksWithPeople(people, ARJUN)).toEqual({
      "blk-1": ["Maya Sen"],
      "blk-2": ["Kabir Das"],
    });
  });
});

// ---------------------------------------------------------------------------------------
// Sync client: presence and role changes
// ---------------------------------------------------------------------------------------

const block = (id: string, text: string, rev = 1): WorkingBlock => ({
  block_id: id,
  type: "paragraph",
  level: null,
  list: null,
  lang: "en",
  runs: [{ text, bold: false, italic: false }],
  rev,
});

function workingCopy(role: CaseRole = "editor"): WorkingCopy {
  return {
    branch: {
      id: "b1",
      document_id: "d1",
      name: "main",
      is_default: true,
      created_from_revision_id: "r1",
      head_revision_id: "r1",
      head_version: 1,
      working_version: 1,
      saved_version: 1,
      dirty: false,
      created_by: { id: MAYA, display_name: "Maya Sen" },
      created_at: "2026-06-01T09:00:00Z",
    },
    blocks: [block("blk-1", "First paragraph."), block("blk-2", "Second paragraph.")],
    working_version: 1,
    saved_version: 1,
    head_revision_id: "r1",
    mode: role === "reviewer" ? "read" : "edit",
    role,
    membership_version: 1,
  };
}

const noStorage: SyncStorage = { load: () => null, save: () => undefined, clear: () => undefined };

async function openClient(role: CaseRole = "editor") {
  const submitOp = vi.fn(() => new Promise<never>(() => undefined));
  const client = new SyncClient({
    transport: { fetchWorkingCopy: async () => workingCopy(role), submitOp },
    storage: noStorage,
    clientId: "client-1",
  });
  await client.start();
  return { client, submitOp };
}

describe("sync client: presence from the socket", () => {
  it("keeps one entry per person and does not notify when nothing changed", async () => {
    const { client } = await openClient();
    const notified = vi.fn();
    client.subscribe(notified);
    const list = [
      entry(ARJUN, "Arjun Rao", "editor"),
      entry(MAYA, "Maya Sen", "partner"),
      entry(ARJUN, "Arjun Rao", "editor"),
    ];
    client.setPresence(list);
    expect(client.getSnapshot().presence.map((p) => p.user_id)).toEqual([ARJUN, MAYA]);
    expect(notified).toHaveBeenCalledTimes(1);
    // The second tab closes: the same two people, so the screen is not redrawn.
    client.setPresence(list.slice(0, 2));
    expect(notified).toHaveBeenCalledTimes(1);
    client.setPresence(list.slice(0, 1));
    expect(client.getSnapshot().presence.map((p) => p.user_id)).toEqual([ARJUN]);
  });
});

describe("sync client: live role changes", () => {
  it("stops editing at once when the role becomes read-only, with nothing reported lost", async () => {
    const { client } = await openClient();
    client.applyRoleChanged("reviewer", "read");
    const snap = client.getSnapshot();
    expect(snap).toMatchObject({
      role: "reviewer",
      mode: "read",
      stopped: "read_only",
      notSaved: false,
    });
  });

  it("keeps unsent text on screen and says it was not saved", async () => {
    const { client } = await openClient();
    const edited = client
      .getBlocks()
      .map((b) =>
        b.block_id === "blk-1"
          ? { ...b, runs: [{ text: "Edited.", bold: false, italic: false }] }
          : b,
      );
    client.setLocal(edited);
    client.applyRoleChanged("reviewer", "read");
    expect(client.getSnapshot()).toMatchObject({
      mode: "read",
      stopped: "read_only",
      notSaved: true,
    });
    expect(client.getBlocks()[0]?.runs[0]?.text).toBe("Edited.");
    // Text that was lost is not sent silently when editing rights return.
    client.applyRoleChanged("editor", "edit");
    expect(client.getSnapshot()).toMatchObject({
      role: "editor",
      mode: "read",
      stopped: "read_only",
      notSaved: true,
    });
  });

  it("resumes editing without a reload when editing rights return and nothing was lost", async () => {
    const { client } = await openClient();
    client.applyRoleChanged("reviewer", "read");
    client.applyRoleChanged("editor", "edit");
    expect(client.getSnapshot()).toMatchObject({
      role: "editor",
      mode: "edit",
      stopped: null,
      notSaved: false,
    });
  });

  it("lets a reviewer who becomes an editor start editing", async () => {
    const { client } = await openClient("reviewer");
    expect(client.getSnapshot().mode).toBe("read");
    client.applyRoleChanged("editor", "edit");
    expect(client.getSnapshot()).toMatchObject({ role: "editor", mode: "edit", stopped: null });
  });
});

// ---------------------------------------------------------------------------------------
// 1. Live role changes: case header, permissions and actions
// ---------------------------------------------------------------------------------------

const PERMISSIONS: Record<CaseRole, CasePermission[]> = {
  partner: ["case.read", "doc.edit", "doc.comment", "ai.use", "members.manage", "audit.read"],
  editor: ["case.read", "doc.edit", "doc.comment", "ai.use"],
  reviewer: ["case.read", "doc.comment"],
};

function caseAs(role: CaseRole): { data: CaseDetail; etag: string } {
  return {
    etag: `"${role}"`,
    data: {
      id: "c1",
      client_name: "Meridian Holdings",
      external_ref: "ACQ-2026-014",
      name: "Meridian acquisition",
      restricted: false,
      ai_enabled: true,
      status: "open",
      my_role: role,
      membership_version: 1,
      // What the server lists; the test's table stands in for the server here.
      my_permissions: PERMISSIONS[role],
      updated_at: "2026-06-01T09:00:00Z",
    },
  };
}

let mounts = 0;
let changeRole: (role: CaseRole) => void = () => undefined;

function Draft() {
  const { detail, roleChanged } = useCase();
  const canEdit = useCan("doc.edit");
  changeRole = roleChanged;
  // Stands for the open editor: it must never be unmounted by a role change.
  useEffect(() => {
    mounts += 1;
  }, []);
  return (
    <div>
      <p data-testid="role">{detail.my_role}</p>
      <textarea aria-label="Unsaved text" defaultValue="" />
      {canEdit ? <button type="button">Save version</button> : null}
    </div>
  );
}

describe("live role change in the case frame", () => {
  beforeEach(() => {
    mounts = 0;
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("updates the role, tabs and actions without a reload and without losing typed text", async () => {
    const get = vi.spyOn(api.cases, "get").mockResolvedValueOnce(caseAs("partner"));
    render(
      <CaseLayout caseId="c1">
        <Draft />
      </CaseLayout>,
    );
    await screen.findByRole("button", { name: "Save version" });
    expect(screen.getByRole("link", { name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Audit" })).toBeInTheDocument();

    const text = screen.getByLabelText<HTMLTextAreaElement>("Unsaved text");
    text.value = "typed but not saved";

    // The server has not answered yet: the role shows at once.
    let answer: (value: ReturnType<typeof caseAs>) => void = () => undefined;
    get.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    act(() => changeRole("reviewer"));
    expect(screen.getByTestId("role")).toHaveTextContent("reviewer");
    expect(get).toHaveBeenCalledTimes(2);

    // The permissions come from the server's answer, not from the role.
    await act(async () => answer(caseAs("reviewer")));
    expect(screen.queryByRole("button", { name: "Save version" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Settings" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Audit" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "AI assistant" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Workspace" })).toBeInTheDocument();

    // Never unmounted: the text is still there and no loading state was shown.
    expect(mounts).toBe(1);
    expect(screen.getByLabelText<HTMLTextAreaElement>("Unsaved text").value).toBe(
      "typed but not saved",
    );

    // And back up again.
    get.mockResolvedValueOnce(caseAs("editor"));
    await act(async () => changeRole("editor"));
    await screen.findByRole("button", { name: "Save version" });
    expect(screen.getByRole("link", { name: "AI assistant" })).toBeInTheDocument();
    expect(mounts).toBe(1);
  });

  it("tries again when the case cannot be read, and an older answer never replaces a newer one", async () => {
    const get = vi.spyOn(api.cases, "get").mockResolvedValueOnce(caseAs("partner"));
    render(
      <CaseLayout caseId="c1">
        <Draft />
      </CaseLayout>,
    );
    await screen.findByRole("button", { name: "Save version" });

    vi.useFakeTimers();
    let slow: (value: ReturnType<typeof caseAs>) => void = () => undefined;
    get
      .mockRejectedValueOnce(new ApiError({ status: 0, code: "network_error" }))
      .mockReturnValueOnce(new Promise((resolve) => (slow = resolve)));
    act(() => changeRole("editor"));
    await act(async () => vi.advanceTimersByTimeAsync(ROLE_REFRESH_RETRY_MS[1] ?? 0));
    expect(get).toHaveBeenCalledTimes(3);

    // A second change arrives while the first answer is still on its way.
    get.mockResolvedValueOnce(caseAs("reviewer"));
    await act(async () => {
      changeRole("reviewer");
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => slow(caseAs("editor")));
    vi.useRealTimers();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Save version" })).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("role")).toHaveTextContent("reviewer");
    expect(mounts).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------
// 2. Cursor presence
// ---------------------------------------------------------------------------------------

describe("presence.cursor", () => {
  useFakeSockets();

  it("sends the block the reader is in, at most once per interval, newest position last", () => {
    const transport = wsTransport(ref);
    transport.start();
    last().open();
    last().message(READY);

    transport.sendCursor("blk-1");
    transport.sendCursor("blk-2");
    transport.sendCursor("blk-3");
    transport.sendCursor("blk-4");
    expect(last().cursors()).toEqual(["blk-1"]);
    vi.advanceTimersByTime(CURSOR_MIN_INTERVAL_MS);
    expect(last().cursors()).toEqual(["blk-1", "blk-4"]);
    expect(JSON.parse(last().sent.at(-1) ?? "{}")).toEqual({
      type: "presence.cursor",
      block_id: "blk-4",
    });
  });

  it("does not repeat an unchanged position", () => {
    const transport = wsTransport(ref);
    transport.start();
    last().open();
    transport.sendCursor("blk-1");
    // Into the next paragraph and straight back within the interval: nothing to report.
    transport.sendCursor("blk-2");
    transport.sendCursor("blk-1");
    vi.advanceTimersByTime(5 * CURSOR_MIN_INTERVAL_MS);
    transport.sendCursor("blk-1");
    vi.advanceTimersByTime(5 * CURSOR_MIN_INTERVAL_MS);
    expect(last().cursors()).toEqual(["blk-1"]);
  });

  it("sends nothing while disconnected and repeats the position on the new connection", () => {
    const transport = wsTransport(ref);
    transport.start();
    last().open();
    last().message(READY);
    transport.sendCursor("blk-1");
    const first = last();
    first.close(1006);
    transport.sendCursor("blk-2");
    vi.advanceTimersByTime(CURSOR_MIN_INTERVAL_MS);
    expect(first.cursors()).toEqual(["blk-1"]);

    vi.advanceTimersByTime(1000);
    expect(last()).not.toBe(first);
    last().open();
    last().message(READY);
    vi.advanceTimersByTime(CURSOR_MIN_INTERVAL_MS);
    expect(last().cursors()).toEqual(["blk-2"]);
  });
});

// ---------------------------------------------------------------------------------------
// 3. Connection timeout
// ---------------------------------------------------------------------------------------

describe("connection timeout", () => {
  useFakeSockets();

  it("gives up a handshake that hangs, moves to the REST fallback and keeps retrying", () => {
    const states: string[] = [];
    const transport = wsTransport(ref, { onConnectionState: (s) => states.push(s) });
    transport.start();
    const hung = last();
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS - 1);
    expect(states).toEqual(["connecting"]);
    expect(hung.closedWith).toBeNull();

    vi.advanceTimersByTime(1);
    expect(states.at(-1)).toBe("fallback");
    expect(transport.isConnected).toBe(false);
    expect(hung.readyState).toBe(FakeSocket.CLOSED);
    expect(FakeSocket.instances).toHaveLength(1);

    // The next attempt follows after the backoff, and is the only socket in use.
    vi.advanceTimersByTime(4000);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(states.every((s) => s === "connecting" || s === "fallback")).toBe(true);
    last().open();
    expect(states.at(-1)).toBe("connected");
    expect(transport.isConnected).toBe(true);
  });

  it("never ends up with two connections when the abandoned socket opens late", () => {
    const states: string[] = [];
    const transport = wsTransport(ref, { onConnectionState: (s) => states.push(s) });
    transport.start();
    const hung = last();
    hung.close = function (this: FakeSocket, code?: number) {
      // A socket still connecting cannot always be closed: it stays as it is.
      this.closedWith = code;
    } as FakeSocket["close"];
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS);
    vi.advanceTimersByTime(4000);
    const current = last();
    expect(current).not.toBe(hung);
    current.open();
    current.message(READY);

    // The old socket finally opens: it is closed, and the live one is untouched.
    hung.open();
    expect(hung.closedWith).toBe(1000);
    hung.message({ ...READY, working_version: 99 });
    expect(transport.isConnected).toBe(true);
    expect(states.at(-1)).toBe("connected");
    transport.sendCursor("blk-1");
    expect(hung.cursors()).toEqual([]);
    expect(current.cursors()).toEqual(["blk-1"]);
  });

  it("keeps retrying every hung attempt one socket at a time", () => {
    const transport = wsTransport(ref);
    transport.start();
    for (let i = 0; i < 4; i++) vi.advanceTimersByTime(CONNECT_TIMEOUT_MS + 12_000);
    const open = FakeSocket.instances.filter((s) => s.readyState !== FakeSocket.CLOSED);
    expect(FakeSocket.instances.length).toBeGreaterThanOrEqual(4);
    expect(open).toHaveLength(1);
  });

  it("does not fire once the socket has opened, and stops with the screen", () => {
    const states: string[] = [];
    const transport = wsTransport(ref, { onConnectionState: (s) => states.push(s) });
    transport.start();
    last().open();
    last().message(READY);
    vi.advanceTimersByTime(3 * CONNECT_TIMEOUT_MS);
    expect(states).toEqual(["connecting", "connected"]);
    expect(FakeSocket.instances).toHaveLength(1);

    transport.dispose();
    const other = wsTransport(ref);
    other.start();
    other.dispose();
    const count = FakeSocket.instances.length;
    vi.advanceTimersByTime(3 * CONNECT_TIMEOUT_MS);
    expect(FakeSocket.instances).toHaveLength(count);
  });
});
