"""Optional GeminiProvider using the official Google Gen AI Python SDK (google-genai).

Security & free-tier guarantees:
- API key is backend-only (never returned, logged, or placed in exception text).
- No automatic billing activation and no fallback to any paid provider.
- Single bounded attempt with explicit timeout (no infinite retries).
- Only the selected excerpt, instruction, and authorized context items are sent.
"""

from __future__ import annotations

import asyncio
import uuid
from typing import Any

from app.modules.ai.providers.base import (
    AiConfigError,
    AiInput,
    AiOutput,
    AIProviderError,
    AiQuotaExceededError,
    AiTimeoutError,
)

_ACTION_SYSTEM_PROMPTS: dict[str, str] = {
    "rewrite": (
        "You are a legal drafting assistant. Rewrite ONLY the selected passage according to the "
        "instruction while preserving all monetary amounts, dates, party names, and legal "
        "obligations verbatim unless explicitly asked to change them. Do not claim legal "
        "correctness or invent legal citations. Return only the proposed replacement text with "
        "no preamble or markdown fences."
    ),
    "summarize": (
        "You are a legal analysis assistant. Provide a concise, faithful summary of ONLY the "
        "selected passage. Do not invent facts or legal citations, or omit key figures, dates, "
        "or conditions. Return plain text only."
    ),
    "explain": (
        "You are a legal analysis assistant. Explain the selected passage in clear plain English "
        "for a lawyer reviewing the draft. Note key obligations, thresholds, and ambiguities "
        "grounded strictly in the provided text. Do not claim legal correctness or invent legal "
        "citations. Return plain text only."
    ),
    "draft": (
        "You are a legal drafting assistant. Draft the requested text grounded strictly in the "
        "selected passage and provided case context. Do not fabricate citations, parties, or "
        "monetary figures, and do not claim legal correctness. Return only the proposed draft "
        "text with no preamble or markdown fences."
    ),
    "suggest": (
        "You are a legal review assistant. Suggest a concrete improvement to the selected passage "
        "taking into account the provided authorized case context items. Do not invent legal "
        "citations or claim legal correctness. Return only the suggested revision text with a "
        "brief single-sentence rationale if helpful."
    ),
    "fix_grammar": (
        "You are a legal copy editor. Fix ONLY grammar, spelling, punctuation, and typographical "
        "errors in the selected passage without changing legal meaning, obligations, monetary "
        "amounts, dates, or party names. Do not invent citations. Return only the corrected text "
        "with no preamble or markdown fences."
    ),
    "improve_clarity": (
        "You are a legal drafting assistant. Make the selected passage more concise, clear, and "
        "readable while preserving every legal obligation, condition, date, party name, and "
        "monetary amount verbatim. Do not invent citations or claim legal correctness. Return "
        "only the revised text with no preamble or markdown fences."
    ),
    "change_tone": (
        "You are a legal drafting assistant. Adjust the formality and professional tone of the "
        "selected passage strictly according to the instruction while preserving exact legal "
        "meaning, obligations, monetary amounts, dates, and party names. Do not invent "
        "citations. Return only the revised text with no preamble or markdown fences."
    ),
}


def _build_prompt(request: AiInput, max_input_chars: int) -> str:
    parts: list[str] = []
    if request.context_items:
        parts.append("Authorized case context:")
        for idx, item in enumerate(request.context_items, start=1):
            kind = item.get("kind", "context")
            title = item.get("title", "")
            body = item.get("body", "")
            parts.append(f"[{idx}] ({kind}) {title}: {body}")
        parts.append("")
    parts.append(f"Selected passage:\n{request.selection_text}")
    parts.append(f"\nInstruction:\n{request.instruction}")
    prompt = "\n".join(parts)
    if len(prompt) > max_input_chars:
        raise AIProviderError(
            code="ai_input_too_large",
            message=f"Selected text and context exceed the {max_input_chars}-character limit.",
            status_code=422,
        )
    return prompt


def _classify_provider_exception(exc: Exception) -> AIProviderError:
    """Map SDK/HTTP errors to safe typed errors without leaking keys or prompts."""
    if isinstance(exc, AIProviderError):
        return exc
    if isinstance(exc, (TimeoutError, asyncio.TimeoutError)):
        return AiTimeoutError()

    status_code = getattr(exc, "code", None) or getattr(exc, "status_code", None)
    msg_lower = str(exc).lower()

    if status_code == 429 or any(
        tok in msg_lower
        for tok in ("resource_exhausted", "quota", "rate limit", "too many requests")
    ):
        return AiQuotaExceededError()

    if status_code in (401, 403) or any(
        tok in msg_lower
        for tok in (
            "api key not valid",
            "api_key_invalid",
            "invalid api key",
            "unauthenticated",
            "permission_denied",
        )
    ):
        return AiConfigError(
            code="ai_auth_failed",
            message="Gemini credentials were rejected by the provider. Check GEMINI_API_KEY.",
        )

    if status_code == 404 or "not found" in msg_lower:
        return AiConfigError(
            code="ai_model_unavailable",
            message="Configured GEMINI_MODEL is unavailable or unsupported for this account.",
        )

    return AIProviderError(
        code="ai_provider_error",
        message="Gemini provider failed to generate a response.",
        status_code=502,
    )


class GeminiProvider:
    """Google Gemini provider backed by google-genai (no paid fallback, single bounded call)."""

    key = "gemini"

    def __init__(
        self,
        *,
        api_key: str,
        model: str = "gemini-3.5-flash-lite",
        timeout_seconds: int = 30,
        max_input_chars: int = 12000,
        client: Any | None = None,
    ) -> None:
        self._api_key = api_key.strip()
        self._model = model.strip() or "gemini-3.5-flash-lite"
        self._timeout_seconds = max(1, int(timeout_seconds))
        self._max_input_chars = max(500, int(max_input_chars))
        self._injected_client = client

    def _get_client(self) -> Any:
        if self._injected_client is not None:
            return self._injected_client
        if not self._api_key:
            raise AiConfigError(
                code="ai_not_configured",
                message="GEMINI_API_KEY is not configured on the backend.",
            )
        from google import genai  # Lazy import so DemoProvider has zero SDK overhead

        return genai.Client(api_key=self._api_key)

    async def generate(self, request: AiInput) -> AiOutput:
        prompt = _build_prompt(request, self._max_input_chars)
        system_instruction = _ACTION_SYSTEM_PROMPTS.get(
            request.action_type, _ACTION_SYSTEM_PROMPTS["rewrite"]
        )
        client = self._get_client()

        def _call_sync() -> Any:
            from google.genai import types

            return client.models.generate_content(
                model=self._model,
                contents=prompt,
                config=types.GenerateContentConfig(
                    system_instruction=system_instruction,
                    temperature=0.2,
                    max_output_tokens=1024,
                ),
            )

        try:
            response = await asyncio.wait_for(
                asyncio.to_thread(_call_sync),
                timeout=self._timeout_seconds,
            )
        except Exception as exc:
            raise _classify_provider_exception(exc) from None

        text = (getattr(response, "text", None) or "").strip()
        if not text:
            raise AIProviderError(
                code="ai_empty_response",
                message="Gemini returned an empty response.",
                status_code=502,
            )

        reply_id = (
            getattr(response, "response_id", None)
            or getattr(response, "id", None)
            or f"gem-{uuid.uuid4().hex[:12]}"
        )
        return AiOutput(
            provider_reply_id=str(reply_id),
            proposed_text=text,
            model_name=self._model,
            source_refs=[],
        )
