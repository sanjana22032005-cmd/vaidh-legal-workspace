"""Deterministic rule-based evidence extractors (effective_date, liability_cap, notice_period)."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

EXTRACTOR_VERSION = "1.0.0"

_MONTHS = {
    "january": 1,
    "february": 2,
    "march": 3,
    "april": 4,
    "may": 5,
    "june": 6,
    "july": 7,
    "august": 8,
    "september": 9,
    "october": 10,
    "november": 11,
    "december": 12,
}

_DATE_RE = re.compile(
    r"\b(\d{1,2})\s+(" + "|".join(_MONTHS.keys()) + r")\s+(\d{4})\b",
    re.IGNORECASE,
)
_INR_RE = re.compile(r"\bINR\s+([\d,]+(?:\.\d{1,2})?)\b", re.IGNORECASE)
_DAYS_RE = re.compile(r"\b(\d+)\s+(?:calendar\s+)?days?\b", re.IGNORECASE)
_UNDECIDED_NOTICE_RE = re.compile(
    r"no\s+notice\s+period\s+has\s+been\s+agreed"
    r"|notice\s+period\s+(?:is\s+)?(?:not\s+agreed|undecided|to\s+be\s+determined)",
    re.IGNORECASE,
)


@dataclass(frozen=True, slots=True)
class ExtractedCandidate:
    field_key: str
    value_state: str  # 'value' | 'unknown'
    display_text: str
    qualifier: str  # 'stated' | 'proposed'
    value_date: date | None = None
    value_amount_minor: int | None = None
    value_currency: str | None = None
    value_days: int | None = None
    unknown_reason: str | None = None
    block_ordinal: int | None = None
    quote: str | None = None
    quote_start: int | None = None
    quote_end: int | None = None


def _detect_qualifier(text: str, heading: str | None) -> str:
    combined = f"{heading or ''} {text}".lower()
    if "propos" in combined:
        return "proposed"
    return "stated"


def extract_evidence_from_blocks(blocks: list[dict[str, Any]]) -> list[ExtractedCandidate]:
    """Deterministically extract dates, INR liability caps, and notice periods from blocks."""
    candidates: list[ExtractedCandidate] = []
    found_notice = False

    for block in blocks:
        ordinal = int(block["ordinal"])
        text = str(block.get("text", ""))
        heading = block.get("heading_path")
        low = text.lower()
        qualifier = _detect_qualifier(text, heading)

        # Skip header/metadata lines like "Source issued: ..." or "Prepared by ... on ..."
        is_meta_date = (
            "source issued" in low
            or "prepared by" in low
            or "replacement source issued" in low
        )

        # 1. Effective date
        if (
            not is_meta_date
            and ("effective date" in low or "takes effect" in low)
        ):
            for match in _DATE_RE.finditer(text):
                day = int(match.group(1))
                month = _MONTHS[match.group(2).lower()]
                year = int(match.group(3))
                try:
                    parsed_date = date(year, month, day)
                except ValueError:
                    continue
                quote = text[match.start() : match.end()]
                candidates.append(
                    ExtractedCandidate(
                        field_key="effective_date",
                        value_state="value",
                        value_date=parsed_date,
                        display_text=quote,
                        qualifier=qualifier,
                        block_ordinal=ordinal,
                        quote=quote,
                        quote_start=match.start(),
                        quote_end=match.end(),
                    )
                )

        # 2. Liability cap (INR -> integer minor units / paise)
        if "liability" in low or "aggregate liability" in low:
            for match in _INR_RE.finditer(text):
                raw_num = match.group(1).replace(",", "")
                try:
                    amount_minor = int((Decimal(raw_num) * 100).to_integral_exact())
                except Exception:
                    continue
                quote = text[match.start() : match.end()]
                candidates.append(
                    ExtractedCandidate(
                        field_key="liability_cap",
                        value_state="value",
                        value_amount_minor=amount_minor,
                        value_currency="INR",
                        display_text=f"INR {match.group(1)}",
                        qualifier=qualifier,
                        block_ordinal=ordinal,
                        quote=quote,
                        quote_start=match.start(),
                        quote_end=match.end(),
                    )
                )

        # 3. Notice period (never store unknown as 0!)
        undecided_match = _UNDECIDED_NOTICE_RE.search(text)
        if undecided_match:
            found_notice = True
            quote = text[undecided_match.start() : undecided_match.end()]
            candidates.append(
                ExtractedCandidate(
                    field_key="notice_period",
                    value_state="unknown",
                    unknown_reason="stated_undecided",
                    display_text="Unknown (not agreed)",
                    qualifier="stated",
                    block_ordinal=ordinal,
                    quote=quote,
                    quote_start=undecided_match.start(),
                    quote_end=undecided_match.end(),
                )
            )
        elif "notice" in low:
            for match in _DAYS_RE.finditer(text):
                found_notice = True
                days = int(match.group(1))
                quote = text[match.start() : match.end()]
                candidates.append(
                    ExtractedCandidate(
                        field_key="notice_period",
                        value_state="value",
                        value_days=days,
                        display_text=f"{days} days",
                        qualifier=qualifier,
                        block_ordinal=ordinal,
                        quote=quote,
                        quote_start=match.start(),
                        quote_end=match.end(),
                    )
                )

    if not found_notice:
        candidates.append(
            ExtractedCandidate(
                field_key="notice_period",
                value_state="unknown",
                unknown_reason="clause_absent",
                display_text="Unknown (clause absent)",
                qualifier="stated",
                block_ordinal=None,
                quote=None,
                quote_start=None,
                quote_end=None,
            )
        )

    return candidates
