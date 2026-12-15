"""Blueprint checkout rehearsal: an admin-only Stripe TEST-mode sandbox (#341).

Off unless ``BLUEPRINT_SANDBOX_ENABLED`` survives the config gate (explicit
development/staging, Stripe test keys, a bare frontend origin); otherwise
the checkout and webhook routes are 404s. Fake money only: a verified
payment becomes one minimal receipt row in ``billing_events`` and never
touches a plan, an entitlement or the meter. A return to the success URL
proves nothing; only the signed webhook writes a receipt.

Identity. Stripe never sees an email, a name, a profile or a user id. The
checkout carries ``client_reference_id`` = HMAC(server key, admin id,
attempt), and the server records which ``cs_test_`` session Stripe issued
for that reference. A webhook counts only if its v1 signature, freshness
and test mode check out AND its session is the very one the server issued
for that reference, at the server's price. Event contents alone prove
nothing.

Rows (``user_id`` stays NULL; the payload column is encrypted):

- ``sbx:issued:<attempt ref>`` — the session issued for one admin attempt,
  so a retried attempt returns the same checkout.
- ``sbx:paid:<admin ref>:<session id>`` — the verified receipt. One per
  session: a redelivered event, or a second event for the same session,
  hits the unique key and stops there.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import re
import time
from collections.abc import Callable, Coroutine
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from alchymine.api.auth import get_current_admin
from alchymine.api.deps import get_db_session
from alchymine.config import Settings, get_settings
from alchymine.db.models import BillingEvent, User

logger = logging.getLogger(__name__)

STRIPE_CHECKOUT_SESSIONS_URL = "https://api.stripe.com/v1/checkout/sessions"
PRICE_CENTS = 3300
CURRENCY = "usd"
PRODUCT_NAME = "Alchymine Blueprint (test rehearsal)"
SIGNATURE_TOLERANCE_SECONDS = 300  # Stripe's library default
MAX_WEBHOOK_BYTES = 64 * 1024
ISSUED = "sandbox.checkout.issued"
VERIFIED = "sandbox.checkout.verified"

_SESSION_ID = re.compile(r"cs_test_[A-Za-z0-9]{1,190}")
_ATTEMPT_REF = re.compile(r"[0-9a-f]{64}")
_TIMESTAMP = re.compile(r"[0-9]{1,12}")


class _NoStoreRoute(APIRoute):
    """No-store on every answer, and a 422 that repeats nothing that was sent."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def no_store_handler(request: Request) -> Response:
            try:
                response = await handler(request)
            except RequestValidationError:
                response = JSONResponse({"detail": "Invalid request"}, status_code=422)
            except HTTPException as exc:
                response = JSONResponse(
                    {"detail": exc.detail}, status_code=exc.status_code, headers=exc.headers
                )
            response.headers["Cache-Control"] = "no-store"
            return response

        return no_store_handler


router = APIRouter(route_class=_NoStoreRoute)


class SandboxStatus(BaseModel):
    enabled: bool
    last_verified_at: str | None


class CheckoutRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    attempt: UUID


class CheckoutResponse(BaseModel):
    url: str


def _enabled_settings() -> Settings:
    settings = get_settings()
    if not settings.blueprint_sandbox_enabled:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")
    return settings


def _ref(settings: Settings, *parts: str) -> str:
    """A keyed pseudonym: stable for the same inputs, meaningless without the server key."""
    key = hmac.new(
        settings.jwt_secret_key.encode(), b"alchymine/checkout-sandbox/v1", hashlib.sha256
    ).digest()
    return hmac.new(key, "|".join(parts).encode(), hashlib.sha256).hexdigest()


def _admin_ref(settings: Settings, admin_id: str) -> str:
    return _ref(settings, "admin", admin_id)[:32]


def _field(obj: Any, *path: str) -> Any:
    for key in path:
        obj = obj.get(key) if isinstance(obj, dict) else None
    return obj


def _utc_iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:  # SQLite hands the zone back stripped
        value = value.replace(tzinfo=UTC)
    return value.astimezone(UTC).isoformat()


def _signature_ok(header: str, body: bytes, secret: str) -> bool:
    """Stripe's manual v1 check: HMAC-SHA256 over ``t.body``, then the recency window.

    Only ``t`` and ``v1`` entries count; ``v0`` and the debug entries are
    unsigned and ignored, which also blocks a downgrade.
    """
    timestamp = ""
    signatures: list[bytes] = []
    for item in header.split(","):
        key, _, value = item.strip().partition("=")
        if key == "t":
            timestamp = value
        elif key == "v1":
            signatures.append(value.encode())
    if not _TIMESTAMP.fullmatch(timestamp) or not signatures:
        return False
    expected = hmac.new(
        secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256
    ).hexdigest()
    if not any(hmac.compare_digest(expected.encode(), sig) for sig in signatures):
        return False
    return abs(time.time() - int(timestamp)) <= SIGNATURE_TOLERANCE_SECONDS


def _is_issued_session(session: Any, attempt_ref: str) -> bool:
    """The session Stripe just created is test-mode, server-priced, ours, and hosted."""
    sid = _field(session, "id")
    url = _field(session, "url")
    if not (isinstance(sid, str) and _SESSION_ID.fullmatch(sid) and isinstance(url, str)):
        return False
    parts = urlsplit(url)
    return (
        session.get("livemode") is False
        and session.get("mode") == "payment"
        and session.get("amount_total") == PRICE_CENTS
        and session.get("currency") == CURRENCY
        and session.get("client_reference_id") == attempt_ref
        and parts.scheme == "https"
        and parts.netloc == "checkout.stripe.com"
        and parts.path == f"/c/pay/{sid}"
        and not parts.query
    )


async def _issued_payload(db: AsyncSession, attempt_ref: str) -> dict[str, Any] | None:
    payload = (
        await db.execute(
            select(BillingEvent.payload).where(
                BillingEvent.stripe_event_id == f"sbx:issued:{attempt_ref}",
                BillingEvent.event_type == ISSUED,
            )
        )
    ).scalar_one_or_none()
    return payload if isinstance(payload, dict) else None


async def _create_stripe_session(settings: Settings, attempt_ref: str) -> dict[str, Any]:
    form = {
        "mode": "payment",
        "line_items[0][price_data][currency]": CURRENCY,
        "line_items[0][price_data][unit_amount]": str(PRICE_CENTS),
        "line_items[0][price_data][product_data][name]": PRODUCT_NAME,
        "line_items[0][quantity]": "1",
        "success_url": f"{settings.frontend_url}/admin/usage?rehearsal=return",
        "cancel_url": f"{settings.frontend_url}/admin/usage?rehearsal=cancel",
        "client_reference_id": attempt_ref,
    }
    unavailable = HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY, detail="Checkout provider unavailable"
    )
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                STRIPE_CHECKOUT_SESSIONS_URL,
                data=form,
                auth=(settings.stripe_test_secret_key, ""),
                # Stripe replays the first answer for a repeated key, so a
                # retried attempt (or a race) gets the same session.
                headers={"Idempotency-Key": attempt_ref},
            )
    except httpx.HTTPError as exc:
        logger.warning("Checkout sandbox: Stripe unreachable (%s)", type(exc).__name__)
        raise unavailable from None
    if resp.status_code != 200:
        logger.warning("Checkout sandbox: Stripe answered %d", resp.status_code)
        raise unavailable
    try:
        session = resp.json()
    except ValueError:
        session = None
    if not _is_issued_session(session, attempt_ref):
        logger.warning("Checkout sandbox: Stripe returned a session that failed checks")
        raise unavailable
    return dict(session)


@router.get("/admin/checkout-sandbox", response_model=SandboxStatus)
async def sandbox_status(
    admin: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db_session),
) -> SandboxStatus:
    """Whether the rehearsal is on, and this admin's latest verified test receipt."""
    settings = get_settings()
    if not settings.blueprint_sandbox_enabled:
        return SandboxStatus(enabled=False, last_verified_at=None)
    prefix = f"sbx:paid:{_admin_ref(settings, admin.id)}:"
    processed_at = (
        await db.execute(
            select(BillingEvent.processed_at)
            .where(
                BillingEvent.event_type == VERIFIED,
                BillingEvent.stripe_event_id.startswith(prefix, autoescape=True),
            )
            .order_by(BillingEvent.processed_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    return SandboxStatus(enabled=True, last_verified_at=_utc_iso(processed_at))


@router.post("/admin/checkout-sandbox", response_model=CheckoutResponse)
async def create_sandbox_checkout(
    body: CheckoutRequest,
    request: Request,
    admin: User = Depends(get_current_admin),
    settings: Settings = Depends(_enabled_settings),
    db: AsyncSession = Depends(get_db_session),
) -> CheckoutResponse:
    """Issue (or re-issue, for a retried attempt) a hosted Stripe test checkout."""
    if request.headers.get("origin") != settings.frontend_url:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Origin refused")

    attempt_ref = _ref(settings, "attempt", admin.id, str(body.attempt))
    existing = await _issued_payload(db, attempt_ref)
    if existing is not None:
        return CheckoutResponse(url=existing["url"])

    session = await _create_stripe_session(settings, attempt_ref)
    db.add(
        BillingEvent(
            stripe_event_id=f"sbx:issued:{attempt_ref}",
            event_type=ISSUED,
            payload={
                "session": session["id"],
                "url": session["url"],
                "admin": _admin_ref(settings, admin.id),
            },
            status="processed",
            processed_at=datetime.now(UTC),
        )
    )
    try:
        await db.commit()
    except IntegrityError:
        # A concurrent retry stored it first; the idempotency key gave both
        # requests the same session, so either row answers.
        await db.rollback()
    return CheckoutResponse(url=session["url"])


@router.post("/checkout-sandbox/webhook")
async def sandbox_webhook(
    request: Request,
    settings: Settings = Depends(_enabled_settings),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, bool]:
    """Record a receipt for a signed, fresh, test-mode payment of a session we issued."""
    body = await request.body()
    if len(body) > MAX_WEBHOOK_BYTES or not _signature_ok(
        request.headers.get("stripe-signature", ""), body, settings.stripe_test_webhook_secret
    ):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid signature")
    try:
        event = json.loads(body)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid request"
        ) from None
    if _field(event, "livemode") is not False:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid request")
    if event.get("type") != "checkout.session.completed":
        return {"received": True}  # authentic, but nothing this sandbox acts on

    session = _field(event, "data", "object")
    session_id = _field(session, "id")
    attempt_ref = _field(session, "client_reference_id")
    issued = (
        await _issued_payload(db, attempt_ref)
        if isinstance(attempt_ref, str) and _ATTEMPT_REF.fullmatch(attempt_ref)
        else None
    )
    # The reference must name a row we wrote, and that row must name this
    # exact session: a forged or copied reference fails one or the other.
    if issued is None or not (
        isinstance(session_id, str)
        and _SESSION_ID.fullmatch(session_id)
        and issued.get("session") == session_id
        and _field(session, "livemode") is False
        and _field(session, "mode") == "payment"
        and _field(session, "amount_total") == PRICE_CENTS
        and _field(session, "currency") == CURRENCY
    ):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Event rejected")
    if _field(session, "status") != "complete" or _field(session, "payment_status") != "paid":
        return {"received": True}  # not paid yet: nothing to record

    event_id = event.get("id")
    db.add(
        BillingEvent(
            stripe_event_id=f"sbx:paid:{issued['admin']}:{session_id}",
            event_type=VERIFIED,
            payload={
                "event": event_id if isinstance(event_id, str) else None,
                "amount_total": PRICE_CENTS,
                "currency": CURRENCY,
            },
            status="processed",
            processed_at=datetime.now(UTC),
        )
    )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()  # already recorded: a redelivery or a repeat for this session
    return {"received": True}
