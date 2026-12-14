"""Audit writes on a database upgraded from the original BIGINT schema."""

from __future__ import annotations

from alembic import command
from sqlalchemy import inspect, text


def test_preserves_ids_and_generates_next_id(migration_db):
    engine, cfg = migration_db("0021")
    with engine.begin() as db:
        db.execute(text("INSERT INTO users (id) VALUES ('operator')"))
        db.execute(
            text(
                "INSERT INTO admin_audit_log (id, admin_id, action) "
                "VALUES (41, 'operator', 'previous_action')"
            )
        )
    command.upgrade(cfg, "0022")
    command.stamp(cfg, "0021")
    command.upgrade(cfg, "0022")
    with engine.begin() as db:
        db.execute(
            text("INSERT INTO admin_audit_log (admin_id, action) VALUES ('operator', 'invite')")
        )
        assert db.execute(text("SELECT id, action FROM admin_audit_log ORDER BY id")).all() == [
            (41, "previous_action"),
            (42, "invite"),
        ]
        assert {i["name"] for i in inspect(db).get_indexes("admin_audit_log")} == {
            "ix_admin_audit_log_admin_id",
            "ix_admin_audit_log_created_at",
        }
        assert inspect(db).get_foreign_keys("admin_audit_log")[0]["referred_table"] == "users"
    command.downgrade(cfg, "0021")
    with engine.connect() as db:
        assert str(inspect(db).get_columns("admin_audit_log")[0]["type"]) == "BIGINT"
        assert db.scalar(text("SELECT count(*) FROM admin_audit_log")) == 2
