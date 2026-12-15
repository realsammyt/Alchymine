"""Tests for migration 0021: waitlist interest and growth_daily_counts (#340).

Pins: 0021 follows 0020 on a single head; rows that existed before it read
``beta``; the tally table is keyed by (day, channel, event) so the beacon's
upsert has a conflict target; the migration round-trips and replays as a
no-op. SQLite only, matching the 0018-0020 migration tests.
"""

from __future__ import annotations

import pytest
from sqlalchemy import inspect, text


@pytest.fixture
def db_at_0020(migration_db):
    return migration_db("0020")


def test_0021_follows_0020_on_a_single_head(migration_scripts):
    script = migration_scripts
    heads = list(script.get_heads())
    assert len(heads) == 1, f"expected a single head, got {heads}"
    chain = {revision.revision for revision in script.walk_revisions("base", heads[0])}
    assert "0021" in chain
    assert script.get_revision("0021").down_revision == "0020"


def test_existing_waitlist_rows_read_beta(db_at_0020):
    from alembic import command

    engine, cfg = db_at_0020
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO waitlist_entries (email) VALUES ('old@example.com')"))
    command.upgrade(cfg, "0021")

    with engine.connect() as conn:
        assert conn.execute(text("SELECT interest FROM waitlist_entries")).scalar_one() == "beta"


def test_tallies_are_keyed_by_day_channel_event(db_at_0020):
    from alembic import command

    engine, cfg = db_at_0020
    command.upgrade(cfg, "0021")

    inspector = inspect(engine)
    assert inspector.get_pk_constraint("growth_daily_counts")["constrained_columns"] == [
        "day",
        "channel",
        "event",
    ]
    assert {c["name"] for c in inspector.get_columns("growth_daily_counts")} == {
        "day",
        "channel",
        "event",
        "count",
    }


def test_round_trips_and_replays(db_at_0020):
    from alembic import command

    engine, cfg = db_at_0020
    command.upgrade(cfg, "0021")
    command.downgrade(cfg, "0020")
    inspector = inspect(engine)
    assert "growth_daily_counts" not in inspector.get_table_names()
    assert "interest" not in {c["name"] for c in inspector.get_columns("waitlist_entries")}

    command.upgrade(cfg, "0021")
    command.stamp(cfg, "0020")
    command.upgrade(cfg, "0021")  # schema already there: completes, no raise
    assert "growth_daily_counts" in inspect(engine).get_table_names()
