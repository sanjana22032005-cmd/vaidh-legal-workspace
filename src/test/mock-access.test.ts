// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { getCsrfToken } from "@/lib/api/csrf";
import {
  BR_ARJUN,
  CASE_ACQ,
  CASE_MAL,
  CASE_RES,
  DOC_AGR,
  INV_EXPIRED,
  INV_FRESH,
  INV_KABIR,
  INV_REVOKED,
  MOCK_PASSWORD,
  RV_2,
  U_ARJUN,
  U_KABIR,
} from "@/lib/mock/fixtures";
import { mockApi, resetMockState } from "@/lib/mock/backend";
import { getState } from "@/lib/mock/backend/state";

const MISSING = "99999999-9999-4999-8999-999999999999";
let counter = 0;
const key = () => `s7-key-${++counter}`;
const signIn = (email: string, password = MOCK_PASSWORD) => mockApi.auth.login({ email, password });
const asMaya = () => signIn("maya@mehtarao.example");
const asArjun = () => signIn("arjun@mehtarao.example");
const asNisha = () => signIn("nisha@mehtarao.example");
const asKabir = () => signIn("kabir@reviewer.example");
const asLeena = () => signIn("leena@iyermenon.example");

async function codeOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return { status: error.status, code: error.code, details: error.details };
    throw error;
  }
  throw new Error("expected the call to fail");
}

async function members(caseId = CASE_ACQ) {
  return (await mockApi.members.list(caseId)).items;
}
async function memberOf(name: string, caseId = CASE_ACQ) {
  const found = (await members(caseId)).find((m) => m.user.display_name === name);
  if (!found) throw new Error(`no member ${name}`);
  return found;
}
const v = (membershipVersion: number) => ({ membershipVersion });

beforeEach(() => resetMockState({ latencyMs: 0 }));

describe("M1 list members", () => {
  it("shows every member with role and status, emails to partners only", async () => {
    await asMaya();
    const forPartner = await members();
    expect(forPartner.map((m) => [m.user.display_name, m.role, m.status])).toEqual([
      ["Maya Sen", "partner", "active"],
      ["Arjun Rao", "editor", "active"],
      ["Nisha Verma", "editor", "active"],
      ["Kabir Das", "reviewer", "active"],
    ]);
    expect(forPartner.every((m) => typeof m.user.email === "string")).toBe(true);
    expect(forPartner.find((m) => m.user.display_name === "Kabir Das")?.via_invitation).toBe(true);
    expect(forPartner.find((m) => m.user.display_name === "Arjun Rao")?.via_invitation).toBe(false);

    await asKabir();
    const forReviewer = await members();
    expect(forReviewer).toHaveLength(4);
    expect(forReviewer.some((m) => "email" in m.user)).toBe(false);
    await asArjun();
    expect((await members()).some((m) => "email" in m.user)).toBe(false);
  });

  it("is a uniform 404 for a non-member and another firm", async () => {
    await asNisha();
    expect(await codeOf(mockApi.members.list(CASE_RES))).toMatchObject({ status: 404, code: "not_found" });
    await asLeena();
    expect(await codeOf(mockApi.members.list(CASE_ACQ))).toMatchObject({ status: 404, code: "not_found" });
  });
});

describe("M2 grant a member", () => {
  it("lets a partner add someone from the same firm", async () => {
    await asMaya();
    const added = await mockApi.members.grant(CASE_RES, { user_email: "Nisha@mehtarao.example", role: "editor" });
    expect(added).toMatchObject({ role: "editor", status: "active", membership_version: 1, via_invitation: false });
    await asNisha();
    expect((await mockApi.cases.get(CASE_RES)).data.my_role).toBe("editor");
  });

  it("refuses editors and reviewers, naming the permission", async () => {
    for (const login of [asArjun, asKabir]) {
      await login();
      expect(await codeOf(mockApi.members.grant(CASE_ACQ, { user_email: "nisha@mehtarao.example", role: "editor" }))).toMatchObject({
        status: 403,
        code: "permission_denied",
        details: { required_permission: "members.manage" },
      });
    }
  });

  it("answers 404 for an unknown email and for someone in another firm", async () => {
    await asMaya();
    for (const user_email of ["nobody@mehtarao.example", "leena@iyermenon.example"]) {
      expect(await codeOf(mockApi.members.grant(CASE_RES, { user_email, role: "reviewer" }))).toMatchObject({ status: 404, code: "not_found" });
    }
  });

  it("refuses a second membership, a guest as editor and a non-partner as partner", async () => {
    await asMaya();
    expect(await codeOf(mockApi.members.grant(CASE_ACQ, { user_email: "arjun@mehtarao.example", role: "reviewer" }))).toMatchObject({
      status: 409,
      code: "membership_exists",
    });
    expect(await codeOf(mockApi.members.grant(CASE_RES, { user_email: "kabir@reviewer.example", role: "editor" }))).toMatchObject({
      status: 422,
      code: "validation_error",
    });
    expect(await codeOf(mockApi.members.grant(CASE_RES, { user_email: "nisha@mehtarao.example", role: "partner" }))).toMatchObject({
      status: 422,
      code: "validation_error",
    });
  });
});

describe("M3 change a role or reinstate", () => {
  it("changes the role, raises the version and takes effect at once", async () => {
    await asMaya();
    const arjun = await memberOf("Arjun Rao");
    const updated = await mockApi.members.update(CASE_ACQ, arjun.id, { role: "reviewer" }, v(arjun.membership_version));
    expect(updated).toMatchObject({ role: "reviewer", membership_version: 2 });
    await asArjun();
    const detail = (await mockApi.cases.get(CASE_ACQ)).data;
    expect(detail.my_role).toBe("reviewer");
    expect(detail.my_permissions).not.toContain("doc.edit");
  });

  it("needs the current membership version", async () => {
    await asMaya();
    const arjun = await memberOf("Arjun Rao");
    expect(await codeOf(mockApi.members.update(CASE_ACQ, arjun.id, { role: "reviewer" }, v(7)))).toMatchObject({
      status: 412,
      code: "precondition_failed",
    });
    expect(
      await codeOf(mockApi.members.update(CASE_ACQ, arjun.id, { role: "reviewer" }, {} as { membershipVersion: number })),
    ).toMatchObject({ status: 428, code: "precondition_required" });
    expect((await memberOf("Arjun Rao")).role).toBe("editor");
  });

  it("keeps the last partner, and keeps guests as reviewers", async () => {
    await asMaya();
    const maya = await memberOf("Maya Sen");
    expect(await codeOf(mockApi.members.update(CASE_ACQ, maya.id, { role: "editor" }, v(1)))).toMatchObject({ status: 409, code: "last_partner" });
    const kabir = await memberOf("Kabir Das");
    expect(await codeOf(mockApi.members.update(CASE_ACQ, kabir.id, { role: "editor" }, v(1)))).toMatchObject({ status: 422, code: "validation_error" });
    const arjun = await memberOf("Arjun Rao");
    expect(await codeOf(mockApi.members.update(CASE_ACQ, arjun.id, { role: "partner" }, v(1)))).toMatchObject({ status: 422, code: "validation_error" });
  });

  it("reinstates a revoked member", async () => {
    await asMaya();
    const nisha = await memberOf("Nisha Verma");
    await mockApi.members.revoke(CASE_ACQ, nisha.id, v(1));
    const back = await mockApi.members.update(CASE_ACQ, nisha.id, { status: "active" }, v(2));
    expect(back).toMatchObject({ status: "active", role: "editor", membership_version: 3 });
    await asNisha();
    expect((await mockApi.cases.get(CASE_ACQ)).data.my_role).toBe("editor");
  });

  it("is refused for editors and reviewers", async () => {
    await asMaya();
    const nisha = await memberOf("Nisha Verma");
    for (const login of [asArjun, asKabir]) {
      await login();
      expect(await codeOf(mockApi.members.update(CASE_ACQ, nisha.id, { role: "reviewer" }, v(1)))).toMatchObject({ status: 403, code: "permission_denied" });
    }
  });
});

describe("M4 revoke membership", () => {
  it("is soft: the member stays listed as revoked and loses the case at once", async () => {
    await asMaya();
    const nisha = await memberOf("Nisha Verma");
    await mockApi.members.revoke(CASE_ACQ, nisha.id, v(nisha.membership_version));
    expect(await memberOf("Nisha Verma")).toMatchObject({ status: "revoked", membership_version: 2 });
    await asNisha();
    expect(await codeOf(mockApi.cases.get(CASE_ACQ))).toMatchObject({ status: 404, code: "not_found" });
    expect((await mockApi.auth.me()).case_memberships.some((m) => m.case_id === CASE_ACQ)).toBe(false);
  });

  it("refuses the last partner, a stale version, and people without members.manage", async () => {
    await asMaya();
    const maya = await memberOf("Maya Sen");
    const nisha = await memberOf("Nisha Verma");
    expect(await codeOf(mockApi.members.revoke(CASE_ACQ, maya.id, v(1)))).toMatchObject({ status: 409, code: "last_partner" });
    expect(await codeOf(mockApi.members.revoke(CASE_ACQ, nisha.id, v(4)))).toMatchObject({ status: 412, code: "precondition_failed" });
    expect(await codeOf(mockApi.members.revoke(CASE_ACQ, MISSING, v(1)))).toMatchObject({ status: 404, code: "not_found" });
    await asArjun();
    expect(await codeOf(mockApi.members.revoke(CASE_ACQ, nisha.id, v(1)))).toMatchObject({ status: 403, code: "permission_denied" });
    await asMaya();
    expect((await memberOf("Nisha Verma")).status).toBe("active");
  });

  it("supersedes the revoked partner's approval and returns the review to in review", async () => {
    // A second partner cannot exist in the sample firm, so the approval is placed directly.
    await asMaya();
    const state = getState();
    const review = state.reviews.find((r) => r.id === RV_2);
    if (!review) throw new Error("RV-2 missing");
    review.state = "approved";
    const template = state.approvals[0];
    if (!template) throw new Error("no approval seed");
    state.approvals.push({ ...template, id: MISSING, review_request_id: RV_2, approved_by: U_ARJUN, status: "active", status_reason: null });
    const arjun = await memberOf("Arjun Rao");
    await mockApi.members.revoke(CASE_ACQ, arjun.id, v(1));
    expect(state.approvals.find((a) => a.id === MISSING)).toMatchObject({ status: "superseded", status_reason: "access_revoked" });
    expect(review.state).toBe("in_review");
  });
});

describe("C4 case settings", () => {
  it("renames and closes with the ETag from C3, and returns a new one", async () => {
    await asMaya();
    const before = await mockApi.cases.get(CASE_ACQ);
    const after = await mockApi.cases.update(CASE_ACQ, { name: "Sahyadri share purchase", status: "closed" }, { ifMatch: before.etag });
    expect(after.data).toMatchObject({ name: "Sahyadri share purchase", status: "closed" });
    expect(after.etag).not.toBe(before.etag);
    expect((await mockApi.auth.me()).case_memberships.find((m) => m.case_id === CASE_ACQ)?.case_name).toBe("Sahyadri share purchase");
  });

  it("restricting turns AI off, and AI cannot be turned on while restricted", async () => {
    await asMaya();
    const first = await mockApi.cases.get(CASE_ACQ);
    const restricted = await mockApi.cases.update(CASE_ACQ, { restricted: true }, { ifMatch: first.etag });
    expect(restricted.data).toMatchObject({ restricted: true, ai_enabled: false });
    expect(await codeOf(mockApi.cases.update(CASE_ACQ, { ai_enabled: true }, { ifMatch: restricted.etag }))).toMatchObject({
      status: 422,
      code: "validation_error",
    });
  });

  it("needs If-Match, the current version and members.manage", async () => {
    await asMaya();
    const { etag } = await mockApi.cases.get(CASE_ACQ);
    expect(await codeOf(mockApi.cases.update(CASE_ACQ, { name: "X" }, { ifMatch: null }))).toMatchObject({ status: 428, code: "precondition_required" });
    expect(await codeOf(mockApi.cases.update(CASE_ACQ, { name: "X" }, { ifMatch: 'W/"1"' }))).toMatchObject({ status: 412, code: "precondition_failed" });
    await asArjun();
    expect(await codeOf(mockApi.cases.update(CASE_ACQ, { name: "X" }, { ifMatch: etag }))).toMatchObject({
      status: 403,
      code: "permission_denied",
      details: { required_permission: "members.manage" },
    });
    await asLeena();
    expect(await codeOf(mockApi.cases.update(CASE_ACQ, { name: "X" }, { ifMatch: etag }))).toMatchObject({ status: 404, code: "not_found" });
  });
});

describe("I1–I3 invitations", () => {
  it("lists every status and never a token", async () => {
    await asMaya();
    const { items } = await mockApi.invitations.list(CASE_ACQ);
    const status = (id: string) => items.find((i) => i.id === id)?.status;
    expect(status(INV_KABIR)).toBe("accepted");
    expect(status(INV_FRESH)).toBe("pending");
    expect(status(INV_EXPIRED)).toBe("expired");
    expect(status(INV_REVOKED)).toBe("revoked");
    expect(JSON.stringify(items)).not.toMatch(/token/);
  });

  it("creates an invitation, returns the token once, and replays the same key", async () => {
    await asMaya();
    const idempotencyKey = key();
    const body = { email: "Counsel2@Reviewer.example", case_role: "reviewer" as const, expires_in_hours: 72 };
    const created = await mockApi.invitations.create(CASE_ACQ, body, { idempotencyKey });
    expect(created.invited_email).toBe("counsel2@reviewer.example");
    expect(created.token).toMatch(/^[0-9a-f]{64}$/);
    expect(Date.parse(created.expires_at) - Date.now()).toBeGreaterThan(71 * 3_600_000);
    const replay = await mockApi.invitations.create(CASE_ACQ, body, { idempotencyKey });
    expect(replay.id).toBe(created.id);
    const listed = (await mockApi.invitations.list(CASE_ACQ)).items.filter((i) => i.invited_email === "counsel2@reviewer.example");
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ status: "pending", accepted_at: null, revoked_at: null });
    // Only a hash is kept.
    expect(JSON.stringify(getState().invitations)).not.toContain(created.token);
  });

  it("refuses an open invitation, an existing member and bad input", async () => {
    await asMaya();
    const create = (email: string, extra: object = {}) =>
      codeOf(mockApi.invitations.create(CASE_ACQ, { email, case_role: "reviewer", ...extra }, { idempotencyKey: key() }));
    expect(await create("reviewer2@reviewer.example")).toMatchObject({ status: 409, code: "invitation_open" });
    expect(await create("kabir@reviewer.example")).toMatchObject({ status: 409, code: "membership_exists" });
    expect(await create("not-an-email")).toMatchObject({ status: 422, code: "validation_error" });
    expect(await create("x@reviewer.example", { expires_in_hours: 337 })).toMatchObject({ status: 422, code: "validation_error" });
    expect(await create("x@reviewer.example", { case_role: "partner" })).toMatchObject({ status: 422, code: "validation_error" });
    // An expired or revoked invitation does not block a new one.
    expect((await mockApi.invitations.create(CASE_ACQ, { email: "late@reviewer.example", case_role: "reviewer" }, { idempotencyKey: key() })).id).toBeTruthy();
  });

  it("revokes a pending invitation but not an accepted one", async () => {
    await asMaya();
    await mockApi.invitations.revoke(CASE_ACQ, INV_FRESH);
    expect((await mockApi.invitations.list(CASE_ACQ)).items.find((i) => i.id === INV_FRESH)).toMatchObject({ status: "revoked" });
    expect(await codeOf(mockApi.invitations.revoke(CASE_ACQ, INV_KABIR))).toMatchObject({ status: 409, code: "state_transition_invalid" });
    expect(await codeOf(mockApi.invitations.revoke(CASE_ACQ, MISSING))).toMatchObject({ status: 404, code: "not_found" });
  });

  it("is closed to editors, reviewers and outsiders", async () => {
    await asArjun();
    expect(await codeOf(mockApi.invitations.list(CASE_ACQ))).toMatchObject({ status: 403, details: { required_permission: "members.manage" } });
    expect(await codeOf(mockApi.invitations.create(CASE_ACQ, { email: "a@b.example", case_role: "reviewer" }, { idempotencyKey: key() }))).toMatchObject({ status: 403 });
    await asKabir();
    expect(await codeOf(mockApi.invitations.revoke(CASE_ACQ, INV_FRESH))).toMatchObject({ status: 403, code: "permission_denied" });
    await asLeena();
    expect(await codeOf(mockApi.invitations.list(CASE_ACQ))).toMatchObject({ status: 404, code: "not_found" });
  });
});

describe("I4 redeem an invitation", () => {
  async function invite(email: string, case_role: "reviewer" | "editor" = "reviewer", caseId = CASE_ACQ) {
    await asMaya();
    const created = await mockApi.invitations.create(caseId, { email, case_role }, { idempotencyKey: key() });
    await mockApi.auth.logout();
    return created;
  }

  it("creates a guest account, a session and a reviewer membership for a new person", async () => {
    const { token, id } = await invite("priya@reviewer.example");
    const result = await mockApi.invitations.redeem({ token, new_user: { display_name: "Priya Nair", password: "long-enough-pw" } });
    expect(result).toMatchObject({ case: { id: CASE_ACQ, name: "Sahyadri acquisition" }, role: "reviewer" });
    expect(result.csrf_token).toBe(getCsrfToken());
    const me = await mockApi.auth.me();
    expect(me.user.display_name).toBe("Priya Nair");
    expect(me.firm.firm_role).toBe("guest");
    expect(me.case_memberships.map((m) => [m.case_id, m.role])).toEqual([[CASE_ACQ, "reviewer"]]);
    expect((await mockApi.cases.get(CASE_ACQ)).data.my_permissions).toEqual(["case.read", "doc.comment", "review.request_changes"]);
    // The new account signs in with its own password afterwards.
    await mockApi.auth.logout();
    await signIn("priya@reviewer.example", "long-enough-pw");
    await asMaya();
    expect((await mockApi.invitations.list(CASE_ACQ)).items.find((i) => i.id === id)?.status).toBe("accepted");
    expect((await memberOf("Priya Nair")).via_invitation).toBe(true);
  });

  it("is single use, and unknown, expired and revoked tokens all look the same", async () => {
    const { token, id } = await invite("priya@reviewer.example");
    await mockApi.invitations.redeem({ token, new_user: { display_name: "Priya Nair", password: "long-enough-pw" } });
    const gone = { status: 410, code: "invitation_unavailable" };
    expect(await codeOf(mockApi.invitations.redeem({ token }))).toMatchObject(gone);
    expect(await codeOf(mockApi.invitations.redeem({ token: "0".repeat(64) }))).toMatchObject(gone);

    const second = await invite("second@reviewer.example");
    await asMaya();
    await mockApi.invitations.revoke(CASE_ACQ, second.id);
    await mockApi.auth.logout();
    expect(await codeOf(mockApi.invitations.redeem({ token: second.token, new_user: { display_name: "S", password: "long-enough-pw" } }))).toMatchObject(gone);

    const third = await invite("third@reviewer.example");
    const record = getState().invitations.find((i) => i.id === third.id);
    if (record) record.expires_at = new Date(Date.now() - 1000).toISOString();
    expect(await codeOf(mockApi.invitations.redeem({ token: third.token, new_user: { display_name: "T", password: "long-enough-pw" } }))).toMatchObject(gone);
    expect(id).not.toBe(third.id);
  });

  it("asks an existing account to sign in, then accepts for that account only", async () => {
    await asMaya();
    const { token } = await mockApi.invitations.create(CASE_RES, { email: "nisha@mehtarao.example", case_role: "editor" }, { idempotencyKey: key() });
    await mockApi.auth.logout();
    expect(await codeOf(mockApi.invitations.redeem({ token }))).toMatchObject({ status: 409, code: "login_required" });
    await asArjun();
    expect(await codeOf(mockApi.invitations.redeem({ token }))).toMatchObject({ status: 403, code: "email_mismatch" });
    await asNisha();
    const result = await mockApi.invitations.redeem({ token });
    expect(result).toMatchObject({ case: { id: CASE_RES }, role: "editor" });
    expect(result.csrf_token ?? null).toBeNull();
    expect((await mockApi.cases.get(CASE_RES)).data.my_role).toBe("editor");
  });

  it("refuses a weak password, a missing name and an outside guest as editor", async () => {
    const { token } = await invite("priya@reviewer.example");
    expect(await codeOf(mockApi.invitations.redeem({ token, new_user: { display_name: "Priya", password: "short" } }))).toMatchObject({
      status: 422,
      code: "validation_error",
    });
    expect(await codeOf(mockApi.invitations.redeem({ token }))).toMatchObject({ status: 422, code: "validation_error" });
    // A refused attempt does not use the invitation up.
    expect((await mockApi.invitations.redeem({ token, new_user: { display_name: "Priya", password: "long-enough-pw" } })).role).toBe("reviewer");
    await mockApi.auth.logout();
    const editor = await invite("outside@reviewer.example", "editor");
    expect(await codeOf(mockApi.invitations.redeem({ token: editor.token, new_user: { display_name: "O", password: "long-enough-pw" } }))).toMatchObject({
      status: 422,
      code: "validation_error",
    });
  });
});

describe("AU1 audit log", () => {
  const list = (query?: Parameters<typeof mockApi.audit.list>[1], caseId = CASE_ACQ) => mockApi.audit.list(caseId, query);

  it("is for partners only", async () => {
    await asArjun();
    expect(await codeOf(list())).toMatchObject({ status: 403, code: "permission_denied", details: { required_permission: "audit.read" } });
    await asKabir();
    expect(await codeOf(list())).toMatchObject({ status: 403, code: "permission_denied" });
    await asLeena();
    expect(await codeOf(list())).toMatchObject({ status: 404, code: "not_found" });
  });

  it("returns newest first, one case only, with a cursor", async () => {
    await asMaya();
    const first = await list({ limit: 10 });
    expect(first.items).toHaveLength(10);
    expect(first.next_cursor).not.toBeNull();
    const times = first.items.map((e) => Date.parse(e.occurred_at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    const second = await list({ limit: 10, cursor: first.next_cursor ?? "" });
    expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
    const all = await list({ limit: 200 });
    expect(all.next_cursor).toBeNull();
    expect(all.items.every((e) => e.case_id === CASE_ACQ)).toBe(true);
    expect((await list({ limit: 200 }, CASE_RES)).items.every((e) => e.case_id === CASE_RES)).toBe(true);
  });

  it("filters by action prefix, outcome, person, entity and date range", async () => {
    await asMaya();
    const all = (await list({ limit: 200 })).items;
    const reviews = (await list({ action: "review.", limit: 200 })).items;
    expect(reviews.length).toBeGreaterThan(0);
    expect(reviews.every((e) => e.action.startsWith("review."))).toBe(true);
    const denied = (await list({ outcome: "denied", limit: 200 })).items;
    expect(denied.map((e) => e.details["required_permission"]).sort()).toEqual(["doc.edit", "review.approve"]);
    const kabir = (await list({ actor_id: U_KABIR, limit: 200 })).items;
    expect(kabir.length).toBeGreaterThan(0);
    expect(kabir.every((e) => e.actor.kind === "user" && e.actor.user.id === U_KABIR)).toBe(true);
    const merged = (await list({ entity_type: "review_request", action: "merge.executed" })).items;
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ document_id: DOC_AGR, branch_id: BR_ARJUN, outcome: "success" });
    const day = (await list({ from: "2026-06-22T00:00:00Z", to: "2026-06-22T23:59:59Z", limit: 200 })).items;
    expect(day.length).toBeGreaterThan(0);
    expect(day.length).toBeLessThan(all.length);
    expect(day.every((e) => e.occurred_at.startsWith("2026-06-22"))).toBe(true);
    expect(all.some((e) => e.actor.kind === "system")).toBe(true);
    expect(await codeOf(list({ from: "yesterday" }))).toMatchObject({ status: 422, code: "validation_error" });
  });

  it("records member, invitation and case changes, and refused attempts", async () => {
    await asMaya();
    const nisha = await memberOf("Nisha Verma");
    await mockApi.members.update(CASE_ACQ, nisha.id, { role: "reviewer" }, v(1));
    await mockApi.members.revoke(CASE_ACQ, nisha.id, v(2));
    const created = await mockApi.invitations.create(CASE_ACQ, { email: "x@reviewer.example", case_role: "reviewer" }, { idempotencyKey: key() });
    const { etag } = await mockApi.cases.get(CASE_ACQ);
    await mockApi.cases.update(CASE_ACQ, { name: "Renamed matter" }, { ifMatch: etag });
    await asKabir();
    await codeOf(mockApi.members.revoke(CASE_ACQ, nisha.id, v(3)));
    await asMaya();
    const recent = (await list({ limit: 5 })).items;
    expect(recent.map((e) => [e.action, e.outcome])).toEqual([
      ["access.member_revoked", "denied"],
      ["case.updated", "success"],
      ["access.invitation_created", "success"],
      ["access.member_revoked", "success"],
      ["access.member_role_changed", "success"],
    ]);
    const text = JSON.stringify(recent);
    // Details carry IDs, versions and reason codes: no token, name or email.
    expect(text).not.toContain(created.token);
    expect(text).not.toContain("Renamed matter");
    expect(recent[0]?.details).toEqual({ reason: "permission_denied", required_permission: "members.manage" });
  });

  it("records actions from the earlier stages", async () => {
    await asMaya();
    await mockApi.evidence.extract(CASE_ACQ, "019b3c00-0000-7000-8000-000000000102");
    const latest = (await list({ limit: 1 })).items[0];
    expect(latest).toMatchObject({ action: "evidence.extracted", outcome: "success", entity_type: "source_file" });
    expect(latest?.actor).toMatchObject({ kind: "user", user: { display_name: "Maya Sen" } });
  });

  it("has no way to change or remove a record", () => {
    expect(Object.keys(mockApi.audit)).toEqual(["list"]);
  });
});

describe("other firm", () => {
  it("cannot reach members, invitations or audit of a case it does not hold", async () => {
    await asMaya();
    for (const call of [mockApi.members.list(CASE_MAL), mockApi.invitations.list(CASE_MAL), mockApi.audit.list(CASE_MAL)]) {
      expect(await codeOf(call)).toMatchObject({ status: 404, code: "not_found" });
    }
  });
});
