"""UUIDv7 (RFC 9562) time-ordered primary key generation."""

from __future__ import annotations

import secrets
import time
import uuid


def uuid7() -> uuid.UUID:
    """Generate a time-ordered UUIDv7 per RFC 9562."""
    timestamp_ms = time.time_ns() // 1_000_000
    rand_bytes = secrets.token_bytes(10)

    # 48-bit Unix epoch milliseconds
    ts_bytes = timestamp_ms.to_bytes(6, byteorder="big")
    # 12-bit rand_a with version 7 (0111) in top nibble
    rand_a = int.from_bytes(rand_bytes[:2], byteorder="big") & 0x0FFF
    ver_and_rand_a = (0x7000 | rand_a).to_bytes(2, byteorder="big")
    # 62-bit rand_b with RFC 4122 variant (10) in top two bits
    rand_b_0 = (rand_bytes[2] & 0x3F) | 0x80
    raw = ts_bytes + ver_and_rand_a + bytes([rand_b_0]) + rand_bytes[3:]
    return uuid.UUID(bytes=raw)


NIL_UUID = uuid.UUID("00000000-0000-0000-0000-000000000000")
