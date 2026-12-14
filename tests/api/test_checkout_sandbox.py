"""Blueprint checkout sandbox (#341): fail-closed config, server-priced
checkout, and signed-webhook receipts, all offline.

Stripe is a ``httpx.MockTransport``; nothing here can reach the network.
Webhooks are signed the way Stripe documents (HMAC-SHA256 over
``t.body``) with a fake ``whsec_`` secret.
"""

from __future__ import annotations

import asyncio
import functools
import hashlib
import hmac
import json
import logging
import os
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from unittest.mock import patch
from urllib.parse import parse_qs

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

import alchymine.db.models  # noqa: F401 — register models with metadata
from alchymine.api.auth import get_current_admin
from alchymine.api.deps import set_db_engine
from alchymine.api.main import app
from alchymine.config import Settings, get_settings
from alchymine.db.base import Base
from alchymine.db.models import BillingEvent, User

STATUS_URL = "/api/v1/admin/checkout-sandbox"
WEBHOOK_URL = "/api/v1/checkout-sandbox/webhook"
FRONTEND = "https://staging.alchymine.test"
SECRET_KEY = "sk_test_fakeKey0123456789"  # noqa: S105 — fake test-mode key
WEBHOOK_SECRET = "whsec_fakeSigningSecret0123"  # noqa: S105 — fake
ADMIN_ID = "admin-1"
OTHER_ADMIN_ID = "admin-2"
ADMIN_EMAIL = "admin@test.com"

SANDBOX_ENV = {
    "BLUEPRINT_SANDBOX_ENABLED": "true",
    "ENVIRONMENT": "staging",
    "FRONTEND_URL": FRONTEND,
    "STRIPE_TEST_SECRET_KEY": SECRET_KEY,
    "STRIPE_TEST_WEBHOOK_SECRET": WEBHOOK_SECRET,
}


@contextmanager
def _env(values: dict[str, str], drop: tuple[str, ...] = ()) -> Iterator[None]:
    with patch.dict(os.environ, values, clear=False):
        for name in drop:
            os.environ.pop(name, None)
        get_settings.cache_clear()
        try:
            yield
        finally:
            get_settings.cache_clear()
    get_settings.cache_clear()


def _settings(**overrides: str) -> Settings:
    values = {**SANDBOX_ENV, **overrides}
    drop = tuple(k for k, v in values.items() if v == "<unset>")
    with _env({k: v for k, v in values.items() if v != "<unset>"}, drop=drop):
        return Settings(_env_file=None)  # type: ignore[call-arg]


# ── Config gate ─────────────────────────────────────────────────────────


def test_valid_staging_config_enables() -> None:
    assert _settings().blueprint_sandbox_enabled is True


def test_local_development_origin_is_allowed() -> None:
    s = _settings(ENVIRONMENT="development", FRONTEND_URL="http://localhost:3000")
    assert s.blueprint_sandbox_enabled is True


@pytest.mark.parametrize(
    "overrides",
    [
        {"ENVIRONMENT": "production", "RESEND_API_KEY": "re_fake"},
        {"ENVIRONMENT": "Staging"},
        {"ENVIRONMENT": "<unset>"},  # the development default is not an explicit choice
        {"STRIPE_TEST_SECRET_KEY": "sk_live_realKey0123"},
        {"STRIPE_TEST_SECRET_KEY": "rk_live_realKey0123"},
        {"STRIPE_TEST_SECRET_KEY": "pk_test_publishable0123"},
        {"STRIPE_TEST_SECRET_KEY": ""},
        {"STRIPE_TEST_SECRET_KEY": "sk_test_abc\r\nX-Injected: 1"},
        {"STRIPE_TEST_WEBHOOK_SECRET": ""},
        {"STRIPE_TEST_WEBHOOK_SECRET": "not-a-whsec"},
        {"FRONTEND_URL": "<unset>"},
        {"FRONTEND_URL": "http://staging.alchymine.test"},
        {"FRONTEND_URL": "http://localhost:3000"},  # plain http only in development
        {"FRONTEND_URL": f"{FRONTEND}/"},
        {"FRONTEND_URL": f"{FRONTEND}/app"},
        {"FRONTEND_URL": f"{FRONTEND}?x=1"},
        {"FRONTEND_URL": "https://user:pw@staging.alchymine.test"},
        {"FRONTEND_URL": "https://Staging.Alchymine.test"},
        {"FRONTEND_URL": "https://staging.alchymine.test:bad"},
    ],
)
def test_unsafe_config_fails_closed(
    overrides: dict[str, str], caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.ERROR, logger="alchymine.config"):
        assert _settings(**overrides).blueprint_sandbox_enabled is False
    assert "Blueprint checkout sandbox disabled" in caplog.text
    for value in (SECRET_KEY, WEBHOOK_SECRET, *overrides.values()):
        if value and value != "<unset>":
            assert value not in caplog.text


def test_off_by_default() -> None:
    with _env({}, drop=("BLUEPRINT_SANDBOX_ENABLED",)):
        assert Settings(_env_file=None).blueprint_sandbox_enabled is False  # type: ignore[call-arg]


# ── Fixtures ────────────────────────────────────────────────────────────


@pytest.fixture
def engine() -> Iterator[AsyncEngine]:
    eng = create_async_engine(
        "sqlite+aiosqlite:///:memory:", connect_args={"check_same_thread": False}
    )

    async def _seed() -> None:
        async with eng.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(eng, class_=AsyncSession)() as session:
            session.add_all(
                [
                    User(id=ADMIN_ID, email=ADMIN_EMAIL, is_admin=True, plan="beta"),
                    User(id=OTHER_ADMIN_ID, email="other@test.com", is_admin=True, plan="beta"),
                ]
            )
            await session.commit()

    asyncio.run(_seed())
    set_db_engine(eng)
    try:
        yield eng
    finally:
        set_db_engine(None)
        asyncio.run(eng.dispose())


def _as_admin(user_id: str) -> None:
    admin = User(id=user_id, email=f"{user_id}@test.com", is_admin=True, is_active=True)
    app.dependency_overrides[get_current_admin] = lambda: admin


@pytest.fixture(autouse=True)
def _admin() -> Iterator[None]:
    _as_admin(ADMIN_ID)
    yield
    app.dependency_overrides.pop(get_current_admin, None)


@pytest.fixture
def enabled() -> Iterator[None]:
    with _env(SANDBOX_ENV):
        yield


class FakeStripe:
    """Stands in for ``POST /v1/checkout/sessions``, and records every call."""

    def __init__(self) -> None:
        self.calls: list[httpx.Request] = []
        self.sessions: dict[str, dict[str, Any]] = {}  # by idempotency key
        self.override: dict[str, Any] | None = None
        self.status = 200

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
        key = request.headers["idempotency-key"]
        if key not in self.sessions:
            sid = f"cs_test_{uuid.uuid4().hex}"
            self.sessions[key] = {
                "id": sid,
                "object": "checkout.session",
                "url": f"https://checkout.stripe.com/c/pay/{sid}#fidkdWxOYHwn",
                "livemode": False,
                "mode": form["mode"],
                "amount_total": int(form["line_items[0][price_data][unit_amount]"]),
                "currency": form["line_items[0][price_data][currency]"],
                "client_reference_id": form["client_reference_id"],
                "status": "open",
                "payment_status": "unpaid",
            }
        body = {**self.sessions[key], **(self.override or {})}
        return httpx.Response(self.status, json=body)


@pytest.fixture
def stripe(monkeypatch: pytest.MonkeyPatch) -> FakeStripe:
    fake = FakeStripe()
    real = httpx.AsyncClient
    monkeypatch.setattr(
        httpx, "AsyncClient", functools.partial(real, transport=httpx.MockTransport(fake.handler))
    )
    return fake


@pytest.fixture
def client(engine: AsyncEngine) -> TestClient:
    return TestClient(app)


def _post_checkout(
    client: TestClient, attempt: Any, origin: str | None = FRONTEND
) -> httpx.Response:
    headers = {"Origin": origin} if origin else {}
    return client.post(STATUS_URL, json={"attempt": str(attempt)}, headers=headers)


def _sign(body: bytes, secret: str = WEBHOOK_SECRET, at: int | None = None) -> str:
    t = str(int(time.time()) if at is None else at)
    sig = hmac.new(secret.encode(), t.encode() + b"." + body, hashlib.sha256).hexdigest()
    return f"t={t},v1={sig},v0=deadbeef"


def _event(session: dict[str, Any], **overrides: Any) -> dict[str, Any]:
    paid = {**session, "status": "complete", "payment_status": "paid"}
    event = {
        "id": f"evt_{uuid.uuid4().hex}",
        "object": "event",
        "type": "checkout.session.completed",
        "livemode": False,
        "data": {"object": paid},
    }
    event.update(overrides)
    return event


def _deliver(client: TestClient, event: dict[str, Any], **sign: Any) -> httpx.Response:
    body = json.dumps(event).encode()
    return client.post(
        WEBHOOK_URL,
        content=body,
        headers={"Stripe-Signature": _sign(body, **sign), "Content-Type": "application/json"},
    )


def _rows(engine: AsyncEngine, event_type: str | None = None) -> list[BillingEvent]:
    async def _read() -> list[BillingEvent]:
        async with async_sessionmaker(engine, class_=AsyncSession)() as session:
            query = select(BillingEvent)
            if event_type:
                query = query.where(BillingEvent.event_type == event_type)
            return list((await session.execute(query)).scalars())

    return asyncio.run(_read())


def _plans(engine: AsyncEngine) -> dict[str, str]:
    async def _read() -> dict[str, str]:
        async with async_sessionmaker(engine, class_=AsyncSession)() as session:
            return dict((await session.execute(select(User.id, User.plan))).all())  # type: ignore[arg-type]

    return asyncio.run(_read())


def _issued_session(client: TestClient, stripe: FakeStripe) -> dict[str, Any]:
    assert _post_checkout(client, uuid.uuid4()).status_code == 200
    return list(stripe.sessions.values())[-1]


# ── Disabled ────────────────────────────────────────────────────────────


def test_disabled_status_and_404s(client: TestClient, stripe: FakeStripe) -> None:
    with _env({}, drop=("BLUEPRINT_SANDBOX_ENABLED",)):
        status = client.get(STATUS_URL)
        assert status.status_code == 200
        assert status.json() == {"enabled": False, "last_verified_at": None}
        assert status.headers["cache-control"] == "no-store"
        assert _post_checkout(client, uuid.uuid4()).status_code == 404
        assert client.post(WEBHOOK_URL, content=b"{}").status_code == 404
    assert stripe.calls == []


def test_production_refuses_everything(client: TestClient, stripe: FakeStripe) -> None:
    with _env({**SANDBOX_ENV, "ENVIRONMENT": "production", "RESEND_API_KEY": "re_x"}):
        assert client.get(STATUS_URL).json() == {"enabled": False, "last_verified_at": None}
        assert _post_checkout(client, uuid.uuid4()).status_code == 404
        body = json.dumps({"livemode": False}).encode()
        resp = client.post(WEBHOOK_URL, content=body, headers={"Stripe-Signature": _sign(body)})
        assert resp.status_code == 404
    assert stripe.calls == []


def test_non_admin_is_refused(client: TestClient, enabled: None, stripe: FakeStripe) -> None:
    app.dependency_overrides.pop(get_current_admin, None)
    assert client.get(STATUS_URL).status_code == 401
    assert _post_checkout(client, uuid.uuid4()).status_code == 401
    assert stripe.calls == []


# ── Checkout creation ──────────────────────────────────────────────────


def test_checkout_is_server_priced_and_carries_no_identity(
    client: TestClient, enabled: None, stripe: FakeStripe, engine: AsyncEngine
) -> None:
    resp = _post_checkout(client, uuid.uuid4())
    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "no-store"
    url = resp.json()["url"]
    assert url.startswith("https://checkout.stripe.com/c/pay/cs_test_")
    assert set(resp.json()) == {"url"}

    (call,) = stripe.calls
    assert str(call.url) == "https://api.stripe.com/v1/checkout/sessions"
    assert call.headers["authorization"].startswith("Basic ")
    form = {k: v[0] for k, v in parse_qs(call.content.decode()).items()}
    assert form == {
        "mode": "payment",
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": "3300",
        "line_items[0][price_data][product_data][name]": "Alchymine Blueprint (test rehearsal)",
        "line_items[0][quantity]": "1",
        "success_url": f"{FRONTEND}/admin/usage?rehearsal=return",
        "cancel_url": f"{FRONTEND}/admin/usage?rehearsal=cancel",
        "client_reference_id": form["client_reference_id"],
    }
    ref = form["client_reference_id"]
    assert len(ref) == 64 and call.headers["idempotency-key"] == ref
    sent = call.content.decode() + json.dumps(dict(call.headers))
    for private in (ADMIN_ID, ADMIN_EMAIL, "admin%40test.com"):
        assert private not in sent

    (row,) = _rows(engine)
    assert row.user_id is None
    assert ADMIN_ID not in row.stripe_event_id
    assert _plans(engine) == {ADMIN_ID: "beta", OTHER_ADMIN_ID: "beta"}


def test_retry_returns_same_checkout(
    client: TestClient, enabled: None, stripe: FakeStripe, engine: AsyncEngine
) -> None:
    attempt = uuid.uuid4()
    first = _post_checkout(client, attempt).json()
    again = _post_checkout(client, str(attempt).upper()).json()  # same UUID, other spelling
    assert first == again
    assert len(stripe.calls) == 1
    assert _post_checkout(client, uuid.uuid4()).json() != first
    assert len(_rows(engine)) == 2


def test_same_attempt_differs_per_admin(
    client: TestClient, enabled: None, stripe: FakeStripe
) -> None:
    attempt = uuid.uuid4()
    _post_checkout(client, attempt)
    _as_admin(OTHER_ADMIN_ID)
    _post_checkout(client, attempt)
    keys = [c.headers["idempotency-key"] for c in stripe.calls]
    assert len(set(keys)) == 2


@pytest.mark.parametrize(
    "origin", [None, "https://evil.example", f"{FRONTEND}.evil.example", "null"]
)
def test_cross_origin_is_refused(
    client: TestClient, enabled: None, stripe: FakeStripe, origin: str | None
) -> None:
    resp = _post_checkout(client, uuid.uuid4(), origin=origin)
    assert resp.status_code == 403
    assert resp.headers["cache-control"] == "no-store"
    assert stripe.calls == []


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"attempt": "not-a-uuid"},
        {"attempt": str(uuid.uuid4()), "amount": 1},
        {"attempt": str(uuid.uuid4()), "success_url": "https://evil.example"},
    ],
)
def test_strict_body_and_scrubbed_422(
    client: TestClient, enabled: None, stripe: FakeStripe, body: dict[str, Any]
) -> None:
    resp = client.post(STATUS_URL, json=body, headers={"Origin": FRONTEND})
    assert resp.status_code == 422
    assert resp.json() == {"detail": "Invalid request"}
    assert resp.headers["cache-control"] == "no-store"
    assert stripe.calls == []


@pytest.mark.parametrize(
    "override",
    [
        {"livemode": True},
        {"amount_total": 1},
        {"currency": "eur"},
        {"client_reference_id": "0" * 64},
        {"id": "cs_live_abc"},
        {"url": "https://checkout.stripe.com.evil.example/c/pay/cs_test_x"},
        {"url": "http://checkout.stripe.com/c/pay/cs_test_x"},
    ],
)
def test_unexpected_provider_session_is_refused(
    client: TestClient,
    enabled: None,
    stripe: FakeStripe,
    engine: AsyncEngine,
    override: dict[str, Any],
) -> None:
    stripe.override = override
    resp = _post_checkout(client, uuid.uuid4())
    assert resp.status_code == 502
    assert resp.json() == {"detail": "Checkout provider unavailable"}
    assert _rows(engine) == []


def test_provider_error_leaks_no_secret(
    client: TestClient,
    enabled: None,
    stripe: FakeStripe,
    engine: AsyncEngine,
    caplog: pytest.LogCaptureFixture,
) -> None:
    stripe.status = 500
    with caplog.at_level(logging.DEBUG):
        resp = _post_checkout(client, uuid.uuid4())
    assert resp.status_code == 502
    assert SECRET_KEY not in caplog.text and SECRET_KEY not in resp.text
    assert _rows(engine) == []


# ── Webhook ─────────────────────────────────────────────────────────────


def test_receipt_only_after_verified_webhook(
    client: TestClient, enabled: None, stripe: FakeStripe, engine: AsyncEngine
) -> None:
    assert client.get(STATUS_URL).json() == {"enabled": True, "last_verified_at": None}
    session = _issued_session(client, stripe)
    # Returning to the success URL is not proof of payment.
    assert client.get(STATUS_URL).json()["last_verified_at"] is None

    resp = _deliver(client, _event(session))
    assert resp.status_code == 200 and resp.json() == {"received": True}
    stamp = client.get(STATUS_URL).json()["last_verified_at"]
    assert stamp is not None and stamp.endswith("+00:00")

    (receipt,) = _rows(engine, "sandbox.checkout.verified")
    assert receipt.user_id is None and receipt.status == "processed"
    assert session["id"] in receipt.stripe_event_id and ADMIN_ID not in receipt.stripe_event_id
    assert receipt.payload == {
        "event": receipt.payload["event"],
        "amount_total": 3300,
        "currency": "usd",
    }
    assert _plans(engine) == {ADMIN_ID: "beta", OTHER_ADMIN_ID: "beta"}

    _as_admin(OTHER_ADMIN_ID)
    assert client.get(STATUS_URL).json() == {"enabled": True, "last_verified_at": None}


def test_redelivery_and_repeat_events_dedupe(
    client: TestClient, enabled: None, stripe: FakeStripe, engine: AsyncEngine
) -> None:
    session = _issued_session(client, stripe)
    event = _event(session)
    assert _deliver(client, event).status_code == 200
    assert _deliver(client, event).status_code == 200  # same event redelivered, fresh signature
    assert _deliver(client, _event(session)).status_code == 200  # new event id, same session
    assert len(_rows(engine, "sandbox.checkout.verified")) == 1


@pytest.mark.parametrize(
    "signature",
    [
        "",
        "t=1,v1=00",
        "v1=abc",
        "t=notanumber,v1=abc",
        "t=²,v1=abc",
        "t={t},v0={sig}",  # sandbox v0 entries are not valid signatures
        "t={t},v1=éé",
    ],
)
def test_bad_signatures_are_rejected(
    client: TestClient, enabled: None, stripe: FakeStripe, engine: AsyncEngine, signature: str
) -> None:
    session = _issued_session(client, stripe)
    body = json.dumps(_event(session)).encode()
    t = str(int(time.time()))
    sig = hmac.new(WEBHOOK_SECRET.encode(), t.encode() + b"." + body, hashlib.sha256).hexdigest()
    header = signature.format(t=t, sig=sig).encode()  # bytes, so non-ASCII reaches the server
    resp = client.post(WEBHOOK_URL, content=body, headers={"Stripe-Signature": header})
    assert resp.status_code == 400
    assert resp.headers["cache-control"] == "no-store"
    assert _rows(engine, "sandbox.checkout.verified") == []


def test_wrong_secret_stale_and_tampered_are_rejected(
    client: TestClient, enabled: None, stripe: FakeStripe, engine: AsyncEngine
) -> None:
    session = _issued_session(client, stripe)
    event = _event(session)
    wrong = "whsec_other"  # noqa: S105 — fake
    assert _deliver(client, event, secret=wrong).status_code == 400
    assert _deliver(client, event, at=int(time.time()) - 301).status_code == 400  # replayed late
    assert _deliver(client, event, at=int(time.time()) + 301).status_code == 400

    body = json.dumps(event).encode()
    header = _sign(body)
    tampered = body.replace(b'"livemode": false', b'"livemode": false ')
    resp = client.post(WEBHOOK_URL, content=tampered, headers={"Stripe-Signature": header})
    assert resp.status_code == 400
    assert _rows(engine, "sandbox.checkout.verified") == []


def test_live_mode_events_are_rejected(
    client: TestClient, enabled: None, stripe: FakeStripe, engine: AsyncEngine
) -> None:
    session = _issued_session(client, stripe)
    assert _deliver(client, _event(session, livemode=True)).status_code == 400
    live_object = _event(session)
    live_object["data"]["object"]["livemode"] = True
    assert _deliver(client, live_object).status_code == 400
    assert _rows(engine, "sandbox.checkout.verified") == []


@pytest.mark.parametrize(
    "mutate",
    [
        {"client_reference_id": "f" * 64},  # a reference we never issued
        {"client_reference_id": None},
        {"client_reference_id": "x' OR 1=1 --"},
        {"id": "cs_test_someoneElsesSession"},  # our reference, a different session
        {"amount_total": 1},
        {"currency": "eur"},
        {"mode": "subscription"},
        {"metadata": {"user_id": ADMIN_ID}, "client_reference_id": None},
    ],
)
def test_wrong_scope_sessions_are_rejected(
    client: TestClient,
    enabled: None,
    stripe: FakeStripe,
    engine: AsyncEngine,
    mutate: dict[str, Any],
) -> None:
    session = {**_issued_session(client, stripe), **mutate}
    resp = _deliver(client, _event(session))
    assert resp.status_code == 400
    assert resp.json() == {"detail": "Event rejected"}
    assert _rows(engine, "sandbox.checkout.verified") == []
    assert client.get(STATUS_URL).json()["last_verified_at"] is None


def test_reference_from_another_admins_checkout_is_not_ours(
    client: TestClient, enabled: None, stripe: FakeStripe, engine: AsyncEngine
) -> None:
    mine = _issued_session(client, stripe)
    _as_admin(OTHER_ADMIN_ID)
    theirs = _issued_session(client, stripe)
    swapped = {**mine, "client_reference_id": theirs["client_reference_id"]}
    assert _deliver(client, _event(swapped)).status_code == 400
    assert _rows(engine, "sandbox.checkout.verified") == []


def test_unpaid_and_other_event_types_record_nothing(
    client: TestClient, enabled: None, stripe: FakeStripe, engine: AsyncEngine
) -> None:
    session = _issued_session(client, stripe)
    unpaid = _event(session)
    unpaid["data"]["object"]["payment_status"] = "unpaid"
    assert _deliver(client, unpaid).status_code == 200
    assert _deliver(client, _event(session, type="checkout.session.expired")).status_code == 200
    assert _rows(engine, "sandbox.checkout.verified") == []


def test_malformed_signed_payloads_are_rejected(
    client: TestClient, enabled: None, engine: AsyncEngine
) -> None:
    for body in (b"not json", b"[]", b'"x"', b"{}"):
        resp = client.post(WEBHOOK_URL, content=body, headers={"Stripe-Signature": _sign(body)})
        assert resp.status_code == 400
    big = b" " * (64 * 1024 + 1)
    assert (
        client.post(WEBHOOK_URL, content=big, headers={"Stripe-Signature": _sign(big)}).status_code
        == 400
    )
    assert _rows(engine) == []
