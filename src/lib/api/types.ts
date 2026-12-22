/**
 * Shared schemas, hand-written from VAIDH_API_CONTRACTS_FINAL.md §2–§4.
 * Do not add a field here that the contracts do not define.
 */

export type Uuid = string;
/** ISO-8601 UTC, e.g. 2026-06-22T06:30:00Z (§1.1). */
export type IsoTimestamp = string;
export type Sha256 = string;

// ---------- §2 Roles and permission codes ----------

export type CaseRole = "partner" | "editor" | "reviewer";
export type FirmRole = "partner" | "member" | "guest";

export type CasePermission =
  | "case.read"
  | "case.upload"
  | "doc.edit"
  | "doc.comment"
  | "review.request"
  | "review.request_changes"
  | "review.approve"
  | "evidence.correct"
  | "evidence.approve"
  | "ai.use"
  | "members.manage"
  | "audit.read";

/** Firm-level permission (from users.firm_role). */
export type FirmPermission = "firm.partner";
export type PermissionCode = CasePermission | FirmPermission;

// ---------- §1.1 Pagination and money ----------

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

export interface PageQuery {
  limit?: number;
  cursor?: string;
}

export interface Money {
  amount_minor: number;
  currency: string;
}

// ---------- §3 Shared schemas ----------

export interface UserRef {
  id: Uuid;
  display_name: string;
  /** Present only where the caller may see it. */
  email?: string;
}

export type BlockType = "paragraph" | "heading" | "list_item";

export interface Run {
  text: string;
  bold: boolean;
  italic: boolean;
}

/**
 * Schema §2.5 gives the shape `{ kind, depth }`.
 * Backend validation allows "bullet" and "ordered".
 */
export interface BlockList {
  kind: string;
  depth: number;
}

export interface Block {
  block_id: Uuid;
  type: BlockType;
  level: number | null;
  /** Set for `list_item` blocks (schema §2.5). */
  list: BlockList | null;
  lang: string | null;
  runs: Run[];
}

/** A block inside a working copy also carries the working_version at which it last changed. */
export interface WorkingBlock extends Block {
  rev: number;
}

export type RevisionKind = "import" | "checkpoint" | "restore" | "merge" | "ai_accept";

export interface RevisionSummary {
  id: Uuid;
  document_id: Uuid;
  revision_no: number;
  kind: RevisionKind;
  branch_name: string;
  author: UserRef;
  change_note: string;
  content_hash: Sha256;
  parent_revision_id: Uuid | null;
  merge_parent_revision_id: Uuid | null;
  restored_from_revision_id: Uuid | null;
  created_at: IsoTimestamp;
}

export interface Revision extends RevisionSummary {
  content: Block[];
}

export interface Branch {
  id: Uuid;
  document_id: Uuid;
  name: string;
  is_default: boolean;
  created_from_revision_id: Uuid;
  head_revision_id: Uuid;
  head_version: number;
  working_version: number;
  saved_version: number;
  /** working_version > saved_version */
  dirty: boolean;
  created_by: UserRef;
  created_at: IsoTimestamp;
}

export interface SourceFile {
  id: Uuid;
  case_id: Uuid;
  source_group_id: Uuid;
  /** Nullable in the schema (`source_files.source_key`). */
  source_key: string | null;
  revision_no: number;
  replaces_file_id: Uuid | null;
  is_latest: boolean;
  /** Derived: "Older version" when a later version replaces it, else null. */
  label: string | null;
  display_name: string;
  folder_path: string;
  original_filename: string;
  media_type: string;
  size_bytes: number;
  sha256: Sha256;
  uploaded_by: UserRef;
  created_at: IsoTimestamp;
}

export interface Document {
  id: Uuid;
  case_id: Uuid;
  folder_path: string;
  title: string;
  origin_source_file_id: Uuid | null;
  created_by: UserRef;
  created_at: IsoTimestamp;
}

export interface CommentQuote {
  text: string;
  start: number;
  end: number;
  prefix: string;
  suffix: string;
}

export type CommentStatus = "open" | "resolved";
export type AnchorStatus = "attached" | "passage_unresolved" | "block_unresolved";

export interface Comment {
  id: Uuid;
  document_id: Uuid;
  branch_id: Uuid;
  anchor_revision_id: Uuid;
  block_id: Uuid;
  /** null for a comment on the whole paragraph (OpenAPI `CommentResponse.quote`). */
  quote: CommentQuote | null;
  parent_comment_id: Uuid | null;
  body: string;
  status: CommentStatus;
  anchor_status: AnchorStatus;
  unresolved_since_revision_id: Uuid | null;
  carried_from_comment_id: Uuid | null;
  review_request_id: Uuid | null;
  author: UserRef;
  resolved_by: UserRef | null;
  resolved_at: IsoTimestamp | null;
  created_at: IsoTimestamp;
}

// ---------- Evidence (E1–E5) ----------
// Shapes follow the backend source (files/evidence_service.py), which is narrower than §3.

export type EvidenceFieldKey = "effective_date" | "liability_cap" | "notice_period";
export type UnknownReason = "clause_absent" | "stated_undecided";
export type EvidenceQualifier = "stated" | "proposed";

/**
 * Typed and tri-state: an unknown value is never 0 and never a string guess.
 * Which of `date`, `amount_minor` + `currency` (INR in paise) or `days` is present follows
 * the entry's `field_key`.
 */
export type EvidenceValue =
  | { state: "value"; date: string | null }
  | { state: "value"; amount_minor: number | null; currency: string | null }
  | { state: "value"; days: number | null }
  | { state: "unknown"; unknown_reason: UnknownReason | null };

/** Where an extracted value was read. Corrections have no source. */
export interface EvidenceSource {
  source_file_id: Uuid;
  source_key: string | null;
  revision_no: number;
  is_latest: boolean;
  /** "Older version" when a later version of the file exists, else null. */
  label: string | null;
  /** null when the finding is that the clause is absent. */
  block_ordinal: number | null;
  page: number | null;
  quote: string | null;
  quote_start: number | null;
  quote_end: number | null;
}

export type EvidenceKind = "extracted" | "correction";

export interface EvidenceEntry {
  id: Uuid;
  field_key: string;
  kind: EvidenceKind;
  value: EvidenceValue;
  display_text: string;
  /** null for a correction. */
  qualifier: EvidenceQualifier | null;
  /** null for a correction. */
  source: EvidenceSource | null;
  /** Set for a correction. */
  note: string | null;
  created_by: UserRef;
  supersedes_entry_id: Uuid | null;
  /** null unless a partner approved this exact value and has not withdrawn it. */
  approval: { approved_by: UserRef; approved_at: IsoTimestamp } | null;
  created_at: IsoTimestamp;
}

export type EvidenceFieldStatus = "single" | "conflict" | "unknown";

/** E1 response: per field, every entry (superseded ones included). */
export interface EvidenceTable {
  fields: { field_key: string; status: EvidenceFieldStatus; entries: EvidenceEntry[] }[];
}

/** E2 response. */
export interface ExtractEvidenceResponse {
  created: EvidenceEntry[];
  already_present: number;
}

/** E3 `value`: exactly the members that belong to `field_key`, or unknown with a reason. */
export type EvidenceValueInput =
  | { state: "value"; date: string }
  | { state: "value"; amount_minor: number; currency: string }
  | { state: "value"; days: number }
  | { state: "unknown"; unknown_reason: UnknownReason };

/** E3 request. */
export interface CreateCorrectionRequest {
  field_key: EvidenceFieldKey;
  value: EvidenceValueInput;
  /** 1–200 characters. */
  display_text: string;
  /** 1–2000 characters; required. */
  note: string;
  supersedes_entry_id: Uuid | null;
}

// ---------- Merge previews (X2–X4) ----------
// Shapes follow the backend source (merge/schemas.py, merge/engine.py). "left" is the
// target branch head, "right" the source branch head.

export type MergeConflictType = "modify_modify" | "delete_modify" | "modify_delete" | "move_move";

export interface MergeConflict {
  conflict_id: Uuid;
  block_id: Uuid;
  /** One of MergeConflictType; kept open for engine versions the app does not know. */
  type: string;
  clause_heading: string | null;
  /** null when both drafts added the paragraph. */
  base: Block | null;
  /** null when the target draft deleted the paragraph. */
  left: Block | null;
  /** null when the source draft deleted the paragraph. */
  right: Block | null;
  /** move_move only: the paragraph each draft placed it after (null = at the start). */
  left_after?: Uuid | null;
  right_after?: Uuid | null;
}

export interface AutoMergedBlock {
  block_id: Uuid;
  /** e.g. left_modified, right_added, both_deleted, identical_edit, right_moved. */
  kind: string;
  clause_heading: string | null;
}

export type ResolutionChoice = "take_left" | "take_right" | "custom" | "delete";

/** A stored resolution, keyed by conflict ID in `MergePreview.resolutions`. */
export interface StoredResolution {
  choice: ResolutionChoice;
  chosen_block: Block | null;
  reason: string;
  /** A user ID. */
  resolved_by: Uuid;
  retained_comment_ids: Uuid[];
}

export interface MergePreview {
  id: Uuid;
  review_request_id: Uuid;
  document_id: Uuid;
  /** Target branch head. */
  left_revision_id: Uuid;
  /** Source branch head. */
  right_revision_id: Uuid;
  base_revision_id: Uuid;
  engine_version: string;
  inputs_hash: Sha256;
  conflicts: MergeConflict[];
  auto_merged: AutoMergedBlock[];
  resolutions: Record<Uuid, StoredResolution>;
  resolution_version: number;
  is_complete: boolean;
  result_hash: Sha256 | null;
  created_by: UserRef;
  created_at: IsoTimestamp;
}

/** X2 request: both guards are optional. */
export interface CreatePreviewRequest {
  expected_target_head_version?: number;
  expected_source_head_version?: number;
}

export interface PreviewWarning {
  /** target_working_copy_dirty | source_working_copy_dirty */
  code: string;
  message: string;
}

/** X2 response. */
export interface CreatePreviewResponse {
  preview: MergePreview;
  warnings: PreviewWarning[];
}

/** X3 response. `content` and `result_hash` are set only when every conflict is resolved. */
export interface GetPreviewResponse {
  preview: MergePreview;
  result: { is_complete: boolean; result_hash: Sha256 | null; content: Block[] | null };
}

export interface ResolutionInput {
  conflict_id: Uuid;
  choice: ResolutionChoice;
  /** Required for `custom`. */
  chosen_block?: Block | null;
  /** Required and non-blank. */
  reason: string;
}

/** X4 request. Conflicts left out keep their earlier resolution. */
export interface UpdateResolutionsRequest {
  expected_resolution_version: number;
  resolutions: ResolutionInput[];
}

export type ReviewState = "draft" | "in_review" | "changes_requested" | "approved" | "merged";

export interface ReviewStateRef {
  state: ReviewState;
  state_version: number;
}

/** X4 response. */
export interface UpdateResolutionsResponse {
  preview: MergePreview;
  retained_comment_ids: Uuid[];
  invalidated_approval_id: Uuid | null;
  review: ReviewStateRef;
}

// ---------- Reviews and partner approvals (V1–V9) ----------

/** V1 request. */
export interface CreateReviewRequest {
  /** 1–300 characters. */
  title: string;
  /** Up to 4000 characters. */
  description?: string;
  target_branch_id: Uuid;
  source_branch_id: Uuid;
}

export interface ReviewRequest {
  id: Uuid;
  case_id: Uuid;
  document_id: Uuid;
  target_branch_id: Uuid;
  source_branch_id: Uuid;
  title: string;
  description: string;
  state: ReviewState;
  state_version: number;
  requested_by: UserRef;
  merged_at: IsoTimestamp | null;
  merged_by: UserRef | null;
  merge_revision_id: Uuid | null;
  created_at: IsoTimestamp;
  updated_at: IsoTimestamp;
}

export type ApprovalStatus = "active" | "superseded" | "consumed" | "revoked";

export interface Approval {
  id: Uuid;
  review_request_id: Uuid;
  preview_id: Uuid;
  resolution_version: number;
  left_revision_id: Uuid;
  right_revision_id: Uuid;
  base_revision_id: Uuid;
  result_hash: Sha256;
  approved_by: UserRef;
  status: ApprovalStatus;
  status_reason: string | null;
  status_changed_at: IsoTimestamp | null;
  merge_revision_id: Uuid | null;
  /** Evaluated against the current branch heads and preview; only an active approval can be stale. */
  stale: boolean;
  /** left_head_changed | right_head_changed | preview_changed | resolution_version_changed | result_changed */
  stale_mismatches: string[];
  created_at: IsoTimestamp;
}

/** V3 response. */
export interface ReviewDetail {
  review: ReviewRequest;
  /** Newest first; superseded and revoked ones stay as history. */
  approvals: Approval[];
  current_preview_id: Uuid | null;
}

/** V4 request. */
export interface SubmitReviewRequest {
  expected_state_version: number;
  note?: string;
}

/** V5 request. `reason` must not be blank. */
export interface RequestChangesRequest {
  expected_state_version: number;
  reason: string;
}

/** V6 request: the client echoes exactly what was reviewed. */
export interface CreateApprovalRequest {
  expected_state_version: number;
  preview_id: Uuid;
  resolution_version: number;
  left_revision_id: Uuid;
  right_revision_id: Uuid;
  base_revision_id: Uuid;
  result_hash: Sha256;
  comment?: string;
}

/** V6 response. */
export interface CreateApprovalResponse {
  approval: Approval;
  review: ReviewStateRef;
}

/** V7 request. */
export interface RevokeApprovalRequest {
  expected_state_version: number;
  reason?: string;
}

/** V7 response. */
export interface RevokeApprovalResponse {
  approval: Approval;
  review: ReviewRequest;
}

/** V8 request. */
export interface ExecuteMergeRequest {
  approval_id: Uuid;
  expected_state_version: number;
  expected_target_head_version: number;
  expected_source_head_version: number;
}

/** V8 response. */
export interface ExecuteMergeResponse {
  review: { state: "merged"; state_version: number; merged_at: IsoTimestamp; merged_by: UserRef };
  approval: Approval;
  merge_revision: RevisionSummary;
  target_branch: Branch;
  carried_comment_ids: Uuid[];
}

/** V9 item, read from the audit log. */
export interface ReviewHistoryItem {
  at: IsoTimestamp;
  from: string | null;
  to: string | null;
  actor: { kind: "user" | "system"; user: UserRef | null };
  reason: string | null;
  /** For system moves: left_head_changed, right_head_changed, result_changed, access_revoked, manual_revoke. */
  cause: string | null;
}

export type ProposalStatus = "pending_review" | "accepted" | "rejected" | "stale";

export interface Proposal {
  reply_id: Uuid;
  attempt_no: number;
  status: ProposalStatus;
  stale_reason: string | null;
  original_text: string;
  proposed_text: string;
  sources: { source_file_id: Uuid; block_ordinal: number; quote: string }[];
  context_items: { item_id: Uuid; version: number; title: string }[];
  applied_revision_id: Uuid | null;
  created_at: IsoTimestamp;
}

export type AiRequestStatus =
  "queued" | "running" | "waiting_for_review" | "completed" | "failed" | "cancelled";

export interface AiRequest {
  id: Uuid;
  branch_id: Uuid;
  requested_by: UserRef;
  status: AiRequestStatus;
  progress: number;
  attempt_no: number;
  instruction: string;
  selection: { block_id: Uuid; start: number; end: number; text_hash: Sha256 };
  provider_key: string;
  failure_code: string | null;
  proposal: Proposal | null;
  created_at: IsoTimestamp;
  updated_at: IsoTimestamp;
  finished_at: IsoTimestamp | null;
}

export type AuditActor = { kind: "user"; user: UserRef } | { kind: "system" };

export interface AuditEvent {
  id: Uuid;
  occurred_at: IsoTimestamp;
  actor: AuditActor;
  case_id: Uuid;
  action: string;
  outcome: string;
  entity_type: string;
  /** A soft reference; nullable in the schema (`audit_log.entity_id`). */
  entity_id: Uuid | null;
  document_id: Uuid | null;
  branch_id: Uuid | null;
  revision_id: Uuid | null;
  details: Record<string, unknown>;
}

// ---------- §4.1 Authentication ----------

export interface FirmRef {
  id: Uuid;
  name: string;
  firm_role: FirmRole;
}

export interface LoginRequest {
  email: string;
  password: string;
}

/** A1 response. */
export interface LoginResponse {
  user: UserRef;
  firm: FirmRef;
  csrf_token: string;
}

export interface RegisterRequest {
  full_name: string;
  email: string;
  password: string;
  confirm_password: string;
}

export interface RegisterResponse {
  user: UserRef;
  firm: FirmRef;
  activation_required: boolean;
  message: string;
}

export interface CaseMembershipSummary {
  id: Uuid;
  case_id: Uuid;
  case_name: string;
  external_ref: string;
  role: CaseRole;
  membership_version: number;
}

/** A3 response. Only active memberships appear. */
export interface MeResponse {
  user: UserRef;
  firm: FirmRef;
  csrf_token: string;
  case_memberships: CaseMembershipSummary[];
}

// ---------- §4.2 Cases ----------

export type CaseStatus = "open" | "closed";

/** C1 list item. */
export interface CaseSummary {
  id: Uuid;
  client_name: string;
  external_ref: string;
  name: string;
  restricted: boolean;
  status: CaseStatus;
  my_role: CaseRole;
}

export interface CaseListQuery extends PageQuery {
  status?: CaseStatus;
}

/** C2 request. */
export interface CreateCaseRequest {
  client_name: string;
  external_ref: string;
  name: string;
  restricted: boolean;
}

/** C2 response: the case object plus the caller's new membership. */
export interface CreateCaseResponse extends CaseSummary {
  ai_enabled: boolean;
  my_role: "partner";
  membership_id: Uuid;
}

/** C3 response. */
export interface CaseDetail {
  id: Uuid;
  client_name: string;
  external_ref: string;
  name: string;
  restricted: boolean;
  ai_enabled: boolean;
  status: CaseStatus;
  my_role: CaseRole;
  membership_version: number;
  my_permissions: CasePermission[];
  updated_at: IsoTimestamp;
}

/** C4 request: any of the four; `restricted = true` forces `ai_enabled = false`. */
export interface UpdateCaseRequest {
  name?: string;
  status?: CaseStatus;
  restricted?: boolean;
  ai_enabled?: boolean;
}

// ---------- §4.3 Members and invitations ----------

export type MembershipStatus = "active" | "revoked";

/** M1 item. `user.email` is present for partners only. */
export interface Member {
  id: Uuid;
  user: UserRef;
  role: CaseRole;
  status: MembershipStatus;
  membership_version: number;
  via_invitation: boolean;
}

/** M2 request: an existing user of the same firm. */
export interface GrantMemberRequest {
  user_email: string;
  role: CaseRole;
}

/** M3 request: change the role, or reinstate a revoked member. */
export interface UpdateMemberRequest {
  role?: CaseRole;
  status?: "active";
}

export type InvitationRole = "editor" | "reviewer";
export type InvitationStatus = "pending" | "accepted" | "expired" | "revoked";

/** I1 request. `expires_in_hours` is 1 to 336 (14 days); the server defaults to 48. */
export interface CreateInvitationRequest {
  email: string;
  case_role: InvitationRole;
  expires_in_hours?: number;
}

/** I1 response. The token is returned this once and never again. */
export interface CreatedInvitation {
  id: Uuid;
  invited_email: string;
  case_role: InvitationRole;
  expires_at: IsoTimestamp;
  token: string;
}

/** I2 item. Tokens are never returned. */
export interface Invitation {
  id: Uuid;
  invited_email: string;
  case_role: InvitationRole;
  status: InvitationStatus;
  expires_at: IsoTimestamp;
  accepted_at: IsoTimestamp | null;
  revoked_at: IsoTimestamp | null;
}

/** I4 request. `new_user` only when the invited person has no account yet. */
export interface RedeemInvitationRequest {
  token: string;
  new_user?: { display_name: string; password: string };
}

/** I4 response. `csrf_token` is set only when redeeming created a session. */
export interface RedeemInvitationResponse {
  case: { id: Uuid; name: string };
  role: InvitationRole;
  membership_id: Uuid;
  csrf_token?: string | null;
}

// ---------- §4.14 Audit ----------

/** AU1 query. `action` matches by prefix; `from` and `to` are timestamps. */
export interface AuditQuery extends PageQuery {
  action?: string;
  outcome?: string;
  actor_id?: Uuid;
  entity_type?: string;
  entity_id?: Uuid;
  from?: IsoTimestamp;
  to?: IsoTimestamp;
}

/** Cross-case authorized activity item derived from append-only audit_log. */
export interface ActivityEvent {
  id: Uuid;
  occurred_at: IsoTimestamp;
  case_id: Uuid;
  case_name: string;
  actor: AuditActor;
  action: string;
  summary: string;
  outcome: string;
  entity_type: string;
  entity_id: Uuid | null;
  document_id: Uuid | null;
  branch_id: Uuid | null;
  revision_id: Uuid | null;
  details: Record<string, unknown>;
}

// ---------- §4.14 Health ----------

export interface HealthResponse {
  status: "ok";
}

// ---------- §4.4 Workspace and search ----------

/** W1 lists the latest version of each file, with how many versions exist. */
export interface WorkspaceSource extends SourceFile {
  revision_count: number;
}

export interface WorkspaceResponse {
  sources: WorkspaceSource[];
  documents: Document[];
}

export interface WorkspaceQuery {
  /** Prefix; omit for everything. */
  folder_path?: string;
}

export type SearchScope = "all" | "sources" | "documents";

export interface SearchQuery {
  /** At least 2 characters. */
  q: string;
  scope?: SearchScope;
  limit?: number;
}

interface SearchHitBase {
  title: string;
  block_ordinal: number | null;
  page: number | null;
  /** Plain text, never HTML. */
  snippet: string;
  /** [start, end) offsets into `snippet`. */
  highlights: [number, number][];
  label: string | null;
}

/**
 * W2 result for both source files and branch head revisions.
 */
export type SearchHit =
  | (SearchHitBase & { kind: "source"; source_file_id: Uuid })
  | (SearchHitBase & { kind: "document"; document_id: Uuid });

// ---------- §4.5 Sources ----------

/** S1 `metadata` part. */
export interface UploadSourceMetadata {
  folder_path: string;
  display_name: string;
  /** Nullable in the schema; omitted when the file has no manifest label. */
  source_key?: string;
}

export interface UploadSourceInput {
  file: File;
  metadata: UploadSourceMetadata;
}

/** S1 response. */
export interface UploadSourceResponse {
  source_file: SourceFile;
  parse: { blocks: number; pages: number | null };
}

export interface ReplaceSourceInput {
  file: File;
  metadata: { replaces_file_id: Uuid };
}

/** S2 response. */
export interface ReplaceSourceResponse {
  source_file: SourceFile;
  previous: SourceFile;
  reference_check_href: string;
}

/** S3 response: newest first. */
export interface SourceVersionsResponse {
  source_group_id: Uuid;
  versions: SourceFile[];
}

export type ContentDisposition = "attachment" | "inline";

/** S4: the original bytes, fetched with the session cookie. Never a tokenised URL. */
export interface SourceContent {
  blob: Blob;
  media_type: string;
  /** X-Content-SHA256 */
  sha256: string | null;
}

/** S5 item. */
export interface SourceBlock {
  ordinal: number;
  page: number | null;
  heading_path: string | null;
  text: string;
}

export interface SourceBlocksQuery {
  page?: number;
  from_ordinal?: number;
  limit?: number;
}

export interface SourceBlocksResponse {
  items: SourceBlock[];
}

/** S6 mapping. The contracts show `exact | similar` and `valid | needs_review`. */
export interface ReferenceMapping {
  from_ordinal: number;
  from_heading: string | null;
  to_ordinal: number;
  to_heading: string | null;
  match: string;
  similarity: number;
  verdict: string;
}

/** S6 response, computed on demand. */
export interface ReferenceCheckResponse {
  from_file: SourceFile;
  to_file: SourceFile;
  mappings: ReferenceMapping[];
  unmatched_new: { ordinal: number; heading: string | null }[];
  impact: { entries_to_review: Uuid[] };
}

// ---------- §4.6 Documents ----------

/** D1 request: import a source file version, or start blank. */
export type CreateDocumentRequest =
  | { mode: "import"; source_file_id: Uuid; title: string; folder_path: string }
  | { mode: "blank"; title: string; folder_path: string };

/** D1 response. */
export interface CreateDocumentResponse {
  document: Document;
  main_branch: Branch;
  initial_revision: RevisionSummary;
}

/** D2 response. */
export interface DocumentDetail {
  document: Document;
  branches: Branch[];
  origin: SourceFile | null;
}

// ---------- §4.9 Branches and live editing ----------

/** B3 response. */
export interface BranchDetail extends Branch {
  open_edit_conflicts: number;
  open_reviews: Uuid[];
}

/** B4 request. */
export interface SaveVersionRequest {
  change_note: string;
  expected_head_version: number;
}

/** B4 response. `unchanged` is true when the working copy was clean and nothing was created. */
export interface SaveVersionResponse {
  unchanged: boolean;
  revision: RevisionSummary;
  branch: Branch;
  superseded_approval_ids: Uuid[];
}

/** B5 response: the live working copy. There is no log to replay. */
export interface WorkingCopy {
  branch: Branch;
  blocks: WorkingBlock[];
  working_version: number;
  saved_version: number;
  head_revision_id: Uuid;
  /** `read` for reviewers. */
  mode: "edit" | "read";
  role: CaseRole;
  membership_version: number;
}

/** One change inside an op. `base_rev` is the block `rev` the client based its change on. */
export type EditChange =
  | { block_id: Uuid; action: "update"; base_rev: number; block: Block }
  | { block_id: Uuid; action: "insert"; after_block_id: Uuid | null; base_rev: number; block: Block }
  | { block_id: Uuid; action: "delete"; base_rev: number }
  | { block_id: Uuid; action: "move"; after_block_id: Uuid | null; base_rev: number };

/** B6 request. `client_id` + `op_id` is the idempotency key. */
export interface EditOp {
  client_id: Uuid;
  op_id: Uuid;
  base_version: number;
  changes: EditChange[];
}

/**
 * A block the server did not apply. Both versions are retained.
 * The contracts show both sides as blocks; a side is null here when that side deleted the block.
 */
export interface OpConflict {
  block_id: Uuid;
  reason: string;
  theirs: WorkingBlock | null;
  yours: EditConflictYours;
}

/** B6 response. */
export interface OpResult {
  status: "applied" | "conflicted";
  /** True when this op_id was already processed; the original result is returned unchanged. */
  duplicate: boolean;
  applied_version: number | null;
  working_version: number;
  applied_block_ids: Uuid[];
  conflicts: OpConflict[];
}

export type EditConflictStatus = "conflicted" | "resolved";

/** Move operation payload returned as `yours` on a move edit conflict. */
export interface MoveConflictYours {
  action: "move";
  after_block_id: Uuid | null;
}

export type EditConflictYours = Block | MoveConflictYours | null;

export function isMoveConflictYours(yours: EditConflictYours): yours is MoveConflictYours {
  return (
    yours !== null &&
    typeof yours === "object" &&
    "action" in yours &&
    yours.action === "move"
  );
}

/** B7 item: the unresolved conflicts retained from one op. */
export interface EditConflictGroup {
  op_id: Uuid;
  author: UserRef;
  created_at: IsoTimestamp;
  status: EditConflictStatus;
  resolution?: string | null;
  conflicts: {
    block_id: Uuid;
    reason?: string;
    theirs: Block | null;
    yours: EditConflictYours;
  }[];
}

export type ConflictChoice = "theirs" | "yours" | "custom";

/** B8 request. */
export interface ResolveEditConflictRequest {
  resolutions: ({ block_id: Uuid; choice: "theirs" | "yours" } | { block_id: Uuid; choice: "custom"; block: Block })[];
}

/** B8 response. */
export interface ResolveEditConflictResponse {
  op_id: Uuid;
  status: "resolved";
  resolution: string;
  /** An integer in the OpenAPI schema; kept nullable until the backend confirms what "kept theirs" returns. */
  applied_version: number | null;
  working_version: number;
}

// ---------- Stage 4: versions (D3–D5), diff (X1), branch create (B2), restore (RS1), comments (CM1–CM3) ----------
// Shapes follow docs/specs/openapi.json (VAIDH Workspace API 0.1.0).

/** D3 item. `is_head_of` lists the branches whose latest saved version this is. */
export interface VersionTimelineItem {
  revision: RevisionSummary;
  is_head_of: Uuid[];
}

/** D3 query. `branch_id` gives that branch's own history (first-parent chain from its head). */
export interface VersionsQuery extends PageQuery {
  branch_id?: Uuid;
  kind?: RevisionKind;
}

/** D5: the DOCX bytes of one immutable revision. */
export interface RevisionExport {
  blob: Blob;
  media_type: string;
  /** X-Revision-Hash */
  revision_hash: string | null;
}

export type WordDiffOp = { op: "equal" | "delete" | "insert"; text: string };
export type DiffChangeKind = "added" | "deleted" | "modified" | "moved";

/** X1 change. `before` / `after` are blocks; a side is null when the block is absent there. */
export interface DiffChange {
  block_id: Uuid;
  change: DiffChangeKind;
  clause_heading: string | null;
  before: Block | null;
  after: Block | null;
  word_diff: WordDiffOp[] | null;
  moved: { from_index: number; to_index: number } | null;
}

/** X1 response. */
export interface DiffResponse {
  from: RevisionSummary;
  to: RevisionSummary;
  summary: { added: number; deleted: number; modified: number; moved: number; unchanged: number };
  changes: DiffChange[];
}

/** B2 request. The branch starts from a saved revision; no revision is created. */
export interface CreateBranchRequest {
  name: string;
  from_revision_id: Uuid;
}

/** RS1 request. */
export interface RestoreRevisionRequest {
  source_revision_id: Uuid;
  expected_head_version: number;
  change_note?: string;
}

/** RS1 response (API contracts §4.12). */
export interface RestoreRevisionResponse {
  revision: RevisionSummary;
  branch: Branch;
  restored_from_revision_id: Uuid;
  superseded_approval_ids: Uuid[];
}

/** CM1 query. */
export interface CommentsQuery {
  status?: CommentStatus;
  block_id?: Uuid;
  anchor_status?: AnchorStatus;
  review_request_id?: Uuid;
}

/** CM2 request. A reply carries `parent_comment_id` and the parent's block. */
export interface CreateCommentRequest {
  anchor_revision_id: Uuid;
  block_id: Uuid;
  quote?: { text: string; start: number; end: number; prefix?: string; suffix?: string } | null;
  parent_comment_id?: Uuid | null;
  review_request_id?: Uuid | null;
  body: string;
}

// ---------- §4.13 AI Assistant ----------

export type AiActionType =
  | "rewrite"
  | "summarize"
  | "explain"
  | "draft"
  | "suggest"
  | "fix_grammar"
  | "improve_clarity"
  | "change_tone";
export type AiDemoScenario =
  | "NORMAL"
  | "DELAYED_RESULT"
  | "DUPLICATE_RESULT"
  | "CANCELLED"
  | "RETRY_OLD_REPLY"
  | "ACCESS_REMOVED"
  | "CONTEXT_REMOVED"
  | "FAILED";

export interface AiStatusResponse {
  provider: string;
  model: string | null;
  configured: boolean;
  demo_mode: boolean;
  workflows: AiActionType[];
  free_tier_privacy_notice: string | null;
}

export interface AiContextItem {
  id: Uuid;
  kind: "instruction" | "fact";
  title: string;
  body: string;
  version: number;
  source: { source_file_id: Uuid; block_ordinal: number; quote: string } | null;
  updated_at: string;
}

export interface CreateAiContextItemRequest {
  kind: "instruction" | "fact";
  title: string;
  body: string;
}

export interface AiTaskProposal {
  id: Uuid;
  attempt_no: number;
  provider_reply_id: string;
  delivery_count: number;
  disposition: string;
  proposed_text: string | null;
  source_refs: Record<string, unknown>[];
  proposal_status: ProposalStatus | null;
  stale_reason: "selection_changed" | "context_changed" | null;
  reject_reason: string | null;
  applied_revision_id: Uuid | null;
  decided_at: string | null;
  created_at: string;
}

export interface AiTaskRequest {
  id: Uuid;
  case_id: Uuid;
  document_id: Uuid;
  branch_id: Uuid;
  requested_by: Uuid;
  input_revision_id: Uuid;
  input_working_version: number;
  selection_block_id: Uuid;
  selection_start: number;
  selection_end: number;
  selection_text: string;
  selection_text_hash: string;
  instruction: string;
  action_type: AiActionType;
  provider_key: string;
  model_name: string | null;
  demo_scenario: AiDemoScenario | null;
  status: AiRequestStatus;
  progress: number;
  attempt_no: number;
  context_snapshot: Record<string, unknown>[];
  failure_code: string | null;
  failure_message: string | null;
  proposal: AiTaskProposal | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  cancelled_at: string | null;
}

export interface CreateAiRequestBody {
  selection: {
    block_id: Uuid;
    start: number;
    end: number;
    text_hash: string;
  };
  instruction: string;
  action_type: AiActionType;
  context_item_ids: Uuid[];
  demo_scenario?: AiDemoScenario | null;
}

export interface AcceptAiProposalResponse {
  request: AiTaskRequest;
  proposal: AiTaskProposal;
  revision: RevisionSummary;
  branch: Branch;
}
