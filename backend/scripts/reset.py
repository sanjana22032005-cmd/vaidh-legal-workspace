"""Reset database tables in reverse dependency order and re-run Day 1 seed."""

from __future__ import annotations

import asyncio

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import dispose_engine, get_session_factory
from scripts.seed import seed_database

CORE_TABLES_REVERSE_ORDER = (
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


async def reset_database(session: AsyncSession) -> dict[str, int]:
    """Truncate all 18 core tables in reverse order and re-seed inside one transaction."""
    joined = ", ".join(CORE_TABLES_REVERSE_ORDER)
    await session.execute(text(f"TRUNCATE TABLE {joined} RESTART IDENTITY CASCADE"))
    await session.commit()
    return await seed_database(session)


async def _main() -> None:
    try:
        factory = get_session_factory()
        async with factory() as session:
            counts = await reset_database(session)
        print(f"Reset and re-seed complete: {counts}")
    finally:
        await dispose_engine()


if __name__ == "__main__":
    asyncio.run(_main())
