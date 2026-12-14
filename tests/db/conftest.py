"""Shared fixtures for database tests.

Each test gets a private SQLite database. Migration tests start from
file copies so Alembic can reconnect across upgrades and downgrades.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator, Callable
from functools import cache
from pathlib import Path

import pytest
import pytest_asyncio
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from cryptography.fernet import Fernet
from sqlalchemy import Engine, create_engine
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)


def _alembic_config() -> Config:
    # Use the actual migration options without giving env.py a logging
    # config file. fileConfig() replaces all handlers in this pytest worker,
    # including the API's SQL privacy filter and pytest's capture handlers.
    cfg = Config()
    path = Path(__file__).resolve().parents[2] / "alembic.ini"
    with path.open(encoding="utf-8") as stream:
        cfg.file_config.read_file(stream)
    return cfg


@pytest.fixture
def migration_config() -> Config:
    return _alembic_config()


@pytest.fixture
def migration_scripts(migration_config: Config) -> ScriptDirectory:
    return ScriptDirectory.from_config(migration_config)


@pytest.fixture(scope="session")
def _migration_image(tmp_path_factory: pytest.TempPathFactory) -> Callable[[str], bytes]:
    """Run the real chain from empty once per starting revision and worker."""

    @cache
    def build(revision: str) -> bytes:
        path = tmp_path_factory.mktemp("alembic") / "base.db"
        # env.py reads DATABASE_URL even when a Config supplies its own URL.
        with pytest.MonkeyPatch.context() as env:
            env.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{path}")
            command.upgrade(_alembic_config(), revision)
        # Alembic has closed its connection. Share only immutable bytes.
        return path.read_bytes()

    return build


@pytest.fixture
def migration_db(
    _migration_image: Callable[[str], bytes],
    tmp_path_factory: pytest.TempPathFactory,
    monkeypatch: pytest.MonkeyPatch,
    request: pytest.FixtureRequest,
) -> Callable[[str], tuple[Engine, Config]]:
    """Give the test its own file, connections and Alembic configuration."""

    def start(revision: str) -> tuple[Engine, Config]:
        path = tmp_path_factory.mktemp("migration") / "case.db"
        path.write_bytes(_migration_image(revision))
        url = f"sqlite+aiosqlite:///{path}"
        monkeypatch.setenv("DATABASE_URL", url)
        cfg = _alembic_config()
        cfg.set_main_option("sqlalchemy.url", url)
        engine = create_engine(f"sqlite:///{path}")
        request.addfinalizer(engine.dispose)
        return engine, cfg

    return start


@pytest.fixture(autouse=True)
def _set_encryption_key(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ensure a valid Fernet key is available for encryption tests."""
    key = Fernet.generate_key().decode()
    monkeypatch.setenv("ALCHYMINE_ENCRYPTION_KEY", key)


@pytest_asyncio.fixture
async def engine(init_sqlite_schema) -> AsyncGenerator[AsyncEngine, None]:
    """Create an in-memory SQLite async engine and initialise the schema."""
    eng = create_async_engine(
        "sqlite+aiosqlite://",
        connect_args={"check_same_thread": False},
        echo=False,
    )
    try:
        await init_sqlite_schema(eng)
        yield eng
    finally:
        # Closing the last connection discards this in-memory database.
        await eng.dispose()


@pytest_asyncio.fixture
async def session(engine: AsyncEngine) -> AsyncGenerator[AsyncSession, None]:
    """Provide an async session scoped to a single test."""
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with factory() as sess:
        yield sess
        await sess.rollback()
