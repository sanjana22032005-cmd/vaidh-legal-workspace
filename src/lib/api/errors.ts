/**
 * Error envelope (API contracts §1.7) and the full error code registry (§1.8).
 */

export const API_ERROR_CODES = [
  "bad_request",
  "idempotency_key_required",
  "unauthenticated",
  "invalid_credentials",
  "permission_denied",
  "csrf_invalid",
  "email_mismatch",
  "not_found",
  "head_version_mismatch",
  "state_version_mismatch",
  "resolution_version_stale",
  "working_copy_dirty",
  "name_conflict",
  "membership_exists",
  "email_already_registered",
  "invitation_open",
  "review_already_open",
  "stale_replace_target",
  "merge_base_ambiguous",
  "merge_base_not_found",
  "preview_outdated",
  "conflicts_unresolved",
  "stale_approval",
  "approval_not_active",
  "state_transition_invalid",
  "already_merged",
  "edit_conflict_changed",
  "last_partner",
  "already_current",
  "selection_mismatch",
  "proposal_stale",
  "context_changed",
  "proposal_not_pending",
  "request_not_cancellable",
  "ai_disabled",
  "login_required",
  "invitation_unavailable",
  "source_unavailable",
  "precondition_failed",
  "precondition_required",
  "payload_too_large",
  "unsupported_media_type",
  "validation_error",
  "idempotency_key_reuse",
  "corrupt_file",
  "unsafe_archive",
  "reason_required",
  "account_locked",
  "rate_limited",
  "internal_error",
  "service_unavailable",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/** Raised by the client itself, never sent by the server. */
export type ClientErrorCode = "network_error" | "invalid_response";

export type ErrorCode = ApiErrorCode | ClientErrorCode;

export interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    request_id: string;
    details?: Record<string, unknown>;
  };
}

/** Plain-language text for each code. The server message is kept for the detail line. */
const MESSAGES: Record<ErrorCode, string> = {
  bad_request: "The request could not be understood.",
  idempotency_key_required: "This action is missing its safety key. Please try again.",
  unauthenticated: "Your session has ended. Please sign in again.",
  invalid_credentials: "The email or password is incorrect.",
  permission_denied: "Your role on this case does not allow this action.",
  csrf_invalid: "Your session could not be verified. Reload the page and try again.",
  email_mismatch: "This invitation was sent to a different email address.",
  not_found: "This page does not exist.",
  head_version_mismatch:
    "This draft was saved by someone else since you opened it. Refresh to continue.",
  state_version_mismatch: "This review changed since you opened it. Refresh to continue.",
  resolution_version_stale: "Another resolution was saved first. Refresh to continue.",
  working_copy_dirty: "There are unsaved edits that this action would destroy.",
  name_conflict: "That reference is already in use.",
  membership_exists: "This person is already a member of the case.",
  email_already_registered: "An account with this email address already exists.",
  invitation_open: "An invitation to this email is already pending.",
  review_already_open: "A review is already open for these drafts.",
  stale_replace_target: "A newer version of this file has already been uploaded.",
  merge_base_ambiguous: "These drafts do not share a single common version.",
  merge_base_not_found: "These drafts do not share a common version.",
  preview_outdated: "The drafts changed. Open a new merge preview.",
  conflicts_unresolved: "Every conflict must be resolved first.",
  stale_approval: "The drafts changed after this approval.",
  approval_not_active: "This approval is no longer active.",
  state_transition_invalid: "This action is not available in the current state.",
  already_merged: "This review has already been merged.",
  edit_conflict_changed: "The passage changed again while you were resolving it.",
  last_partner: "A case must keep at least one partner.",
  already_current: "That version is already the current one.",
  selection_mismatch: "The selected text changed. Select it again.",
  proposal_stale: "The text changed after this suggestion was made.",
  context_changed: "The case context changed after this suggestion was made.",
  proposal_not_pending: "This suggestion has already been handled.",
  request_not_cancellable: "This request can no longer be cancelled.",
  ai_disabled: "AI assistance is turned off for this case.",
  login_required: "Sign in to accept this invitation.",
  invitation_unavailable: "This invitation is no longer available.",
  source_unavailable: "This file is currently unavailable.",
  precondition_failed: "This was changed by someone else. Refresh to continue.",
  precondition_required: "This action is missing its version check. Refresh and try again.",
  payload_too_large: "The file is too large.",
  unsupported_media_type: "Only DOCX and PDF files are supported.",
  validation_error: "Some of the details are not valid.",
  idempotency_key_reuse: "This action was already sent with different details.",
  corrupt_file: "The file appears to be damaged.",
  unsafe_archive: "The file was rejected for safety reasons.",
  reason_required: "A reason is required.",
  account_locked: "This account is temporarily locked. Try again later.",
  rate_limited: "Too many attempts. Please wait a moment and try again.",
  internal_error: "Something went wrong on the server.",
  service_unavailable: "The service is temporarily unavailable.",
  network_error: "The server could not be reached. Check your connection.",
  invalid_response: "The server sent a response the app could not read.",
};

function isKnownCode(code: string): code is ErrorCode {
  return Object.prototype.hasOwnProperty.call(MESSAGES, code);
}

export class ApiError extends Error {
  readonly status: number;
  /** A registry code, or "internal_error" when the server sent one the registry does not list. */
  readonly code: ErrorCode;
  /** The code exactly as the server sent it. */
  readonly rawCode: string;
  readonly requestId: string | null;
  readonly details: Record<string, unknown>;
  /** Seconds, from Retry-After on 429. */
  readonly retryAfter: number | null;

  constructor(init: {
    status: number;
    code: string;
    message?: string | undefined;
    requestId?: string | null;
    details?: Record<string, unknown>;
    retryAfter?: number | null;
  }) {
    const code: ErrorCode = isKnownCode(init.code) ? init.code : "internal_error";
    super(init.message ?? MESSAGES[code]);
    this.name = "ApiError";
    this.status = init.status;
    this.code = code;
    this.rawCode = init.code;
    this.requestId = init.requestId ?? null;
    this.details = init.details ?? {};
    this.retryAfter = init.retryAfter ?? null;
  }

  /** Plain-language text for the user. */
  get userMessage(): string {
    return MESSAGES[this.code];
  }

  /**
   * For 403 permission_denied: the permission code the server named, if any.
   * §1.3 says the body names the code but not under which key, so this reads the likely
   * ones; callers pass the permission they asked for as a fallback.
   */
  get requiredPermission(): string | null {
    const value = this.details["required_permission"] ?? this.details["permission"];
    return typeof value === "string" ? value : null;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function hasCode(error: unknown, ...codes: ErrorCode[]): error is ApiError {
  return isApiError(error) && codes.includes(error.code);
}

/** Text safe to show for any thrown value. */
export function describeError(error: unknown): { message: string; requestId: string | null } {
  if (isApiError(error)) return { message: error.userMessage, requestId: error.requestId };
  return { message: "Something unexpected happened.", requestId: null };
}

/** Parse a non-2xx body into an ApiError; tolerates bodies that are not the envelope. */
export function errorFromResponse(
  status: number,
  body: unknown,
  fallbackRequestId: string | null,
  retryAfter: number | null,
): ApiError {
  if (typeof body === "object" && body !== null && "error" in body) {
    const inner = (body as ErrorEnvelope).error;
    if (typeof inner === "object" && inner !== null && typeof inner.code === "string") {
      return new ApiError({
        status,
        code: inner.code,
        message: typeof inner.message === "string" ? inner.message : undefined,
        requestId: typeof inner.request_id === "string" ? inner.request_id : fallbackRequestId,
        details: inner.details ?? {},
        retryAfter,
      });
    }
  }
  return new ApiError({
    status,
    code:
      status === 503
        ? "service_unavailable"
        : status >= 500
          ? "internal_error"
          : "invalid_response",
    requestId: fallbackRequestId,
    retryAfter,
  });
}
