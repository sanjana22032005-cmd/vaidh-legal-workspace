/**
 * VaidhApi: one method per REST endpoint, grouped as in API contracts §4.
 * Both implementations (real/ and lib/mock/backend) satisfy this interface, and the
 * rest of the app depends on nothing else.
 *
 * Built so far: A1–A3, C1–C3, H1 (Stage 1); W1, W2, S1–S6 (Stage 2); D1, D2, B1, B3–B8 (Stage 3); D3–D5, X1, B2, RS1, CM1–CM3 (Stage 4). Each later stage adds its group here
 * before any screen uses it. No method may exist without an endpoint in the contracts.
 */
import type {
  Comment,
  CommentStatus,
  CommentsQuery,
  CreateBranchRequest,
  CreateCommentRequest,
  DiffResponse,
  RestoreRevisionRequest,
  RestoreRevisionResponse,
  Revision,
  RevisionExport,
  VersionTimelineItem,
  VersionsQuery,
  BranchDetail,
  Branch,
  CreateDocumentRequest,
  CreateDocumentResponse,
  DocumentDetail,
  EditConflictGroup,
  EditConflictStatus,
  EditOp,
  OpResult,
  ResolveEditConflictRequest,
  ResolveEditConflictResponse,
  SaveVersionRequest,
  SaveVersionResponse,
  WorkingCopy,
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
  ContentDisposition,
  ReferenceCheckResponse,
  ReplaceSourceInput,
  ReplaceSourceResponse,
  SearchHit,
  SearchQuery,
  SourceBlocksQuery,
  SourceBlocksResponse,
  SourceContent,
  SourceVersionsResponse,
  UploadSourceInput,
  UploadSourceResponse,
  Uuid,
  WorkspaceQuery,
  WorkspaceResponse,
} from "./types";

export interface CallOptions {
  signal?: AbortSignal;
}

/** For the endpoints listed in §1.4: one key per user action, reused when that action is retried. */
export interface IdempotentOptions extends CallOptions {
  idempotencyKey: string;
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

export interface WorkspaceApi {
  /** W1 · GET /cases/{case_id}/workspace (case.read) */
  get(caseId: Uuid, query?: WorkspaceQuery, options?: CallOptions): Promise<WorkspaceResponse>;
  /** W2 · GET /cases/{case_id}/search (case.read) */
  search(caseId: Uuid, query: SearchQuery, options?: CallOptions): Promise<Page<SearchHit>>;
}

export interface SourcesApi {
  /** S1 · POST /cases/{case_id}/sources (case.upload, Idempotency-Key, multipart) */
  upload(
    caseId: Uuid,
    input: UploadSourceInput,
    options: IdempotentOptions,
  ): Promise<UploadSourceResponse>;
  /** S2 · POST /cases/{case_id}/sources/{source_group_id}/revisions (case.upload, Idempotency-Key, multipart) */
  replace(
    caseId: Uuid,
    sourceGroupId: Uuid,
    input: ReplaceSourceInput,
    options: IdempotentOptions,
  ): Promise<ReplaceSourceResponse>;
  /** S3 · GET /cases/{case_id}/sources/{source_group_id} (case.read) */
  versions(
    caseId: Uuid,
    sourceGroupId: Uuid,
    options?: CallOptions,
  ): Promise<SourceVersionsResponse>;
  /** S4 · GET /cases/{case_id}/source-files/{file_id}/content (case.read) */
  content(
    caseId: Uuid,
    fileId: Uuid,
    disposition: ContentDisposition,
    options?: CallOptions,
  ): Promise<SourceContent>;
  /** S5 · GET /cases/{case_id}/source-files/{file_id}/blocks (case.read) */
  blocks(
    caseId: Uuid,
    fileId: Uuid,
    query?: SourceBlocksQuery,
    options?: CallOptions,
  ): Promise<SourceBlocksResponse>;
  /** S6 · GET /cases/{case_id}/source-files/{file_id}/reference-check?against= (case.read) */
  referenceCheck(
    caseId: Uuid,
    fileId: Uuid,
    againstFileId: Uuid,
    options?: CallOptions,
  ): Promise<ReferenceCheckResponse>;
}

/** Identifies one branch: `{BR}` = /cases/{case_id}/documents/{document_id}/branches/{branch_id}. */
export interface BranchRef {
  caseId: Uuid;
  documentId: Uuid;
  branchId: Uuid;
}

export interface DocumentsApi {
  /** D1 · POST /cases/{case_id}/documents (doc.edit, Idempotency-Key) */
  create(caseId: Uuid, body: CreateDocumentRequest, options: IdempotentOptions): Promise<CreateDocumentResponse>;
  /** D2 · GET {DOC} (case.read) */
  get(caseId: Uuid, documentId: Uuid, options?: CallOptions): Promise<DocumentDetail>;
  /** D3 · GET {DOC}/versions (case.read) */
  versions(
    caseId: Uuid,
    documentId: Uuid,
    query?: VersionsQuery,
    options?: CallOptions,
  ): Promise<Page<VersionTimelineItem>>;
  /** D4 · GET {DOC}/revisions/{revision_id} (case.read) */
  revision(caseId: Uuid, documentId: Uuid, revisionId: Uuid, options?: CallOptions): Promise<Revision>;
  /** D5 · GET {DOC}/revisions/{revision_id}/export?format=docx (case.read) */
  exportRevision(caseId: Uuid, documentId: Uuid, revisionId: Uuid, options?: CallOptions): Promise<RevisionExport>;
  /** X1 · GET {DOC}/diff?from=&to= (case.read) */
  diff(
    caseId: Uuid,
    documentId: Uuid,
    query: { from: Uuid; to: Uuid },
    options?: CallOptions,
  ): Promise<DiffResponse>;
}

export interface BranchesApi {
  /** B1 · GET {DOC}/branches (case.read) */
  list(caseId: Uuid, documentId: Uuid, options?: CallOptions): Promise<{ items: Branch[] }>;
  /** B2 · POST {DOC}/branches (doc.edit, Idempotency-Key) */
  create(caseId: Uuid, documentId: Uuid, body: CreateBranchRequest, options: IdempotentOptions): Promise<Branch>;
  /** RS1 · POST {BR}/restore (doc.edit, Idempotency-Key) */
  restore(ref: BranchRef, body: RestoreRevisionRequest, options: IdempotentOptions): Promise<RestoreRevisionResponse>;
  /** B3 · GET {BR} (case.read) */
  get(ref: BranchRef, options?: CallOptions): Promise<BranchDetail>;
  /** B4 · POST {BR}/revisions: save version (doc.edit, Idempotency-Key) */
  saveVersion(ref: BranchRef, body: SaveVersionRequest, options: IdempotentOptions): Promise<SaveVersionResponse>;
  /** B5 · GET {BR}/working-copy (case.read) */
  workingCopy(ref: BranchRef, options?: CallOptions): Promise<WorkingCopy>;
  /** B6 · POST {BR}/ops (doc.edit; keyed by client_id + op_id, no Idempotency-Key) */
  submitOp(ref: BranchRef, op: EditOp, options?: CallOptions): Promise<OpResult>;
  /** B7 · GET {BR}/edit-conflicts (case.read) */
  editConflicts(
    ref: BranchRef,
    query?: { status?: EditConflictStatus },
    options?: CallOptions,
  ): Promise<{ items: EditConflictGroup[] }>;
  /** B8 · POST {BR}/edit-conflicts/{op_id}/resolve (doc.edit) */
  resolveEditConflict(
    ref: BranchRef,
    opId: Uuid,
    body: ResolveEditConflictRequest,
    options?: CallOptions,
  ): Promise<ResolveEditConflictResponse>;
}

export interface CommentsApi {
  /** CM1 · GET {BR}/comments (case.read) */
  list(ref: BranchRef, query?: CommentsQuery, options?: CallOptions): Promise<{ items: Comment[] }>;
  /** CM2 · POST {BR}/comments (doc.comment, Idempotency-Key) */
  create(ref: BranchRef, body: CreateCommentRequest, options: IdempotentOptions): Promise<Comment>;
  /** CM3 · PATCH {BR}/comments/{comment_id} (doc.comment) */
  setStatus(ref: BranchRef, commentId: Uuid, status: CommentStatus, options?: CallOptions): Promise<Comment>;
}

export interface SystemApi {
  /** H1 · GET /health */
  health(options?: CallOptions): Promise<HealthResponse>;
}

export interface VaidhApi {
  auth: AuthApi;
  cases: CasesApi;
  workspace: WorkspaceApi;
  sources: SourcesApi;
  documents: DocumentsApi;
  branches: BranchesApi;
  comments: CommentsApi;
  system: SystemApi;
}
