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
  cases as seedCases,
  branchSeeds,
  documentSeeds,
  editOpSeeds,
  commentSeeds,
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

/** Stands in for the HttpOnly session cookie: holds a user id only, never a token. */
const SESSION_KEY = "vaidh.mock.session";

/** One stored file version. Bytes, size and hash are filled in when files are first read. */
export interface SourceRecord extends SourceSeed {
  size_bytes: number;
  sha256: string;
  bytes: Uint8Array | null;
}

export interface MockState {
  firms: readonly FirmRecord[];
  users: readonly UserRecord[];
  cases: CaseRecord[];
  memberships: MembershipRecord[];
  sources: SourceRecord[];
  documents: DocumentRecord[];
  revisions: RevisionRecord[];
  branches: BranchRecord[];
  editOps: EditOpRecord[];
  comments: CommentRecord[];
  /** Idempotency-Key replays: user + key → request fingerprint and stored result. */
  idempotency: Map<string, { fingerprint: string; result: Promise<unknown> }>;
  filesReady: Promise<void> | null;
  csrfToken: string | null;
  /** Used when sessionStorage is unavailable (tests). */
  memorySession: Uuid | null;
}

let state: MockState | null = null;
let latencyMs = 280;

export function getState(): MockState {
  state ??= {
    firms,
    users,
    cases: seedCases.map((c) => ({ ...c })),
    memberships: seedMemberships.map((m) => ({ ...m })),
    sources: sourceSeeds.map((seed) => ({ ...seed, size_bytes: 0, sha256: "", bytes: null })),
    documents: documentSeeds.map((d) => ({ ...d })),
    revisions: revisionSeeds.map((r) => ({ ...r })),
    branches: branchSeeds.map((b) => ({ ...b })),
    editOps: editOpSeeds.map((o) => ({ ...o })),
    comments: commentSeeds.map((c) => ({ ...c })),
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
  clockStartedAt = null;
  setCsrfToken(null);
  if (options.latencyMs !== undefined) latencyMs = options.latencyMs;
  try {
    globalThis.sessionStorage?.removeItem(SESSION_KEY);
  } catch {
    // storage unavailable
  }
}

/**
 * Mock only. The sample records are dated June 2027 (the case story in the schema), so new
 * records are stamped after them; otherwise a new reply would sort above the comment it answers.
 */
const SAMPLE_CLOCK_START = Date.parse("2027-06-23T07:00:00Z");
let clockStartedAt: number | null = null;

export function mockNow(): string {
  const real = Date.now();
  clockStartedAt ??= real;
  return new Date(Math.max(real, SAMPLE_CLOCK_START + (real - clockStartedAt))).toISOString();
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
