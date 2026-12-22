/**
 * Optional Sentry frontend error monitoring with strict PII/secret/legal-content scrubbing.
 * Disabled cleanly when VITE_SENTRY_DSN is empty. Never place backend secrets in VITE_*.
 */

import * as Sentry from "@sentry/react";

let initialized = false;

const SENSITIVE_KEYS = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "x-csrf-token",
  "password",
  "password_hash",
  "new_password",
  "confirm_password",
  "api_key",
  "gemini_api_key",
  "google_client_secret",
  "client_secret",
  "id_token",
  "access_token",
  "refresh_token",
  "raw_token",
  "token_hash",
  "invite_token",
  "code_verifier",
  "google_sub",
  "token",
  "secret",
  "csrf_token",
  "selection_text",
  "proposed_text",
  "instruction",
  "sentry_dsn",
  "dsn",
  "email",
  "body",
  "content",
  "plain_text",
  "quote",
  "text",
  "blocks",
  "search_text",
  "original_filename",
  "file_path",
  "client_name",
  "display_name",
  "full_name",
  "database_url",
]);

const SECRET_VALUE_RE =
  /(AIza[0-9A-Za-z\-_]{20,}|sntry[a-z]?_[0-9A-Za-z\-_]{10,}|Bearer\s+[0-9A-Za-z\-_.]+|https?:\/\/[0-9a-f]{16,}@[a-z0-9.-]*ingest[a-z0-9.-]*sentry\.io\/\d+|eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+|\$argon2[a-z]+\$[^\s"']+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/gi;

function scrubString(value: string): string {
  return value.replace(SECRET_VALUE_RE, "[Filtered]");
}

export function scrubFrontendEventData(value: unknown): unknown {
  if (typeof value === "string") return scrubString(value);
  if (Array.isArray(value)) return value.map(scrubFrontendEventData);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEYS.has(k.toLowerCase()) ? "[Filtered]" : scrubFrontendEventData(v);
    }
    return out;
  }
  return value;
}

export function initFrontendSentry(): boolean {
  if (typeof window === "undefined" || initialized) return false;
  const dsn = ((import.meta.env["VITE_SENTRY_DSN"] as string | undefined) ?? "").trim();
  if (!dsn) return false;
  const environment =
    ((import.meta.env["VITE_SENTRY_ENVIRONMENT"] as string | undefined) ?? "").trim() ||
    (import.meta.env.PROD ? "production" : "development");
  const release =
    ((import.meta.env["VITE_SENTRY_RELEASE"] as string | undefined) ?? "").trim() ||
    "vaidh-frontend@0.1.0";
  const rawRate = Number.parseFloat(
    ((import.meta.env["VITE_SENTRY_TRACES_SAMPLE_RATE"] as string | undefined) ?? "0").trim(),
  );
  const tracesSampleRate = Number.isFinite(rawRate) ? Math.max(0, Math.min(1, rawRate)) : 0;

  Sentry.init({
    dsn,
    environment,
    release,
    tracesSampleRate,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      genAI: { inputs: false, outputs: false },
      stackFrameVariables: false,
      frameContextLines: 0,
    },
    beforeSend(event) {
      if (event.request) {
        delete event.request.data;
        delete event.request.cookies;
        delete event.request.query_string;
        if (event.request.headers) {
          event.request.headers = scrubFrontendEventData(event.request.headers) as Record<
            string,
            string
          >;
        }
      }
      if (event.extra) {
        event.extra = scrubFrontendEventData(event.extra) as Record<string, unknown>;
      }
      if (event.user) {
        delete event.user.email;
        delete event.user.ip_address;
        delete event.user.username;
      }
      if (event.breadcrumbs) {
        event.breadcrumbs = scrubFrontendEventData(event.breadcrumbs) as typeof event.breadcrumbs;
      }
      if (typeof event.message === "string") {
        event.message = scrubString(event.message);
      }
      if (event.exception?.values) {
        for (const val of event.exception.values) {
          if (typeof val.value === "string") {
            val.value = scrubString(val.value);
          }
        }
      }
      return event;
    },
    beforeBreadcrumb(crumb) {
      return scrubFrontendEventData(crumb) as typeof crumb;
    },
  });
  initialized = true;
  return true;
}

export function captureFrontendException(
  error: unknown,
  context?: Record<string, unknown>,
): string | undefined {
  if (!initialized) return undefined;
  try {
    return Sentry.captureException(
      error,
      context ? { extra: scrubFrontendEventData(context) as Record<string, unknown> } : undefined,
    );
  } catch {
    return undefined;
  }
}
