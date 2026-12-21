"""Shared pytest fixtures for unit and integration tests."""

from __future__ import annotations

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import dispose_engine, get_session_factory
from app.core.rate_limit import rate_limiter
from app.main import app
from scripts.reset import reset_database


@pytest.fixture(autouse=True)
def _reset_rate_limiter() -> None:
    rate_limiter.reset_all()


@pytest_asyncio.fixture(scope="session", autouse=True)
async def _reset_db_around_session():
    factory = get_session_factory()
    async with factory() as session:
        await reset_database(session)
    yield
    async with factory() as session:
        await reset_database(session)
    await dispose_engine()


@pytest_asyncio.fixture(scope="function")
async def db_session() -> AsyncSession:
    """Provide a real PostgreSQL AsyncSession against the migrated database."""
    factory = get_session_factory()
    async with factory() as session:
        yield session
        await session.rollback()


@pytest_asyncio.fixture(scope="function")
async def api_client() -> AsyncClient:
    """Provide an AsyncClient wired directly to the FastAPI ASGI app."""
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client
