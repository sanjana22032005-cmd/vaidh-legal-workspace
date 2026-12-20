/**
 * Stage 8 verification: connection states and reconnect handling of the WebSocket
 * transport, driven by a fake socket. Nothing here talks to a backend.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkingCopy } from "@/lib/api";
import { closeAllCollaborationSockets, wsTransport } from "@/lib/sync/wsTransport";

class FakeSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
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
  close(code = 1000, reason = "") {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
}

const ref = { caseId: "c1", documentId: "d1", branchId: "b1" };
const last = () => FakeSocket.instances.at(-1)!;

describe("WebSocket transport connection states", () => {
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

  it("goes connecting, connected, reconnecting and back to connected after an abnormal close", () => {
    const states: string[] = [];
    const transport = wsTransport(ref, { onConnectionState: (s) => states.push(s) });
    transport.start();
    last().open();
    expect(transport.isConnected).toBe(true);
    last().close(1006);
    expect(transport.isConnected).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.instances).toHaveLength(2);
    last().open();
    expect(states).toEqual(["connecting", "connected", "reconnecting", "reconnecting", "connected"]);
  });

  it("stays on the REST fallback after three failed attempts while it keeps retrying", () => {
    const states: string[] = [];
    const transport = wsTransport(ref, { onConnectionState: (s) => states.push(s) });
    transport.start();
    for (let attempt = 0; attempt < 6; attempt++) {
      last().close(1006);
      vi.advanceTimersByTime(11_000);
    }
    expect(FakeSocket.instances.length).toBeGreaterThan(5);
    const firstFallback = states.indexOf("fallback");
    expect(firstFallback).toBeGreaterThan(0);
    // Once on the fallback it does not flip back to "reconnecting" on every retry.
    expect(states.slice(firstFallback).every((s) => s === "fallback")).toBe(true);
    // A retry that succeeds returns to live.
    last().open();
    expect(states.at(-1)).toBe("connected");
    expect(transport.isConnected).toBe(true);
  });

  it("does not reconnect after 4403, 4404 or sign-out", () => {
    for (const code of [4403, 4404]) {
      FakeSocket.instances = [];
      const onAccessRevoked = vi.fn();
      const transport = wsTransport(ref, { onAccessRevoked });
      transport.start();
      last().open();
      last().close(code);
      vi.advanceTimersByTime(60_000);
      expect(FakeSocket.instances).toHaveLength(1);
      expect(onAccessRevoked).toHaveBeenCalledTimes(1);
    }
    FakeSocket.instances = [];
    const states: string[] = [];
    const transport = wsTransport(ref, { onConnectionState: (s) => states.push(s) });
    transport.start();
    last().open();
    closeAllCollaborationSockets();
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(states.at(-1)).toBe("closed");
    expect(transport.isConnected).toBe(false);
  });

  it("takes the branch head from `ready` after a reconnect instead of the one it had before", () => {
    const copies: WorkingCopy[] = [];
    const transport = wsTransport(ref, { onReady: (copy) => copies.push(copy) });
    transport.start();
    last().open();
    const ready = (head: string, version: number) => ({
      type: "ready",
      branch_id: "b1",
      document_id: "d1",
      head_revision_id: head,
      head_version: version,
      working_version: version,
      saved_version: version,
      dirty: false,
      role: "editor",
      mode: "edit",
      membership_version: 1,
      blocks: [],
      presence: [],
    });
    last().message(ready("r1", 1));
    last().close(1006);
    vi.advanceTimersByTime(1000);
    last().open();
    // Someone saved a version while this tab was disconnected.
    last().message(ready("r2", 2));
    expect(copies.at(-1)?.branch.head_revision_id).toBe("r2");
    expect(copies.at(-1)?.branch.head_version).toBe(2);
  });
});
