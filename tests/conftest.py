"""Shared test fixtures for Alchymine."""

from __future__ import annotations

import os

# Enable Celery eager mode before any Celery imports — tasks execute
# synchronously in-process so tests never need a running Redis broker.
os.environ.setdefault("CELERY_ALWAYS_EAGER", "true")

# Set required secrets before any module that imports get_settings() is loaded.
# The JWT key must be at least 32 chars and not the default dev value.
os.environ.setdefault("JWT_SECRET_KEY", "test-secret-key-minimum-32-characters-long")

from datetime import date, time

import pytest

from alchymine.engine.profile import (
    AstrologyProfile,
    AttachmentStyle,
    BigFiveScores,
    IntakeData,
    Intention,
    NumerologyProfile,
    PersonalityProfile,
    WealthContext,
)


@pytest.fixture
def sample_intake() -> IntakeData:
    """Maria Elena Vasquez — the sample user from the PRD."""
    return IntakeData(
        full_name="Maria Elena Vasquez",
        birth_date=date(1992, 3, 15),
        birth_time=time(14, 14),
        birth_city="Mexico City",
        intention=Intention.FAMILY,
        assessment_responses={
            "big_five_1": 4,
            "big_five_2": 2,
            "big_five_3": 3,
            "big_five_4": 2,
            "big_five_5": 4,
            "big_five_6": 2,
            "big_five_7": 5,
            "big_five_8": 1,
            "big_five_9": 3,
            "big_five_10": 3,
            "big_five_11": 4,
            "big_five_12": 2,
            "big_five_13": 3,
            "big_five_14": 3,
            "big_five_15": 4,
            "big_five_16": 2,
            "big_five_17": 4,
            "big_five_18": 2,
            "big_five_19": 2,
            "big_five_20": 2,
            "attachment_1": 4,
            "attachment_2": 3,
            "attachment_3": 4,
            "attachment_4": 2,
            "risk_1": 3,
            "risk_2": 3,
            "risk_3": 2,
        },
        wealth_context=WealthContext(
            income_range="$50k-$75k",
            has_investments=False,
            has_business=False,
            dependents=1,
        ),
    )


@pytest.fixture
def sample_numerology() -> NumerologyProfile:
    """Pre-calculated numerology for Maria Elena Vasquez, born 1992-03-15."""
    return NumerologyProfile(
        life_path=3,
        expression=6,
        soul_urge=5,
        personality=1,
        personal_year=7,
        personal_month=3,
        maturity=9,
        is_master_number=False,
        chaldean_name=None,
        calculation_system="pythagorean",
    )


@pytest.fixture
def sample_astrology() -> AstrologyProfile:
    """Approximate astrology for Maria born March 15, 1992."""
    return AstrologyProfile(
        sun_sign="Pisces",
        moon_sign="Scorpio",
        rising_sign="Leo",
        sun_degree=354.5,
        moon_degree=218.3,
        rising_degree=120.7,
    )


@pytest.fixture
def sample_big_five() -> BigFiveScores:
    """Sample Big Five scores."""
    return BigFiveScores(
        openness=75.0,
        conscientiousness=55.0,
        extraversion=60.0,
        agreeableness=80.0,
        neuroticism=45.0,
    )


@pytest.fixture
def sample_personality(sample_big_five: BigFiveScores) -> PersonalityProfile:
    """Sample personality profile."""
    return PersonalityProfile(
        big_five=sample_big_five,
        attachment_style=AttachmentStyle.ANXIOUS_SECURE,
        enneagram_type=2,
        enneagram_wing=3,
    )


@pytest.fixture(scope="session")
def init_sqlite_schema():
    """Build empty ORM tables once. Each caller supplies its own fresh engine."""
    from sqlalchemy import create_engine
    from sqlalchemy.ext.asyncio import AsyncEngine

    import alchymine.db.models  # noqa: F401
    from alchymine.db.base import Base

    # Dump the schema before any test can insert a row. Replaying the DDL
    # avoids a round trip through the aiosqlite thread for every table,
    # index and schema probe. No connections or mutable state are shared.
    source = create_engine("sqlite://")
    try:
        Base.metadata.create_all(source)
        with source.connect() as conn:
            schema = "\n".join(conn.connection.driver_connection.iterdump())
    finally:
        source.dispose()

    async def initialize(engine: AsyncEngine) -> None:
        async with engine.connect() as conn:
            raw = await conn.get_raw_connection()
            await raw.driver_connection.executescript(schema)

    return initialize


@pytest.fixture
async def database_outage():
    """Refuse a real SQLAlchemy connection attempt without opening a socket."""
    from contextlib import contextmanager

    from sqlalchemy import event
    from sqlalchemy.ext.asyncio import create_async_engine

    from alchymine.api.deps import get_db_engine, set_db_engine

    broken = create_async_engine("postgresql+asyncpg://")
    attempted = False

    @event.listens_for(broken.sync_engine, "do_connect")
    def refuse(*_args):
        nonlocal attempted
        attempted = True
        raise ConnectionRefusedError("Test database unavailable")

    @contextmanager
    def outage():
        original = get_db_engine()
        set_db_engine(broken)
        try:
            yield
        finally:
            set_db_engine(original)
        assert attempted, "The operation never tried to connect to the unavailable database"

    try:
        yield outage()
    finally:
        await broken.dispose()


@pytest.fixture
async def cost_meter_db():
    """Point the cost meters and the ledger at fresh, empty in-memory tables.

    The LLM and Gemini chokepoints charge every paid call against the
    global breaker, and that meter FAILS CLOSED — an unreachable counter
    blocks the call. They also write one ``usage_records`` row per
    delivered call, and a failed insert marks the ledger degraded, which
    blocks the *next* call. Any test that reaches a real egress path
    therefore needs both tables present, or it will see
    CostCeilingExceeded instead of the behaviour it meant to exercise.

    Tests that mock ``_generate_claude`` / ``_stream_claude`` / the whole
    ``GeminiClient`` never reach the meter and do not need this fixture.
    """
    from sqlalchemy.ext.asyncio import create_async_engine

    import alchymine.db.models  # noqa: F401 — register models with metadata
    from alchymine.api.deps import set_db_engine
    from alchymine.db.models import UsageCounter, UsageRecord
    from alchymine.db.usage_counters import clear_ledger_degraded

    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        connect_args={"check_same_thread": False},
    )
    async with engine.begin() as conn:
        await conn.run_sync(UsageCounter.__table__.create)
        await conn.run_sync(UsageRecord.__table__.create)

    clear_ledger_degraded()
    set_db_engine(engine)
    try:
        yield engine
    finally:
        # None resets the singleton, matching how the other DB-backed
        # test modules tear their engines down. The degraded flag is
        # process-local, so it has to be reset by hand or it leaks into
        # every later test in the session.
        clear_ledger_degraded()
        set_db_engine(None)
        await engine.dispose()
