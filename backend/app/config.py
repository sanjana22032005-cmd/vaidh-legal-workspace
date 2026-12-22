"""Application configuration loaded from environment variables."""

from __future__ import annotations

import base64
from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine.url import make_url

_ROOT_DIR = Path(__file__).resolve().parents[2]
_ENV_FILE = _ROOT_DIR / ".env"

_DEV_SESSION_SECRETS = frozenset(
    {
        "dev-only-change-me-session-secret",
        "replace-with-32-byte-hex-secret",
        "changeme",
    }
)
_DEV_DB_PASSWORDS = frozenset(
    {
        "vaidh_local_dev_password",
        "replace-with-strong-password",
        "changeme",
        "postgres",
    }
)
_DEV_SEED_PASSWORD = "VaidhLocal!2027"
_LOCAL_HOSTNAMES = frozenset({"localhost", "127.0.0.1", "0.0.0.0", "::1"})
# Shared multi-tenant hosting suffixes where distinct subdomains are cross-site per PSL.
_MULTI_TENANT_PUBLIC_SUFFIXES = (
    ".vercel.app",
    ".onrender.com",
    ".netlify.app",
    ".pages.dev",
    ".workers.dev",
    ".github.io",
    ".herokuapp.com",
)


def _registrable_site(hostname: str) -> str:
    host = hostname.strip().lower().rstrip(".")
    for suffix in _MULTI_TENANT_PUBLIC_SUFFIXES:
        if host.endswith(suffix):
            return host
    parts = host.split(".")
    if len(parts) >= 2:
        return ".".join(parts[-2:])
    return host


def _is_placeholder(value: str) -> bool:
    low = value.strip().lower()
    return not low or low.startswith("replace-with-") or low in {"changeme", "todo"}


class Settings(BaseSettings):
    """Typed runtime settings for the VAIDH modular monolith."""

    model_config = SettingsConfigDict(
        env_file=str(_ENV_FILE) if _ENV_FILE.exists() else None,
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    app_name: str = "VAIDH Workspace API"
    app_env: str = "development"
    api_v1_prefix: str = "/api/v1"
    cors_origins: str = "http://localhost:3000"
    frontend_url: str = "http://127.0.0.1:3000"

    database_url: str = Field(
        default="postgresql+asyncpg://vaidh:vaidh_local_dev_password@127.0.0.1:5432/vaidh"
    )
    db_echo: bool = False
    db_pool_size: int = 10
    db_max_overflow: int = 10
    db_pool_timeout: int = 30
    db_pool_recycle: int = 1800

    session_secret: str = Field(default="dev-only-change-me-session-secret")
    master_key_b64: str = Field(default="")
    kek_id: str = "local-kek-v1"
    session_cookie_name: str = "vaidh_session"
    session_idle_minutes: int = 60
    session_absolute_hours: int = 24
    cookie_secure: bool = False
    cookie_samesite: Literal["lax", "none", "strict"] = "lax"

    sample_data_dir: str = "../Workspace_Assignment/sample_data"
    demo_mode: bool = True
    seed_default_password: str = _DEV_SEED_PASSWORD

    # AI Assistant (optional real Gemini provider; defaults to deterministic DemoProvider).
    ai_provider: str = "demo"
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.5-flash-lite"
    ai_request_timeout_seconds: int = 30
    ai_max_input_chars: int = 12000
    ai_user_rate_limit_per_min: int = 10

    # Optional Google OAuth (Authorization Code + PKCE; server-side secrets only).
    google_client_id: str = ""
    google_client_secret: str = ""
    google_oauth_redirect_uri: str = "http://127.0.0.1:3000/api/v1/auth/google/callback"

    # Optional Sentry error monitoring (backend DSN only).
    sentry_dsn: str = ""
    sentry_release: str = ""
    sentry_traces_sample_rate: float = 0.0

    @field_validator("cookie_samesite", mode="before")
    @classmethod
    def normalize_cookie_samesite(cls, value: str) -> str:
        if not isinstance(value, str):
            raise ValueError("COOKIE_SAMESITE must be 'lax', 'none', or 'strict'")
        normalized = value.strip().lower()
        if normalized not in {"lax", "none", "strict"}:
            raise ValueError("COOKIE_SAMESITE must be 'lax', 'none', or 'strict'")
        return normalized

    @field_validator("sentry_traces_sample_rate")
    @classmethod
    def validate_traces_sample_rate(cls, value: float) -> float:
        if not 0.0 <= value <= 1.0:
            raise ValueError("SENTRY_TRACES_SAMPLE_RATE must be between 0.0 and 1.0")
        return value

    @model_validator(mode="after")
    def validate_production_settings(self) -> Settings:
        """Fail fast at startup if insecure development defaults are used in production."""
        if self.cookie_samesite == "none" and not self.cookie_secure:
            raise ValueError("COOKIE_SECURE must be true when COOKIE_SAMESITE=none")

        if self.is_development:
            return self

        errors: list[str] = []

        if (
            _is_placeholder(self.session_secret)
            or self.session_secret.strip() in _DEV_SESSION_SECRETS
            or len(self.session_secret.strip()) < 32
        ):
            errors.append(
                "SESSION_SECRET must be a non-default secret of at least 32 characters"
            )

        if _is_placeholder(self.master_key_b64):
            errors.append("MASTER_KEY_B64 must be configured in production")
        else:
            try:
                key = base64.b64decode(self.master_key_b64.strip())
                if len(key) != 32:
                    errors.append("MASTER_KEY_B64 must decode to exactly 32 bytes")
            except Exception:
                errors.append("MASTER_KEY_B64 must be valid base64 encoding of 32 bytes")

        try:
            parsed_db = make_url(self.database_url)
            db_pw = (parsed_db.password or "").strip()
            if _is_placeholder(db_pw) or db_pw in _DEV_DB_PASSWORDS:
                errors.append("DATABASE_URL must not use a default or placeholder password")
        except Exception:
            errors.append("DATABASE_URL could not be parsed")

        if self.demo_mode:
            errors.append("DEMO_MODE must be false in production")
            if self.seed_default_password.strip() == _DEV_SEED_PASSWORD:
                errors.append("SEED_DEFAULT_PASSWORD must not use the dev default in production")
        elif (
            "seed_default_password" in self.model_fields_set
            and self.seed_default_password.strip() == _DEV_SEED_PASSWORD
        ):
            errors.append("SEED_DEFAULT_PASSWORD must not use the dev default in production")

        if not self.cookie_secure:
            errors.append("COOKIE_SECURE must be true in production")

        parsed_frontend = urlparse(self.frontend_url.strip())
        if (
            parsed_frontend.scheme != "https"
            or not parsed_frontend.hostname
            or "*" in self.frontend_url
            or parsed_frontend.query
            or parsed_frontend.fragment
            or parsed_frontend.path not in {"", "/"}
        ):
            errors.append(
                "FRONTEND_URL must be an explicit https:// origin (no path, query, or wildcard) "
                "in production"
            )
        elif parsed_frontend.hostname.lower() in _LOCAL_HOSTNAMES:
            errors.append("FRONTEND_URL must not target localhost/127.0.0.1 in production")

        origins = self.cors_origin_list
        if not origins:
            errors.append("CORS_ORIGINS must declare at least one explicit HTTPS origin")
        for origin in origins:
            if "*" in origin:
                errors.append("CORS_ORIGINS must not contain wildcards with credentials enabled")
                break
            parsed = urlparse(origin)
            if parsed.scheme != "https" or not parsed.hostname:
                errors.append("CORS_ORIGINS entries must use https:// in production")
                break
            if parsed.hostname.lower() in _LOCAL_HOSTNAMES:
                errors.append("CORS_ORIGINS must not allow localhost/127.0.0.1 in production")
                break

        has_google_id = bool(self.google_client_id.strip())
        has_google_secret = bool(self.google_client_secret.strip())
        if has_google_id != has_google_secret:
            errors.append(
                "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must both be set when OAuth is enabled"
            )
        if has_google_id and has_google_secret:
            parsed_redir = urlparse(self.google_oauth_redirect_uri.strip())
            if parsed_redir.scheme != "https" or not parsed_redir.hostname:
                errors.append("GOOGLE_OAUTH_REDIRECT_URI must use https:// in production")
            elif parsed_redir.hostname.lower() in _LOCAL_HOSTNAMES:
                errors.append(
                    "GOOGLE_OAUTH_REDIRECT_URI must not target localhost/127.0.0.1 in production"
                )

        if self.ai_provider == "gemini" and _is_placeholder(self.gemini_api_key):
            errors.append("GEMINI_API_KEY must be configured when AI_PROVIDER=gemini in production")

        if errors:
            raise ValueError(
                "Invalid production configuration:\n- " + "\n- ".join(errors)
            )
        return self

    @property
    def google_oauth_configured(self) -> bool:
        return bool(
            self.google_client_id.strip()
            and self.google_client_secret.strip()
            and self.google_oauth_redirect_uri.strip()
        )

    @field_validator("ai_provider")
    @classmethod
    def validate_ai_provider(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in {"demo", "gemini"}:
            raise ValueError("AI_PROVIDER must be 'demo' or 'gemini'")
        return normalized

    @field_validator("database_url")
    @classmethod
    def validate_async_pg_url(cls, value: str) -> str:
        if not value.startswith("postgresql+asyncpg://"):
            raise ValueError("DATABASE_URL must use the postgresql+asyncpg:// driver")
        return value

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def frontend_origin(self) -> str:
        """Return normalized scheme://host[:port] frontend origin with no trailing slash."""
        raw = self.frontend_url.strip().rstrip("/")
        parsed = urlparse(raw)
        if parsed.scheme in {"http", "https"} and parsed.netloc:
            return f"{parsed.scheme}://{parsed.netloc}"
        return "http://127.0.0.1:3000"

    @property
    def effective_cookie_samesite(self) -> Literal["lax", "none", "strict"]:
        """Return session cookie SameSite attribute.

        Honors explicit COOKIE_SAMESITE. When omitted in production with COOKIE_SECURE=true
        and a cross-site FRONTEND_URL vs OAuth backend host (e.g. vercel.app vs onrender.com),
        defaults to 'none' so authenticated cross-origin requests carry the session cookie.
        """
        if "cookie_samesite" in self.model_fields_set:
            return self.cookie_samesite
        if not self.is_development and self.cookie_secure:
            fe_host = urlparse(self.frontend_origin).hostname or ""
            cb_host = urlparse(self.google_oauth_redirect_uri.strip()).hostname or ""
            if fe_host and cb_host and _registrable_site(fe_host) != _registrable_site(cb_host):
                return "none"
        return self.cookie_samesite

    @property
    def is_development(self) -> bool:
        return self.app_env.lower() in {"development", "dev", "local", "test"}

    @property
    def resolved_sample_data_dir(self) -> Path:
        candidate = Path(self.sample_data_dir)
        if candidate.is_absolute():
            return candidate
        backend_dir = Path(__file__).resolve().parents[1]
        return (backend_dir / candidate).resolve()

    def get_master_key_bytes(self) -> bytes:
        """Decode and validate the 32-byte AES-256 master key."""
        if not self.master_key_b64:
            raise ValueError("MASTER_KEY_B64 is not configured")
        key = base64.b64decode(self.master_key_b64)
        if len(key) != 32:
            raise ValueError("MASTER_KEY_B64 must decode to exactly 32 bytes")
        return key


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached settings instance."""
    return Settings()
