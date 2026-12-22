"""Google OAuth 2.0 Authorization Code + PKCE helpers and HMAC-signed state cookie.

Security guarantees:
- Cryptographic state, nonce, and PKCE S256 verifier stored in an HttpOnly SameSite=Lax
  cookie signed with HMAC-SHA256(SESSION_SECRET).
- Verifies Google ID token signature, issuer, audience (GOOGLE_CLIENT_ID), expiry,
  email_verified == True, and nonce (constant-time compare).
- Never exposes GOOGLE_CLIENT_SECRET or Google tokens to the browser or audit log.
- Never auto-provisions users into an existing firm (multi-tenant isolation preserved).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import secrets
import time
from typing import Any
from urllib.parse import urlencode

import httpx
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token as google_id_token

logger = logging.getLogger(__name__)

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
OAUTH_STATE_COOKIE = "vaidh_oauth_state"
OAUTH_STATE_TTL_SECONDS = 600
ID_TOKEN_CLOCK_SKEW_SECONDS = 60
SAFE_OAUTH_ERROR_CODES = frozenset(
    {
        "token_exchange_failed",
        "missing_id_token",
        "invalid_issuer",
        "missing_sub",
        "email_not_verified",
        "nonce_mismatch",
    }
)


def generate_pkce_pair() -> tuple[str, str]:
    """Return (code_verifier, S256 code_challenge)."""
    verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return verifier, challenge


def sign_oauth_state(
    *,
    state: str,
    nonce: str,
    code_verifier: str,
    secret: str,
    intent: str = "login",
    now_ts: int | None = None,
) -> str:
    """Create a tamper-evident HMAC-SHA256 signed state cookie payload."""
    safe_intent = "register" if intent == "register" else "login"
    payload = {
        "s": state,
        "n": nonce,
        "v": code_verifier,
        "i": safe_intent,
        "exp": (int(time.time()) if now_ts is None else now_ts) + OAUTH_STATE_TTL_SECONDS,
    }
    raw = base64.urlsafe_b64encode(
        json.dumps(payload, separators=(",", ":")).encode("utf-8")
    ).rstrip(b"=")
    sig = hmac.new(secret.encode("utf-8"), raw, hashlib.sha256).digest()
    sig_b64 = base64.urlsafe_b64encode(sig).rstrip(b"=")
    return f"{raw.decode('ascii')}.{sig_b64.decode('ascii')}"


def verify_oauth_state(
    cookie_val: str | None, *, expected_state: str, secret: str
) -> dict[str, Any] | None:
    """Verify HMAC signature, expiry, and state match (constant-time)."""
    if not cookie_val or "." not in cookie_val or not expected_state:
        return None
    raw_part, sig_part = cookie_val.split(".", 1)
    expected_sig = base64.urlsafe_b64encode(
        hmac.new(secret.encode("utf-8"), raw_part.encode("ascii"), hashlib.sha256).digest()
    ).rstrip(b"=").decode("ascii")
    if not hmac.compare_digest(expected_sig.encode("ascii"), sig_part.encode("ascii")):
        return None
    try:
        padded = raw_part + "=" * (-len(raw_part) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
    except Exception:
        return None
    if not isinstance(payload, dict):
        return None
    if int(payload.get("exp", 0)) < int(time.time()):
        return None
    if not hmac.compare_digest(str(payload.get("s", "")), expected_state):
        return None
    return payload


def build_google_auth_url(
    *,
    client_id: str,
    redirect_uri: str,
    state: str,
    nonce: str,
    code_challenge: str,
) -> str:
    params = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "nonce": nonce,
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
        "prompt": "select_account",
    }
    return f"{GOOGLE_AUTH_URL}?{urlencode(params)}"


async def exchange_code_for_id_token(
    *,
    code: str,
    client_id: str,
    client_secret: str,
    redirect_uri: str,
    code_verifier: str,
) -> str:
    """Exchange authorization code + PKCE verifier with Google token endpoint."""
    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.post(
            GOOGLE_TOKEN_URL,
            data={
                "code": code,
                "client_id": client_id,
                "client_secret": client_secret,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
                "code_verifier": code_verifier,
            },
        )
    if resp.status_code != 200:
        oauth_err = "unknown"
        try:
            body = resp.json()
            if isinstance(body, dict) and isinstance(body.get("error"), str):
                oauth_err = body["error"][:64]
        except Exception:
            pass
        logger.warning(
            "Google token exchange rejected: status=%s error=%s",
            resp.status_code,
            oauth_err,
        )
        raise ValueError("token_exchange_failed")
    data = resp.json()
    raw_id_token = data.get("id_token")
    if not raw_id_token or not isinstance(raw_id_token, str):
        raise ValueError("missing_id_token")
    return raw_id_token


def verify_google_id_token_claims(
    raw_id_token: str,
    *,
    client_id: str,
    expected_nonce: str,
) -> dict[str, Any]:
    """Verify Google ID token signature, issuer, audience, expiry, email_verified, and nonce."""
    claims = google_id_token.verify_oauth2_token(
        raw_id_token,
        google_requests.Request(),
        audience=client_id,
        clock_skew_in_seconds=ID_TOKEN_CLOCK_SKEW_SECONDS,
    )
    if claims.get("iss") not in {"accounts.google.com", "https://accounts.google.com"}:
        raise ValueError("invalid_issuer")
    if not claims.get("sub") or not isinstance(claims.get("sub"), str):
        raise ValueError("missing_sub")
    if not claims.get("email") or claims.get("email_verified") is not True:
        raise ValueError("email_not_verified")
    if not hmac.compare_digest(str(claims.get("nonce", "")), expected_nonce):
        raise ValueError("nonce_mismatch")
    return claims
