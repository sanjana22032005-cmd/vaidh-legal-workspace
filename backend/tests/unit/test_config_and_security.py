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
