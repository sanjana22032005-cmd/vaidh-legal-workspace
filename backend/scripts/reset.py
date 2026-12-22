"""Reset database tables in reverse dependency order and re-run Day 1 seed."""

from __future__ import annotations

import asyncio
import sys

from sqlalchemy import text
from sqlalchemy.engine.url import make_url
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.db import dispose_engine, get_session_factory
from scripts.seed import seed_database

CORE_TABLES_REVERSE_ORDER = (
    "notifications",
    "audit_log",
    "idempotency_keys",
    "ai_replies",
    "ai_requests",
    "case_context_items",
    "approvals",
    "merge_previews",
    "comments",
    "review_requests",
    "evidence_entries",
    "edit_ops",
    "branches",
    "revisions",
    "documents",
    "source_files",
    "case_memberships",
    "invitations",
    "cases",
    "sessions",
    "users",
    "firms",
)


def _guard_reset_allowed(*, allow_dev_reset: bool = False) -> None:
    """Prevent accidental truncation of production or non-test development databases."""
    settings = get_settings()
    if not settings.is_development:
        raise RuntimeError("Refusing to reset database outside development/test environments.")
    db_name = (make_url(settings.database_url).database or "").strip().lower()
    if not db_name.endswith("_test") and not allow_dev_reset:
        raise RuntimeError(
            f"Refusing to truncate non-test database {db_name!r}. "
            "Pass allow_dev_reset=True (or --yes-reset-dev-db via CLI) only when intended."
        )


async def reset_database(
    session: AsyncSession, *, allow_dev_reset: bool = False
) -> dict[str, int]:
    """Truncate all core/extension tables in reverse order and re-seed inside one transaction."""
    _guard_reset_allowed(allow_dev_reset=allow_dev_reset)
    joined = ", ".join(CORE_TABLES_REVERSE_ORDER)
    await session.execute(text(f"TRUNCATE TABLE {joined} RESTART IDENTITY CASCADE"))
    await session.commit()
    return await seed_database(session)


async def _main() -> None:
    allow_dev = "--yes-reset-dev-db" in sys.argv[1:]
    try:
        factory = get_session_factory()
        async with factory() as session:
            counts = await reset_database(session, allow_dev_reset=allow_dev)
        print(f"Reset and re-seed complete: {counts}")
    finally:
        await dispose_engine()


if __name__ == "__main__":
    asyncio.run(_main())
