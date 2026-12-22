"""Optional Sentry backend monitoring with strict PII/secret/legal-content scrubbing."""

from __future__ import annotations

import re
from typing import Any

_INITIALIZED = False

_SENSITIVE_KEYS = frozenset(
    {
        "authorization",
        "cookie",
        "set-cookie",
        "x-csrf-token",
        "password",
        "password_hash",
        "new_password",
        "confirm_password",
        "db_password",
        "postgres_password",
        "database_url",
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
        "ciphertext",
        "wrapped_dek",
        "nonce",
        "master_key_b64",
        "session_secret",
        "sentry_dsn",
        "dsn",
        "email",
        "body",
        "plain_text",
        "content",
        "quote",
        "text",
        "blocks",
        "search_text",
        "original_filename",
        "file_path",
        "client_name",
        "display_name",
        "full_name",
        "x-forwarded-for",
        "ip",
        "ip_address",
    }
)

_SECRET_VALUE_RE = re.compile(
    r"("
    r"AIza[0-9A-Za-z\-_]{20,}"
    r"|sntry[a-z]?_[0-9A-Za-z\-_]{10,}"
    r"|Bearer\s+[0-9A-Za-z\-_.]+"
    r"|https?://[0-9a-f]{16,}@[a-z0-9.\-]*ingest[a-z0-9.\-]*sentry\.io/\d+"
    r"|eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+"
    r"|\$argon2[a-z]+\$[^\s\"']+"
    r"|[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}"
    r")",
    re.IGNORECASE,
)


def _scrub_string(value: str) -> str:
    return _SECRET_VALUE_RE.sub("[Filtered]", value)


def scrub_event_data(obj: Any) -> Any:
    """Recursively redact sensitive keys and secret-shaped strings from Sentry payloads."""
    if isinstance(obj, dict):
        cleaned: dict[str, Any] = {}
        for k, v in obj.items():
            if str(k).lower() in _SENSITIVE_KEYS:
                cleaned[k] = "[Filtered]"
            else:
                cleaned[k] = scrub_event_data(v)
        return cleaned
    if isinstance(obj, list):
        return [scrub_event_data(item) for item in obj]
    if isinstance(obj, str):
        return _scrub_string(obj)
    return obj


def _before_send(event: dict[str, Any], _hint: dict[str, Any]) -> dict[str, Any]:
    req = event.get("request")
    if isinstance(req, dict):
        req.pop("data", None)
        req.pop("cookies", None)
        req.pop("query_string", None)
        if "headers" in req:
            req["headers"] = scrub_event_data(req["headers"])
    if "extra" in event:
        event["extra"] = scrub_event_data(event["extra"])
    if "contexts" in event:
        event["contexts"] = scrub_event_data(event["contexts"])
    if "user" in event and isinstance(event["user"], dict):
        event["user"].pop("email", None)
        event["user"].pop("ip_address", None)
        event["user"].pop("username", None)
    if "breadcrumbs" in event:
        event["breadcrumbs"] = scrub_event_data(event["breadcrumbs"])
    if "message" in event and isinstance(event["message"], str):
        event["message"] = _scrub_string(event["message"])
    if "exception" in event and isinstance(event["exception"], dict):
        for val in event["exception"].get("values", []):
            if isinstance(val, dict) and isinstance(val.get("value"), str):
                val["value"] = _scrub_string(val["value"])
    return event


def _before_breadcrumb(crumb: dict[str, Any], _hint: dict[str, Any]) -> dict[str, Any]:
    return scrub_event_data(crumb)


def init_sentry(
    *,
    dsn: str,
    environment: str,
    release: str = "",
    traces_sample_rate: float = 0.0,
) -> bool:
    """Initialize Sentry once if a DSN is provided. Returns True when enabled."""
    global _INITIALIZED
    cleaned_dsn = dsn.strip()
    if not cleaned_dsn or _INITIALIZED:
        return False

    import sentry_sdk

    clamped_rate = max(0.0, min(1.0, float(traces_sample_rate)))
    resolved_release = release.strip() or "vaidh-backend@0.1.0"
    sentry_sdk.init(
        dsn=cleaned_dsn,
        environment=environment.strip() or "development",
        release=resolved_release,
        traces_sample_rate=clamped_rate,
        data_collection={
            "user_info": False,
            "cookies": {"mode": "off"},
            "http_headers": {"request": {"mode": "off"}},
            "http_bodies": [],
            "url_query_params": {"mode": "off"},
            "graphql": {"document": False, "variables": False},
            "gen_ai": {"inputs": False, "outputs": False},
            "mcp": {"inputs": False, "outputs": False},
            "database_query_data": False,
            "queues": False,
            "stack_frame_variables": False,
            "frame_context_lines": 0,
        },
        before_send=_before_send,
        before_breadcrumb=_before_breadcrumb,
    )
    _INITIALIZED = True
    return True


def capture_backend_exception(
    exc: BaseException,
    *,
    request_id: str | None = None,
    tags: dict[str, str] | None = None,
) -> str | None:
    """Capture an unexpected or 5xx backend exception safely (no-op when disabled)."""
    if not _INITIALIZED:
        return None
    try:
        import sentry_sdk

        with sentry_sdk.new_scope() as scope:
            if request_id:
                scope.set_tag("request_id", request_id)
            if tags:
                for k, v in tags.items():
                    scope.set_tag(k, _scrub_string(str(v)))
            return sentry_sdk.capture_exception(exc)
    except Exception:
        return None
