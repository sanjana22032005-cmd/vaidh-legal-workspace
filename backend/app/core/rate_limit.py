"""In-memory sliding-window rate limiter and failed-login lockout tracker.

Single-process modular monolith (1 uvicorn worker), per VAIDH_SYSTEM_ARCHITECTURE_FINAL.md.
"""

from __future__ import annotations

import threading
import time
from collections import defaultdict, deque

from app.core.errors import AppError


class SlidingWindowRateLimiter:
    """Thread-safe sliding-window limiter raising 429 rate_limited on excess."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._failure_hits: dict[str, deque[float]] = defaultdict(deque)
        self._failed_logins: dict[str, deque[float]] = defaultdict(deque)
        self._locked_until: dict[str, float] = {}

    def check(self, key: str, *, limit: int, window_seconds: float = 60.0) -> None:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            bucket = self._hits[key]
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= limit:
                retry_after = max(1, int(window_seconds - (now - bucket[0])) + 1)
                raise AppError(
                    status_code=429,
                    code="rate_limited",
                    message="Too many requests. Please try again later.",
                    details={"retry_after_seconds": retry_after},
                    headers={"Retry-After": str(retry_after)},
                )
            bucket.append(now)

    def check_failure_limit(
        self, key: str, *, limit: int, window_seconds: float = 60.0
    ) -> None:
        """Enforce a sliding-window limit counting only failed attempts (e.g. per-IP login)."""
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            bucket = self._failure_hits[key]
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= limit:
                retry_after = max(1, int(window_seconds - (now - bucket[0])) + 1)
                raise AppError(
                    status_code=429,
                    code="rate_limited",
                    message="Too many failed attempts. Please try again later.",
                    details={"retry_after_seconds": retry_after},
                    headers={"Retry-After": str(retry_after)},
                )

    def record_failure(self, key: str, *, window_seconds: float = 60.0) -> None:
        """Record one failed attempt inside the sliding window for `key`."""
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            bucket = self._failure_hits[key]
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            bucket.append(now)

    def check_login_lock(self, email_key: str) -> None:
        now = time.monotonic()
        with self._lock:
            until = self._locked_until.get(email_key)
            if until is not None and until > now:
                retry_after = max(1, int(until - now) + 1)
                raise AppError(
                    status_code=423,
                    code="account_locked",
                    message="Account temporarily locked due to repeated failed sign-in attempts.",
                    details={"retry_after_seconds": retry_after},
                    headers={"Retry-After": str(retry_after)},
                )
            if until is not None:
                self._locked_until.pop(email_key, None)

    def record_login_failure(
        self,
        email_key: str,
        *,
        threshold: int = 8,
        window_seconds: float = 300.0,
        lockout_seconds: float = 60.0,
    ) -> None:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            bucket = self._failed_logins[email_key]
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            bucket.append(now)
            if len(bucket) >= threshold:
                self._locked_until[email_key] = now + lockout_seconds
                bucket.clear()

    def clear_login_failures(self, email_key: str) -> None:
        with self._lock:
            self._failed_logins.pop(email_key, None)
            self._locked_until.pop(email_key, None)

    def reset_all(self) -> None:
        """Clear all counters (used by test fixtures)."""
        with self._lock:
            self._hits.clear()
            self._failure_hits.clear()
            self._failed_logins.clear()
            self._locked_until.clear()


rate_limiter = SlidingWindowRateLimiter()
