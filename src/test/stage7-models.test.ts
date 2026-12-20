// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import type { AuditEvent, Invitation, Member } from "@/lib/api/types";
import { actionLabel, auditQuery, eventTitle, dateRangeProblem, detailRows, hasFilters, linkFor, outcomeTone, summaryLine } from "@/features/audit/model";
import { filterInvitations, invitationCounts, invitationErrorText, inviteLink, isEmail, memberErrorText, splitMembers } from "@/features/members/model";
import { destinationFor, filterNotifications, unreadCount, withAllRead, withRead } from "@/features/notifications/model";
import { resetSampleNotifications, sampleNotifications } from "@/lib/mock/notifications";
import { CASE_ACQ, DOC_AGR, RV_2, U_ARJUN, U_KABIR, U_LEENA, U_MAYA, U_NISHA } from "@/lib/mock/fixtures";
import { breadcrumbsFor, pathFor } from "@/lib/nav";

const member = (name: string, role: Member["role"], status: Member["status"] = "active"): Member => ({
  id: name,
  user: { id: name, display_name: name },
  role,
  status,
  membership_version: 1,
  via_invitation: false,
});

const invitation = (status: Invitation["status"]): Invitation => ({
  id: status,
  invited_email: `${status}@x.example`,
  case_role: "reviewer",
  status,
  expires_at: "2026-06-20T00:00:00Z",
  accepted_at: null,
  revoked_at: null,
});

const event = (patch: Partial<AuditEvent>): AuditEvent => ({
  id: "e1",
  occurred_at: "2026-06-22T07:00:00Z",
  actor: { kind: "system" },
  case_id: "case",
  action: "merge.executed",
  outcome: "success",
  entity_type: "review_request",
  entity_id: "rv",
  document_id: "doc",
  branch_id: null,
  revision_id: null,
  details: {},
  ...patch,
});

const apiError = (status: number, code: string, details: Record<string, unknown> = {}) => new ApiError({ status, code, details });

describe("members model", () => {
  it("lists active members by role then name, and former members apart", () => {
    const { active, revoked } = splitMembers([
      member("Zed", "reviewer"),
      member("Bea", "editor"),
      member("Ann", "editor"),
      member("Old", "partner", "revoked"),
      member("Pat", "partner"),
    ]);
    expect(active.map((m) => m.user.display_name)).toEqual(["Pat", "Ann", "Bea", "Zed"]);
    expect(revoked.map((m) => m.user.display_name)).toEqual(["Old"]);
  });

  it("counts and filters invitations by status", () => {
    const all = [invitation("pending"), invitation("pending"), invitation("accepted"), invitation("expired"), invitation("revoked")];
    expect(invitationCounts(all)).toEqual({ pending: 2, accepted: 1, expired: 1, revoked: 1 });
    expect(filterInvitations(all, "pending")).toHaveLength(2);
    expect(filterInvitations(all, undefined)).toHaveLength(5);
    expect(invitationCounts([])).toEqual({ pending: 0, accepted: 0, expired: 0, revoked: 0 });
  });

  it("builds the one-time link and checks email addresses", () => {
    expect(inviteLink("https://vaidh.example/", "ab+c")).toBe("https://vaidh.example/invite?token=ab%2Bc");
    expect(isEmail(" kabir@reviewer.example ")).toBe(true);
    expect(isEmail("kabir@reviewer")).toBe(false);
    expect(isEmail("")).toBe(false);
  });

  it("explains each refusal in plain words", () => {
    expect(memberErrorText(apiError(404, "not_found"), "add")).toMatch(/send an invitation/);
    expect(memberErrorText(apiError(409, "last_partner"), "revoke")).toMatch(/at least one partner/);
    expect(memberErrorText(apiError(412, "precondition_failed"), "role")).toMatch(/changed by someone else/);
    expect(memberErrorText(apiError(422, "validation_error", { reason: "guest_reviewer_only" }), "role")).toMatch(/guest can only be a reviewer/);
    expect(memberErrorText(apiError(422, "validation_error", { reason: "firm_partner_required" }), "role")).toMatch(/partner of the firm/);
    expect(invitationErrorText(apiError(409, "invitation_open"))).toMatch(/already pending/);
    expect(invitationErrorText(apiError(409, "state_transition_invalid"))).toMatch(/already been accepted/);
  });
});

describe("audit model", () => {
  it("names known actions and still shows unknown ones", () => {
    expect(actionLabel("merge.executed")).toBe("Merge completed");
    expect(actionLabel("access.member_revoked")).toBe("Member access removed");
    expect(actionLabel("ai.reply_discarded")).toBe("Ai reply discarded");
    // A refused attempt is never worded as if it had happened.
    expect(eventTitle({ action: "revision.save", outcome: "success" })).toBe("Version saved");
    expect(eventTitle({ action: "revision.save", outcome: "denied" })).toBe("Attempted: revision save");
  });

  it("turns filters into the AU1 query, with whole local days", () => {
    const query = auditQuery({ action: "review.", outcome: "denied", actor: "u1", from: "2026-06-21", to: "2026-06-22" }, "25");
    expect(query).toMatchObject({ limit: 25, cursor: "25", action: "review.", outcome: "denied", actor_id: "u1" });
    expect(new Date(query.from ?? "").getTime()).toBe(new Date("2026-06-21T00:00:00.000").getTime());
    expect(new Date(query.to ?? "").getTime()).toBe(new Date("2026-06-22T23:59:59.999").getTime());
    expect(auditQuery({})).toEqual({ limit: 25 });
    expect(auditQuery({ from: "junk" })).toEqual({ limit: 25 });
  });

  it("flags a reversed date range and knows when filters are set", () => {
    expect(dateRangeProblem({ from: "2026-06-22", to: "2026-06-21" })).toMatch(/after the end date/);
    expect(dateRangeProblem({ from: "2026-06-21", to: "2026-06-22" })).toBeNull();
    expect(hasFilters({})).toBe(false);
    expect(hasFilters({ actor: "u1" })).toBe(true);
  });

  it("summarises refusals, state moves and role changes", () => {
    expect(summaryLine(event({ outcome: "denied", details: { reason: "permission_denied", required_permission: "doc.edit" } }))).toBe(
      "Needed permission doc.edit",
    );
    expect(summaryLine(event({ details: { from: "in_review", to: "approved" } }))).toBe("In review → Approved");
    expect(summaryLine(event({ details: { from_role: "editor", to_role: "reviewer" } }))).toBe("Editor → Reviewer");
    expect(summaryLine(event({ details: {} }))).toBeNull();
    expect(outcomeTone("denied")).toBe("danger");
    expect(outcomeTone("success")).toBe("success");
  });

  it("lists details without empty values and links to what an event is about", () => {
    expect(detailRows({ revision_no: 3, cause: null, kind: "checkpoint", flags: { a: 1 } })).toEqual([
      { key: "revision_no", label: "Revision no", value: "3" },
      { key: "kind", label: "Kind", value: "checkpoint" },
      { key: "flags", label: "Flags", value: '{"a":1}' },
    ]);
    expect(linkFor(event({}))).toEqual({ dest: { to: "review", caseId: "case", docId: "doc", reviewId: "rv" }, label: "Open review" });
    expect(linkFor(event({ entity_type: "source_file", entity_id: "sf", document_id: null }))?.dest).toEqual({ to: "source", caseId: "case", fileId: "sf" });
    expect(linkFor(event({ entity_type: "revision", entity_id: "r3", revision_id: "r3", branch_id: "br" }))?.dest).toEqual({
      to: "history",
      caseId: "case",
      docId: "doc",
      rev: "r3",
      branch: "br",
    });
    expect(linkFor(event({ entity_type: "invitation", entity_id: "inv", document_id: null }))?.dest).toEqual({ to: "case", caseId: "case", tab: "members" });
    expect(linkFor(event({ entity_type: "case", entity_id: "case", document_id: null }))).toBeNull();
  });
});

describe("notifications", () => {
  beforeEach(() => resetSampleNotifications({ latencyMs: 0 }));

  it("gives each person only their own, newest first", async () => {
    const maya = await sampleNotifications.list(U_MAYA);
    expect(maya.length).toBe(5);
    expect(unreadCount(maya)).toBe(2);
    const times = maya.map((n) => Date.parse(n.created_at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(maya.every((n) => Date.parse(n.created_at) < Date.now())).toBe(true);
    expect(unreadCount(await sampleNotifications.list(U_ARJUN))).toBe(2);
    expect(unreadCount(await sampleNotifications.list(U_NISHA))).toBe(1);
    expect(unreadCount(await sampleNotifications.list(U_KABIR))).toBe(2);
    expect(await sampleNotifications.list(U_LEENA)).toEqual([]);
  });

  it("marks one as read, then all, for that person only", async () => {
    const [first] = filterNotifications(await sampleNotifications.list(U_MAYA), "unread");
    if (!first) throw new Error("expected an unread notification");
    await sampleNotifications.markRead(U_MAYA, first.id);
    expect(unreadCount(await sampleNotifications.list(U_MAYA))).toBe(1);
    // Someone else cannot mark Maya's notification.
    const [arjunFirst] = filterNotifications(await sampleNotifications.list(U_ARJUN), "unread");
    await sampleNotifications.markRead(U_MAYA, arjunFirst?.id ?? "");
    expect(unreadCount(await sampleNotifications.list(U_ARJUN))).toBe(2);
    await sampleNotifications.markAllRead(U_MAYA);
    expect(unreadCount(await sampleNotifications.list(U_MAYA))).toBe(0);
    expect(unreadCount(await sampleNotifications.list(U_ARJUN))).toBe(2);
  });

  it("filters, and updates read marks without touching the others", async () => {
    const items = await sampleNotifications.list(U_MAYA);
    expect(filterNotifications(items, "all")).toHaveLength(5);
    expect(filterNotifications(items, "unread")).toHaveLength(2);
    const unread = items.find((n) => !n.read);
    expect(unreadCount(withRead(items, unread?.id ?? ""))).toBe(1);
    expect(unreadCount(withAllRead(items))).toBe(0);
    expect(unreadCount(items)).toBe(2);
    expect(filterNotifications(withAllRead(items), "unread")).toEqual([]);
  });

  it("leads to the review, draft, evidence value, members or case it is about", () => {
    expect(destinationFor({ type: "review", caseId: CASE_ACQ, documentId: DOC_AGR, reviewId: RV_2 })).toEqual({
      dest: { to: "review", caseId: CASE_ACQ, docId: DOC_AGR, reviewId: RV_2 },
      label: "Open review",
    });
    expect(destinationFor({ type: "document", caseId: "c", documentId: "d", branchId: "b" })?.dest).toEqual({ to: "document", caseId: "c", docId: "d", branch: "b" });
    expect(destinationFor({ type: "evidence", caseId: "c", entryId: "e" })?.dest).toEqual({ to: "evidence", caseId: "c", entry: "e" });
    expect(destinationFor({ type: "members", caseId: "c" })?.dest).toEqual({ to: "case", caseId: "c", tab: "members" });
    expect(destinationFor({ type: "case", caseId: "c" })?.dest).toEqual({ to: "case", caseId: "c", tab: "workspace" });
    expect(destinationFor(null)).toBeNull();
  });
});

describe("navigation", () => {
  const cases = [{ case_id: "c1", case_name: "Sahyadri acquisition" }];

  it("gives the new pages their own paths", () => {
    expect(pathFor({ to: "notifications" })).toBe("/notifications");
    expect(pathFor({ to: "settings" })).toBe("/settings");
    expect(pathFor({ to: "case", caseId: "c1", tab: "assistant" })).toBe("/cases/c1/assistant");
    expect(pathFor({ to: "case", caseId: "c1", tab: "settings" })).not.toBe(pathFor({ to: "settings" }));
  });

  it("builds a trail from firm level to the section", () => {
    const labels = (path: string) => breadcrumbsFor(path, cases).map((crumb) => crumb.label);
    expect(labels("/dashboard")).toEqual(["Cases"]);
    expect(labels("/notifications")).toEqual(["Notifications"]);
    expect(labels("/settings")).toEqual(["Settings"]);
    expect(labels("/cases/c1/members")).toEqual(["Cases", "Sahyadri acquisition", "Members"]);
    expect(labels("/cases/c1/audit")).toEqual(["Cases", "Sahyadri acquisition", "Audit"]);
    expect(labels("/cases/c1/assistant")).toEqual(["Cases", "Sahyadri acquisition", "AI assistant"]);
    expect(labels("/cases/c1/documents/d1")).toEqual(["Cases", "Sahyadri acquisition", "Workspace", "Draft"]);
    expect(labels("/cases/c1/documents/d1/history")).toEqual(["Cases", "Sahyadri acquisition", "Workspace", "Draft", "Version history"]);
    expect(labels("/cases/c1/documents/d1/reviews/r1")).toEqual(["Cases", "Sahyadri acquisition", "Reviews", "Review"]);
    expect(labels("/cases/c1/sources/f1")).toEqual(["Cases", "Sahyadri acquisition", "Workspace", "Source file"]);
  });

  it("never names a case the reader is not a member of", () => {
    expect(breadcrumbsFor("/cases/other/members", cases).map((crumb) => crumb.label)).toEqual(["Cases", "Not found"]);
  });

  it("links every crumb except the current page", () => {
    const trail = breadcrumbsFor("/cases/c1/documents/d1/history", cases);
    expect(trail.at(-1)?.dest).toBeUndefined();
    expect(trail.slice(0, -1).every((crumb) => crumb.dest !== undefined)).toBe(true);
  });
});
