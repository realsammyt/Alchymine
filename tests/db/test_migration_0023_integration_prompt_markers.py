"""Tests for migration 0023: per-prompt saved markers on integration entries (#325).

Pins: 0023 follows 0022 on a single head; rows that existed before it keep
NULL in both markers, because their notes' provenance cannot be known; the
migrated columns match the model; the migration round-trips without losing
the entry or its indexes, and replays as a no-op. SQLite only, matching the
0018-0022 migration tests.
"""

from __future__ import annotations

import pytest
from sqlalchemy import Boolean, inspect, text

MARKERS = {"self_check_saved", "reading_saved"}


@pytest.fixture
def db_at_0022(migration_db):
    engine, cfg = migration_db("0022")
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO users (id) VALUES ('owner')"))
        conn.execute(
            text(
                "INSERT INTO practice_log (id, user_id, pack_id, practice_slug, "
                "primary_purpose, purposes, category, status, occurred_at, day_key) "
                "VALUES ('log-1', 'owner', 'alchymine-foundations', 'find-the-floor', "
                "'steadiness', '[\"steadiness\"]', 'somatic', 'completed', "
                "'2026-08-14 09:00:00', '2026-08-14')"
            )
        )
        conn.execute(
            text(
                "INSERT INTO integration_entries (id, user_id, practice_log_id, purpose, "
                "capacity_delta, note) VALUES ('entry-1', 'owner', 'log-1', 'steadiness', "
                "NULL, 'ciphertext from an older save')"
            )
        )
    return engine, cfg


def _columns(engine) -> dict[str, dict]:
    return {c["name"]: c for c in inspect(engine).get_columns("integration_entries")}


def test_0023_follows_0022_on_a_single_head(migration_scripts):
    script = migration_scripts
    heads = list(script.get_heads())
    assert len(heads) == 1, f"expected a single head, got {heads}"
    chain = {revision.revision for revision in script.walk_revisions("base", heads[0])}
    assert "0023" in chain
    assert script.get_revision("0023").down_revision == "0022"


def test_existing_entries_keep_unknown_markers(db_at_0022):
    """No backfill: an old note could have come from either prompt."""
    from alembic import command

    engine, cfg = db_at_0022
    command.upgrade(cfg, "0023")

    with engine.connect() as conn:
        row = conn.execute(
            text(
                "SELECT note, capacity_delta, self_check_saved, reading_saved "
                "FROM integration_entries WHERE id = 'entry-1'"
            )
        ).one()
    assert tuple(row) == ("ciphertext from an older save", None, None, None)


def test_migrated_columns_match_the_model(db_at_0022):
    from alembic import command

    from alchymine.db.models import IntegrationEntry

    engine, cfg = db_at_0022
    command.upgrade(cfg, "0023")

    migrated = _columns(engine)
    for name in MARKERS:
        model_column = IntegrationEntry.__table__.c[name]
        assert isinstance(model_column.type, Boolean)
        assert model_column.nullable is True
        assert migrated[name]["nullable"] is True
        assert str(migrated[name]["type"]) == "BOOLEAN"
    assert set(migrated) == {c.name for c in IntegrationEntry.__table__.columns}


def test_round_trips_and_replays(db_at_0022):
    from alembic import command

    engine, cfg = db_at_0022
    indexes_before = {i["name"] for i in inspect(engine).get_indexes("integration_entries")}

    command.upgrade(cfg, "0023")
    command.upgrade(cfg, "0023")  # already at 0023: nothing to do
    command.stamp(cfg, "0022")
    command.upgrade(cfg, "0023")  # columns already there: completes, no raise
    assert MARKERS <= set(_columns(engine))

    command.downgrade(cfg, "0022")
    assert not MARKERS & set(_columns(engine))
    # The batch rebuild on SQLite keeps the entry, its note and the unique key.
    assert {i["name"] for i in inspect(engine).get_indexes("integration_entries")} == (
        indexes_before
    )
    with engine.connect() as conn:
        assert conn.execute(text("SELECT note FROM integration_entries")).scalar_one() == (
            "ciphertext from an older save"
        )

    command.stamp(cfg, "0023")
    command.downgrade(cfg, "0022")  # columns already gone: completes, no raise
    command.upgrade(cfg, "0023")
    assert MARKERS <= set(_columns(engine))
