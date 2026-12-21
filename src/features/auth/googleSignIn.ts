/**
 * Google sign-in: frontend structure only.
 *
 * The FastAPI backend has no Google OAuth endpoints yet and the API contracts define
 * none, so nothing here calls the network and nothing ever reports a successful
 * sign-in. When the backend flow exists, add its endpoints to the contracts and to
 * VaidhApi (real and mock together), start the flow in `startGoogleSignIn`, report how
 * it ended through `GoogleSignInOutcome`, and set GOOGLE_SIGN_IN_CONFIGURED to true.
 *
 * Intended flow (to be implemented by the backend, not here):
 *  1. The browser is sent to Google using the OAuth 2.0 Authorization Code flow with PKCE.
 *  2. The backend receives the code, exchanges it and verifies the Google identity.
 *     The browser never sees a client secret, and no Google token is stored in the app.
 *  3. The backend sets Vaidh's existing HttpOnly session cookie.
 *  4. The app reads the normal user, firm and CSRF data with GET /auth/me (A3),
 *     exactly as after an email and password sign-in.
 *  5. Firm membership and case-level permissions apply unchanged: a Google identity
 *     alone never grants access to a case.
 */

/** False until the backend's Google OAuth endpoints are in the API contracts. */
export const GOOGLE_SIGN_IN_CONFIGURED = false;

/** How one attempt ended. */
export type GoogleSignInOutcome =
  /** The backend flow does not exist yet. */
  | { kind: "not_configured" }
  /** The backend set the session cookie; the caller now reads GET /auth/me. */
  | { kind: "signed_in" }
  /** The person closed or declined the Google prompt. */
  | { kind: "cancelled" }
  /** Google or the backend refused the sign-in. */
  | { kind: "failed"; reason: GoogleSignInFailure };

export type GoogleSignInFailure =
  /** The Google account does not belong to a Vaidh user. */
  | "no_account"
  /** An account with this email already exists on the registration flow. */
  | "account_exists"
  /** An account with this email uses password sign-in; auto-linking is blocked for safety. */
  | "account_exists_password"
  /** The matching account is disabled. */
  | "account_disabled"
  /** The Google subject ID does not match the existing record. */
  | "account_mismatch"
  /** Google could not be reached or returned an error. */
  | "provider_error"
  /** Anything else. */
  | "unknown";

/** What the button shows. */
export type GoogleSignInStatus =
  | { phase: "idle" }
  /** Leaving for Google. */
  | { phase: "starting" }
  /** Back from Google; reading the session. */
  | { phase: "completing" }
  | { phase: "done"; outcome: Exclude<GoogleSignInOutcome, { kind: "signed_in" }> };

/**
 * Starts a Google sign-in. Until the backend flow exists this resolves to
 * `not_configured` without contacting anything.
 */
export async function startGoogleSignIn(): Promise<GoogleSignInOutcome> {
  if (!GOOGLE_SIGN_IN_CONFIGURED) return { kind: "not_configured" };
  // The backend's start endpoint goes here once it is in the API contracts.
  return { kind: "not_configured" };
}

/** Query the backend for live Google OAuth configuration status (non-secret). */
export async function checkGoogleSignInConfigured(apiBaseUrl: string): Promise<boolean> {
  try {
    const resp = await fetch(`${apiBaseUrl}/auth/google/status`, {
      credentials: "same-origin",
    });
    if (!resp.ok) return false;
    const data = (await resp.json()) as { configured?: unknown };
    return data.configured === true;
  } catch {
    return false;
  }
}

/** Parse ?google_error=... query param returned by the OAuth callback redirect. */
export function parseGoogleOAuthErrorParam(
  raw: string | null,
): Exclude<GoogleSignInOutcome, { kind: "signed_in" }> | null {
  if (!raw) return null;
  if (raw === "cancelled") return { kind: "cancelled" };
  if (raw === "not_configured") return { kind: "not_configured" };
  if (raw === "no_account") return { kind: "failed", reason: "no_account" };
  if (raw === "account_exists") return { kind: "failed", reason: "account_exists" };
  if (raw === "account_exists_password") return { kind: "failed", reason: "account_exists_password" };
  if (raw === "account_disabled") return { kind: "failed", reason: "account_disabled" };
  if (raw === "account_mismatch") return { kind: "failed", reason: "account_mismatch" };
  if (raw === "provider_error") return { kind: "failed", reason: "provider_error" };
  return { kind: "failed", reason: "unknown" };
}

/** The notice under the button for an attempt that did not sign anyone in. */
export function googleSignInNotice(outcome: Exclude<GoogleSignInOutcome, { kind: "signed_in" }>): {
  tone: "info" | "error";
  text: string;
} {
  switch (outcome.kind) {
    case "not_configured":
      return {
        tone: "info",
        text: "Google sign-in is not set up yet. Sign in with your email and password for now.",
      };
    case "cancelled":
      return { tone: "info", text: "Google sign-in was cancelled. You have not been signed in." };
    case "failed":
      switch (outcome.reason) {
        case "no_account":
          return {
            tone: "error",
            text: "No Vaidh account matches this Google account. Create an account first, or sign in with your firm email.",
          };
        case "account_exists":
          return {
            tone: "error",
            text: "An account with this email address already exists. Sign in instead.",
          };
        case "account_exists_password":
          return {
            tone: "error",
            text: "An account with this email uses a password. For security, automatic Google linking is disabled — sign in with your email and password.",
          };
        case "account_disabled":
          return {
            tone: "error",
            text: "This account is currently disabled. Contact your administrator.",
          };
        case "account_mismatch":
          return {
            tone: "error",
            text: "This email is associated with a different Google identity and cannot be signed in automatically.",
          };
        case "provider_error":
          return {
            tone: "error",
            text: "Google could not complete the sign-in. Try again, or use your email and password.",
          };
        case "unknown":
          return {
            tone: "error",
            text: "Signing in with Google did not work. Try again, or use your email and password.",
          };
      }
  }
}
