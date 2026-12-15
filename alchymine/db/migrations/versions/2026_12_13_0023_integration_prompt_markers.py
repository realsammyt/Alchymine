"""Record which prompt saved each integration entry (#325).

Revision ID: 0023
Revises: 0022
Create Date: 2026-12-13

``integration_entries.self_check_saved`` and ``reading_saved`` are
nullable booleans. Rows that exist when this runs keep NULL in both, which
reads as "nobody can say": their notes may have come from either prompt,
and nothing in them tells which, so there is no backfill.

Additive. Both steps are guarded on the inspected schema, like 0021, so a
replay after a partial deploy completes instead of raising.
``downgrade()`` drops both columns and the markers with them; notes and
capacity readings are untouched.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy import inspect

revision: str = "0023"
down_revision: str | None = "0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "integration_entries"
MARKERS = ("self_check_saved", "reading_saved")


def _columns() -> set[str]:
    return {c["name"] for c in inspect(op.get_bind()).get_columns(TABLE)}


def upgrade() -> None:
    present = _columns()
    for name in MARKERS:
        if name not in present:
            op.add_column(TABLE, sa.Column(name, sa.Boolean(), nullable=True))


def downgrade() -> None:
    present = [name for name in MARKERS if name in _columns()]
    if present:
        with op.batch_alter_table(TABLE) as batch:
            for name in present:
                batch.drop_column(name)
