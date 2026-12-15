"""Add waitlist interest and the anonymous growth_daily_counts table (#340).

Revision ID: 0021
Revises: 0020
Create Date: 2026-12-13

``waitlist_entries.interest`` records what a visitor asked for when they
joined (beta, blueprint, pro or founding). Existing rows read ``beta``
through the server default, which is what every one of them signed up for.

``growth_daily_counts`` holds aggregate tallies keyed by (UTC day, channel,
event). The composite primary key is what makes the beacon's
``INSERT ... ON CONFLICT DO UPDATE`` atomic. There is no raw event table.

Additive. Both steps are guarded on the inspected schema, like 0018 and
0020, so a replay after a partial deploy completes instead of raising.
``downgrade()`` drops the counts and the interest column, losing both.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy import inspect

revision: str = "0021"
down_revision: str | None = "0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _waitlist_columns() -> set[str]:
    return {c["name"] for c in inspect(op.get_bind()).get_columns("waitlist_entries")}


def upgrade() -> None:
    if "interest" not in _waitlist_columns():
        op.add_column(
            "waitlist_entries",
            sa.Column("interest", sa.String(16), server_default="beta", nullable=False),
        )
    if "growth_daily_counts" not in set(inspect(op.get_bind()).get_table_names()):
        op.create_table(
            "growth_daily_counts",
            sa.Column("day", sa.Date(), primary_key=True),
            sa.Column("channel", sa.String(16), primary_key=True),
            sa.Column("event", sa.String(32), primary_key=True),
            sa.Column("count", sa.Integer(), nullable=False),
        )


def downgrade() -> None:
    if "growth_daily_counts" in set(inspect(op.get_bind()).get_table_names()):
        op.drop_table("growth_daily_counts")
    if "interest" in _waitlist_columns():
        with op.batch_alter_table("waitlist_entries") as batch:
            batch.drop_column("interest")
