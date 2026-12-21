/**
 * Stage 8 reliability pass: the `ready` timeout, the heartbeat watchdog, handshake
 * refusals (4401/4404 before accept, seen by a browser as 1006) and failing closed when
 * permissions cannot be confirmed after a role change. Driven by a fake socket and
 * stubbed REST calls; nothing here talks to a backend.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/nav/AppLink", () => ({
  AppLink: ({ children }: { children: unknown }) => <a href="/">{children as never}</a>,
  useCurrentPath: () => "/",
}));

import {
  CaseLayout,
  ROLE_REFRESH_GRACE_MS,
  ROLE_REFRESH_RETRY_MS,
  ROLE_REFRESH_SLOW_MS,
  useCan,
  useCase,
} from "@/features/cases/CaseLayout";
import {
  api,
  type CaseDetail,
  type CasePermission,
  type CaseRole,
  type EditOp,
  type OpResult,
  type WorkingCopy,
} from "@/lib/api";
import { ApiError } from "@/lib/api/errors";
import {
  HEARTBEAT_INTERVAL_MS,
  PONG_TIMEOUT_MS,
  READY_TIMEOUT_MS,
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
  closeReason = "";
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
    this.closeReason = reason;
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code: code ?? 1005, reason });
  }
  /** What a browser reports when the server refuses the handshake, whatever code it chose. */
  refuse() {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code: 1006, reason: "" });
  }
  types(): string[] {
    return this.sent.map((raw) => (JSON.parse(raw) as { type: string }).type);
  }
}

const ref = { caseId: "c1", documentId: "d1", branchId: "b1" };
const last = () => FakeSocket.instances.at(-1)!;
const openSockets = () => FakeSocket.instances.filter((s) => s.readyState !== FakeSocket.CLOSED);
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
const OP: EditOp = { client_id: "cl1", op_id: "op-1", base_version: 1, changes: [] };
const APPLIED: OpResult = {
  status: "applied",
  duplicate: false,
  applied_version: 2,
  working_version: 2,
  applied_block_ids: [],
  conflicts: [],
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
    vi.restoreAllMocks();
  });
}

// ---------------------------------------------------------------------------------------
// 1. Readiness and heartbeat
// ---------------------------------------------------------------------------------------

describe("ready timeout", () => {
  useFakeSockets();

  it("closes a socket that opens but never sends `ready`, and moves to REST polling", () => {
    const states: string[] = [];
    const transport = wsTransport(ref, { onConnectionState: (s) => states.push(s) });
    transport.start();
    const silent = last();
    silent.open();
    vi.advanceTimersByTime(READY_TIMEOUT_MS - 1);
    expect(silent.readyState).toBe(FakeSocket.OPEN);

    vi.advanceTimersByTime(1);
    expect(silent.readyState).toBe(FakeSocket.CLOSED);
    expect(silent.closeReason).toBe("ready_timeout");
    expect(states.at(-1)).toBe("fallback");
    expect(transport.isConnected).toBe(false);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("does not fire once `ready` has arrived", () => {
    const states: string[] = [];
    const transport = wsTransport(ref, { onConnectionState: (s) => states.push(s) });
    transport.start();
    last().open();
    last().message(READY);
    vi.advanceTimersByTime(READY_TIMEOUT_MS * 2);
    expect(states).toEqual(["connecting", "connected"]);
    expect(transport.isConnected).toBe(true);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("does not call the next connection live, or send edits on it, until its `ready` arrives", async () => {
    const submit = vi.spyOn(api.branches, "submitOp").mockResolvedValue(APPLIED);
    const states: string[] = [];
    const transport = wsTransport(ref, { onConnectionState: (s) => states.push(s) });
    transport.start();
    last().open();
    vi.advanceTimersByTime(READY_TIMEOUT_MS);
    vi.advanceTimersByTime(4000);
    expect(FakeSocket.instances).toHaveLength(2);

    const second = last();
    second.open();
    expect(states.at(-1)).toBe("fallback");
    expect(transport.isConnected).toBe(false);
    await transport.submitOp(OP);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(second.types()).not.toContain("ops.submit");

    second.message(READY);
    expect(states.at(-1)).toBe("connected");
    expect(transport.isConnected).toBe(true);
  });

  it("keeps one socket at a time while the server stays silent, and stops with the screen", () => {
    const transport = wsTransport(ref);
    transport.start();
    for (let round = 0; round < 5; round += 1) {
      last().open();
      vi.advanceTimersByTime(READY_TIMEOUT_MS + 4000);
      expect(openSockets().length).toBeLessThanOrEqual(1);
    }
    expect(FakeSocket.instances.length).toBeGreaterThanOrEqual(4);
    transport.dispose();
    const count = FakeSocket.instances.length;
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(count);
    expect(openSockets()).toHaveLength(0);
  });

  it("sends an edit that was waiting for its ack by REST with the same op_id", async () => {
    const submit = vi.spyOn(api.branches, "submitOp").mockResolvedValue(APPLIED);
    const transport = wsTransport(ref);
    transport.start();
    last().open();
    const result = transport.submitOp(OP);
    expect(last().types()).toContain("ops.submit");
    vi.advanceTimersByTime(READY_TIMEOUT_MS);
    await expect(result).resolves.toEqual(APPLIED);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]?.[1]).toMatchObject({ op_id: "op-1" });
  });
});

describe("heartbeat watchdog", () => {
  useFakeSockets();

  function live() {
    const states: string[] = [];
    const transport = wsTransport(ref, { onConnectionState: (s) => states.push(s) });
    transport.start();
    const socket = last();
    socket.open();
    socket.message(READY);
    return { transport, states, socket };
  }

  it("stays connected while each ping is answered", () => {
    const { transport, states, socket } = live();
    for (let beat = 0; beat < 4; beat += 1) {
      vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
      vi.advanceTimersByTime(1000);
      socket.message({ type: "pong" });
    }
    vi.advanceTimersByTime(PONG_TIMEOUT_MS);
    expect(socket.types().filter((t) => t === "ping").length).toBeGreaterThanOrEqual(4);
    expect(states).toEqual(["connecting", "connected"]);
    expect(transport.isConnected).toBe(true);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("counts any message from the server as a sign of life", () => {
    const { transport, socket } = live();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    socket.message({ type: "presence.updated", users: [] });
    vi.advanceTimersByTime(PONG_TIMEOUT_MS);
    expect(transport.isConnected).toBe(true);
  });

  it("closes a connection that stops answering, moves to REST polling and reconnects once", () => {
    const { transport, states, socket } = live();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(socket.types()).toContain("ping");
    vi.advanceTimersByTime(PONG_TIMEOUT_MS - 1);
    expect(transport.isConnected).toBe(true);

    vi.advanceTimersByTime(1);
    expect(socket.readyState).toBe(FakeSocket.CLOSED);
    expect(socket.closeReason).toBe("pong_timeout");
    expect(states.at(-1)).toBe("fallback");
    expect(transport.isConnected).toBe(false);

    vi.advanceTimersByTime(4000);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(openSockets()).toHaveLength(1);
    last().open();
    last().message(READY);
    expect(states.at(-1)).toBe("connected");

    // The dead socket's timers are gone: nothing further happens on it.
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS - 1);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(socket.types().filter((t) => t === "ping")).toHaveLength(1);
  });

  it("ignores a late message from the connection it gave up", () => {
    const onPresence = vi.fn();
    const transport = wsTransport(ref, { onPresence });
    transport.start();
    const dead = last();
    dead.open();
    dead.message(READY);
    onPresence.mockClear();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS + PONG_TIMEOUT_MS);
    dead.message({ type: "presence.updated", users: [{ user_id: "u1" }] });
    expect(onPresence).not.toHaveBeenCalled();
    expect(transport.isConnected).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------
// 3. Handshake refusal
// ---------------------------------------------------------------------------------------

describe("handshake refused before the socket opens", () => {
  useFakeSockets();

  const copy = { blocks: [] } as unknown as WorkingCopy;

  it("asks over REST once per refusal, and keeps retrying while REST still answers", async () => {
    const read = vi.spyOn(api.branches, "workingCopy").mockResolvedValue(copy);
    const onSessionRevoked = vi.fn();
    const onAccessRevoked = vi.fn();
    const transport = wsTransport(ref, {
      onSessionRevoked,
      onAccessRevoked,
      onHandshakeRefused: () => void transport.fetchWorkingCopy().catch(() => undefined),
    });
    transport.start();
    last().refuse();
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    // 1006 says nothing about the reason: no sign-out and no "access lost" from it alone.
    expect(onSessionRevoked).not.toHaveBeenCalled();
    expect(onAccessRevoked).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it.each([
    [401, "unauthenticated"],
    [404, "not_found"],
  ] as const)("stops reconnecting when REST answers %i", async (status, code) => {
    vi.spyOn(api.branches, "workingCopy").mockRejectedValue(new ApiError({ status, code }));
    const states: string[] = [];
    const transport = wsTransport(ref, {
      onConnectionState: (s) => states.push(s),
      onHandshakeRefused: () => void transport.fetchWorkingCopy().catch(() => undefined),
    });
    transport.start();
    last().refuse();
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toBe("closed");

    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(transport.isConnected).toBe(false);
  });

  it("stops reconnecting when an edit sent by REST is refused with 404, and passes the error on", async () => {
    vi.spyOn(api.branches, "submitOp").mockRejectedValue(
      new ApiError({ status: 404, code: "not_found" }),
    );
    const transport = wsTransport(ref);
    transport.start();
    last().refuse();
    await expect(transport.submitOp(OP)).rejects.toMatchObject({ status: 404 });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("keeps retrying after a network fault or a server error on REST", async () => {
    vi.spyOn(api.branches, "workingCopy").mockRejectedValue(
      new ApiError({ status: 0, code: "network_error" }),
    );
    const transport = wsTransport(ref, {
      onHandshakeRefused: () => void transport.fetchWorkingCopy().catch(() => undefined),
    });
    transport.start();
    last().refuse();
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it("does not ask over REST when an established connection drops", () => {
    const onHandshakeRefused = vi.fn();
    const transport = wsTransport(ref, { onHandshakeRefused });
    transport.start();
    last().open();
    last().message(READY);
    last().close(1006);
    expect(onHandshakeRefused).not.toHaveBeenCalled();
    expect(transport.isConnected).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------
// 2. Permission refresh failure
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
      my_permissions: PERMISSIONS[role],
      updated_at: "2026-06-01T09:00:00Z",
    },
  };
}

let mounts = 0;
let changeRole: (role: CaseRole) => void = () => undefined;

function Draft() {
  const { detail, roleChanged, permissionsUnconfirmed } = useCase();
  const canEdit = useCan("doc.edit");
  const canComment = useCan("doc.comment");
  changeRole = roleChanged;
  useEffect(() => {
    mounts += 1;
  }, []);
  return (
    <div>
      <p data-testid="role">{detail.my_role}</p>
      <p data-testid="unconfirmed">{String(permissionsUnconfirmed)}</p>
      <textarea aria-label="Unsaved text" defaultValue="" />
      {canEdit ? <button type="button">Save version</button> : null}
      {canComment ? <button type="button">Comment</button> : null}
    </div>
  );
}

const offline = () => new ApiError({ status: 0, code: "network_error" });

describe("permissions that cannot be confirmed after a role change", () => {
  beforeEach(() => {
    mounts = 0;
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function open(role: CaseRole) {
    const get = vi.spyOn(api.cases, "get").mockResolvedValueOnce(caseAs(role));
    render(
      <CaseLayout caseId="c1">
        <Draft />
      </CaseLayout>,
    );
    await screen.findByTestId("role");
    screen.getByLabelText<HTMLTextAreaElement>("Unsaved text").value = "typed but not saved";
    vi.useFakeTimers();
    return get;
  }
  const typed = () => screen.getByLabelText<HTMLTextAreaElement>("Unsaved text").value;

  it("withholds every action as soon as the read fails, and keeps them withheld while it keeps failing", async () => {
    const get = await open("editor");
    get.mockRejectedValue(offline());
    // A promotion: nothing may be granted from the role name.
    await act(async () => {
      changeRole("partner");
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId("role")).toHaveTextContent("partner");
    expect(screen.getByTestId("unconfirmed")).toHaveTextContent("true");
    expect(screen.queryByRole("button", { name: "Save version" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Comment" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Settings" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Audit" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "AI assistant" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Workspace" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("could not be confirmed");

    // All four quick tries fail, then the slow ones: still withheld, still trying.
    const quick = ROLE_REFRESH_RETRY_MS.reduce((sum, ms) => sum + ms, 0);
    await act(async () => vi.advanceTimersByTimeAsync(quick));
    expect(get).toHaveBeenCalledTimes(1 + ROLE_REFRESH_RETRY_MS.length);
    await act(async () => vi.advanceTimersByTimeAsync(2 * ROLE_REFRESH_SLOW_MS));
    expect(get).toHaveBeenCalledTimes(1 + ROLE_REFRESH_RETRY_MS.length + 2);
    expect(screen.queryByRole("button", { name: "Save version" })).not.toBeInTheDocument();
    expect(screen.getByTestId("unconfirmed")).toHaveTextContent("true");

    // The typed text was never lost, and the screen was never rebuilt.
    expect(typed()).toBe("typed but not saved");
    expect(mounts).toBe(1);
  });

  it("gives back exactly what the server lists once the read succeeds", async () => {
    const get = await open("partner");
    get
      .mockRejectedValueOnce(offline())
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce(caseAs("editor"));
    await act(async () => {
      changeRole("editor");
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByRole("button", { name: "Save version" })).not.toBeInTheDocument();

    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(screen.getByRole("button", { name: "Save version" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "AI assistant" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Settings" })).not.toBeInTheDocument();
    expect(screen.getByTestId("unconfirmed")).toHaveTextContent("false");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(typed()).toBe("typed but not saved");
    expect(mounts).toBe(1);
  });

  it("withholds when the server has not answered within the grace period", async () => {
    const get = await open("partner");
    let answer: (value: ReturnType<typeof caseAs>) => void = () => undefined;
    get.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await act(async () => {
      changeRole("reviewer");
      await vi.advanceTimersByTimeAsync(ROLE_REFRESH_GRACE_MS - 1);
    });
    expect(screen.getByTestId("unconfirmed")).toHaveTextContent("false");

    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByTestId("unconfirmed")).toHaveTextContent("true");
    expect(screen.queryByRole("button", { name: "Save version" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Settings" })).not.toBeInTheDocument();

    await act(async () => answer(caseAs("reviewer")));
    expect(screen.getByTestId("unconfirmed")).toHaveTextContent("false");
    expect(screen.getByRole("button", { name: "Comment" })).toBeInTheDocument();
    expect(mounts).toBe(1);
  });

  it("stays withheld when the member was removed, without trying again", async () => {
    const get = await open("partner");
    get.mockRejectedValue(new ApiError({ status: 404, code: "not_found" }));
    await act(async () => {
      changeRole("reviewer");
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(get).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Save version" })).not.toBeInTheDocument();
    expect(screen.getByTestId("unconfirmed")).toHaveTextContent("true");
    expect(typed()).toBe("typed but not saved");
  });

  it("checks again on request", async () => {
    const get = await open("partner");
    get.mockRejectedValueOnce(offline());
    await act(async () => {
      changeRole("editor");
      await vi.advanceTimersByTimeAsync(0);
    });
    get.mockResolvedValueOnce(caseAs("editor"));
    await act(async () => {
      screen.getByRole("button", { name: "Check again" }).click();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole("button", { name: "Save version" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
