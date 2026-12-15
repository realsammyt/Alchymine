"""Allow SQLite to assign admin audit IDs on migrated installs (#230).

Revision ID: 0022
Revises: 0021

SQLite only aliases INTEGER PRIMARY KEY to the rowid. Migration 0003
used BIGINT, which needs an explicit value on every audit insert. Keep
PostgreSQL's BIGSERIAL and existing rows, indexes and foreign keys.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None


def _sqlite_id(bigint: bool) -> None:
    bind = op.get_bind()
    if bind.dialect.name != "sqlite":
        return
    table = "admin_audit_log"
    old_type = next(c["type"] for c in sa.inspect(bind).get_columns(table) if c["name"] == "id")
    if isinstance(old_type, sa.BigInteger) == bigint:
        return
    with op.batch_alter_table(table) as batch:
        batch.alter_column(
            "id",
            existing_type=old_type,
            type_=sa.BigInteger() if bigint else sa.Integer(),
            existing_nullable=False,
        )


def upgrade() -> None:
    _sqlite_id(bigint=False)


def downgrade() -> None:
    _sqlite_id(bigint=True)
