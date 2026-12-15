"""Tests for migration 0020, the purpose_paths table (#339).

Pins: 0020 follows 0019 on a single head; the table is keyed by the owner
with a CASCADE foreign key, so deleting the account deletes the path; the
path column is Text (it holds Fernet ciphertext); the migration is
additive, round-trips, and replays as a no-op.

SQLite only, matching the 0018/0019 migration tests.
"""

from __future__ import annotations

import pytest
from sqlalchemy import event, inspect, text

COLUMNS = {"user_id", "revision", "path", "created_at", "updated_at"}


@pytest.fixture
def db_at_0019(migration_db):
    engine, cfg = migration_db("0019")
    event.listen(engine, "connect", lambda conn, _: conn.execute("PRAGMA foreign_keys=ON"))
    return engine, cfg


@pytest.fixture
def db_at_0020(db_at_0019):
    from alembic import command

    engine, cfg = db_at_0019
    command.upgrade(cfg, "0020")
    return engine, cfg


def test_0020_follows_0019_on_a_single_head(migration_scripts):
    script = migration_scripts
    heads = list(script.get_heads())
    assert len(heads) == 1, f"expected a single head, got {heads}"
    chain = {revision.revision for revision in script.walk_revisions("base", heads[0])}
    assert "0020" in chain
    assert script.get_revision("0020").down_revision == "0019"


def test_the_table_is_owner_keyed_with_a_cascading_fk(db_at_0020):
    engine, _ = db_at_0020
    inspector = inspect(engine)

    columns = {c["name"]: c for c in inspector.get_columns("purpose_paths")}
    assert set(columns) == COLUMNS
    assert all(not c["nullable"] for name, c in columns.items() if name != "user_id")
    assert "TEXT" in str(columns["path"]["type"]).upper()
    assert inspector.get_pk_constraint("purpose_paths")["constrained_columns"] == ["user_id"]

    (fk,) = inspector.get_foreign_keys("purpose_paths")
    assert fk["referred_table"] == "users"
    assert fk["constrained_columns"] == ["user_id"]
    assert fk["options"].get("ondelete") == "CASCADE"


def test_deleting_the_account_deletes_the_path(db_at_0020):
    engine, _ = db_at_0020
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO users (id) VALUES ('u-1'), ('u-2')"))
        conn.execute(
            text(
                "INSERT INTO purpose_paths (user_id, revision, path) "
                "VALUES ('u-1', 'r1', 'ciphertext'), ('u-2', 'r2', 'ciphertext')"
            )
        )
        conn.execute(text("DELETE FROM users WHERE id = 'u-1'"))
        remaining = conn.execute(text("SELECT user_id FROM purpose_paths")).scalars().all()
    assert remaining == ["u-2"]


def test_one_path_per_account(db_at_0020):
    from sqlalchemy.exc import IntegrityError

    engine, _ = db_at_0020
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO users (id) VALUES ('u-1')"))
        conn.execute(
            text("INSERT INTO purpose_paths (user_id, revision, path) VALUES ('u-1', 'r1', 'x')")
        )
    with pytest.raises(IntegrityError), engine.begin() as conn:
        conn.execute(
            text("INSERT INTO purpose_paths (user_id, revision, path) VALUES ('u-1', 'r2', 'y')")
        )


def test_round_trip_and_replay(db_at_0019):
    from alembic import command

    engine, cfg = db_at_0019
    before = set(inspect(engine).get_table_names())

    command.upgrade(cfg, "0020")
    command.downgrade(cfg, "0019")
    assert set(inspect(engine).get_table_names()) == before

    command.upgrade(cfg, "0020")
    # A replay after a partial deploy: table present, version behind.
    command.stamp(cfg, "0019")
    command.upgrade(cfg, "0020")
    assert set(inspect(engine).get_table_names()) == before | {"purpose_paths"}
    assert {c["name"] for c in inspect(engine).get_columns("purpose_paths")} == COLUMNS
