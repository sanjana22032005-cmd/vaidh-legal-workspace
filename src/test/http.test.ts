import { afterEach, describe, expect, it, vi } from "vitest";
import { setCsrfToken } from "@/lib/api/csrf";
import { ApiError } from "@/lib/api/errors";
import { http, onUnauthenticated } from "@/lib/api/http";

function respond(status: number, body?: unknown, headers: Record<string, string> = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
}

function lastCall(mock: ReturnType<typeof vi.fn>): {
  url: string;
  init: RequestInit;
  headers: Headers;
} {
  const call = mock.mock.calls.at(-1);
  if (!call) throw new Error("fetch was not called");
  const init = call[1] as RequestInit;
  return { url: call[0] as string, init, headers: init.headers as Headers };
}

describe("http wrapper", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setCsrfToken(null);
  });

  it("sends the cookie, a request ID and the CSRF token on state-changing requests", async () => {
    const fetchMock = vi.fn(async () => respond(200, { ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    setCsrfToken("csrf-1");

    await http.post("/cases", { body: { name: "x" }, idempotencyKey: "key-1", ifMatch: '"3"' });
    const post = lastCall(fetchMock);
    expect(post.url).toBe("/api/v1/cases");
    expect(post.init.credentials).toBe("include");
    expect(post.headers.get("X-CSRF-Token")).toBe("csrf-1");
    expect(post.headers.get("Idempotency-Key")).toBe("key-1");
    expect(post.headers.get("If-Match")).toBe('"3"');
    expect(post.headers.get("X-Request-Id")).toMatch(/^[0-9a-f-]{36}$/);

    await http.get("/cases", { query: { status: "open", cursor: undefined } });
    const get = lastCall(fetchMock);
    expect(get.url).toBe("/api/v1/cases?status=open");
    expect(get.headers.get("X-CSRF-Token")).toBeNull();
  });

  it("turns the error envelope into an ApiError with code, request ID and details", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        respond(409, {
          error: {
            code: "stale_approval",
            message: "The branches changed.",
            request_id: "req-9",
            details: { a: 1 },
          },
        }),
      ),
    );
    const error = await http.post("/x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect(apiError.status).toBe(409);
    expect(apiError.code).toBe("stale_approval");
    expect(apiError.requestId).toBe("req-9");
    expect(apiError.details).toEqual({ a: 1 });
  });

  it("announces an ended session on 401 unauthenticated", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        respond(401, { error: { code: "unauthenticated", message: "", request_id: "r" } }),
      ),
    );
    const listener = vi.fn();
    const off = onUnauthenticated(listener);
    await http.get("/auth/me").catch(() => undefined);
    off();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
