"""Unit tests for UUIDv7, password hashing, CSRF tokens, crypto envelope, and config."""

from __future__ import annotations

import base64
import os
import uuid

import pytest
from cryptography.exceptions import InvalidTag

from app.config import Settings
from app.core.crypto import decrypt_source_bytes, encrypt_source_bytes
from app.core.ids import uuid7
from app.core.security import (
    derive_csrf_token,
    generate_opaque_token,
    hash_password,
    hash_token,
    verify_csrf_token,
    verify_password,
)


def test_uuid7_version_and_ordering() -> None:
    u1 = uuid7()
    u2 = uuid7()
    assert u1.version == 7
    assert u2.version == 7
    assert u1 != u2
    assert u1.bytes[8] & 0xC0 == 0x80  # RFC 4122 variant


def test_argon2id_password_roundtrip() -> None:
    pw = "Vaidh-Test-Passphrase!2027"
    hashed = hash_password(pw)
    assert hashed.startswith("$argon2id$")
    assert verify_password(hashed, pw) is True
    assert verify_password(hashed, "wrong-password") is False


def test_opaque_token_and_csrf_derivation() -> None:
    token = generate_opaque_token(32)
    digest = hash_token(token)
    assert len(digest) == 32
    assert digest == hash_token(token)

    sid = uuid7()
    secret = "test-csrf-secret-key"
    csrf = derive_csrf_token(sid, secret)
    assert verify_csrf_token(sid, csrf, secret) is True
    assert verify_csrf_token(sid, csrf + "x", secret) is False
    assert verify_csrf_token(uuid7(), csrf, secret) is False


def test_aes_gcm_envelope_roundtrip_and_aad_binding() -> None:
    master_key = os.urandom(32)
    file_id = uuid7()
    case_id = uuid7()
    plaintext = (
        b"Confidential legal document bytes - "
        b"\xe0\xa4\xb9\xe0\xa4\xbf\xe0\xa4\xa8\xe0\xa5\x8d\xe0\xa4\xa6\xe0\xa5\x80"
    )

    enc = encrypt_source_bytes(
        plaintext,
        file_id=file_id,
        case_id=case_id,
        master_key=master_key,
        kek_id="test-kek-1",
    )
    assert enc.ciphertext != plaintext
    assert len(enc.nonce) == 12
    assert enc.size_bytes == len(plaintext)

    dec = decrypt_source_bytes(
        ciphertext=enc.ciphertext,
        nonce=enc.nonce,
        wrapped_dek=enc.wrapped_dek,
        file_id=file_id,
        case_id=case_id,
        master_key=master_key,
        expected_sha256=enc.sha256,
    )
    assert dec == plaintext

    # Copying ciphertext to another case must fail decryption (AAD mismatch).
    with pytest.raises(InvalidTag):
        decrypt_source_bytes(
            ciphertext=enc.ciphertext,
            nonce=enc.nonce,
            wrapped_dek=enc.wrapped_dek,
            file_id=file_id,
            case_id=uuid.uuid4(),
            master_key=master_key,
            expected_sha256=enc.sha256,
        )


def test_settings_rejects_sync_database_url() -> None:
    with pytest.raises(ValueError, match="postgresql\\+asyncpg://"):
        Settings(database_url="postgresql://user:pass@localhost:5432/vaidh")


def test_settings_decodes_32_byte_master_key() -> None:
    key = os.urandom(32)
    s = Settings(master_key_b64=base64.b64encode(key).decode("ascii"))
    assert s.get_master_key_bytes() == key


def test_default_database_url_uses_ipv4_loopback() -> None:
    s = Settings(_env_file=None)
    assert "@127.0.0.1:5432/" in s.database_url
    assert "@localhost:" not in s.database_url


def test_verify_csrf_token_handles_non_ascii_safely() -> None:
    sid = uuid7()
    secret = "test-csrf-secret-key"
    assert verify_csrf_token(sid, "café", secret) is False
    assert verify_csrf_token(sid, "हिन्दी", secret) is False


def test_production_settings_rejects_dev_defaults_and_insecure_urls() -> None:
    with pytest.raises(ValueError) as exc_info:
        Settings(
            _env_file=None,
            app_env="production",
            demo_mode=True,
            cookie_secure=False,
            cors_origins="http://localhost:3000,*",
            ai_provider="gemini",
            gemini_api_key="",
            google_client_id="cid.apps.googleusercontent.com",
            google_client_secret="secret",
            google_oauth_redirect_uri="http://127.0.0.1:3000/api/v1/auth/google/callback",
        )
    msg = str(exc_info.value)
    assert "SESSION_SECRET" in msg
    assert "MASTER_KEY_B64" in msg
    assert "DATABASE_URL" in msg
    assert "DEMO_MODE" in msg
    assert "COOKIE_SECURE" in msg
    assert "CORS_ORIGINS" in msg
    assert "GOOGLE_OAUTH_REDIRECT_URI" in msg
    assert "GEMINI_API_KEY" in msg


def test_production_settings_accepts_hardened_configuration() -> None:
    key = base64.b64encode(os.urandom(32)).decode("ascii")
    s = Settings(
        _env_file=None,
        app_env="production",
        demo_mode=False,
        database_url="postgresql+asyncpg://vaidh_app:StrongUniqueDbPw9876@db.internal:5432/vaidh",
        session_secret="p" * 48,
        master_key_b64=key,
        cookie_secure=True,
        cors_origins="https://app.vaidh.example",
        frontend_url="https://app.vaidh.example",
        ai_provider="gemini",
        gemini_api_key="real-key-placeholder-for-unit-validation-only",
        google_client_id="cid.apps.googleusercontent.com",
        google_client_secret="prod-secret-placeholder",
        google_oauth_redirect_uri="https://app.vaidh.example/api/v1/auth/google/callback",
        sentry_traces_sample_rate=0.1,
    )
    assert s.is_development is False
    assert s.cookie_secure is True
    assert s.frontend_origin == "https://app.vaidh.example"
    assert s.effective_cookie_samesite == "lax"
    assert s.sentry_traces_sample_rate == 0.1


def test_cross_site_production_samesite_and_frontend_url_validation() -> None:
    key = base64.b64encode(os.urandom(32)).decode("ascii")

    # SameSite=None without Secure is rejected everywhere.
    with pytest.raises(ValueError, match="COOKIE_SECURE must be true"):
        Settings(_env_file=None, app_env="development", cookie_samesite="none", cookie_secure=False)

    # Vercel frontend + Render backend automatically selects SameSite=None; Secure when omitted.
    cross = Settings(
        _env_file=None,
        app_env="production",
        demo_mode=False,
        database_url="postgresql+asyncpg://vaidh_app:StrongUniqueDbPw9876@db.internal:5432/vaidh",
        session_secret="p" * 48,
        master_key_b64=key,
        cookie_secure=True,
        cors_origins="https://vaidh-legal-workspace.vercel.app",
        frontend_url="https://vaidh-legal-workspace.vercel.app/",
        google_client_id="cid.apps.googleusercontent.com",
        google_client_secret="prod-secret-placeholder",
        google_oauth_redirect_uri=(
            "https://vaidh-legal-workspace.onrender.com/api/v1/auth/google/callback"
        ),
    )
    assert cross.frontend_origin == "https://vaidh-legal-workspace.vercel.app"
    assert cross.effective_cookie_samesite == "none"

    # Explicit COOKIE_SAMESITE=lax is honored even on cross-site hosts (e.g. proxy mode).
    explicit_lax = Settings(
        _env_file=None,
        app_env="production",
        demo_mode=False,
        database_url="postgresql+asyncpg://vaidh_app:StrongUniqueDbPw9876@db.internal:5432/vaidh",
        session_secret="p" * 48,
        master_key_b64=key,
        cookie_secure=True,
        cookie_samesite="lax",
        cors_origins="https://vaidh-legal-workspace.vercel.app",
        frontend_url="https://vaidh-legal-workspace.vercel.app",
        google_client_id="cid.apps.googleusercontent.com",
        google_client_secret="prod-secret-placeholder",
        google_oauth_redirect_uri=(
            "https://vaidh-legal-workspace.onrender.com/api/v1/auth/google/callback"
        ),
    )
    assert explicit_lax.effective_cookie_samesite == "lax"

    # Invalid FRONTEND_URL rejected in production.
    for bad_fe in (
        "http://vaidh-legal-workspace.vercel.app",
        "https://127.0.0.1:3000",
        "https://vaidh-legal-workspace.vercel.app/login",
    ):
        with pytest.raises(ValueError, match="FRONTEND_URL"):
            Settings(
                _env_file=None,
                app_env="production",
                demo_mode=False,
                database_url=(
                    "postgresql+asyncpg://vaidh_app:StrongUniqueDbPw9876@db.internal:5432/vaidh"
                ),
                session_secret="p" * 48,
                master_key_b64=key,
                cookie_secure=True,
                cors_origins="https://vaidh-legal-workspace.vercel.app",
                frontend_url=bad_fe,
            )


def test_cors_allows_exact_vercel_origin_with_credentials() -> None:
    from fastapi import FastAPI
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.testclient import TestClient

    origin = "https://vaidh-legal-workspace.vercel.app"
    tapp = FastAPI()
    tapp.add_middleware(
        CORSMiddleware,
        allow_origins=[origin],
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-CSRF-Token", "X-Request-Id"],
    )

    @tapp.get("/api/v1/auth/me")
    async def _me() -> dict[str, bool]:
        return {"ok": True}

    with TestClient(tapp) as client:
        ok = client.options(
            "/api/v1/auth/me",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
            },
        )
        assert ok.status_code == 200
        assert ok.headers["access-control-allow-origin"] == origin
        assert ok.headers["access-control-allow-credentials"] == "true"

        evil = client.options(
            "/api/v1/auth/me",
            headers={
                "Origin": "https://evil.example",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert "access-control-allow-origin" not in evil.headers


def test_test_database_guard_rejects_non_test_databases() -> None:
    from tests.conftest import assert_safe_test_database_url

    assert assert_safe_test_database_url(
        "postgresql+asyncpg://vaidh:pw@127.0.0.1:5432/vaidh_test", app_env="test"
    ).endswith("/vaidh_test")

    for bad_db in ("vaidh", "postgres", "production_db"):
        with pytest.raises(RuntimeError, match="Refusing to run destructive pytest fixtures"):
            assert_safe_test_database_url(
                f"postgresql+asyncpg://vaidh:pw@127.0.0.1:5432/{bad_db}", app_env="test"
            )

    with pytest.raises(RuntimeError, match="APP_ENV"):
        assert_safe_test_database_url(
            "postgresql+asyncpg://vaidh:pw@127.0.0.1:5432/vaidh_test", app_env="production"
        )
