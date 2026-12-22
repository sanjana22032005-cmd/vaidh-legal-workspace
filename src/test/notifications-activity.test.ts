import { describe, expect, it, vi, beforeEach } from "vitest";
import { http } from "@/lib/api/http";
import { realActivityApi } from "@/lib/api/real/access";
import { realNotifications } from "@/lib/notifications/real";

describe("real notifications and cross-case activity clients", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("calls the persistent notifications endpoints with expected paths", async () => {
    const getSpy = vi.spyOn(http, "get").mockResolvedValue({
      data: {
        items: [
          {
            id: "n-1",
            kind: "review",
            title: "Review requested",
            body: "Ready",
            case_name: "Case A",
            created_at: "2026-12-22T06:00:00Z",
            read: false,
            target: { type: "case", caseId: "c-1" },
          },
        ],
        unread_count: 1,
        next_cursor: null,
      },
      etag: null,
      status: 200,
      requestId: null,
      idempotentReplay: false,
    });
    const postSpy = vi.spyOn(http, "post").mockResolvedValue({
      data: {},
      etag: null,
      status: 200,
      requestId: null,
      idempotentReplay: false,
    });
    const delSpy = vi.spyOn(http, "delete").mockResolvedValue({
      data: undefined,
      etag: null,
      status: 204,
      requestId: null,
      idempotentReplay: false,
    });

    expect(realNotifications.available).toBe(true);
    expect(realNotifications.isSample).toBe(false);

    const list = await realNotifications.list("u-1");
    expect(list).toHaveLength(1);
    expect(getSpy).toHaveBeenCalledWith("/notifications", { query: { limit: 100 } });

    await realNotifications.markRead("u-1", "n-1");
    expect(postSpy).toHaveBeenCalledWith("/notifications/n-1/read");

    await realNotifications.markUnread?.("u-1", "n-1");
    expect(postSpy).toHaveBeenCalledWith("/notifications/n-1/unread");

    await realNotifications.markAllRead("u-1");
    expect(postSpy).toHaveBeenCalledWith("/notifications/read-all");

    await realNotifications.remove?.("u-1", "n-1");
    expect(delSpy).toHaveBeenCalledWith("/notifications/n-1");
  });

  it("calls /activity with cursor pagination params", async () => {
    const getSpy = vi.spyOn(http, "get").mockResolvedValue({
      data: { items: [], next_cursor: "abc" },
      etag: null,
      status: 200,
      requestId: null,
      idempotentReplay: false,
    });
    const res = await realActivityApi.list({ limit: 6, cursor: "prev" });
    expect(res.next_cursor).toBe("abc");
    expect(getSpy).toHaveBeenCalledWith("/activity", { query: { limit: 6, cursor: "prev" } });
  });
});
