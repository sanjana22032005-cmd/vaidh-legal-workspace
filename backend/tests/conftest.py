"""Shared pytest fixtures with strict isolation onto a dedicated *_test database."""

from __future__ import annotations

import os

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.engine.url import make_url
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings, get_settings

_FORBIDDEN_TEST_DBS = frozenset({"", "vaidh", "postgres", "template0", "template1"})


def assert_safe_test_database_url(database_url: str, *, app_env: str) -> str:
    """Fail immediately unless running in test mode against an explicit *_test database."""
    if app_env.strip().lower() != "test":
        raise RuntimeError(
            f"Refusing to run destructive pytest fixtures with APP_ENV={app_env!r} "
            "(expected 'test')."
        )
    parsed = make_url(database_url)
    db_name = (parsed.database or "").strip().lower()
    if db_name in _FORBIDDEN_TEST_DBS or not db_name.endswith("_test"):
        raise RuntimeError(
            f"Refusing to run destructive pytest fixtures against database {db_name!r}. "
            "Configure TEST_DATABASE_URL pointing to a dedicated database ending in '_test' "
            "(for example, 'vaidh_test')."
        )
    return database_url


def _configure_isolated_test_database() -> str:
    explicit_test_url = os.environ.get("TEST_DATABASE_URL", "").strip()
    if explicit_test_url:
        chosen = explicit_test_url
    else:
        explicit_db_url = os.environ.get("DATABASE_URL", "").strip()
        if explicit_db_url:
            # Never silently rewrite an explicitly supplied DATABASE_URL; validate it strictly.
            chosen = explicit_db_url
        else:
            # Derive vaidh_test from local dev settings ONLY when base DB is literally 'vaidh'.
            base = make_url(Settings().database_url)
            if (base.database or "").strip().lower() != "vaidh":
                raise RuntimeError(
                    "TEST_DATABASE_URL must be set explicitly when the base DATABASE_URL is not "
                    "the local 'vaidh' development database."
                )
            chosen = base.set(database="vaidh_test").render_as_string(hide_password=False)

    assert_safe_test_database_url(chosen, app_env="test")
    os.environ["APP_ENV"] = "test"
    os.environ["DATABASE_URL"] = chosen
    get_settings.cache_clear()
    return chosen


# Must run before importing app.core.db / app.main so cached Settings & engines target vaidh_test.
_TEST_DATABASE_URL = _configure_isolated_test_database()

from app.core.db import dispose_engine, get_session_factory  # noqa: E402
from app.core.rate_limit import rate_limiter  # noqa: E402
from app.main import app  # noqa: E402
from scripts.reset import reset_database  # noqa: E402


@pytest.fixture(autouse=True)
def _reset_rate_limiter() -> None:
    rate_limiter.reset_all()


@pytest_asyncio.fixture(scope="session", autouse=True)
async def _reset_db_around_session():
    assert_safe_test_database_url(get_settings().database_url, app_env=get_settings().app_env)
    factory = get_session_factory()
    async with factory() as session:
        await reset_database(session)
    yield
    assert_safe_test_database_url(get_settings().database_url, app_env=get_settings().app_env)
    async with factory() as session:
        await reset_database(session)
    await dispose_engine()


@pytest_asyncio.fixture(scope="function")
async def db_session() -> AsyncSession:
    """Provide a real PostgreSQL AsyncSession against the isolated test database."""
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
