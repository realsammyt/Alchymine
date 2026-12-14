"""Purpose path endpoints: a member's private experiments, stored encrypted.

A signed-in member saves their purpose path here: small experiments
toward a direction, the check-ins on them, and the review that keeps,
adjusts or releases each one. Auth is required (the active account, read
from the database); nothing else is. No plan gate, no intake or birth
profile, no LLM call, no practice log rows, no analytics. The text is the
member's own reflection and it goes nowhere but their row.

Concurrency. Every write names the revision it last saw and is one
conditional statement (see ``alchymine.db.purpose_paths``), so a stale tab
gets 409 instead of overwriting a newer save. A create sends
``revision: null`` and fails once any path exists. A mutation also echoes
the ``user_id`` its page loaded with: if the cookie now belongs to a
different account (someone switched accounts in another tab), the write
is refused with 409 rather than landing in whichever account is current.
The owner is always the authenticated account, never the body.

Privacy. Every response, errors included, is ``Cache-Control: no-store``,
and a refused body is never echoed back in the 422.

Dates are the member's local calendar days, sent by the client. Nothing
here reads the server clock.
"""

from __future__ import annotations

from collections.abc import Callable, Coroutine
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from sqlalchemy.ext.asyncio import AsyncSession

from alchymine.api.auth import Account, get_current_account
from alchymine.api.deps import get_db_session
from alchymine.api.routers.practice import DayKey
from alchymine.db import purpose_paths


class _PrivateRoute(APIRoute):
    """No-store on every answer, and 422s that do not repeat what was sent."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def private_handler(request: Request) -> Response:
            try:
                response = await handler(request)
            except RequestValidationError as exc:
                # FastAPI's default 422 includes each refused input, which
                # here would be the member's reflection text.
                # An unrecognised JSON key is itself user input. Pydantic
                # places it in loc, and parser messages may echo parts of
                # the body too. Keep the response bounded and generic.
                errors = [
                    {"loc": ["body"], "msg": "Invalid purpose path", "type": e["type"]}
                    for e in exc.errors()[:1]
                ]
                response = JSONResponse({"detail": errors}, status_code=422)
            except HTTPException as exc:
                response = JSONResponse(
                    {"detail": exc.detail}, status_code=exc.status_code, headers=exc.headers
                )
            response.headers["Cache-Control"] = "no-store"
            return response

        return private_handler


router = APIRouter(route_class=_PrivateRoute)

# DRAFT copy, awaiting Tyler's sign-off. Neither names an account or
# repeats anything the member wrote.
STALE_DETAIL = (
    "Your purpose path was changed somewhere else, so this change was not saved. "
    "Reload to see the latest version."
)
ACCOUNT_SWITCHED_DETAIL = (
    "This page was opened for a different sign-in, so nothing was saved. Reload to continue."
)

_CONFLICT_RESPONSE: dict[int | str, dict[str, Any]] = {
    409: {"description": "Stale revision, or the page belongs to a different sign-in."}
}


# ─────────────────────────────────────────────────────────────────────
# The path document
# ─────────────────────────────────────────────────────────────────────

Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Line = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=360)]
Long = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]
OptionalLong = Annotated[str, StringConstraints(strip_whitespace=True, max_length=600)]
Decision = Literal["keep", "adjust", "release"]


class _Closed(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Checkin(_Closed):
    day: DayKey
    outcome: Literal["tried", "smaller", "blocked"]
    energy: Literal["more", "same", "less"] | None
    note: OptionalLong


class Review(_Closed):
    day: DayKey
    decision: Decision
    learning: Long


class Experiment(_Closed):
    value: Short
    strength: Short
    audience: Short
    moment: OptionalLong
    direction: Line
    action: Line
    cue: Line
    fallback: Line
    signal: Line
    minutes: Literal[5, 15, 30]
    start_day: DayKey
    review_day: DayKey
    checkins: list[Checkin] = Field(..., max_length=90)
    review: Review | None

    @model_validator(mode="after")
    def _days_in_order(self) -> Experiment:
        # Validated YYYY-MM-DD strings sort chronologically as text.
        days = [checkin.day for checkin in self.checkins]
        if self.review_day < self.start_day:
            raise ValueError("review_day must not be before start_day")
        if days and days[0] < self.start_day:
            raise ValueError("a check-in must not be before start_day")
        if any(earlier >= later for earlier, later in zip(days, days[1:], strict=False)):
            raise ValueError("check-in days must be unique and in order")
        if self.review is not None and (
            self.review.day < self.start_day or (days and self.review.day < days[-1])
        ):
            raise ValueError("the review must not be before start_day or any check-in")
        return self


class Path(_Closed):
    experiments: list[Experiment] = Field(..., min_length=1, max_length=52)

    @model_validator(mode="after")
    def _only_latest_open(self) -> Path:
        if any(experiment.review is None for experiment in self.experiments[:-1]):
            raise ValueError("only the latest experiment may be unreviewed")
        return self


# ─────────────────────────────────────────────────────────────────────
# Envelopes
# ─────────────────────────────────────────────────────────────────────

Token = Annotated[str, StringConstraints(min_length=1, max_length=64)]


class PurposeWrite(_Closed):
    user_id: Token
    revision: Token | None = Field(..., description="Null only to create the first path.")
    path: Path


class PurposeDelete(_Closed):
    user_id: Token
    revision: Token


class PurposeEnvelope(BaseModel):
    user_id: str
    revision: str | None
    path: Path | None


class CurrentExperiment(BaseModel):
    direction: str
    action: str
    cue: str
    review_day: str
    last_checkin_day: str | None
    decision: Decision | None


class PurposeSummary(BaseModel):
    user_id: str
    current: CurrentExperiment | None


def _require_same_account(sent_user_id: str, account: Account) -> None:
    if sent_user_id != account.user_id:
        raise HTTPException(status_code=409, detail=ACCOUNT_SWITCHED_DETAIL)


# ─────────────────────────────────────────────────────────────────────
# Routes
# ─────────────────────────────────────────────────────────────────────


@router.get("/purpose", response_model=PurposeEnvelope)
async def get_purpose(
    account: Account = Depends(get_current_account),
    session: AsyncSession = Depends(get_db_session),
) -> PurposeEnvelope:
    """The caller's path, or an empty envelope (200) if they have none."""
    stored = await purpose_paths.get_purpose_path(session, account.user_id)
    if stored is None:
        return PurposeEnvelope(user_id=account.user_id, revision=None, path=None)
    return PurposeEnvelope(
        user_id=account.user_id, revision=stored.revision, path=Path.model_validate(stored.path)
    )


@router.put("/purpose", response_model=PurposeEnvelope, responses=_CONFLICT_RESPONSE)
async def put_purpose(
    body: PurposeWrite,
    account: Account = Depends(get_current_account),
    session: AsyncSession = Depends(get_db_session),
) -> PurposeEnvelope:
    """Create (``revision: null``) or replace the caller's path."""
    _require_same_account(body.user_id, account)
    revision = await purpose_paths.write_purpose_path(
        session, account.user_id, body.revision, body.path.model_dump(mode="json")
    )
    if revision is None:
        raise HTTPException(status_code=409, detail=STALE_DETAIL)
    # Commit before answering: a 200 has to mean the save is durable.
    await session.commit()
    return PurposeEnvelope(user_id=account.user_id, revision=revision, path=body.path)


@router.delete("/purpose", response_model=PurposeEnvelope, responses=_CONFLICT_RESPONSE)
async def delete_purpose(
    body: PurposeDelete,
    account: Account = Depends(get_current_account),
    session: AsyncSession = Depends(get_db_session),
) -> PurposeEnvelope:
    """Delete the caller's path, if it is still the revision they saw."""
    _require_same_account(body.user_id, account)
    if not await purpose_paths.delete_purpose_path(session, account.user_id, body.revision):
        raise HTTPException(status_code=409, detail=STALE_DETAIL)
    await session.commit()
    return PurposeEnvelope(user_id=account.user_id, revision=None, path=None)


@router.get("/purpose/summary", response_model=PurposeSummary)
async def get_purpose_summary(
    account: Account = Depends(get_current_account),
    session: AsyncSession = Depends(get_db_session),
) -> PurposeSummary:
    """The latest experiment at a glance. No history, no notes, no learning text."""
    stored = await purpose_paths.get_purpose_path(session, account.user_id)
    if stored is None:
        return PurposeSummary(user_id=account.user_id, current=None)
    latest = Path.model_validate(stored.path).experiments[-1]
    return PurposeSummary(
        user_id=account.user_id,
        current=CurrentExperiment(
            direction=latest.direction,
            action=latest.action,
            cue=latest.cue,
            review_day=latest.review_day,
            last_checkin_day=latest.checkins[-1].day if latest.checkins else None,
            decision=latest.review.decision if latest.review else None,
        ),
    )
