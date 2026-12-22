/**
 * VaidhApi: one method per REST endpoint, grouped as in API contracts §4.
 * Both implementations (real/ and lib/mock/backend) satisfy this interface, and the
 * rest of the app depends on nothing else.
 *
 * Built so far: A1–A3, C1–C3, H1 (Stage 1); W1, W2, S1–S6 (Stage 2); D1, D2, B1, B3–B8 (Stage 3); D3–D5, X1, B2, RS1, CM1–CM3 (Stage 4); E1–E5 (Stage 5); X2–X4, V1–V9 (Stage 6). C4, M1–M4, I1–I4, AU1 (Stage 7). Each later stage adds its group here
 * before any screen uses it. No method may exist without an endpoint in the contracts.
 */
import type {
  AcceptAiProposalResponse,
  AiContextItem,
  AiTaskRequest,
  AiRequestStatus,
  AiStatusResponse,
  CreateAiContextItemRequest,
  CreateAiRequestBody,
  CreateApprovalRequest,
  CreateApprovalResponse,
  CreateCorrectionRequest,
  CreatePreviewRequest,
  CreatePreviewResponse,
  CreateReviewRequest,
  EvidenceEntry,
  EvidenceTable,
  ExecuteMergeRequest,
  ExecuteMergeResponse,
  ExtractEvidenceResponse,
  GetPreviewResponse,
  RequestChangesRequest,
  ReviewDetail,
  ReviewHistoryItem,
  ReviewRequest,
  ReviewState,
  RevokeApprovalRequest,
  RevokeApprovalResponse,
  SubmitReviewRequest,
  UpdateResolutionsRequest,
  UpdateResolutionsResponse,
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
  ActivityEvent,
  AuditEvent,
  AuditQuery,
  CreateInvitationRequest,
  CreatedInvitation,
  GrantMemberRequest,
  Invitation,
  Member,
  RedeemInvitationRequest,
  RedeemInvitationResponse,
  UpdateCaseRequest,
  UpdateMemberRequest,
  CaseDetail,
  CaseListQuery,
  CaseSummary,
  CreateCaseRequest,
  CreateCaseResponse,
  HealthResponse,
  LoginRequest,
  LoginResponse,
  MeResponse,
  RegisterRequest,
  RegisterResponse,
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
  /** POST /auth/register (public standalone guest registration) */
  register(body: RegisterRequest, options?: CallOptions): Promise<RegisterResponse>;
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
  /** C4 · PATCH /cases/{case_id} (members.manage, If-Match: the ETag from C3) */
  update(caseId: Uuid, body: UpdateCaseRequest, options: CallOptions & { ifMatch: string | null }): Promise<WithEtag<CaseDetail>>;
}

/** M3 and M4 send `If-Match: "<membership_version>"` (§1.5). */
export interface MembershipVersionOptions extends CallOptions {
  membershipVersion: number;
}

export interface MembersApi {
  /** M1 · GET /cases/{case_id}/members (case.read) */
  list(caseId: Uuid, options?: CallOptions): Promise<{ items: Member[] }>;
  /** M2 · POST /cases/{case_id}/members (members.manage) */
  grant(caseId: Uuid, body: GrantMemberRequest, options?: CallOptions): Promise<Member>;
  /** M3 · PATCH /cases/{case_id}/members/{membership_id} (members.manage, If-Match) */
  update(caseId: Uuid, membershipId: Uuid, body: UpdateMemberRequest, options: MembershipVersionOptions): Promise<Member>;
  /** M4 · DELETE /cases/{case_id}/members/{membership_id} (members.manage, If-Match) */
  revoke(caseId: Uuid, membershipId: Uuid, options: MembershipVersionOptions): Promise<void>;
}

export interface InvitationsApi {
  /** I1 · POST /cases/{case_id}/invitations (members.manage, Idempotency-Key) */
  create(caseId: Uuid, body: CreateInvitationRequest, options: IdempotentOptions): Promise<CreatedInvitation>;
  /** I2 · GET /cases/{case_id}/invitations (members.manage) */
  list(caseId: Uuid, options?: CallOptions): Promise<{ items: Invitation[] }>;
  /** I3 · DELETE /cases/{case_id}/invitations/{invitation_id} (members.manage) */
  revoke(caseId: Uuid, invitationId: Uuid, options?: CallOptions): Promise<void>;
  /** I4 · POST /invitations/redeem (public; the token is the credential) */
  redeem(body: RedeemInvitationRequest, options?: CallOptions): Promise<RedeemInvitationResponse>;
}

export interface AuditApi {
  /** AU1 · GET /cases/{case_id}/audit (audit.read). Read-only: no write endpoint exists. */
  list(caseId: Uuid, query?: AuditQuery, options?: CallOptions): Promise<Page<AuditEvent>>;
}

export interface ActivityApi {
  /** GET /activity — authorized cross-case recent activity derived from audit_log. */
  list(query?: { limit?: number; cursor?: string }, options?: CallOptions): Promise<Page<ActivityEvent>>;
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

export interface EvidenceApi {
  /** E1 · GET /cases/{case_id}/evidence (case.read) */
  table(caseId: Uuid, options?: CallOptions): Promise<EvidenceTable>;
  /** E2 · POST /cases/{case_id}/evidence/extract (evidence.correct). Re-running creates nothing new. */
  extract(caseId: Uuid, sourceFileId: Uuid, options?: CallOptions): Promise<ExtractEvidenceResponse>;
  /** E3 · POST /cases/{case_id}/evidence/corrections (evidence.correct, Idempotency-Key) */
  correct(caseId: Uuid, body: CreateCorrectionRequest, options: IdempotentOptions): Promise<EvidenceEntry>;
  /** E4 · POST /cases/{case_id}/evidence/entries/{entry_id}/approve (evidence.approve) */
  approve(caseId: Uuid, entryId: Uuid, options?: CallOptions): Promise<EvidenceEntry>;
  /** E5 · POST /cases/{case_id}/evidence/entries/{entry_id}/revoke-approval (evidence.approve) */
  revokeApproval(caseId: Uuid, entryId: Uuid, options?: CallOptions): Promise<EvidenceEntry>;
}

/** Identifies one review: `{RV}` = /cases/{case_id}/documents/{document_id}/reviews/{review_id}. */
export interface ReviewRef {
  caseId: Uuid;
  documentId: Uuid;
  reviewId: Uuid;
}

export interface ReviewsApi {
  /** V1 · POST {DOC}/reviews (review.request, Idempotency-Key) */
  create(caseId: Uuid, documentId: Uuid, body: CreateReviewRequest, options: IdempotentOptions): Promise<ReviewRequest>;
  /** V2 · GET {DOC}/reviews (case.read) */
  list(
    caseId: Uuid,
    documentId: Uuid,
    query?: { state?: ReviewState; branch_id?: Uuid },
    options?: CallOptions,
  ): Promise<{ items: ReviewRequest[] }>;
  /** V3 · GET {RV} (case.read). The ETag is the state version. */
  get(ref: ReviewRef, options?: CallOptions): Promise<WithEtag<ReviewDetail>>;
  /** X2 · POST {RV}/previews (doc.edit). Returns the stored preview when the inputs are unchanged. */
  createPreview(ref: ReviewRef, body: CreatePreviewRequest, options?: CallOptions): Promise<CreatePreviewResponse>;
  /** X3 · GET {RV}/previews/{preview_id} (case.read) */
  preview(ref: ReviewRef, previewId: Uuid, options?: CallOptions): Promise<GetPreviewResponse>;
  /** X4 · PUT {RV}/previews/{preview_id}/resolutions (doc.edit, Idempotency-Key) */
  resolve(
    ref: ReviewRef,
    previewId: Uuid,
    body: UpdateResolutionsRequest,
    options: IdempotentOptions,
  ): Promise<UpdateResolutionsResponse>;
  /** V4 · POST {RV}/submit (review.request) */
  submit(ref: ReviewRef, body: SubmitReviewRequest, options?: CallOptions): Promise<ReviewRequest>;
  /** V5 · POST {RV}/request-changes (review.request_changes; editors not on their own request) */
  requestChanges(ref: ReviewRef, body: RequestChangesRequest, options?: CallOptions): Promise<ReviewRequest>;
  /** V6 · POST {RV}/approvals (review.approve, Idempotency-Key) */
  approve(ref: ReviewRef, body: CreateApprovalRequest, options: IdempotentOptions): Promise<CreateApprovalResponse>;
  /** V7 · POST {RV}/approvals/{approval_id}/revoke (review.approve) */
  revokeApproval(
    ref: ReviewRef,
    approvalId: Uuid,
    body: RevokeApprovalRequest,
    options?: CallOptions,
  ): Promise<RevokeApprovalResponse>;
  /** V8 · POST {RV}/merge (review.approve, Idempotency-Key). All or nothing. */
  merge(ref: ReviewRef, body: ExecuteMergeRequest, options: IdempotentOptions): Promise<ExecuteMergeResponse>;
  /** V9 · GET {RV}/history (case.read) */
  history(ref: ReviewRef, options?: CallOptions): Promise<{ items: ReviewHistoryItem[] }>;
}

export interface AiApi {
  status(caseId: Uuid, options?: CallOptions): Promise<AiStatusResponse>;
  createRequest(
    ref: BranchRef,
    body: CreateAiRequestBody,
    options: IdempotentOptions,
  ): Promise<AiTaskRequest>;
  getRequest(caseId: Uuid, requestId: Uuid, options?: CallOptions): Promise<AiTaskRequest>;
  listRequests(
    caseId: Uuid,
    query?: { branch_id?: Uuid; status?: AiRequestStatus },
    options?: CallOptions,
  ): Promise<{ items: AiTaskRequest[] }>;
  cancelRequest(caseId: Uuid, requestId: Uuid, options?: CallOptions): Promise<AiTaskRequest>;
  retryRequest(caseId: Uuid, requestId: Uuid, options: IdempotentOptions): Promise<AiTaskRequest>;
  acceptProposal(
    caseId: Uuid,
    requestId: Uuid,
    body: { change_note?: string },
    options: IdempotentOptions,
  ): Promise<AcceptAiProposalResponse>;
  rejectProposal(
    caseId: Uuid,
    requestId: Uuid,
    body: { reason?: string },
    options?: CallOptions,
  ): Promise<AiTaskRequest>;
  listContextItems(caseId: Uuid, options?: CallOptions): Promise<{ items: AiContextItem[] }>;
  createContextItem(
    caseId: Uuid,
    body: CreateAiContextItemRequest,
    options?: CallOptions,
  ): Promise<AiContextItem>;
  deleteContextItem(caseId: Uuid, itemId: Uuid, options?: CallOptions): Promise<void>;
  demoControl(
    caseId: Uuid,
    requestId: Uuid,
    action: "release" | "redeliver_duplicate" | "redeliver_old_attempt",
    options?: CallOptions,
  ): Promise<{ delivered: boolean }>;
}

export interface SystemApi {
  /** H1 · GET /health */
  health(options?: CallOptions): Promise<HealthResponse>;
}

export interface VaidhApi {
  auth: AuthApi;
  cases: CasesApi;
  members: MembersApi;
  invitations: InvitationsApi;
  audit: AuditApi;
  activity: ActivityApi;
  workspace: WorkspaceApi;
  sources: SourcesApi;
  documents: DocumentsApi;
  branches: BranchesApi;
  comments: CommentsApi;
  evidence: EvidenceApi;
  reviews: ReviewsApi;
  ai: AiApi;
  system: SystemApi;
}
