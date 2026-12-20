/**
 * The CSRF token (API contracts §1.2) is returned by login and GET /auth/me.
 * It lives in memory only: never in localStorage, sessionStorage or a cookie.
 */
let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export function getCsrfToken(): string | null {
  return csrfToken;
}
