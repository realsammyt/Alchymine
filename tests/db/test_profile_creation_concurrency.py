"""Database-backed concurrency and non-resurrection tests for profile creation.

Covers:
- Issue #318 (1): concurrent first-time ``IntakeData`` creation uses a
  dialect-aware ``ON CONFLICT (user_id) DO UPDATE`` upsert rather than
  SELECT-then-INSERT, keeping ``EncryptedString`` encryption at rest intact
  and honoring full-payload overwrite semantics on conflict.
- Issue #318 (2): concurrent ``users``-row bootstrap via
  ``create_or_update_profile(..., allow_create_user=True)`` uses
  ``ON CONFLICT (id) DO NOTHING RETURNING id`` so only the winning racer
  reports ``created=True`` and the loser reports ``created=False``.
- Issue #319 concurrent edge: ``allow_create_user=False`` refuses to resurrect
  a deleted account row whether deletion happens before ``_ensure_user_row``,
  before a first-time intake upsert (FK violation), or before an ORM intake
  update (``StaleDataError``).
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from datetime import date, time
from pathlib import Path
from typing import Any

import pytest
import pytest_asyncio
from sqlalchemy import event, func, select, text
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool

from alchymine.db import repository
from alchymine.db.base import Base
from alchymine.db.models import IntakeData, User

# ─── Dialect SQL compilation assertions ────────────────────────────────


class TestProfileUpsertDialects:
    """Compile-time proof that PostgreSQL and SQLite emit the expected conflict clauses."""

    def test_user_insert_ignore_postgresql_uses_on_conflict_returning(self) -> None:
        stmt = repository._user_insert_ignore_stmt("postgresql", "user-pg")
        compiled = str(stmt.compile(dialect=postgresql.dialect()))
        assert "ON CONFLICT (id) DO NOTHING" in compiled
        assert "RETURNING users.id" in compiled

    def test_user_insert_ignore_sqlite_uses_on_conflict_returning(self) -> None:
        stmt = repository._user_insert_ignore_stmt("sqlite", "user-sq")
        compiled = str(stmt.compile(dialect=sqlite.dialect()))
        assert "ON CONFLICT (id) DO NOTHING" in compiled
        assert "RETURNING id" in compiled

    def test_intake_upsert_postgresql_updates_all_columns_from_excluded(self) -> None:
        intake_values = {
            "full_name": "Ada Lovelace",
            "birth_date": date(1815, 12, 10),
            "birth_time": time(12, 0),
            "birth_city": "London",
            "birth_timezone": "Europe/London",
            "intention": "purpose",
            "intentions": ["purpose"],
            "assessment_responses": {"q1": 5},
            "family_structure": "single",
        }
        stmt = repository._intake_upsert_stmt("postgresql", "user-pg", intake_values)
        compiled = str(stmt.compile(dialect=postgresql.dialect()))
        assert "ON CONFLICT (user_id) DO UPDATE SET" in compiled
        for col in intake_values:
            assert f"{col} = excluded.{col}" in compiled

    def test_intake_upsert_sqlite_updates_all_columns_from_excluded(self) -> None:
        intake_values = {
            "full_name": "Ada Lovelace",
            "birth_date": date(1815, 12, 10),
            "birth_time": None,
            "birth_city": None,
            "birth_timezone": None,
            "intention": "purpose",
            "intentions": None,
            "assessment_responses": None,
            "family_structure": None,
        }
        stmt = repository._intake_upsert_stmt("sqlite", "user-sq", intake_values)
        compiled = str(stmt.compile(dialect=sqlite.dialect()))
        assert "ON CONFLICT (user_id) DO UPDATE SET" in compiled
        for col in intake_values:
            assert f"{col} = excluded.{col}" in compiled


# ─── File-backed multi-connection fixture (real FK enforcement) ────────


@pytest_asyncio.fixture
async def db_sessions(
    tmp_path: Path,
) -> AsyncGenerator[async_sessionmaker[AsyncSession], None]:
    """File-backed SQLite database with ``NullPool`` and ``PRAGMA foreign_keys=ON``.

    Every session gets its own real DB connection so two concurrent writers
    or a racing deleter exercise real database constraints and conflict paths.
    """
    url = f"sqlite+aiosqlite:///{(tmp_path / 'profile_races.db').as_posix()}"
    engine = create_async_engine(url, poolclass=NullPool)

    @event.listens_for(engine.sync_engine, "connect")
    def _enable_foreign_keys(dbapi_conn: Any, _connection_record: Any) -> None:
        cursor = dbapi_conn.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    try:
        yield async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    finally:
        await engine.dispose()


async def _seed_registered_account(
    db_sessions: async_sessionmaker[AsyncSession],
    user_id: str,
) -> None:
    async with db_sessions() as setup:
        setup.add(
            User(
                id=user_id,
                email=f"{user_id}@example.com",
                password_hash="$2b$12$registered.account.sentinel.hash",  # noqa: S106
                invite_code_used="BETA-318",
                plan="beta",
            )
        )
        await setup.commit()


# ─── Concurrent first-time IntakeData creation (#318 item 1) ───────────


class TestConcurrentIntakeCreation:
    @pytest.mark.asyncio
    async def test_concurrent_first_time_intake_upsert_avoids_integrity_error_and_overwrites(
        self,
        db_sessions: async_sessionmaker[AsyncSession],
    ) -> None:
        """Two writers both miss SELECT IntakeData; the second updates cleanly via ON CONFLICT."""
        user_id = "race-intake-user"
        await _seed_registered_account(db_sessions, user_id)

        async with db_sessions() as writer_a:
            orig_execute = writer_a.execute
            interleaved = False
            writer_b_created: bool | None = None

            async def _interleave_before_intake_upsert(
                statement: Any,
                *args: Any,
                **kwargs: Any,
            ) -> Any:
                nonlocal interleaved, writer_b_created
                if not interleaved and "ON CONFLICT (user_id) DO UPDATE" in str(statement):
                    interleaved = True
                    async with db_sessions() as writer_b:
                        _u_b, writer_b_created = await repository.create_or_update_profile(
                            writer_b,
                            full_name="First Commit Name",
                            birth_date=date(1990, 5, 1),
                            intention="career",
                            birth_time=time(8, 30),
                            birth_city="Montreal",
                            birth_timezone="America/Toronto",
                            assessment_responses={"big_five_1": 5},
                            family_structure="partnered",
                            user_id=user_id,
                            allow_create_user=False,
                        )
                        await writer_b.commit()
                return await orig_execute(statement, *args, **kwargs)

            writer_a.execute = _interleave_before_intake_upsert  # type: ignore[method-assign]
            user_a, created_a = await repository.create_or_update_profile(
                writer_a,
                full_name="Second Commit Name",
                birth_date=date(1992, 3, 15),
                intention="family",
                user_id=user_id,
                allow_create_user=False,
            )
            await writer_a.commit()

        assert interleaved is True
        assert writer_b_created is False
        assert created_a is False
        assert user_a.intake is not None
        assert user_a.intake.full_name == "Second Commit Name"
        assert user_a.intake.intention == "family"
        # Full-payload overwrite on conflict clears optionals omitted by the second writer.
        assert user_a.intake.birth_time is None
        assert user_a.intake.birth_city is None
        assert user_a.intake.birth_timezone is None
        assert user_a.intake.assessment_responses is None
        assert user_a.intake.family_structure is None

        async with db_sessions() as reader:
            intake_count = (
                await reader.execute(
                    select(func.count())
                    .select_from(IntakeData)
                    .where(IntakeData.user_id == user_id)
                )
            ).scalar_one()
            assert intake_count == 1

            # Verify EncryptedString ciphertext at rest after conflict-update path.
            raw_name = (
                await reader.execute(
                    text("SELECT full_name FROM intake_data WHERE user_id = :uid"),
                    {"uid": user_id},
                )
            ).scalar_one()
            assert raw_name != "Second Commit Name"
            assert "Second Commit Name" not in raw_name

            stored_user = await repository.get_profile(reader, user_id)
            assert stored_user is not None
            assert stored_user.email == f"{user_id}@example.com"
            assert stored_user.plan == "beta"
            assert stored_user.invite_code_used == "BETA-318"
            assert stored_user.intake is not None
            assert stored_user.intake.full_name == "Second Commit Name"

    @pytest.mark.asyncio
    async def test_conflict_update_encrypts_both_name_and_birth_city_at_rest(
        self,
        db_sessions: async_sessionmaker[AsyncSession],
    ) -> None:
        """Both EncryptedString columns stay encrypted at rest on the conflict-update branch."""
        user_id = "race-encrypt-user"
        await _seed_registered_account(db_sessions, user_id)

        async with db_sessions() as writer_a:
            orig_execute = writer_a.execute
            interleaved = False

            async def _interleave(statement: Any, *args: Any, **kwargs: Any) -> Any:
                nonlocal interleaved
                if not interleaved and "ON CONFLICT (user_id) DO UPDATE" in str(statement):
                    interleaved = True
                    async with db_sessions() as writer_b:
                        await repository.create_or_update_profile(
                            writer_b,
                            full_name="Earlier Name",
                            birth_date=date(1990, 1, 1),
                            intention="health",
                            user_id=user_id,
                            allow_create_user=False,
                        )
                        await writer_b.commit()
                return await orig_execute(statement, *args, **kwargs)

            writer_a.execute = _interleave  # type: ignore[method-assign]
            await repository.create_or_update_profile(
                writer_a,
                full_name="Secret Full Name",
                birth_date=date(1992, 3, 15),
                intention="family",
                birth_city="Secret Birth City",
                user_id=user_id,
                allow_create_user=False,
            )
            await writer_a.commit()

        assert interleaved is True
        async with db_sessions() as reader:
            raw_name, raw_city = (
                await reader.execute(
                    text("SELECT full_name, birth_city FROM intake_data WHERE user_id = :uid"),
                    {"uid": user_id},
                )
            ).one()
            assert raw_name != "Secret Full Name"
            assert "Secret Full Name" not in raw_name
            assert raw_city is not None
            assert raw_city != "Secret Birth City"
            assert "Secret Birth City" not in raw_city

            loaded = await repository.get_profile(reader, user_id)
            assert loaded is not None and loaded.intake is not None
            assert loaded.intake.full_name == "Secret Full Name"
            assert loaded.intake.birth_city == "Secret Birth City"


# ─── Concurrent users-row bootstrap created flag (#318 item 2) ─────────


class TestConcurrentUserBootstrapCreatedFlag:
    @pytest.mark.asyncio
    async def test_losing_user_bootstrap_racer_reports_created_false(
        self,
        db_sessions: async_sessionmaker[AsyncSession],
    ) -> None:
        """Direct repo callers racing to create the same user_id: winner=True, loser=False."""
        user_id = "bootstrap-race-user"

        async with db_sessions() as loser_session:
            orig_execute = loser_session.execute
            interleaved = False
            winner_created: bool | None = None

            async def _interleave_before_user_insert(
                statement: Any,
                *args: Any,
                **kwargs: Any,
            ) -> Any:
                nonlocal interleaved, winner_created
                if not interleaved and "ON CONFLICT (id) DO NOTHING" in str(statement):
                    interleaved = True
                    async with db_sessions() as winner_session:
                        _winner_user, winner_created = await repository.create_or_update_profile(
                            winner_session,
                            full_name="Winner Bootstrap",
                            birth_date=date(1988, 6, 10),
                            intention="career",
                            user_id=user_id,
                        )
                        await winner_session.commit()
                return await orig_execute(statement, *args, **kwargs)

            loser_session.execute = _interleave_before_user_insert  # type: ignore[method-assign]
            loser_user, loser_created = await repository.create_or_update_profile(
                loser_session,
                full_name="Loser Bootstrap",
                birth_date=date(1991, 9, 20),
                intention="family",
                user_id=user_id,
            )
            await loser_session.commit()

        assert interleaved is True
        assert winner_created is True
        assert loser_created is False
        assert loser_user.id == user_id
        assert loser_user.intake is not None
        assert loser_user.intake.full_name == "Loser Bootstrap"

        async with db_sessions() as reader:
            user_count = (
                await reader.execute(
                    select(func.count()).select_from(User).where(User.id == user_id)
                )
            ).scalar_one()
            intake_count = (
                await reader.execute(
                    select(func.count())
                    .select_from(IntakeData)
                    .where(IntakeData.user_id == user_id)
                )
            ).scalar_one()
            assert user_count == 1
            assert intake_count == 1


# ─── Concurrent DELETE vs profile write (#319 edge) ────────────────────


class TestConcurrentDeleteNonResurrection:
    @pytest.mark.asyncio
    async def test_delete_before_intake_upsert_raises_lookup_error_and_leaves_no_rows(
        self,
        db_sessions: async_sessionmaker[AsyncSession],
    ) -> None:
        """DELETE commits after _ensure_user_row but before IntakeData upsert -> LookupError."""
        user_id = "delete-mid-insert-user"
        await _seed_registered_account(db_sessions, user_id)

        async with db_sessions() as writer:
            orig_execute = writer.execute
            deleted_mid_flight = False

            async def _delete_before_upsert(statement: Any, *args: Any, **kwargs: Any) -> Any:
                nonlocal deleted_mid_flight
                if not deleted_mid_flight and "ON CONFLICT (user_id) DO UPDATE" in str(statement):
                    deleted_mid_flight = True
                    async with db_sessions() as deleter:
                        assert await repository.delete_profile(deleter, user_id) is True
                        await deleter.commit()
                return await orig_execute(statement, *args, **kwargs)

            writer.execute = _delete_before_upsert  # type: ignore[method-assign]
            with pytest.raises(LookupError, match="No user with id"):
                await repository.create_or_update_profile(
                    writer,
                    full_name="Should Not Resurrect",
                    birth_date=date(1992, 3, 15),
                    intention="family",
                    user_id=user_id,
                    allow_create_user=False,
                )
            await writer.rollback()

        assert deleted_mid_flight is True
        async with db_sessions() as reader:
            assert await reader.get(User, user_id) is None
            intake_count = (
                await reader.execute(
                    select(func.count())
                    .select_from(IntakeData)
                    .where(IntakeData.user_id == user_id)
                )
            ).scalar_one()
            assert intake_count == 0

    @pytest.mark.asyncio
    async def test_delete_before_intake_update_flush_raises_lookup_error_and_leaves_no_rows(
        self,
        db_sessions: async_sessionmaker[AsyncSession],
    ) -> None:
        """DELETE commits after SELECT IntakeData finds a row, before ORM UPDATE flushes."""
        user_id = "delete-mid-update-user"
        await _seed_registered_account(db_sessions, user_id)
        async with db_sessions() as seed_intake:
            await repository.create_or_update_profile(
                seed_intake,
                full_name="Initial Intake",
                birth_date=date(1992, 3, 15),
                intention="family",
                user_id=user_id,
                allow_create_user=False,
            )
            await seed_intake.commit()

        async with db_sessions() as writer:
            orig_flush = writer.flush
            deleted_mid_flight = False

            async def _delete_before_flush(*args: Any, **kwargs: Any) -> Any:
                nonlocal deleted_mid_flight
                if not deleted_mid_flight:
                    deleted_mid_flight = True
                    async with db_sessions() as deleter:
                        assert await repository.delete_profile(deleter, user_id) is True
                        await deleter.commit()
                return await orig_flush(*args, **kwargs)

            writer.flush = _delete_before_flush  # type: ignore[method-assign]
            with pytest.raises(LookupError, match="No user with id"):
                await repository.create_or_update_profile(
                    writer,
                    full_name="Updated After Delete",
                    birth_date=date(1992, 3, 15),
                    intention="career",
                    user_id=user_id,
                    allow_create_user=False,
                )
            await writer.rollback()

        assert deleted_mid_flight is True
        async with db_sessions() as reader:
            assert await reader.get(User, user_id) is None
            intake_count = (
                await reader.execute(
                    select(func.count())
                    .select_from(IntakeData)
                    .where(IntakeData.user_id == user_id)
                )
            ).scalar_one()
            assert intake_count == 0
