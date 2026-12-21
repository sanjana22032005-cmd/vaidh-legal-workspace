// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { isMoveConflictYours, type Block, type EditOp, type WorkingBlock } from "@/lib/api/types";
import { B_CONF, B_LIAB, BR_MAIN, CASE_ACQ, DOC_AGR, MOCK_PASSWORD } from "@/lib/mock/fixtures";
import { mockApi, resetMockState } from "@/lib/mock/backend";
import { applyChange, blockText, blocksToDoc, diffBlocks, docToBlocks } from "@/lib/sync/blocks";
import { SyncClient } from "@/lib/sync/client";
import type { PersistedSync, SyncStorage } from "@/lib/sync/storage";
import type { SyncTransport } from "@/lib/sync/transport";

const MAIN = { caseId: CASE_ACQ, documentId: DOC_AGR, branchId: BR_MAIN };

function memoryStorage(): SyncStorage & { value: PersistedSync | null } {
  return {
    value: null,
    load() {
      return this.value ? (JSON.parse(JSON.stringify(this.value)) as PersistedSync) : null;
    },
    save(value) {
      this.value = JSON.parse(JSON.stringify(value)) as PersistedSync;
    },
    clear() {
      this.value = null;
    },
  };
}

/** The mock API as a transport, with switches for a dead connection and a lost acknowledgement. */
function transport() {
  const state = { offline: false, loseAck: false, sent: [] as EditOp[] };
  const down = () => new ApiError({ status: 0, code: "network_error", requestId: "t" });
  const api: SyncTransport = {
    async fetchWorkingCopy() {
      if (state.offline) throw down();
      return mockApi.branches.workingCopy(MAIN);
    },
    async submitOp(op) {
      if (state.offline) throw down();
      state.sent.push(op);
      const result = await mockApi.branches.submitOp(MAIN, op);
      if (state.loseAck) {
        state.loseAck = false;
        throw down();
      }
      return result;
    },
  };
  return { api, state };
}

let clients = 0;
async function open(storage = memoryStorage(), link = transport()) {
  const client = new SyncClient({
    transport: link.api,
    storage,
    clientId: `44444444-4444-4444-8444-${String(++clients).padStart(12, "0")}`,
  });
  await client.start();
  return { client, storage, link };
}

const edit = (client: SyncClient, blockId: string, text: string): Block[] =>
  client.getBlocks().map((block) =>
    block.block_id === blockId ? { ...block, runs: [{ text, bold: false, italic: false }] } : block,
  );
const textIn = (client: SyncClient, blockId: string) =>
  blockText(client.getBlocks().find((block) => block.block_id === blockId) ?? { runs: [] });
async function serverText(blockId: string) {
  const copy = await mockApi.branches.workingCopy(MAIN);
  return { text: blockText(copy.blocks.find((b) => b.block_id === blockId) ?? { runs: [] }), version: copy.working_version };
}

describe("sync client", () => {
  beforeEach(async () => {
    resetMockState({ latencyMs: 0 });
    await mockApi.auth.login({ email: "arjun@mehtarao.example", password: MOCK_PASSWORD });
  });

  it("sends a typed change and reports it saved", async () => {
    const { client, storage } = await open();
    client.setLocal(edit(client, B_CONF, "Confidential for two years."));
    expect(client.getSnapshot().sync).toBe("unsent");
    expect(storage.value).not.toBeNull();

    expect(await client.flush()).toBe(true);
    expect(client.getSnapshot()).toMatchObject({ sync: "saved", workingVersion: 4, dirty: true });
    expect(await serverText(B_CONF)).toEqual({ text: "Confidential for two years.", version: 4 });
    expect(storage.value).toBeNull();
  });

  it("lets two people edit different clauses without either losing text", async () => {
    const a = await open();
    const b = await open();
    a.client.setLocal(edit(a.client, B_LIAB, "Cap is INR 4,250,000."));
    b.client.setLocal(edit(b.client, B_CONF, "Confidential for two years."));
    await a.client.flush();
    await b.client.flush();
    await a.client.refresh();
    await b.client.refresh();

    for (const { client } of [a, b]) {
      expect(textIn(client, B_LIAB)).toBe("Cap is INR 4,250,000.");
      expect(textIn(client, B_CONF)).toBe("Confidential for two years.");
      expect(client.getSnapshot().conflicts).toEqual([]);
    }
  });

  it("when two people change the same clause, the later one gets a conflict and sees the server's text", async () => {
    const a = await open();
    const b = await open();
    const shown: string[] = [];
    b.client.onRemoteContent((blocks) => shown.push(blockText(blocks.find((x) => x.block_id === B_LIAB) ?? { runs: [] })));

    a.client.setLocal(edit(a.client, B_LIAB, "Cap is INR 4,250,000."));
    await a.client.flush();
    b.client.setLocal(edit(b.client, B_LIAB, "Cap is INR 3,900,000."));
    await b.client.flush();

    const conflicts = b.client.getSnapshot().conflicts;
    expect(conflicts).toHaveLength(1);
    const firstYours = conflicts[0]?.yours ?? null;
    expect(blockText(!isMoveConflictYours(firstYours) && firstYours ? firstYours : { runs: [] })).toBe(
      "Cap is INR 3,900,000.",
    );
    expect(textIn(b.client, B_LIAB)).toBe("Cap is INR 4,250,000.");
    expect(shown.at(-1)).toBe("Cap is INR 4,250,000.");
    expect((await serverText(B_LIAB)).text).toBe("Cap is INR 4,250,000.");
    // The refused wording is not sent again.
    expect(await b.client.flush()).toBe(true);
    expect(b.link.state.sent).toHaveLength(1);
    // It is kept on the server for a decision.
    const kept = await mockApi.branches.editConflicts(MAIN);
    expect(
      kept.items.some((g) => {
        const y = g.conflicts[0]?.yours ?? null;
        return blockText(!isMoveConflictYours(y) && y ? y : { runs: [] }) === "Cap is INR 3,900,000.";
      }),
    ).toBe(true);
  });

  it("brings in someone else's change on refresh and keeps what is still being typed", async () => {
    const a = await open();
    const b = await open();
    a.client.setLocal(edit(a.client, B_LIAB, "Cap is INR 4,250,000."));
    await a.client.flush();
    b.client.setLocal(edit(b.client, B_CONF, "Half a sentence"));
    await b.client.refresh();
    await b.client.flush();

    expect(textIn(b.client, B_LIAB)).toBe("Cap is INR 4,250,000.");
    expect(textIn(b.client, B_CONF)).toBe("Half a sentence");
    expect((await serverText(B_CONF)).text).toBe("Half a sentence");
    expect(b.client.getSnapshot().conflicts).toEqual([]);
  });

  it("keeps offline edits in storage and sends them once after a reload", async () => {
    const first = await open();
    first.link.state.offline = true;
    first.client.setLocal(edit(first.client, B_CONF, "Written offline."));
    expect(await first.client.flush()).toBe(false);
    expect(first.client.getSnapshot()).toMatchObject({ online: false, sync: "unsent", stopped: null });
    expect(first.storage.value?.pending).not.toBeNull();
    const opId = first.storage.value?.pending?.op_id;
    expect((await serverText(B_CONF)).version).toBe(3);
    first.client.dispose();

    // The tab is closed and opened again, with the connection back.
    const second = await open(first.storage);
    expect(second.client.getSnapshot()).toMatchObject({ recovered: true, sync: "saved", online: true });
    expect(second.link.state.sent[0]?.op_id).toBe(opId);
    expect(await serverText(B_CONF)).toEqual({ text: "Written offline.", version: 4 });
    expect(second.storage.value).toBeNull();
  });

  it("an offline edit to a clause someone else changed meanwhile comes back as a conflict, not an overwrite", async () => {
    const offline = await open();
    offline.link.state.offline = true;
    offline.client.setLocal(edit(offline.client, B_LIAB, "Cap is INR 3,500,000."));
    await offline.client.flush();

    const other = await open();
    other.client.setLocal(edit(other.client, B_LIAB, "Cap is INR 4,750,000."));
    await other.client.flush();

    offline.link.state.offline = false;
    await offline.client.refresh();
    expect((await serverText(B_LIAB)).text).toBe("Cap is INR 4,750,000.");
    expect(offline.client.getSnapshot().conflicts).toHaveLength(1);
    expect(textIn(offline.client, B_LIAB)).toBe("Cap is INR 4,750,000.");
  });

  it("resends with the same op_id after a lost acknowledgement, and the change is applied once", async () => {
    const { client, link } = await open();
    link.state.loseAck = true;
    client.setLocal(edit(client, B_CONF, "Sent twice."));
    expect(await client.flush()).toBe(false);
    expect((await serverText(B_CONF)).version).toBe(4); // it did arrive

    expect(await client.flush()).toBe(true);
    expect(link.state.sent).toHaveLength(2);
    expect(link.state.sent[0]?.op_id).toBe(link.state.sent[1]?.op_id);
    expect(await serverText(B_CONF)).toEqual({ text: "Sent twice.", version: 4 });
    expect(client.getSnapshot().sync).toBe("saved");
  });

  it("when editing is refused, stops, says not saved and keeps the text on screen", async () => {
    const { client, storage } = await open();
    await mockApi.auth.logout();
    await mockApi.auth.login({ email: "kabir@reviewer.example", password: MOCK_PASSWORD });
    client.setLocal(edit(client, B_CONF, "No longer allowed."));
    expect(await client.flush()).toBe(false);

    expect(client.getSnapshot()).toMatchObject({ stopped: "read_only", notSaved: true, mode: "read" });
    expect(textIn(client, B_CONF)).toBe("No longer allowed.");
    expect((await serverText(B_CONF)).version).toBe(3);
    expect(storage.value).toBeNull();
    // Further typing is ignored.
    client.setLocal(edit(client, B_CONF, "More"));
    expect(textIn(client, B_CONF)).toBe("No longer allowed.");
  });

  it("opens read-only for a reviewer and sends nothing", async () => {
    await mockApi.auth.logout();
    await mockApi.auth.login({ email: "kabir@reviewer.example", password: MOCK_PASSWORD });
    const { client, link } = await open();
    expect(client.getSnapshot()).toMatchObject({ phase: "ready", mode: "read", role: "reviewer" });
    client.setLocal(edit(client, B_CONF, "Typed by a reviewer"));
    await client.flush();
    expect(link.state.sent).toHaveLength(0);
  });
});

describe("block model", () => {
  const p = (block_id: string, text: string, rev = 1): WorkingBlock => ({
    block_id,
    type: "paragraph",
    level: null,
    list: null,
    lang: null,
    runs: text ? [{ text, bold: false, italic: false }] : [],
    rev,
  });

  it("describes an edit as one change per block, with the rev it was based on", () => {
    const base = [p("a", "One", 1), p("b", "Two", 4), p("c", "Three", 2)];
    const local = [p("a", "One"), p("n", "New"), p("b", "Two, edited")];
    const changes = diffBlocks(base, local);
    expect(changes).toEqual([
      { block_id: "c", action: "delete", base_rev: 2 },
      expect.objectContaining({ block_id: "n", action: "insert", after_block_id: "a", base_rev: 0 }),
      expect.objectContaining({ block_id: "b", action: "update", base_rev: 4 }),
    ]);
  });

  it("describes a moved clause as a move, and replaying the changes reproduces the text", () => {
    const base = [p("a", "One"), p("b", "Two"), p("c", "Three"), p("d", "Four")];
    const local = [p("a", "One"), p("d", "Four"), p("b", "Two"), p("c", "Three")];
    const changes = diffBlocks(base, local);
    expect(changes).toEqual([{ block_id: "d", action: "move", after_block_id: "a", base_rev: 1 }]);
    let replay = base;
    for (const change of changes) replay = applyChange(replay, change, 2);
    expect(replay.map((b) => b.block_id)).toEqual(["a", "d", "b", "c"]);
  });

  it("finds nothing to send when only formatting runs were split differently", () => {
    const base = [p("a", "One two")];
    const local = [{ ...p("a", ""), runs: [{ text: "One ", bold: false, italic: false }, { text: "two", bold: false, italic: false }] }];
    expect(diffBlocks(base, local)).toEqual([]);
  });

  it("keeps block IDs, headings, lists and formatting through the editor's document", () => {
    const blocks: Block[] = [
      { block_id: "h", type: "heading", level: 2, list: null, lang: null, runs: [{ text: "2. Liability cap", bold: false, italic: false }] },
      { block_id: "p", type: "paragraph", level: null, list: null, lang: "hi", runs: [{ text: "दायित्व ", bold: false, italic: false }, { text: "सीमा", bold: true, italic: true }] },
      { block_id: "l", type: "list_item", level: null, list: { kind: "ordered", depth: 1 }, lang: null, runs: [{ text: "Item", bold: false, italic: false }] },
      { block_id: "e", type: "paragraph", level: null, list: null, lang: null, runs: [] },
    ];
    expect(docToBlocks(blocksToDoc(blocks))).toEqual(blocks);
  });

  it("refreshes the working copy when an ack jumps across an unseen version gap", async () => {
    const serverBlocks: WorkingBlock[] = [p("a", "One", 1), p("b", "Two", 1)];
    let fetchCount = 0;
    const transport: SyncTransport = {
      async fetchWorkingCopy() {
        fetchCount += 1;
        return {
          branch: {
            id: "br",
            document_id: "doc",
            name: "main",
            is_default: true,
            head_revision_id: "rev1",
            head_version: 1,
            working_version: fetchCount === 1 ? 1 : 3,
            saved_version: 1,
            dirty: fetchCount > 1,
            created_from_revision_id: "rev1",
            created_by: { id: "u1", display_name: "Test User" },
            created_at: "2026-12-21T00:00:00Z",
          },
          blocks:
            fetchCount === 1
              ? serverBlocks
              : [p("a", "One edited", 3), p("b", "Other user edit", 2)],
          working_version: fetchCount === 1 ? 1 : 3,
          saved_version: 1,
          head_revision_id: "rev1",
          mode: "edit",
          role: "editor",
          membership_version: 1,
        };
      },
      async submitOp(op) {
        // Simulate another editor having committed version 2 before our op became version 3.
        return {
          status: "applied",
          duplicate: false,
          applied_version: 3,
          working_version: 3,
          applied_block_ids: op.changes.map((c) => c.block_id),
          conflicts: [],
        };
      },
    };
    const client = new SyncClient({
      transport,
      storage: memoryStorage(),
      clientId: "c-gap",
      debounceMs: 0,
    });
    const remoteEvents: Block[][] = [];
    client.onRemoteContent((b) => remoteEvents.push(b));
    await client.start();
    client.setLocal([p("a", "One edited"), p("b", "Two")]);
    await client.flush();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchCount).toBeGreaterThanOrEqual(2);
    expect(client.getBlocks().map((b) => b.runs.map((r) => r.text).join(""))).toEqual([
      "One edited",
      "Other user edit",
    ]);
    expect(remoteEvents.length).toBeGreaterThanOrEqual(1);
    client.dispose();
  });
});
