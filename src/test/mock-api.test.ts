import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { CASE_ACQ, CASE_MAL, CASE_RES, MOCK_PASSWORD } from "@/lib/mock/fixtures";
import { mockApi, resetMockState } from "@/lib/mock/backend";

async function signIn(email: string) {
  await mockApi.auth.login({ email, password: MOCK_PASSWORD });
}

async function codeOf(promise: Promise<unknown>): Promise<{ status: number; code: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return { status: error.status, code: error.code };
    throw error;
  }
  throw new Error("expected the call to fail");
}

describe("mock API follows the contracts", () => {
  beforeEach(() => resetMockState({ latencyMs: 0 }));

  it("rejects an unknown email and a wrong password identically", async () => {
    const unknown = await codeOf(
      mockApi.auth.login({ email: "nobody@example.com", password: MOCK_PASSWORD }),
    );
    const wrong = await codeOf(
      mockApi.auth.login({ email: "maya@mehtarao.example", password: "wrong" }),
    );
    expect(unknown).toEqual({ status: 401, code: "invalid_credentials" });
    expect(wrong).toEqual(unknown);
  });

  it("returns 401 unauthenticated without a session", async () => {
    expect(await codeOf(mockApi.auth.me())).toEqual({ status: 401, code: "unauthenticated" });
  });

  it("lists only the cases the caller is an active member of", async () => {
    await signIn("nisha@mehtarao.example");
    const nisha = await mockApi.cases.list();
    expect(nisha.items.map((c) => c.id)).toEqual([CASE_ACQ]);

    await signIn("maya@mehtarao.example");
    const maya = await mockApi.cases.list();
    expect(maya.items.map((c) => c.id).sort()).toEqual([CASE_ACQ, CASE_RES].sort());
  });

  it("gives a non-member the same 404 as a case that does not exist", async () => {
    await signIn("nisha@mehtarao.example");
    const restricted = await codeOf(mockApi.cases.get(CASE_RES));
    const otherFirm = await codeOf(mockApi.cases.get(CASE_MAL));
    const missing = await codeOf(mockApi.cases.get("019b3c00-0000-7000-8000-00000000ffff"));
    const malformed = await codeOf(mockApi.cases.get("not-a-uuid"));
    expect(restricted).toEqual({ status: 404, code: "not_found" });
    expect(otherFirm).toEqual(restricted);
    expect(missing).toEqual(restricted);
    expect(malformed).toEqual(restricted);
  });

  it("reports a reviewer's permissions as read, comment and request changes only", async () => {
    await signIn("kabir@reviewer.example");
    const { data } = await mockApi.cases.get(CASE_ACQ);
    expect(data.my_role).toBe("reviewer");
    expect(data.my_permissions).toEqual(["case.read", "doc.comment", "review.request_changes"]);
  });

  it("lets only a firm partner create a case", async () => {
    await signIn("arjun@mehtarao.example");
    const denied = await codeOf(
      mockApi.cases.create({
        client_name: "Client",
        external_ref: "A-NEW-001",
        name: "New",
        restricted: false,
      }),
    );
    expect(denied).toEqual({ status: 403, code: "permission_denied" });
  });

  it("makes the creator the first partner and turns AI off for a restricted case", async () => {
    await signIn("maya@mehtarao.example");
    const created = await mockApi.cases.create({
      client_name: "Client",
      external_ref: "A-NEW-002",
      name: "New restricted",
      restricted: true,
    });
    expect(created.my_role).toBe("partner");
    expect(created.ai_enabled).toBe(false);
    const me = await mockApi.auth.me();
    expect(
      me.case_memberships.some((m) => m.id === created.membership_id && m.role === "partner"),
    ).toBe(true);
  });

  it("refuses a reference already used in the firm", async () => {
    await signIn("maya@mehtarao.example");
    const clash = await codeOf(
      mockApi.cases.create({
        client_name: "Client",
        external_ref: "A-ACQ-001",
        name: "Dup",
        restricted: false,
      }),
    );
    expect(clash).toEqual({ status: 409, code: "name_conflict" });
  });
});
