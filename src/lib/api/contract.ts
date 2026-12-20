/**
 * VaidhApi: one method per REST endpoint, grouped as in API contracts §4.
 * Both implementations (real/ and lib/mock/backend) satisfy this interface, and the
 * rest of the app depends on nothing else.
 *
 * Built so far (Stage 1): A1–A3, C1–C3, H1. Each later stage adds its group here
 * before any screen uses it. No method may exist without an endpoint in the contracts.
 */
import type {
  CaseDetail,
  CaseListQuery,
  CaseSummary,
  CreateCaseRequest,
  CreateCaseResponse,
  HealthResponse,
  LoginRequest,
  LoginResponse,
  MeResponse,
  Page,
  Uuid,
} from "./types";

export interface CallOptions {
  signal?: AbortSignal;
}

/** A resource read together with the ETag to send back as If-Match. */
export interface WithEtag<T> {
  data: T;
  etag: string | null;
}

export interface AuthApi {
  /** A1 · POST /auth/login */
  login(body: LoginRequest, options?: CallOptions): Promise<LoginResponse>;
  /** A2 · POST /auth/logout */
  logout(options?: CallOptions): Promise<void>;
  /** A3 · GET /auth/me */
  me(options?: CallOptions): Promise<MeResponse>;
}

export interface CasesApi {
  /** C1 · GET /cases */
  list(query?: CaseListQuery, options?: CallOptions): Promise<Page<CaseSummary>>;
  /** C2 · POST /cases (firm.partner) */
  create(body: CreateCaseRequest, options?: CallOptions): Promise<CreateCaseResponse>;
  /** C3 · GET /cases/{case_id} (case.read) */
  get(caseId: Uuid, options?: CallOptions): Promise<WithEtag<CaseDetail>>;
}

export interface SystemApi {
  /** H1 · GET /health */
  health(options?: CallOptions): Promise<HealthResponse>;
}

export interface VaidhApi {
  auth: AuthApi;
  cases: CasesApi;
  system: SystemApi;
}
