import { afterEach, describe, expect, it, vi } from "vitest";
import { setCsrfToken } from "@/lib/api/csrf";
import { ApiError } from "@/lib/api/errors";
import { realEvidenceApi } from "@/lib/api/real/evidence";
import { realReviewsApi } from "@/lib/api/real/reviews";

/**
 * The real services against a stubbed fetch: these check that each call uses the path,
 * method, headers and body of the FastAPI routers (files/evidence_service.py and
 * merge/router.py). They do not talk to a backend.
 */
const CASE = "11111111-1111-4111-8111-111111111111";
const DOC = "22222222-2222-4222-8222-222222222222";
const REVIEW = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";
const REF = { caseId: CASE, documentId: DOC, reviewId: REVIEW };
const RV = `/api/v1/cases/${CASE}/documents/${DOC}/reviews/${REVIEW}`;

function stub(status = 200, body: unknown = {}, headers: Record<string, string> = {}) {
  const mock = vi.fn(async () => new Response(JSON.stringify(body), { status, headers }));
  vi.stubGlobal("fetch", mock);
  setCsrfToken("csrf-1");
  return () => {
    const call = mock.mock.calls.at(-1) as unknown as [string, RequestInit] | undefined;
    if (!call) throw new Error("fetch was not called");
    const headersSent = call[1].headers as Headers;
    return {
      url: call[0],
      method: call[1].method,
      body: typeof call[1].body === "string" ? (JSON.parse(call[1].body) as unknown) : undefined,
      csrf: headersSent.get("X-CSRF-Token"),
      key: headersSent.get("Idempotency-Key"),
      credentials: call[1].credentials,
    };
  };
}

describe("real evidence service (E1–E5)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setCsrfToken(null);
  });

  it("uses the evidence router's paths, methods and headers", async () => {
    const last = stub();
    await realEvidenceApi.table(CASE);
    expect(last()).toMatchObject({ url: `/api/v1/cases/${CASE}/evidence`, method: "GET", csrf: null, credentials: "include" });

    await realEvidenceApi.extract(CASE, OTHER);
    expect(last()).toMatchObject({ url: `/api/v1/cases/${CASE}/evidence/extract`, method: "POST", body: { source_file_id: OTHER }, csrf: "csrf-1", key: null });

    const body = { field_key: "notice_period" as const, value: { state: "unknown" as const, unknown_reason: "stated_undecided" as const }, display_text: "Unknown (not agreed)", note: "n", supersedes_entry_id: null };
    await realEvidenceApi.correct(CASE, body, { idempotencyKey: "k-1" });
    expect(last()).toMatchObject({ url: `/api/v1/cases/${CASE}/evidence/corrections`, method: "POST", body, key: "k-1", csrf: "csrf-1" });

    await realEvidenceApi.approve(CASE, OTHER);
    expect(last()).toMatchObject({ url: `/api/v1/cases/${CASE}/evidence/entries/${OTHER}/approve`, method: "POST", body: undefined, csrf: "csrf-1" });
    await realEvidenceApi.revokeApproval(CASE, OTHER);
    expect(last()).toMatchObject({ url: `/api/v1/cases/${CASE}/evidence/entries/${OTHER}/revoke-approval`, method: "POST" });
  });

  it("turns the backend's error envelope into the named permission", async () => {
    stub(403, { error: { code: "permission_denied", message: "You do not have permission to perform this action.", request_id: "r-1", details: { required_permission: "evidence.approve" } } });
    const error = await realEvidenceApi.approve(CASE, OTHER).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 403, code: "permission_denied", requiredPermission: "evidence.approve", requestId: "r-1" });
  });
});

describe("real review service (X2–X4, V1–V9)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setCsrfToken(null);
  });

  it("uses the merge router's paths, methods and headers", async () => {
    const last = stub();
    const create = { title: "t", description: "", target_branch_id: OTHER, source_branch_id: DOC };
    await realReviewsApi.create(CASE, DOC, create, { idempotencyKey: "k-1" });
    expect(last()).toMatchObject({ url: `/api/v1/cases/${CASE}/documents/${DOC}/reviews`, method: "POST", body: create, key: "k-1" });

    await realReviewsApi.list(CASE, DOC, { state: "in_review", branch_id: OTHER });
    expect(last()).toMatchObject({ url: `/api/v1/cases/${CASE}/documents/${DOC}/reviews?state=in_review&branch_id=${OTHER}`, method: "GET" });

    await realReviewsApi.createPreview(REF, { expected_target_head_version: 2 });
    expect(last()).toMatchObject({ url: `${RV}/previews`, method: "POST", body: { expected_target_head_version: 2 }, key: null, csrf: "csrf-1" });
    await realReviewsApi.preview(REF, OTHER);
    expect(last()).toMatchObject({ url: `${RV}/previews/${OTHER}`, method: "GET" });

    const resolutions = { expected_resolution_version: 0, resolutions: [{ conflict_id: OTHER, choice: "take_right" as const, reason: "r" }] };
    await realReviewsApi.resolve(REF, OTHER, resolutions, { idempotencyKey: "k-2" });
    expect(last()).toMatchObject({ url: `${RV}/previews/${OTHER}/resolutions`, method: "PUT", body: resolutions, key: "k-2" });

    await realReviewsApi.submit(REF, { expected_state_version: 1, note: "Ready" });
    expect(last()).toMatchObject({ url: `${RV}/submit`, method: "POST", body: { expected_state_version: 1, note: "Ready" } });
    await realReviewsApi.requestChanges(REF, { expected_state_version: 2, reason: "why" });
    expect(last()).toMatchObject({ url: `${RV}/request-changes`, method: "POST", body: { expected_state_version: 2, reason: "why" } });

    const approval = { expected_state_version: 2, preview_id: OTHER, resolution_version: 1, left_revision_id: DOC, right_revision_id: CASE, base_revision_id: REVIEW, result_hash: "a".repeat(64) };
    await realReviewsApi.approve(REF, approval, { idempotencyKey: "k-3" });
    expect(last()).toMatchObject({ url: `${RV}/approvals`, method: "POST", body: approval, key: "k-3" });
    await realReviewsApi.revokeApproval(REF, OTHER, { expected_state_version: 3, reason: "x" });
    expect(last()).toMatchObject({ url: `${RV}/approvals/${OTHER}/revoke`, method: "POST", body: { expected_state_version: 3, reason: "x" } });

    const merge = { approval_id: OTHER, expected_state_version: 3, expected_target_head_version: 2, expected_source_head_version: 3 };
    await realReviewsApi.merge(REF, merge, { idempotencyKey: "k-4" });
    expect(last()).toMatchObject({ url: `${RV}/merge`, method: "POST", body: merge, key: "k-4", csrf: "csrf-1" });
    await realReviewsApi.history(REF);
    expect(last()).toMatchObject({ url: `${RV}/history`, method: "GET" });
  });

  it("returns the review with its ETag, and carries a stale approval's details", async () => {
    stub(200, { review: { id: REVIEW }, approvals: [], current_preview_id: null }, { ETag: '"4"' });
    expect(await realReviewsApi.get(REF)).toEqual({ data: { review: { id: REVIEW }, approvals: [], current_preview_id: null }, etag: '"4"' });

    stub(409, { error: { code: "stale_approval", message: "The reviewed content no longer matches the branches.", request_id: "r-2", details: { mismatches: ["right_head_changed"], current: { preview_id: OTHER } } } });
    const error = await realReviewsApi.merge(REF, { approval_id: OTHER, expected_state_version: 3, expected_target_head_version: 2, expected_source_head_version: 3 }, { idempotencyKey: "k" }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ status: 409, code: "stale_approval", details: { mismatches: ["right_head_changed"] } });
  });
});
