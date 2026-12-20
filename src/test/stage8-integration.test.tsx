/**
 * Stage 8 regression tests:
 *  - ordered list kind serialization & "numbered" normalization
 *  - move-conflict `yours` typing & rendering (no blockText crash)
 *  - native WebSocket transport events, close codes (4401/4403/4404), dedupe & REST fallback
 *  - SearchHit document link typing
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The REST fallback is checked against the real services with a stubbed fetch, so this
// file runs in real mode; without this the sample services answer and fetch is never called.
vi.mock("@/lib/api/config", () => ({ API_MODE: "real", API_BASE_URL: "/api/v1" }));
import { isMoveConflictYours, type EditConflictYours, type OpResult, type SearchHit } from "@/lib/api";
import { blocksToDoc, docToBlocks, LIST_NUMBERED, nodeToBlock, NODE_LIST_ITEM } from "@/lib/sync/blocks";
import { closeAllCollaborationSockets, wsTransport } from "@/lib/sync/wsTransport";

describe("ordered list contract fix", () => {
  it("serializes numbered lists as 'ordered' matching backend validation", () => {
    expect(LIST_NUMBERED).toBe("ordered");
    const block = nodeToBlock({
      type: NODE_LIST_ITEM,
      attrs: { blockId: "019b3c00-0000-7000-8000-000000000101", kind: "numbered", depth: 1 },
      content: [{ type: "text", text: "First item" }],
    });
    expect(block.type).toBe("list_item");
    expect(block.list).toEqual({ kind: "ordered", depth: 1 });

    const roundTrip = docToBlocks(blocksToDoc([block]));
    expect(roundTrip[0]?.list).toEqual({ kind: "ordered", depth: 1 });
  });
});

describe("move-conflict typing guard", () => {
  it("distinguishes move payloads from canonical Block objects", () => {
    const moveYours: EditConflictYours = {
      action: "move",
      after_block_id: "019b3c00-0000-7000-8000-000000000102",
    };
    const blockYours: EditConflictYours = {
      block_id: "019b3c00-0000-7000-8000-000000000102",
      type: "paragraph",
      level: null,
      list: null,
      lang: "en",
      runs: [{ text: "Edited text", bold: false, italic: false }],
    };
    expect(isMoveConflictYours(moveYours)).toBe(true);
    expect(isMoveConflictYours(blockYours)).toBe(false);
    expect(isMoveConflictYours(null)).toBe(false);
  });
});

describe("SearchHit document typing", () => {
  it("includes document_id and label on document search results", () => {
    const hit: SearchHit = {
      kind: "document",
      document_id: "019b3c00-0000-7000-8000-000000000103",
      title: "Acquisition Draft",
      block_ordinal: 2,
      page: null,
      snippet: "Liability cap INR 4,000,000",
      highlights: [[14, 27]],
      label: "main",
    };
    expect(hit.kind).toBe("document");
    expect(hit.document_id).toBe("019b3c00-0000-7000-8000-000000000103");
    expect(hit.label).toBe("main");
  });
});

class FakeWebSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;

  constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  emitOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  emitMessage(payload: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  close(code = 1000, reason = "") {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
}

describe("wsTransport", () => {
  const ref = { caseId: "c1", documentId: "d1", branchId: "b1" };
  const originalWs = globalThis.WebSocket;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });

  afterEach(() => {
    closeAllCollaborationSockets();
    vi.stubGlobal("WebSocket", originalWs);
    vi.stubGlobal("fetch", originalFetch);
    vi.useRealTimers();
  });

  it("handles ready, presence, ops.submit/ack duplicate, reset, role.changed, and revocation", async () => {
    const onReady = vi.fn();
    const onPresence = vi.fn();
    const onOpsApplied = vi.fn();
    const onHeadMoved = vi.fn();
    const onReset = vi.fn();
    const onRoleChanged = vi.fn();
    const onAccessRevoked = vi.fn();
    const onSessionRevoked = vi.fn();

    const transport = wsTransport(ref, {
      onReady,
      onPresence,
      onOpsApplied,
      onHeadMoved,
      onWorkingCopyReset: onReset,
      onRoleChanged,
      onAccessRevoked,
      onSessionRevoked,
    });
    transport.start();
    const ws = FakeWebSocket.instances[0]!;
    expect(ws.url).toContain("/api/v1/ws/cases/c1/documents/d1/branches/b1");

    ws.emitOpen();
    ws.emitMessage({
      type: "ready",
      branch_id: "b1",
      document_id: "d1",
      head_revision_id: "r1",
      head_version: 1,
      working_version: 2,
      saved_version: 1,
      dirty: true,
      role: "editor",
      mode: "edit",
      membership_version: 1,
      blocks: [],
      presence: [{ user_id: "u1", display_name: "Maya", role: "partner", active_block_id: null }],
    });
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(onPresence).toHaveBeenCalledTimes(1);

    // ops.submit -> ack (duplicate: true)
    const opPromise = transport.submitOp({
      client_id: "cl1",
      op_id: "op1",
      base_version: 2,
      changes: [],
    });
    const sentMsg = JSON.parse(ws.sent[0]!);
    expect(sentMsg.type).toBe("ops.submit");
    expect(sentMsg.op_id).toBe("op1");
    ws.emitMessage({
      type: "ack",
      op_id: "op1",
      status: "applied",
      duplicate: true,
      applied_version: 2,
      working_version: 2,
      applied_block_ids: [],
      conflicts: [],
    });
    const ack: OpResult = await opPromise;
    expect(ack.duplicate).toBe(true);
    expect(ack.applied_version).toBe(2);

    ws.emitMessage({ type: "ops.applied", branch_id: "b1", op_id: "op2", author: { id: "u1", display_name: "Maya" }, working_version: 3, applied_block_ids: ["x"], changes: [] });
    ws.emitMessage({ type: "branch.head_moved", branch_id: "b1", head_revision_id: "r2", head_version: 2, saved_version: 3, working_version: 3 });
    ws.emitMessage({ type: "working_copy.reset", branch_id: "b1", head_revision_id: "r2", head_version: 2, working_version: 3, saved_version: 3, blocks: [], reason: "merge" });
    ws.emitMessage({ type: "role.changed", case_id: "c1", role: "reviewer", mode: "read", membership_version: 2 });
    expect(onOpsApplied).toHaveBeenCalledTimes(1);
    expect(onHeadMoved).toHaveBeenCalledTimes(1);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onRoleChanged).toHaveBeenCalledWith(expect.objectContaining({ role: "reviewer", mode: "read" }));

    // 4403 closes permanently and invokes onAccessRevoked
    ws.close(4403, "access_revoked");
    expect(onAccessRevoked).toHaveBeenCalledTimes(1);
  });

  it("falls back to REST submitOp when WebSocket is disconnected", async () => {
    const restReply: OpResult = {
      status: "applied",
      duplicate: false,
      applied_version: 4,
      working_version: 4,
      applied_block_ids: ["b0"],
      conflicts: [],
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(restReply), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const transport = wsTransport(ref);
    // Socket never opened -> must fall back seamlessly to POST .../ops
    const res = await transport.submitOp({
      client_id: "cl1",
      op_id: "op-rest",
      base_version: 3,
      changes: [],
    });
    expect(res.applied_version).toBe(4);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/cases/c1/documents/d1/branches/b1/ops");
  });

  it("invokes onSessionRevoked on close code 4401", () => {
    const onSessionRevoked = vi.fn();
    const transport = wsTransport(ref, { onSessionRevoked });
    transport.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    ws.close(4401, "session_invalid");
    expect(onSessionRevoked).toHaveBeenCalledTimes(1);
  });
});
