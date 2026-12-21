"""Abstract AIProvider protocol, IO dataclasses, and safe typed error classes."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol


class AIProviderError(Exception):
    """Base safe error raised by AI providers (never carries secrets or doc text)."""

    def __init__(self, code: str, message: str, *, status_code: int = 502) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


class AiConfigError(AIProviderError):
    def __init__(
        self,
        code: str = "ai_not_configured",
        message: str = "AI provider is not configured.",
    ) -> None:
        super().__init__(code=code, message=message, status_code=503)


class AiQuotaExceededError(AIProviderError):
    def __init__(
        self,
        code: str = "ai_quota_exceeded",
        message: str = "AI free-tier rate limit or quota has been reached. Try again later.",
    ) -> None:
        super().__init__(code=code, message=message, status_code=429)


class AiTimeoutError(AIProviderError):
    def __init__(
        self,
        code: str = "ai_timeout",
        message: str = "AI provider timed out before responding.",
    ) -> None:
        super().__init__(code=code, message=message, status_code=504)


@dataclass(frozen=True, slots=True)
class AiInput:
    """Minimal authorized input payload sent to an AIProvider."""

    action_type: str
    instruction: str
    selection_text: str
    context_items: list[dict[str, str]] = field(default_factory=list)
    demo_scenario: str | None = None
    attempt_no: int = 1


@dataclass(frozen=True, slots=True)
class AiOutput:
    """Normalized reply produced by an AIProvider."""

    provider_reply_id: str
    proposed_text: str
    model_name: str | None = None
    source_refs: list[dict] = field(default_factory=list)


class AIProvider(Protocol):
    """Protocol implemented by DemoProvider and GeminiProvider."""

    key: str

    async def generate(self, request: AiInput) -> AiOutput:
        """Generate one candidate proposal for review (never writes to the DB)."""
        ...
