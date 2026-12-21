"""AES-256-GCM envelope encryption helpers for immutable source_files."""

from __future__ import annotations

import hashlib
import os
import uuid
from dataclasses import dataclass

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


@dataclass(frozen=True, slots=True)
class EncryptedPayload:
    """Encrypted original file bytes plus envelope metadata."""

    ciphertext: bytes
    nonce: bytes
    wrapped_dek: bytes
    kek_id: str
    sha256: str
    size_bytes: int


def _build_aad(file_id: uuid.UUID, case_id: uuid.UUID) -> bytes:
    """Bind ciphertext to its exact file_id and case_id."""
    return f"vaidh:source_file:{file_id}:{case_id}".encode("ascii")


def encrypt_source_bytes(
    plaintext: bytes,
    *,
    file_id: uuid.UUID,
    case_id: uuid.UUID,
    master_key: bytes,
    kek_id: str,
) -> EncryptedPayload:
    """Encrypt original file bytes with a fresh per-file DEK wrapped by master_key."""
    if len(master_key) != 32:
        raise ValueError("master_key must be exactly 32 bytes")

    aad = _build_aad(file_id, case_id)
    dek = os.urandom(32)
    nonce = os.urandom(12)
    ciphertext = AESGCM(dek).encrypt(nonce, plaintext, aad)

    wrap_nonce = os.urandom(12)
    wrapped_dek = wrap_nonce + AESGCM(master_key).encrypt(wrap_nonce, dek, aad)

    return EncryptedPayload(
        ciphertext=ciphertext,
        nonce=nonce,
        wrapped_dek=wrapped_dek,
        kek_id=kek_id,
        sha256=hashlib.sha256(plaintext).hexdigest(),
        size_bytes=len(plaintext),
    )


def decrypt_source_bytes(
    *,
    ciphertext: bytes,
    nonce: bytes,
    wrapped_dek: bytes,
    file_id: uuid.UUID,
    case_id: uuid.UUID,
    master_key: bytes,
    expected_sha256: str,
) -> bytes:
    """Unwrap DEK, decrypt file bytes, and verify plaintext SHA-256."""
    if len(master_key) != 32:
        raise ValueError("master_key must be exactly 32 bytes")
    if len(wrapped_dek) <= 12:
        raise ValueError("Invalid wrapped DEK length")

    aad = _build_aad(file_id, case_id)
    wrap_nonce = wrapped_dek[:12]
    dek = AESGCM(master_key).decrypt(wrap_nonce, wrapped_dek[12:], aad)
    plaintext = AESGCM(dek).decrypt(nonce, ciphertext, aad)

    actual_sha256 = hashlib.sha256(plaintext).hexdigest()
    if actual_sha256 != expected_sha256:
        raise ValueError("Decrypted payload failed SHA-256 integrity verification")
    return plaintext
