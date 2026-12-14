"""Report generation API endpoints.

Dispatches report generation to a Celery task queue and exposes
endpoints for checking status and retrieving completed reports.
All report data is persisted to PostgreSQL.
"""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from alchymine.api.auth import Account, get_current_admin, get_current_user
from alchymine.api.deps import get_db_session
from alchymine.api.entitlements import require_report, require_report_download
from alchymine.api.scrubbed import ScrubbedRoute
from alchymine.db import repository
from alchymine.db.models import Report, User
from alchymine.engine.profile import IntakeData
from alchymine.engine.reports.html_renderer import render_report_html
from alchymine.safety.audit import AuditEventType
from alchymine.safety.audit import log_event as audit_log_event
from alchymine.safety.guardrails import GuardrailAction, check_guardrail
from alchymine.workers.tasks import generate_report as generate_report_task

logger = logging.getLogger(__name__)

router = APIRouter(route_class=ScrubbedRoute)

# Shown to the report owner; never carries a driver or broker message.
_DISPATCH_FAILED = "Report generation could not be started. Please try again in a moment."


# ── Request / Response models ────────────────────────────────────────────


class ReportRequest(BaseModel):
    """Request to generate a full Alchymine report."""

    intake: IntakeData
    # Sent by the web form to guard an account switch. Only the authenticated
    # session determines ownership. Older clients send their intake inline.
    user_id: str | None = Field(default=None, min_length=1, max_length=64)
    user_input: str = Field(
        default="Generate my full Alchymine report",
        description="Free-text description of what the user wants",
    )
    user_profile: dict | None = Field(
        default=None,
        description="Optional user profile data to forward to orchestrator",
    )
    modules: list[str] = Field(
        default_factory=lambda: ["full"],
        description="Modules to generate: 'full' or list of specific modules",
    )
    tone: str = Field("balanced", description="Output tone: mystical | balanced | analytical")


class ReportStatus(BaseModel):
    """Report generation status."""

    id: str
    status: str = Field(..., description="pending | generating | complete | failed")
    created_at: str
    updated_at: str | None = None


class ReportResult(BaseModel):
    """Completed report data."""

    id: str
    status: str
    result: dict | None = None
    error: str | None = None
    created_at: str
    updated_at: str | None = None


class ReportListResponse(BaseModel):
    """Paginated list of reports."""

    reports: list[ReportResult]
    count: int
    skip: int
    limit: int


# ── Helpers ──────────────────────────────────────────────────────────────


def _ensure_report_access(report: Report, sub: str) -> None:
    """Raise 403 unless *sub* owns *report*.

    Ownership: ``user_id`` matches the JWT sub, or — for orphan rows
    created before the user row existed (``user_id IS NULL``) —
    ``created_by_sub`` matches.  Legacy orphan rows with neither set are
    inaccessible to everyone.
    """
    if report.user_id == sub:
        return
    if (
        report.user_id is None
        and report.created_by_sub is not None
        and report.created_by_sub == sub
    ):
        return
    raise HTTPException(status_code=403, detail="Access denied")


async def _build_hero_data_uri(session: AsyncSession, user_id: str) -> str | None:
    """Read the user's most recent generated image and return a data URI.

    Returns ``None`` when the user has no images or the file is missing.
    The data URI format is ``data:<mime>;base64,<encoded>`` which can be
    embedded directly into ``<img src=...>`` in the report HTML/PDF.
    """
    import base64

    from alchymine.llm.art_storage import read_image

    rows = await repository.list_generated_images_for_user(session, user_id, limit=1, offset=0)
    if not rows:
        return None

    image_row = rows[0]
    raw = read_image(image_row.file_path)
    if raw is None:
        return None

    mime = image_row.mime_type or "image/png"
    encoded = base64.b64encode(raw).decode("ascii")
    return f"data:{mime};base64,{encoded}"


# ── Endpoints ────────────────────────────────────────────────────────────


@router.post("/reports", status_code=202)
async def create_report(
    request: ReportRequest,
    session: AsyncSession = Depends(get_db_session),
    account: Account = Depends(require_report),
) -> ReportStatus:
    """Queue generation of a full Alchymine report.

    Returns a report ID and ``"pending"`` status immediately.  Use
    ``GET /reports/{id}/status`` to poll for progress or
    ``GET /reports/{id}`` to retrieve the completed result.

    Gated on the caller's plan: free is refused with 402 and a spent
    monthly allowance with 429.  Deliberately *not* gated by system
    count — ``intent.py`` forces all five coordinators in one pass, so
    withholding systems would save nothing on the bill.
    """
    user_id = account.user_id
    if request.user_id is not None and request.user_id != user_id:
        raise HTTPException(
            status_code=409,
            detail="Your sign-in changed. No report was started. Reload to continue.",
        )

    # ── Safety guardrail: rate-limit report generation per user ───────
    try:
        guardrail = check_guardrail(user_id, "report_generation")
        if guardrail.action == GuardrailAction.DENY:
            audit_log_event(
                event_type=AuditEventType.RATE_LIMIT_HIT,
                system="reports",
                summary=guardrail.message,
                user_id=user_id,
                metadata={"operation": "report_generation"},
            )
            raise HTTPException(
                status_code=429,
                detail=guardrail.message,
                headers=(
                    {"Retry-After": str(int(guardrail.retry_after_seconds))}
                    if guardrail.retry_after_seconds
                    else None
                ),
            )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Guardrail check failed for user %s", user_id)
        raise HTTPException(status_code=500, detail=_DISPATCH_FAILED) from exc

    report_id = str(uuid.uuid4())
    now = datetime.now(UTC).isoformat()

    # The built-in account dependency holds its verified owner through
    # commit. Retain the creator-based fallback for legacy identity providers
    # that can verify a subject without a corresponding local user.
    active = await session.scalar(select(User.is_active).where(User.id == user_id))
    if active is False:
        raise HTTPException(status_code=403, detail="Account is disabled")
    db_user_id = user_id if active else None

    # ── Critical section: create and commit the report row ─────────────
    # Everything the worker needs (the intake overrides any client profile
    # keys, including intention/intentions) goes into the encrypted row, so
    # the queued job carries only the id and nothing private reaches Redis.
    try:
        await repository.create_report(
            session,
            report_id=report_id,
            status="pending",
            user_input=request.user_input,
            user_profile={
                **(request.user_profile or {}),
                **request.intake.model_dump(mode="json"),
            },
            user_id=db_user_id,
            created_by_sub=user_id,
        )
        await session.commit()
    except Exception as exc:
        logger.exception(
            "CRITICAL: Failed to create report row for user %s, report %s",
            user_id,
            report_id,
        )
        raise HTTPException(status_code=500, detail=_DISPATCH_FAILED) from exc

    # The web form saved the member's details separately. A report snapshot
    # should not overwrite newer edits or bypass the opt-in answer save.
    # Retain best-effort intake sync for older, single-request clients.
    if db_user_id is not None and request.user_id is None:
        try:
            intake_persist = request.intake.model_dump(mode="json")
            from datetime import date as date_type
            from datetime import time as time_type

            intake_persist["birth_date"] = date_type.fromisoformat(intake_persist["birth_date"])
            if intake_persist.get("birth_time"):
                intake_persist["birth_time"] = time_type.fromisoformat(intake_persist["birth_time"])
            else:
                intake_persist["birth_time"] = None
            await repository.update_layer(session, user_id, "intake", intake_persist)
            await session.commit()
        except Exception as exc:
            if isinstance(exc, LookupError):
                logger.warning(
                    "Cannot persist intake for user %s: user row not found in DB", user_id
                )
            else:
                logger.exception("Failed to persist intake data for user %s", user_id)
            try:
                await session.rollback()
            except Exception:
                logger.exception("Rollback after intake persist failed for user %s", user_id)

    # Publish only the report id. Broker retries run outside the API event loop.
    try:
        await run_in_threadpool(generate_report_task.delay, report_id)
    except Exception as exc:
        logger.error("Could not queue report %s (%s)", report_id, type(exc).__name__)
        try:
            # Only a still-pending row: if the job did get through, the worker's
            # own state (generating, complete, failed) stands.
            await session.execute(
                update(Report)
                .where(Report.id == report_id, Report.status == "pending")
                .values(status="failed", error=_DISPATCH_FAILED)
            )
            await session.commit()
        except Exception:
            logger.exception("Could not mark report %s failed after dispatch error", report_id)
        raise HTTPException(
            status_code=503, detail=_DISPATCH_FAILED, headers={"Retry-After": "30"}
        ) from exc

    return ReportStatus(
        id=report_id,
        status="pending",
        created_at=now,
        updated_at=now,
    )


# ── Diagnostic endpoint ──────────────────────────────────────────────
# Registered BEFORE /reports/{report_id}: routes match in registration
# order, so a later literal path would be shadowed by the parameter route.


@router.get("/reports/diagnose")
async def diagnose_reports(
    session: AsyncSession = Depends(get_db_session),
    _admin: User = Depends(get_current_admin),
) -> JSONResponse:
    """Admin readiness check. No driver messages, keys, node names or user data."""
    from alchymine.db.encryption import _get_fernet
    from alchymine.workers.celery_app import celery_app

    checks: dict[str, str] = {}
    try:
        _get_fernet()
        checks["encryption_key"] = "pass"
    except Exception:
        checks["encryption_key"] = "fail"

    try:
        # Use a valid 36-character key, even on databases enforcing VARCHAR.
        session.add(Report(id=str(uuid.uuid4()), status="diagnostic", user_id=None))
        await session.flush()
        checks["report_insert"] = "pass"
    except Exception:
        checks["report_insert"] = "fail"
    finally:
        await session.rollback()

    try:
        replies = await run_in_threadpool(celery_app.control.inspect(timeout=2).active_queues)
        listening = any(
            queue.get("name") == "reports"
            for queues in (replies or {}).values()
            for queue in queues
        )
        checks["report_consumer"] = "pass" if listening else "fail"
    except Exception:
        checks["report_consumer"] = "fail"

    ready = all(value == "pass" for value in checks.values())
    return JSONResponse(
        status_code=200 if ready else 503,
        content={"overall": "pass" if ready else "fail", "checks": checks},
    )


def _owner_error(error: str | None) -> str | None:
    # Older failed rows can contain exception text from an earlier release.
    if error is None or error == _DISPATCH_FAILED:
        return error
    return "Report generation failed. Please try again."


@router.get("/reports/{report_id}/status")
async def get_report_status(
    report_id: str,
    session: AsyncSession = Depends(get_db_session),
    current_user: dict = Depends(get_current_user),
) -> ReportStatus:
    """Return the current processing status of a report.

    Returns 404 if the report_id is not recognised.
    """
    report = await repository.get_report(session, report_id, metadata_only=True)
    if report is None:
        raise HTTPException(status_code=404, detail="Report not found")
    _ensure_report_access(report, current_user["sub"])

    return ReportStatus(
        id=report.id,
        status=report.status,
        created_at=report.created_at.isoformat() if report.created_at else "",
        updated_at=report.updated_at.isoformat() if report.updated_at else None,
    )


@router.get("/reports/{report_id}", response_model=None)
async def get_report(
    report_id: str,
    session: AsyncSession = Depends(get_db_session),
    current_user: dict = Depends(get_current_user),
) -> ReportResult | JSONResponse:
    """Retrieve a completed report by ID.

    - **200** -- report is complete (or failed) and data is returned.
    - **202** -- report is still pending or generating.
    - **404** -- report_id not found.
    """
    report = await repository.get_report(session, report_id, metadata_only=True)
    if report is None:
        raise HTTPException(status_code=404, detail="Report not found")
    _ensure_report_access(report, current_user["sub"])

    if report.status in ("pending", "generating"):
        return JSONResponse(
            status_code=202,
            content={"status": report.status, "detail": f"Report is {report.status}"},
        )

    return ReportResult(
        id=report.id,
        status=report.status,
        result=await report.awaitable_attrs.result,
        error=_owner_error(report.error),
        created_at=report.created_at.isoformat() if report.created_at else "",
        updated_at=report.updated_at.isoformat() if report.updated_at else None,
    )


@router.get("/reports/{report_id}/html", response_model=None)
async def get_report_html(
    report_id: str,
    embed_art: bool = Query(
        default=False,
        description="When true, embed the user's most recent generated image as a hero in the report",
    ),
    session: AsyncSession = Depends(get_db_session),
    current_user: dict = Depends(get_current_user),
) -> HTMLResponse | JSONResponse:
    """Render a completed report as a styled HTML page.

    The HTML is self-contained (inline CSS) and includes a "Save as PDF"
    button that triggers the browser's native print dialog.

    When ``embed_art=true`` is passed, the user's most recently generated
    image is embedded as a ``data:`` URI hero image at the top of the
    report. This makes the PDF export self-contained without external
    image references.

    - **200** -- HTML page with report content.
    - **202** -- report is still being generated.
    - **404** -- report_id not found.
    """
    report = await repository.get_report(session, report_id, metadata_only=True)
    if report is None:
        raise HTTPException(status_code=404, detail="Report not found")
    _ensure_report_access(report, current_user["sub"])

    if report.status in ("pending", "generating"):
        return JSONResponse(
            status_code=202,
            content={"status": report.status, "detail": f"Report is {report.status}"},
        )

    # Optionally embed the user's most recent generated art as a data URI.
    hero_data_uri: str | None = None
    if embed_art and report.user_id:
        try:
            hero_data_uri = await _build_hero_data_uri(session, report.user_id)
        except Exception:
            logger.debug(
                "Failed to embed art for report %s — continuing without hero image",
                report_id,
                exc_info=True,
            )

    # Build a dict compatible with render_report_html
    entry = {
        "report_id": report.id,
        "status": report.status,
        "result": await report.awaitable_attrs.result,
        "created_at": report.created_at.isoformat() if report.created_at else "",
    }

    html_content = render_report_html(entry, hero_image_data_uri=hero_data_uri)
    return HTMLResponse(content=html_content)


@router.get("/reports/{report_id}/pdf")
async def get_report_pdf(
    report_id: str,
    session: AsyncSession = Depends(get_db_session),
    account: Account = Depends(require_report_download),
) -> Response:
    """Download a completed report as a PDF file.

    The PDF must have been previously generated via the
    ``generate_pdf_report`` Celery task. If the report exists but
    has not yet been rendered to PDF, a 404 is returned with a
    message indicating the PDF has not been generated.

    Entitlement only, no spend meter: these bytes were paid for when the
    report was generated, so re-reading them costs nothing.

    - **200** -- PDF binary download with ``Content-Disposition: attachment``.
    - **402** -- the caller's plan does not include report downloads.
    - **404** -- report not found, not complete, or PDF not yet generated.
    """
    report = await repository.get_report(session, report_id, metadata_only=True)
    if report is None:
        raise HTTPException(status_code=404, detail="Report not found")
    _ensure_report_access(report, account.user_id)

    if report.status != "complete":
        raise HTTPException(
            status_code=404,
            detail=f"Report is not complete (status: {report.status})",
        )

    pdf_bytes = await report.awaitable_attrs.pdf_data  # deferred: only this route decrypts it
    if not pdf_bytes:
        raise HTTPException(
            status_code=404,
            detail="PDF has not been generated for this report",
        )

    import io

    return StreamingResponse(
        io.BytesIO(pdf_bytes),
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="alchymine-report-{report_id}.pdf"',
            "Content-Length": str(len(pdf_bytes)),
        },
    )


@router.get("/reports/user/{user_id}")
async def list_user_reports(
    user_id: str,
    skip: int = Query(0, ge=0, description="Number of reports to skip"),
    limit: int = Query(20, ge=1, le=100, description="Maximum reports to return"),
    session: AsyncSession = Depends(get_db_session),
    current_user: dict = Depends(get_current_user),
) -> ReportListResponse:
    """List reports for a specific user with pagination.

    Returns reports ordered by creation date (most recent first).
    """
    if current_user["sub"] != user_id:
        raise HTTPException(status_code=403, detail="Access denied")
    try:
        reports = await repository.list_reports_by_user(
            session, user_id, skip=skip, limit=limit, metadata_only=True
        )
        total = await repository.count_reports_by_user(session, user_id)
    except Exception:
        logger.exception("Failed to query reports for user %s", user_id)
        raise
    return ReportListResponse(
        reports=[
            ReportResult(
                id=r.id,
                status=r.status,
                result=None,
                error=_owner_error(r.error),
                created_at=r.created_at.isoformat() if r.created_at else "",
                updated_at=r.updated_at.isoformat() if r.updated_at else None,
            )
            for r in reports
        ],
        count=total,
        skip=skip,
        limit=limit,
    )
