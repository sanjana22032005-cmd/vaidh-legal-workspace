"""Unit tests verifying all 8 Phase 13 editor AI actions in Demo and Gemini providers."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.modules.ai.providers.base import AiInput
from app.modules.ai.providers.demo import DemoProvider
from app.modules.ai.providers.gemini import _ACTION_SYSTEM_PROMPTS, GeminiProvider

ALL_EIGHT_ACTIONS = (
    "rewrite",
    "summarize",
    "explain",
    "draft",
    "suggest",
    "fix_grammar",
    "improve_clarity",
    "change_tone",
)


@pytest.mark.asyncio
async def test_demo_provider_supports_all_eight_editor_actions() -> None:
    provider = DemoProvider()
    for action in ALL_EIGHT_ACTIONS:
        out = await provider.generate(
            AiInput(
                action_type=action,
                instruction="Improve clause",
                selection_text=(
                    "The Seller shall not exceed INR 3,000,000 in order to cap liability"
                ),
            )
        )
        assert out.proposed_text.strip()
        assert out.provider_reply_id.startswith("demo-")


@pytest.mark.asyncio
async def test_gemini_provider_has_system_prompts_for_all_eight_actions() -> None:
    captured_prompts: list[str] = []

    class _FakeModels:
        def generate_content(self, *, model, contents, config):
            captured_prompts.append(config.system_instruction)
            return SimpleNamespace(text="Revised clause.", response_id=f"r-{len(captured_prompts)}")

    fake_client = SimpleNamespace(models=_FakeModels())
    provider = GeminiProvider(
        api_key="fake-key", model="gemini-3.5-flash-lite", client=fake_client
    )
    for action in ALL_EIGHT_ACTIONS:
        assert action in _ACTION_SYSTEM_PROMPTS
        out = await provider.generate(
            AiInput(
                action_type=action,
                instruction="Process this clause",
                selection_text="The Buyer pays within 30 days.",
            )
        )
        assert out.proposed_text == "Revised clause."
    assert len(captured_prompts) == 8
