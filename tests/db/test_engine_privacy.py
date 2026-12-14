"""Tests for SQLAlchemy engine privacy configuration (#274).

Verifies that application and migration async engines default to
``hide_parameters=True``, preventing SQLAlchemy from embedding pre-encryption
plaintext or PII bind parameters into ``StatementError`` messages and engine
SQL echo logs.
"""

from __future__ import annotations

import logging
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from sqlalchemy import insert, text
from sqlalchemy.exc import IntegrityError, StatementError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from alchymine.config import get_settings
from alchymine.db.base import Base, get_async_engine
from alchymine.db.encryption import _ENV_KEY
from alchymine.db.models import JournalEntry, PurposePath, WaitlistEntry


class _ListLogHandler(logging.Handler):
    """Capture formatted log messages from a real logger without touching caplog."""

    def __init__(self) -> None:
        super().__init__()
        self.messages: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.messages.append(self.format(record))


def _clear_encryption_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "alchymine_encryption_key", "")
    monkeypatch.delenv(_ENV_KEY, raising=False)


async def test_get_async_engine_hides_parameters_by_default() -> None:
    engine = get_async_engine("sqlite+aiosqlite://")
    try:
        assert engine.sync_engine.hide_parameters is True
    finally:
        await engine.dispose()


async def test_get_async_engine_allows_explicit_override() -> None:
    engine = get_async_engine("sqlite+aiosqlite://", hide_parameters=False)
    try:
        assert engine.sync_engine.hide_parameters is False
    finally:
        await engine.dispose()


async def test_pre_encryption_statement_error_hides_plaintext_on_default_engine(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Missing encryption key during bind processing must not embed plaintext in StatementError."""
    journal_canary = "PRE_ENCRYPT_JOURNAL_CANARY_8192"
    purpose_orm_canary = "PRE_ENCRYPT_PURPOSE_ORM_CANARY_8193"
    purpose_core_canary = "PRE_ENCRYPT_PURPOSE_CORE_CANARY_8194"

    engine = get_async_engine("sqlite+aiosqlite://")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

        _clear_encryption_key(monkeypatch)

        # 1. ORM EncryptedString (JournalEntry.content)
        async with factory() as session:
            session.add(JournalEntry(user_id="user-1", content=journal_canary))
            with pytest.raises(StatementError) as exc_info:
                await session.commit()
        err_text = str(exc_info.value)
        assert journal_canary not in err_text
        assert "hide_parameters=True" in err_text

        # 2. ORM EncryptedJSON (PurposePath.path)
        async with factory() as session:
            session.add(
                PurposePath(
                    user_id="user-1",
                    revision="rev-1",
                    path={"experiments": [{"note": purpose_orm_canary}]},
                )
            )
            with pytest.raises(StatementError) as exc_info:
                await session.commit()
        err_text = str(exc_info.value)
        assert purpose_orm_canary not in err_text
        assert "hide_parameters=True" in err_text

        # 3. Core execute with explicit params dict (PurposePath.path)
        async with factory() as session:
            with pytest.raises(StatementError) as exc_info:
                await session.execute(
                    insert(PurposePath),
                    {
                        "user_id": "user-2",
                        "revision": "rev-2",
                        "path": {"experiments": [{"note": purpose_core_canary}]},
                    },
                )
        err_text = str(exc_info.value)
        assert purpose_core_canary not in err_text
        assert "hide_parameters=True" in err_text
    finally:
        await engine.dispose()


async def test_waitlist_integrity_error_hides_email_on_default_engine() -> None:
    """Duplicate waitlist insert must not embed the email parameter in IntegrityError."""
    email_canary = "waitlist-engine-canary@private.example"
    engine = get_async_engine("sqlite+aiosqlite://")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

        async with factory() as session:
            session.add(WaitlistEntry(email=email_canary))
            await session.commit()

        async with factory() as session:
            session.add(WaitlistEntry(email=email_canary))
            with pytest.raises(IntegrityError) as exc_info:
                await session.commit()

        err_text = str(exc_info.value)
        assert email_canary not in err_text
        assert "hide_parameters=True" in err_text
    finally:
        await engine.dispose()


async def test_echo_enabled_engine_still_hides_parameters_in_sqlalchemy_logs() -> None:
    """Even when echo=True is requested, bind values stay hidden in sqlalchemy.engine logs."""
    canary = "ECHO_PARAM_CANARY_7741"
    sa_logger = logging.getLogger("sqlalchemy.engine")
    handler = _ListLogHandler()
    prev_level = sa_logger.level
    sa_logger.addHandler(handler)
    sa_logger.setLevel(logging.INFO)

    engine = get_async_engine("sqlite+aiosqlite://", echo=True)
    try:
        async with engine.connect() as conn:
            await conn.execute(text("SELECT :val"), {"val": canary})
    finally:
        await engine.dispose()
        sa_logger.removeHandler(handler)
        sa_logger.setLevel(prev_level)

    assert handler.messages, "Expected SQLAlchemy engine echo logs to be captured"
    assert all(canary not in msg for msg in handler.messages)
    assert any("hide_parameters=True" in msg for msg in handler.messages)


async def test_alembic_online_migration_passes_hide_parameters() -> None:
    """Alembic's online migration runner configures hide_parameters=True on its engine."""
    import importlib

    fake_conn = MagicMock()
    fake_conn.run_sync = AsyncMock(return_value=None)
    fake_cm = MagicMock()
    fake_cm.__aenter__ = AsyncMock(return_value=fake_conn)
    fake_cm.__aexit__ = AsyncMock(return_value=None)

    fake_engine = MagicMock()
    fake_engine.connect.return_value = fake_cm
    fake_engine.dispose = AsyncMock(return_value=None)

    mock_ctx = MagicMock()
    mock_ctx.config.config_file_name = None
    mock_ctx.config.config_ini_section = "alembic"
    mock_ctx.config.get_section.return_value = {"sqlalchemy.url": "sqlite+aiosqlite://"}
    mock_ctx.is_offline_mode.return_value = True

    with (
        patch("alembic.context", mock_ctx),
        patch("alchymine.db.migrations.env.context", mock_ctx, create=True),
    ):
        env_mod = importlib.import_module("alchymine.db.migrations.env")
        with patch.object(
            env_mod, "async_engine_from_config", return_value=fake_engine
        ) as mock_factory:
            await env_mod.run_async_migrations()

    mock_factory.assert_called_once()
    assert mock_factory.call_args.kwargs.get("hide_parameters") is True
