"""Unit tests for GeminiProvider and DemoProvider (no real API key required in CI)."""

from __future__ import annotations

import asyncio
import os
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from app.modules.ai.providers import (
    AiConfigError,
    AiInput,
    AIProviderError,
    AiQuotaExceededError,
    AiTimeoutError,
    DemoProvider,
    GeminiProvider,
)


def _sample_input(**overrides) -> AiInput:
    base = {
        "action_type": "rewrite",
        "instruction": "Make this clause clearer without changing the liability amount.",
        "selection_text": (
            "The Seller’s aggregate liability under this agreement shall not exceed INR 3,000,000."
        ),
        "context_items": [
            {"kind": "instruction", "title": "Style", "body": "Use plain English."}
        ],
    }
    base.update(overrides)
    return AiInput(**base)


async def test_demo_provider_all_workflows_without_api_key() -> None:
    provider = DemoProvider()
    for action in ("rewrite", "summarize", "explain", "draft", "suggest"):
        out = await provider.generate(_sample_input(action_type=action))
        assert out.proposed_text
        assert out.provider_reply_id.startswith("demo-")
        assert out.model_name == "demo-scripted-v1"


async def test_demo_provider_failed_scenario_on_attempt_1_only() -> None:
    provider = DemoProvider()
    with pytest.raises(AIProviderError) as exc:
        await provider.generate(_sample_input(demo_scenario="FAILED", attempt_no=1))
    assert exc.value.code == "ai_provider_error"

    out = await provider.generate(_sample_input(demo_scenario="FAILED", attempt_no=2))
    assert out.proposed_text


async def test_gemini_provider_valid_mocked_reply_and_workflows() -> None:
    fake_client = MagicMock()
    fake_client.models.generate_content.return_value = SimpleNamespace(
        text="The Seller's total liability under this agreement is limited to INR 3,000,000.",
        response_id="resp-gem-123",
    )
    provider = GeminiProvider(
        api_key="AIzaFakeTestKeyNotReal000000",
        model="gemini-3.5-flash-lite",
        timeout_seconds=10,
        client=fake_client,
    )
    for action in ("rewrite", "summarize", "explain", "draft", "suggest"):
        out = await provider.generate(_sample_input(action_type=action))
        assert out.provider_reply_id == "resp-gem-123"
        assert "INR 3,000,000" in out.proposed_text
        assert out.model_name == "gemini-3.5-flash-lite"


async def test_gemini_provider_missing_api_key() -> None:
    provider = GeminiProvider(api_key="", model="gemini-3.5-flash-lite")
    with pytest.raises(AiConfigError) as exc:
        await provider.generate(_sample_input())
    assert exc.value.code == "ai_not_configured"


async def test_gemini_provider_invalid_credentials_never_leak_key() -> None:
    secret_key = "AIzaSuperSecretFakeKey987654"
    fake_client = MagicMock()
    fake_client.models.generate_content.side_effect = RuntimeError(
        f"403 API_KEY_INVALID for key={secret_key}"
    )
    provider = GeminiProvider(api_key=secret_key, client=fake_client)
    with pytest.raises(AiConfigError) as exc:
        await provider.generate(_sample_input())
    assert exc.value.code == "ai_auth_failed"
    assert secret_key not in str(exc.value)
    assert secret_key not in exc.value.message
    assert fake_client.models.generate_content.call_count == 1  # No retries


async def test_gemini_provider_quota_429_single_attempt() -> None:
    class Fake429(Exception):
        code = 429

    fake_client = MagicMock()
    fake_client.models.generate_content.side_effect = Fake429("RESOURCE_EXHAUSTED quota exceeded")
    provider = GeminiProvider(api_key="fake", client=fake_client)
    with pytest.raises(AiQuotaExceededError) as exc:
        await provider.generate(_sample_input())
    assert exc.value.code == "ai_quota_exceeded"
    assert exc.value.status_code == 429
    assert fake_client.models.generate_content.call_count == 1  # No infinite retries


async def test_gemini_provider_timeout() -> None:
    fake_client = MagicMock()

    def _slow(**_kwargs):
        import time

        time.sleep(2.0)

    fake_client.models.generate_content.side_effect = _slow
    provider = GeminiProvider(api_key="fake", timeout_seconds=1, client=fake_client)
    with pytest.raises(AiTimeoutError) as exc:
        await provider.generate(_sample_input())
    assert exc.value.code == "ai_timeout"


async def test_gemini_provider_network_error_safe_message() -> None:
    fake_client = MagicMock()
    fake_client.models.generate_content.side_effect = ConnectionError(
        "upstream socket reset with confidential contract text"
    )
    provider = GeminiProvider(api_key="fake", client=fake_client)
    with pytest.raises(AIProviderError) as exc:
        await provider.generate(_sample_input())
    assert exc.value.code == "ai_provider_error"
    assert "confidential contract text" not in exc.value.message


async def test_gemini_provider_rejects_oversized_input() -> None:
    fake_client = MagicMock()
    provider = GeminiProvider(api_key="fake", max_input_chars=500, client=fake_client)
    with pytest.raises(AIProviderError) as exc:
        await provider.generate(_sample_input(selection_text="A" * 600))
    assert exc.value.code == "ai_input_too_large"
    assert fake_client.models.generate_content.call_count == 0


@pytest.mark.skipif(
    not os.environ.get("GEMINI_API_KEY"),
    reason="Live Gemini test skipped unless GEMINI_API_KEY is explicitly set.",
)
async def test_gemini_provider_live_smoke() -> None:
    provider = GeminiProvider(
        api_key=os.environ["GEMINI_API_KEY"],
        model=os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite"),
    )
    out = await provider.generate(_sample_input())
    assert out.proposed_text
    await asyncio.sleep(0)
