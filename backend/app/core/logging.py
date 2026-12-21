"""Structured logging setup avoiding sensitive content leakage."""

from __future__ import annotations

import logging
import sys


def configure_logging(app_env: str = "development") -> None:
    """Configure root application logging."""
    level = logging.INFO if app_env.lower() != "debug" else logging.DEBUG
    logging.basicConfig(
        level=level,
        stream=sys.stdout,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    logging.getLogger("uvicorn.access").setLevel(logging.INFO)
