import { afterEach, describe, expect, it, vi } from "vitest";
import { getCsrfToken, setCsrfToken } from "@/lib/api/csrf";
import { ApiError } from "@/lib/api/errors";
import { realAuditApi, realInvitationsApi, realMembersApi } from "@/lib/api/real/access";
import { realCasesApi } from "@/lib/api/real/cases";

/**
 * The real services against a stubbed fetch: these check that each call uses the path,
 * method, headers and body given in the API contracts and docs/specs/openapi.json
 * (C4, M1–M4, I1–I4, AU1). They do not talk to a backend.
 */
const CASE = "11111111-1111-4111-8111-111111111111";
const MEMBERSHIP = "22222222-2222-4222-8222-222222222222";
const INVITATION = "33333333-3333-4333-8333-333333333333";

function stub(status = 200, body: unknown = {}, headers: Record<string, string> = {}) {
  const mock = vi.fn(async () => new Response(status === 204 ? null : JSON.stringify(body), { status, headers }));
  vi.stubGlobal("fetch", mock);
  setCsrfToken("csrf-1");
  return () => {
    const call = mock.mock.calls.at(-1) as unknown as [string, RequestInit] | undefined;
    if (!call) throw new Error("fetch was not called");
    const sent = call[1].headers as Headers;
    return {
      url: call[0],
      method: call[1].method,
      body: typeof call[1].body === "string" ? (JSON.parse(call[1].body) as unknown) : undefined,
      csrf: sent.get("X-CSRF-Token"),
      key: sent.get("Idempotency-Key"),
      ifMatch: sent.get("If-Match"),
      credentials: call[1].credentials,
    };
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
});

describe("real case settings (C4)", () => {
  it("PATCHes the case with the ETag from C3 as If-Match and returns the new one", async () => {
    const last = stub(200, { id: CASE, name: "New" }, { ETag: 'W/"2"' });
    const result = await realCasesApi.update(CASE, { name: "New", restricted: true }, { ifMatch: 'W/"1"' });
    expect(last()).toMatchObject({
      url: `/api/v1/cases/${CASE}`,
      method: "PATCH",
      body: { name: "New", restricted: true },
      ifMatch: 'W/"1"',
      csrf: "csrf-1",
      credentials: "include",
    });
    expect(result.etag).toBe('W/"2"');
  });

  it("sends no If-Match when none is known, and surfaces 412", async () => {
    const last = stub(412, { error: { code: "precondition_failed", message: "changed", request_id: "r" } });
    await expect(realCasesApi.update(CASE, { status: "closed" }, { ifMatch: null })).rejects.toMatchObject({ status: 412, code: "precondition_failed" });
    expect(last().ifMatch).toBeNull();
  });
});

describe("real members service (M1–M4)", () => {
  it("uses the members paths, methods and the membership version as If-Match", async () => {
    const last = stub();
    await realMembersApi.list(CASE);
    expect(last()).toMatchObject({ url: `/api/v1/cases/${CASE}/members`, method: "GET", csrf: null, ifMatch: null });

    await realMembersApi.grant(CASE, { user_email: "nisha@mehtarao.example", role: "editor" });
    expect(last()).toMatchObject({
      url: `/api/v1/cases/${CASE}/members`,
      method: "POST",
      body: { user_email: "nisha@mehtarao.example", role: "editor" },
      csrf: "csrf-1",
      key: null,
    });

    await realMembersApi.update(CASE, MEMBERSHIP, { role: "reviewer" }, { membershipVersion: 3 });
    expect(last()).toMatchObject({ url: `/api/v1/cases/${CASE}/members/${MEMBERSHIP}`, method: "PATCH", body: { role: "reviewer" }, ifMatch: '"3"', csrf: "csrf-1" });

    await realMembersApi.update(CASE, MEMBERSHIP, { status: "active" }, { membershipVersion: 4 });
    expect(last()).toMatchObject({ method: "PATCH", body: { status: "active" }, ifMatch: '"4"' });
  });

  it("DELETEs to revoke and accepts 204", async () => {
    const last = stub(204);
    await expect(realMembersApi.revoke(CASE, MEMBERSHIP, { membershipVersion: 1 })).resolves.toBeUndefined();
    expect(last()).toMatchObject({ url: `/api/v1/cases/${CASE}/members/${MEMBERSHIP}`, method: "DELETE", ifMatch: '"1"', csrf: "csrf-1", body: undefined });
  });

  it("surfaces last_partner as a typed error", async () => {
    stub(409, { error: { code: "last_partner", message: "no", request_id: "r" } });
    const error = await realMembersApi.revoke(CASE, MEMBERSHIP, { membershipVersion: 1 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: "last_partner" });
  });
});

describe("real invitations service (I1–I4)", () => {
  it("creates with an Idempotency-Key, lists and revokes", async () => {
    const last = stub(201, { id: INVITATION, token: "t" });
    await realInvitationsApi.create(CASE, { email: "r@reviewer.example", case_role: "reviewer", expires_in_hours: 48 }, { idempotencyKey: "key-1" });
    expect(last()).toMatchObject({
      url: `/api/v1/cases/${CASE}/invitations`,
      method: "POST",
      body: { email: "r@reviewer.example", case_role: "reviewer", expires_in_hours: 48 },
      key: "key-1",
      csrf: "csrf-1",
    });

    const listed = stub(200, { items: [] });
    await realInvitationsApi.list(CASE);
    expect(listed()).toMatchObject({ url: `/api/v1/cases/${CASE}/invitations`, method: "GET" });

    const revoked = stub(204);
    await realInvitationsApi.revoke(CASE, INVITATION);
    expect(revoked()).toMatchObject({ url: `/api/v1/cases/${CASE}/invitations/${INVITATION}`, method: "DELETE", csrf: "csrf-1" });
  });

  it("redeems with the token in the body only, and keeps a new session's CSRF token in memory", async () => {
    const last = stub(200, { case: { id: CASE, name: "Case" }, role: "reviewer", membership_id: MEMBERSHIP, csrf_token: "csrf-new" });
    setCsrfToken(null);
    await realInvitationsApi.redeem({ token: "a".repeat(64), new_user: { display_name: "Priya Nair", password: "long-enough-pw" } });
    const sent = last();
    expect(sent).toMatchObject({
      url: "/api/v1/invitations/redeem",
      method: "POST",
      body: { token: "a".repeat(64), new_user: { display_name: "Priya Nair", password: "long-enough-pw" } },
      credentials: "include",
    });
    expect(sent.url).not.toContain("aaaa");
    expect(getCsrfToken()).toBe("csrf-new");
  });

  it("leaves the CSRF token alone when the session already existed", async () => {
    stub(200, { case: { id: CASE, name: "Case" }, role: "editor", membership_id: MEMBERSHIP, csrf_token: null });
    await realInvitationsApi.redeem({ token: "b".repeat(64) });
    expect(getCsrfToken()).toBe("csrf-1");
  });

  it("surfaces the invitation refusals", async () => {
    for (const [status, code] of [
      [410, "invitation_unavailable"],
      [403, "email_mismatch"],
      [409, "login_required"],
    ] as const) {
      stub(status, { error: { code, message: "no", request_id: "r" } });
      await expect(realInvitationsApi.redeem({ token: "c".repeat(64) })).rejects.toMatchObject({ status, code });
    }
  });
});

describe("real audit service (AU1)", () => {
  it("GETs the audit log with the filters as query parameters and no body", async () => {
    const last = stub(200, { items: [], next_cursor: null });
    await realAuditApi.list(CASE, { action: "review.", outcome: "denied", actor_id: MEMBERSHIP, from: "2026-06-21T00:00:00.000Z", limit: 25, cursor: "25" });
    const sent = last();
    const url = new URL(sent.url, "https://x.example");
    expect(url.pathname).toBe(`/api/v1/cases/${CASE}/audit`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      action: "review.",
      outcome: "denied",
      actor_id: MEMBERSHIP,
      from: "2026-06-21T00:00:00.000Z",
      limit: "25",
      cursor: "25",
    });
    expect(sent).toMatchObject({ method: "GET", csrf: null, body: undefined });
  });

  it("offers reading only", () => {
    expect(Object.keys(realAuditApi)).toEqual(["list"]);
  });
});
