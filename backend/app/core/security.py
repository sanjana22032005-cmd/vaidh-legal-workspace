"""Password hashing (Argon2id), opaque token hashing, and derived CSRF tokens."""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import uuid

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError

_password_hasher = PasswordHasher(
    time_cost=2,
    memory_cost=65536,
    parallelism=1,
    hash_len=32,
    salt_len=16,
)


def hash_password(password: str) -> str:
    """Hash a plaintext password using Argon2id."""
    return _password_hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    """Verify a plaintext password against an Argon2id hash."""
    try:
        return _password_hasher.verify(password_hash, password)
    except VerifyMismatchError:
        return False
    except Exception:
        return False


def generate_opaque_token(num_bytes: int = 32) -> str:
    """Generate a URL-safe cryptographically strong opaque token."""
    return secrets.token_urlsafe(num_bytes)


def hash_token(token: str) -> bytes:
    """Return the raw 32-byte SHA-256 digest of a session or invitation token."""
    return hashlib.sha256(token.encode("utf-8")).digest()


def derive_csrf_token(session_id: uuid.UUID, secret: str) -> str:
    """Derive a stateless CSRF token via HMAC-SHA256(secret, session_id)."""
    mac = hmac.new(
        secret.encode("utf-8"),
        f"vaidh-csrf:{session_id}".encode(),
        hashlib.sha256,
    ).digest()
    return base64.urlsafe_b64encode(mac).rstrip(b"=").decode("ascii")


def verify_csrf_token(session_id: uuid.UUID, candidate: str, secret: str) -> bool:
    """Constant-time verification of a derived CSRF token (safe for non-ASCII input)."""
    expected = derive_csrf_token(session_id, secret)
    return hmac.compare_digest(expected.encode("utf-8"), candidate.encode("utf-8"))
