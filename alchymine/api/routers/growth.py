"""Anonymous growth beacon: daily funnel tallies, nothing per visitor.

``POST /growth/event`` takes exactly ``{event, channel}``, both from closed
lists, and adds one to the tally for (UTC day, channel, event). It reads no
auth, cookie or session, stores no raw event, and has no column that could
hold an id, a URL or reflection text, so a tally never leads back to a
person or an account.

Visitors who ask not to be tracked (``DNT: 1`` or ``Sec-GPC: 1``) and
requests the browser marks as cross-site get the same 204 and are not
counted. Every answer is ``Cache-Control: no-store``; a refused body is
never echoed back.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal

from fastapi import APIRouter, Depends, Request, Response, status
from pydantic import BaseModel, ConfigDict
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from alchymine.api.deps import get_db_session
from alchymine.api.scrubbed import ScrubbedRoute
from alchymine.db.models import GrowthDailyCount

router = APIRouter(prefix="/growth", route_class=ScrubbedRoute)

GrowthEventName = Literal[
    "landing_view",
    "guide_view",
    "pricing_view",
    "purpose_start",
    "plan_created",
    "plan_download",
    "link_shared",
    "waitlist_submit",
]
GrowthChannel = Literal["direct", "search", "partner", "newsletter", "social", "referral", "other"]


class GrowthEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event: GrowthEventName
    channel: GrowthChannel


def _not_counted(request: Request) -> bool:
    headers = request.headers
    return (
        headers.get("dnt") == "1"
        or headers.get("sec-gpc") == "1"
        or headers.get("sec-fetch-site") == "cross-site"
    )


async def count_event(db: AsyncSession, event: str, channel: str) -> None:
    """Add one to today's (UTC) tally for *channel* and *event*, atomically."""
    insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    await db.execute(
        insert(GrowthDailyCount)
        .values(day=datetime.now(UTC).date(), channel=channel, event=event, count=1)
        .on_conflict_do_update(
            index_elements=["day", "channel", "event"],
            set_={"count": GrowthDailyCount.count + 1},
        )
    )
    await db.commit()


@router.post("/event", status_code=status.HTTP_204_NO_CONTENT, response_class=Response)
async def record_event(
    body: GrowthEvent,
    request: Request,
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    """Count one funnel step. The same 204 whether or not it was counted."""
    if not _not_counted(request):
        await count_event(db, body.event, body.channel)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
