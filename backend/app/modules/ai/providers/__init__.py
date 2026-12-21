"""AIProvider interface and factory selecting DemoProvider (default) or GeminiProvider."""

from __future__ import annotations

from app.config import get_settings
from app.modules.ai.providers.base import (
    AiConfigError,
    AiInput,
    AiOutput,
    AIProvider,
    AIProviderError,
    AiQuotaExceededError,
    AiTimeoutError,
)
from app.modules.ai.providers.demo import DemoProvider
from app.modules.ai.providers.gemini import GeminiProvider


def get_ai_provider(provider_key: str | None = None) -> AIProvider:
    """Return the configured AIProvider instance (defaults to DemoProvider)."""
    settings = get_settings()
    key = (provider_key or settings.ai_provider).strip().lower()
    if key == "gemini":
        return GeminiProvider(
            api_key=settings.gemini_api_key,
            model=settings.gemini_model,
            timeout_seconds=settings.ai_request_timeout_seconds,
            max_input_chars=settings.ai_max_input_chars,
        )
    return DemoProvider(sample_data_dir=settings.resolved_sample_data_dir)


__all__ = [
    "AIProvider",
    "AIProviderError",
    "AiConfigError",
    "AiInput",
    "AiOutput",
    "AiQuotaExceededError",
    "AiTimeoutError",
    "DemoProvider",
    "GeminiProvider",
    "get_ai_provider",
]
