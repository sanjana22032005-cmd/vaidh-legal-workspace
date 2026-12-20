/**
 * The only place the app calls fetch. Implements the conventions of API contracts §1:
 * cookie session (credentials: "include"), X-CSRF-Token on state-changing requests,
 * Idempotency-Key, If-Match, X-Request-Id, and the error envelope.
 */
import { uuid } from "@/lib/ids";
import { API_BASE_URL } from "./config";
import { getCsrfToken } from "./csrf";
import { ApiError, errorFromResponse } from "./errors";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type QueryValue = string | number | boolean | null | undefined;

export interface RequestOptions {
  query?: Record<string, QueryValue>;
  /** JSON body. */
  body?: unknown;
  /** multipart/form-data body (uploads). The browser sets the Content-Type and boundary. */
  form?: FormData;
  /** Required on the endpoints listed in §1.4. One key per user action, reused on retry. */
  idempotencyKey?: string;
  /** Optimistic concurrency (§1.5): `"<version>"` for memberships, `W/"<epoch-µs>"` for cases. */
  ifMatch?: string;
  signal?: AbortSignal;
}

export interface ApiResponse<T> {
  data: T;
  status: number;
  /** X-Request-Id echoed by the server. */
  requestId: string | null;
  etag: string | null;
  /** True when the server replayed an earlier response for the same Idempotency-Key. */
  idempotentReplay: boolean;
}

type UnauthenticatedListener = () => void;
const unauthenticatedListeners = new Set<UnauthenticatedListener>();

/** Called whenever any request returns 401 unauthenticated (expired or revoked session). */
export function onUnauthenticated(listener: UnauthenticatedListener): () => void {
  unauthenticatedListeners.add(listener);
  return () => {
    unauthenticatedListeners.delete(listener);
  };
}

export function notifyUnauthenticated(): void {
  for (const listener of unauthenticatedListeners) listener();
}

const STATE_CHANGING: ReadonlySet<HttpMethod> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function buildUrl(path: string, query?: Record<string, QueryValue>): string {
  const params = new URLSearchParams();
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === "") continue;
      params.set(key, String(value));
    }
  }
  const qs = params.toString();
  return `${API_BASE_URL}${path}${qs ? `?${qs}` : ""}`;
}

export function buildHeaders(
  method: HttpMethod,
  options: RequestOptions,
  requestId: string,
  accept = "application/json",
): Headers {
  const headers = new Headers({ Accept: accept, "X-Request-Id": requestId });
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  if (STATE_CHANGING.has(method)) {
    const token = getCsrfToken();
    if (token) headers.set("X-CSRF-Token", token);
  }
  if (options.idempotencyKey) headers.set("Idempotency-Key", options.idempotencyKey);
  if (options.ifMatch) headers.set("If-Match", options.ifMatch);
  return headers;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

async function send(
  method: HttpMethod,
  path: string,
  options: RequestOptions,
  accept: string,
): Promise<{ response: Response; requestId: string }> {
  const requestId = uuid();
  const init: RequestInit = {
    method,
    credentials: "include",
    cache: "no-store",
    headers: buildHeaders(method, options, requestId, accept),
  };
  if (options.form) init.body = options.form;
  else if (options.body !== undefined) init.body = JSON.stringify(options.body);
  if (options.signal) init.signal = options.signal;

  let response: Response;
  try {
    response = await fetch(buildUrl(path, options.query), init);
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new ApiError({ status: 0, code: "network_error", requestId });
  }

  const echoedId = response.headers.get("X-Request-Id") ?? requestId;

  if (!response.ok) {
    const retryAfterHeader = response.headers.get("Retry-After");
    const retryAfter = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : NaN;
    const error = errorFromResponse(
      response.status,
      await readJson(response),
      echoedId,
      Number.isFinite(retryAfter) ? retryAfter : null,
    );
    if (error.code === "unauthenticated") notifyUnauthenticated();
    throw error;
  }
  return { response, requestId: echoedId };
}

export async function request<T>(
  method: HttpMethod,
  path: string,
  options: RequestOptions = {},
): Promise<ApiResponse<T>> {
  const { response, requestId } = await send(method, path, options, "application/json");
  const data = response.status === 204 ? undefined : await readJson(response);
  return {
    data: data as T,
    status: response.status,
    requestId,
    etag: response.headers.get("ETag"),
    idempotentReplay: response.headers.get("Idempotent-Replay") === "true",
  };
}

export interface BinaryResponse {
  blob: Blob;
  contentType: string;
  headers: Headers;
  requestId: string;
}

/** A binary download (S4, D5). The bytes are fetched with the session cookie; no URL is handed out. */
export async function requestBinary(
  path: string,
  options: Omit<RequestOptions, "body" | "form"> = {},
): Promise<BinaryResponse> {
  const { response, requestId } = await send("GET", path, options, "*/*");
  const blob = await response.blob();
  return {
    blob,
    contentType: response.headers.get("Content-Type") ?? blob.type,
    headers: response.headers,
    requestId,
  };
}

export const http = {
  get: <T>(path: string, options?: Omit<RequestOptions, "body" | "form">) =>
    request<T>("GET", path, options),
  getBinary: requestBinary,
  post: <T>(path: string, options?: RequestOptions) => request<T>("POST", path, options),
  put: <T>(path: string, options?: RequestOptions) => request<T>("PUT", path, options),
  patch: <T>(path: string, options?: RequestOptions) => request<T>("PATCH", path, options),
  delete: <T>(path: string, options?: RequestOptions) => request<T>("DELETE", path, options),
};
