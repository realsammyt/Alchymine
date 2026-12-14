"""Guard the private database copies used by the test suite."""

from __future__ import annotations

import logging

from sqlalchemy import insert, text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from alchymine.db.base import Base
from alchymine.db.models import User


async def _catalog(engine: AsyncEngine) -> list[tuple]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name")
        )
        return [tuple(row) for row in rows]


async def test_replayed_schema_matches_tables_indexes_and_constraints(engine: AsyncEngine):
    reference = create_async_engine("sqlite+aiosqlite://")
    try:
        async with reference.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        assert await _catalog(engine) == await _catalog(reference)
    finally:
        await reference.dispose()


async def test_fresh_engine_inherits_neither_data_nor_schema_changes(
    engine: AsyncEngine, init_sqlite_schema
):
    async with engine.begin() as conn:
        await conn.execute(insert(User).values(id="only-in-first"))
        await conn.execute(text("CREATE TABLE first_only (id INTEGER PRIMARY KEY)"))

    other = create_async_engine("sqlite+aiosqlite://")
    try:
        await init_sqlite_schema(other)
        async with other.connect() as conn:
            assert await conn.scalar(text("SELECT count(*) FROM users")) == 0
            assert (
                await conn.scalar(
                    text("SELECT count(*) FROM sqlite_master WHERE name = 'first_only'")
                )
                == 0
            )
        async with engine.connect() as conn:
            assert await conn.scalar(text("SELECT id FROM users")) == "only-in-first"
    finally:
        await other.dispose()


def test_alembic_upgrade_cannot_change_another_starting_copy(migration_db):
    from alembic import command

    engine, cfg = migration_db("0019")
    command.upgrade(cfg, "0020")
    with engine.connect() as conn:
        assert conn.scalar(text("SELECT version_num FROM alembic_version")) == "0020"

    other, _ = migration_db("0019")
    assert other.url != engine.url
    with other.connect() as conn:
        assert conn.scalar(text("SELECT version_num FROM alembic_version")) == "0019"
        assert (
            conn.scalar(text("SELECT count(*) FROM sqlite_master WHERE name = 'purpose_paths'"))
            == 0
        )


def test_in_process_migrations_preserve_log_handlers(migration_db, caplog):
    """The same worker may run privacy checks after a migration."""
    from alembic import command

    root = logging.getLogger()
    handlers = root.handlers.copy()
    level = root.level
    _, cfg = migration_db("0019")
    command.upgrade(cfg, "0020")
    assert root.handlers == handlers
    assert root.level == level
    root.warning("log capture after migration")
    assert "log capture after migration" in caplog.messages
