"""Deterministic DemoProvider reading Workspace_Assignment/sample_data/ai_cases.json."""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any

from app.modules.ai.providers.base import AiInput, AiOutput, AIProviderError


class DemoProvider:
    """Local deterministic AIProvider requiring no API keys or internet access."""

    key = "demo"

    def __init__(self, sample_data_dir: Path | None = None) -> None:
        self._sample_data_dir = sample_data_dir
        self._example: dict[str, Any] = self._load_example()

    def _load_example(self) -> dict[str, Any]:
        if self._sample_data_dir is None:
            return {}
        path = self._sample_data_dir / "ai_cases.json"
        if not path.exists():
            return {}
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            ex = data.get("example")
            return ex if isinstance(ex, dict) else {}
        except Exception:
            return {}

    async def generate(self, request: AiInput) -> AiOutput:
        if request.demo_scenario == "FAILED" and request.attempt_no == 1:
            raise AIProviderError(
                code="ai_provider_error",
                message="Simulated demo provider failure on attempt 1.",
                status_code=502,
            )

        selection = request.selection_text.strip()
        ex_sel = str(self._example.get("selection", "")).strip()
        ex_prop = str(self._example.get("proposed_text", "")).strip()

        if ex_sel and ex_prop and selection == ex_sel and request.action_type == "rewrite":
            text = ex_prop
        elif request.action_type == "summarize":
            snippet = selection if len(selection) <= 180 else selection[:177].rstrip() + "..."
            text = f"Summary: {snippet}"
        elif request.action_type == "explain":
            text = (
                f"Plain-English explanation: This passage states that '{selection}'. "
                f"(Generated locally by DemoProvider for review.)"
            )
        elif request.action_type == "draft":
            text = f"{selection} [Drafted addition addressing: {request.instruction.strip()}]"
        elif request.action_type == "suggest":
            ctx_note = (
                f" Taking into account {len(request.context_items)} case context item(s)."
                if request.context_items
                else ""
            )
            text = f"Suggested wording: {selection}{ctx_note}"
        elif request.action_type == "fix_grammar":
            text = " ".join(selection.split())
            if text and text[-1] not in ".!?;:":
                text = f"{text}."
        elif request.action_type == "improve_clarity":
            text = (
                selection.replace("in order to", "to")
                .replace("in the event that", "if")
                .replace("prior to", "before")
                .replace("subsequent to", "after")
            )
            if text == selection:
                text = f"{selection} (Simplified for readability.)"
        elif request.action_type == "change_tone":
            text = f"{selection} (Tone adjusted per instruction.)"
        else:
            # Deterministic rewrite without dropping figures or obligations
            text = (
                selection.replace("shall not exceed", "is limited to")
                .replace("aggregate liability", "total liability")
                .replace("not less than", "at least")
                .replace("in writing", "written")
            )
            if text == selection:
                text = f"{selection} (Revised for clarity per instruction.)"

        return AiOutput(
            provider_reply_id=f"demo-{uuid.uuid4().hex[:12]}",
            proposed_text=text,
            model_name="demo-scripted-v1",
            source_refs=[],
        )
