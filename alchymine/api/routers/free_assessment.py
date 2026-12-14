"""Free assessment summary: a result from the Discover answers at no cost (#343).

Free accounts are refused the full report, so finishing the assessment
used to end in an upsell. This router gives every signed-in member a
summary worked out by the same deterministic scorers the report uses.
No plan gate, no LLM, no ledger, no report row, no billing.

``POST /assessment/summary`` stores nothing. ``PUT /assessment/answers``
saves the answers to the member's profile only when they ask; it merges
into what is already saved (so answers from other flows survive), echoes
the ``user_id`` the page loaded with (409 if the session now belongs to
someone else) and always writes to the authenticated account.

Every response is ``Cache-Control: no-store`` and a refused body is never
echoed back in the 422.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from alchymine.api.auth import Account, get_current_account
from alchymine.api.deps import get_db_session
from alchymine.api.scrubbed import ScrubbedRoute
from alchymine.db.models import IntakeData
from alchymine.engine.creative import assess_guilford, identify_strengths
from alchymine.engine.personality import (
    score_attachment,
    score_big_five,
    score_risk_tolerance,
)
from alchymine.engine.perspective import assess_kegan_stage, stage_description
from alchymine.engine.profile import BigFiveScores

router = APIRouter(route_class=ScrubbedRoute)

# DRAFT copy, awaiting Tyler's sign-off.
ACCOUNT_SWITCHED_DETAIL = (
    "This page was opened for a different sign-in, so nothing was saved. Reload to continue."
)
NO_INTAKE_DETAIL = "Save your details first, then save your answers."

# The Discover question families; nothing else is stored in a profile from here.
QuestionId = Annotated[
    str,
    StringConstraints(
        pattern=(
            r"^(bf_[eacno][1-4]|att_(closeness|abandonment|trust|self_reliance)"
            r"|risk_[1-3]|enn_[1-9]|kegan_[1-5]"
            r"|guil_(flu|flex|orig|elab|sens|redef)[1-3]|guil_conv[1-8])$"
        )
    ),
]
Likert = Annotated[int, Field(strict=True, ge=1, le=5)]
Answers = Annotated[dict[QuestionId, Likert], Field(min_length=1, max_length=67)]

# Same question-to-dimension map the report orchestrator uses.
_KEGAN_DIMENSIONS = {
    "kegan_1": "self_awareness",
    "kegan_2": "perspective_taking",
    "kegan_3": "relationship_to_authority",
    "kegan_4": "conflict_tolerance",
    "kegan_5": "systems_thinking",
}


class _Closed(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SummaryRequest(_Closed):
    responses: Answers


class SaveAnswersRequest(_Closed):
    user_id: Annotated[str, StringConstraints(min_length=1, max_length=64)]
    responses: Answers


class Perspective(BaseModel):
    stage: str
    name: str
    description: str


class AssessmentSummary(BaseModel):
    big_five: BigFiveScores
    attachment_style: str | None
    risk_tolerance: str | None
    creative_strengths: list[str]
    perspective: Perspective | None
    next_step: Literal["purpose", "practice"]


class SavedAnswers(BaseModel):
    user_id: str
    saved: int


def _family(responses: dict[str, int], prefix: str) -> dict[str, int]:
    return {k: v for k, v in responses.items() if k.startswith(prefix)}


def summarize(responses: dict[str, int]) -> AssessmentSummary:
    """Score the answers. Big Five is required; other sections need all their items."""
    try:
        big_five = score_big_five(_family(responses, "bf_"))
    except ValueError as exc:
        raise HTTPException(
            status_code=422, detail="Answer every personality question to see a summary."
        ) from exc

    def optional(score: Callable[[], Any]) -> Any:
        try:
            return score()
        except ValueError:
            return None

    attachment = optional(lambda: score_attachment(_family(responses, "att_")).value)
    # The nine motivation questions stay available for reflection in the
    # browser. The free summary makes no type assignment from those answers.
    risk = optional(lambda: score_risk_tolerance(_family(responses, "risk_")).value)
    kegan = {dim: responses[q] for q, dim in _KEGAN_DIMENSIONS.items() if q in responses}
    stage = optional(lambda: stage_description(assess_kegan_stage(kegan)))
    # The report scores Guilford on 0-100, scaled from the 1-5 answers.
    guilford = {k: (v - 1) * 25 for k, v in _family(responses, "guil_").items()}
    strengths = identify_strengths(assess_guilford(guilford)) if len(guilford) == 26 else []

    return AssessmentSummary(
        big_five=big_five,
        attachment_style=attachment,
        risk_tolerance=risk,
        creative_strengths=strengths,
        perspective=(
            Perspective(
                stage=str(stage["stage"]), name=stage["name"], description=stage["description"]
            )
            if stage
            else None
        ),
        # A steadying daily practice first when stress runs high, else a purpose experiment.
        next_step="practice" if big_five.neuroticism >= 60 else "purpose",
    )


@router.post("/assessment/summary", response_model=AssessmentSummary)
async def assessment_summary(
    body: SummaryRequest,
    account: Account = Depends(get_current_account),
) -> AssessmentSummary:
    """A deterministic summary of the caller's answers. Stores nothing."""
    return summarize(body.responses)


@router.put("/assessment/answers", response_model=SavedAnswers)
async def save_answers(
    body: SaveAnswersRequest,
    account: Account = Depends(get_current_account),
    session: AsyncSession = Depends(get_db_session),
) -> SavedAnswers:
    """Merge the answers into the caller's saved intake, keeping every other answer."""
    if body.user_id != account.user_id:
        raise HTTPException(status_code=409, detail=ACCOUNT_SWITCHED_DETAIL)
    intake = (
        await session.execute(
            select(IntakeData).where(IntakeData.user_id == account.user_id).with_for_update()
        )
    ).scalar_one_or_none()
    if intake is None:
        raise HTTPException(status_code=404, detail=NO_INTAKE_DETAIL)
    intake.assessment_responses = {**(intake.assessment_responses or {}), **body.responses}
    # Commit before answering: a 200 has to mean the save is durable.
    await session.commit()
    return SavedAnswers(user_id=account.user_id, saved=len(body.responses))
