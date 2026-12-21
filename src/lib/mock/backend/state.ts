/**
 * In-memory state of the mock server. Created lazily on first use (in the browser),
 * so nothing random or stateful runs at module scope.
 */
import { getCsrfToken, setCsrfToken } from "@/lib/api/csrf";
import { ApiError } from "@/lib/api/errors";
import { notifyUnauthenticated } from "@/lib/api/http";
import type { Uuid } from "@/lib/api/types";
import { uuid } from "@/lib/ids";
import {
  auditSeeds,
  invitationSeeds,
  FIRM_A,
  type AuditRecord,
  type InvitationRecord,
  cases as seedCases,
  branchSeeds,
  documentSeeds,
  editOpSeeds,
  commentSeeds,
  approvalSeeds,
  correctionSeeds,
  extractionSeeds,
  previewSeeds,
  reviewEventSeeds,
  reviewSeeds,
  type ApprovalRecord,
  type EvidenceRecord,
  type PreviewRecord,
  type ReviewEventRecord,
  type ReviewRecord,
  type CommentRecord,
  revisionSeeds,
  firms,
  memberships as seedMemberships,
  sourceSeeds,
  users,
  type BranchRecord,
  type CaseRecord,
  type EditOpRecord,
  type RevisionRecord,
  type DocumentRecord,
  type FirmRecord,
  type MembershipRecord,
  type SourceSeed,
  type UserRecord,
} from "../fixtures";
import { EXTRACTOR_VERSION, extractEvidence } from "./extractor";

/** Stands in for the HttpOnly session cookie: holds a user id only, never a token. */
const SESSION_KEY = "vaidh.mock.session";

/** One stored file version. Bytes, size and hash are filled in when files are first read. */
export interface SourceRecord extends SourceSeed {
  size_bytes: number;
  sha256: string;
  bytes: Uint8Array | null;
}

export interface MockState {
  firms: FirmRecord[];
  users: UserRecord[];
  /** Passwords of accounts created by redeeming an invitation; everyone else uses the sample password. */
  passwords: Map<Uuid, string>;
  invitations: InvitationRecord[];
  /** Append-only. */
  audit: AuditRecord[];
  cases: CaseRecord[];
  memberships: MembershipRecord[];
  sources: SourceRecord[];
  documents: DocumentRecord[];
  revisions: RevisionRecord[];
  branches: BranchRecord[];
  editOps: EditOpRecord[];
  comments: CommentRecord[];
  evidence: EvidenceRecord[];
  reviews: ReviewRecord[];
  previews: PreviewRecord[];
  approvals: ApprovalRecord[];
  reviewEvents: ReviewEventRecord[];
  /** Idempotency-Key replays: user + key → request fingerprint and stored result. */
  idempotency: Map<string, { fingerprint: string; result: Promise<unknown> }>;
  filesReady: Promise<void> | null;
  csrfToken: string | null;
  /** Used when sessionStorage is unavailable (tests). */
  memorySession: Uuid | null;
}

/** The extractions already run in the sample case, plus the seeded correction, oldest first. */
function seedEvidence(): EvidenceRecord[] {
  const extracted = extractionSeeds.flatMap((seed) => {
    const source = sourceSeeds.find((file) => file.id === seed.source_file_id);
    if (!source) return [];
    return extractEvidence(source.blocks).map(
      (candidate): EvidenceRecord => ({
        ...candidate,
        id: seed.ids[candidate.field_key],
        case_id: source.case_id,
        kind: "extracted",
        source_file_id: source.id,
        extractor_version: EXTRACTOR_VERSION,
        note: null,
        created_by: seed.created_by,
        supersedes_entry_id: null,
        approved_by: null,
        approved_at: null,
        approval_revoked_at: null,
        approval_revoked_by: null,
        created_at: seed.created_at,
      }),
    );
  });
  return [...extracted, ...correctionSeeds.map((record) => ({ ...record }))];
}

let state: MockState | null = null;
let latencyMs = 280;

export function getState(): MockState {
  if (state) return state;
  const invitations = invitationSeeds(FIRM_A, Date.now());
  state = {
    firms: firms.map((f) => ({ ...f })),
    users: users.map((u) => ({ ...u })),
    passwords: new Map(),
    invitations,
    audit: auditSeeds(invitations),
    cases: seedCases.map((c) => ({ ...c })),
    memberships: seedMemberships.map((m) => ({ ...m })),
    sources: sourceSeeds.map((seed) => ({ ...seed, size_bytes: 0, sha256: "", bytes: null })),
    documents: documentSeeds.map((d) => ({ ...d })),
    revisions: revisionSeeds.map((r) => ({ ...r })),
    branches: branchSeeds.map((b) => ({ ...b })),
    editOps: editOpSeeds.map((o) => ({ ...o })),
    comments: commentSeeds.map((c) => ({ ...c })),
    evidence: seedEvidence(),
    reviews: reviewSeeds.map((r) => ({ ...r })),
    previews: previewSeeds.map((p) => ({ ...p, resolutions: { ...p.resolutions } })),
    approvals: approvalSeeds.map((a) => ({ ...a })),
    reviewEvents: reviewEventSeeds.map((e) => ({ ...e })),
    idempotency: new Map(),
    filesReady: null,
    csrfToken: null,
    memorySession: null,
  };
  return state;
}

/** Tests: start from the seed again. */
export function resetMockState(options: { latencyMs?: number } = {}): void {
  state = null;
  setCsrfToken(null);
  if (options.latencyMs !== undefined) latencyMs = options.latencyMs;
  try {
    globalThis.sessionStorage?.removeItem(SESSION_KEY);
  } catch {
    // storage unavailable
  }
}

/**
 * Mock only. The sample records are dated June 2026, in the past, so a record created now
 * always sorts after them. Two records made in the same millisecond still get distinct,
 * increasing timestamps.
 */
let lastStamp = 0;

export function mockNow(): string {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return new Date(lastStamp).toISOString();
}

export function delay(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    // No connection: fail as a real request would, so offline behaviour can be seen on sample data.
    if (globalThis.navigator?.onLine === false) {
      reject(new ApiError({ status: 0, code: "network_error", requestId: uuid() }));
      return;
    }
    const timer = setTimeout(resolve, latencyMs);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    });
  });
}

export function fail(
  status: number,
  code: string,
  message: string,
  details: Record<string, unknown> = {},
): never {
  throw new ApiError({ status, code, message, requestId: uuid(), details });
}

function readSession(): Uuid | null {
  const s = getState();
  try {
    return globalThis.sessionStorage?.getItem(SESSION_KEY) ?? s.memorySession;
  } catch {
    return s.memorySession;
  }
}

export function writeSession(userId: Uuid | null): void {
  const s = getState();
  s.memorySession = userId;
  try {
    if (userId) globalThis.sessionStorage?.setItem(SESSION_KEY, userId);
    else globalThis.sessionStorage?.removeItem(SESSION_KEY);
  } catch {
    // storage unavailable
  }
}

/** The session's user, or null when nobody is signed in (I4 accepts both). */
export function currentUser(): UserRecord | null {
  const userId = readSession();
  return (userId ? getState().users.find((u) => u.id === userId && u.status === "active") : undefined) ?? null;
}

/** 401 unauthenticated when there is no session, as every authenticated endpoint does. */
export function requireUser(): UserRecord {
  const userId = readSession();
  const user = userId
    ? getState().users.find((u) => u.id === userId && u.status === "active")
    : undefined;
  if (!user) {
    notifyUnauthenticated();
    fail(401, "unauthenticated", "No active session.");
  }
  return user;
}

/** §1.2: every POST/PUT/PATCH/DELETE must carry the token from login or GET /auth/me. */
export function requireCsrf(): void {
  const expected = getState().csrfToken;
  if (!expected || getCsrfToken() !== expected) {
    fail(403, "csrf_invalid", "CSRF token missing or wrong.");
  }
}

export function issueCsrf(): string {
  const s = getState();
  s.csrfToken ??= `mock-csrf-${uuid()}`;
  return s.csrfToken;
}

export function clearCsrf(): void {
  getState().csrfToken = null;
}

export function firmOf(user: UserRecord): FirmRecord {
  const firm = getState().firms.find((f) => f.id === user.firm_id);
  if (!firm) fail(500, "internal_error", "Firm missing.");
  return firm;
}

export function activeMembership(userId: Uuid, caseId: Uuid): MembershipRecord | undefined {
  return getState().memberships.find(
    (m) => m.user_id === userId && m.case_id === caseId && m.status === "active",
  );
}
