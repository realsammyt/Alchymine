"""Tests for the anonymous growth beacon and the admin growth summary (#340).

Pins: the beacon takes exactly {event, channel} from closed lists, counts
into one row per (UTC day, channel, event) and nothing else, ignores DNT,
GPC and cross-site requests with the same 204, never echoes a refused body,
and counts every concurrent hit. The admin summary is exact JSON over a
7/30/90-day UTC window, counted from rows, and never reads a purpose path.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, date, datetime, time, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from alchymine.api.auth import get_current_admin
from alchymine.api.deps import get_db_session
from alchymine.api.main import app
from alchymine.api.middleware import DEFAULT_ROUTE_LIMITS, RateLimitMiddleware
from alchymine.api.routers.growth import count_event
from alchymine.db.base import Base
from alchymine.db.models import GrowthDailyCount, User, WaitlistEntry

EVENT = "/api/v1/growth/event"


def _run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def factory(api_sessions):
    return api_sessions


@pytest.fixture()
def client(factory):
    async def _db():
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db_session] = _db
    yield TestClient(app)
    app.dependency_overrides.pop(get_db_session, None)
    app.dependency_overrides.pop(get_current_admin, None)


def _tallies(factory) -> list[tuple[date, str, str, int]]:
    async def _read():
        async with factory() as session:
            result = await session.execute(
                select(
                    GrowthDailyCount.day,
                    GrowthDailyCount.channel,
                    GrowthDailyCount.event,
                    GrowthDailyCount.count,
                ).order_by(GrowthDailyCount.channel, GrowthDailyCount.event)
            )
            return [tuple(row) for row in result.all()]

    return _run(_read())


def _seed(factory, *rows, sql: tuple[str, ...] = ()) -> None:
    async def _add() -> None:
        async with factory() as session:
            session.add_all(rows)
            await session.flush()
            for statement in sql:
                await session.execute(text(statement))
            await session.commit()

    _run(_add())


# ─── The beacon ───────────────────────────────────────────────────────────


class TestBeacon:
    def test_counts_by_utc_day_channel_and_event(self, client, factory):
        for body in (
            {"event": "landing_view", "channel": "direct"},
            {"event": "landing_view", "channel": "direct"},
            {"event": "pricing_view", "channel": "search"},
        ):
            response = client.post(EVENT, json=body)
            assert response.status_code == 204
            assert response.content == b""
            assert response.headers["cache-control"] == "no-store"

        today = datetime.now(UTC).date()
        assert _tallies(factory) == [
            (today, "direct", "landing_view", 2),
            (today, "search", "pricing_view", 1),
        ]

    @pytest.mark.parametrize(
        "headers", [{"DNT": "1"}, {"Sec-GPC": "1"}, {"Sec-Fetch-Site": "cross-site"}]
    )
    def test_opted_out_and_cross_site_get_the_same_204_and_are_not_counted(
        self, client, factory, headers
    ):
        response = client.post(
            EVENT, json={"event": "landing_view", "channel": "direct"}, headers=headers
        )
        assert response.status_code == 204
        assert response.headers["cache-control"] == "no-store"
        assert _tallies(factory) == []

    def test_same_origin_without_opt_out_is_counted(self, client, factory):
        client.post(
            EVENT,
            json={"event": "plan_download", "channel": "partner"},
            headers={"Sec-Fetch-Site": "same-origin", "DNT": "0"},
        )
        assert [row[1:] for row in _tallies(factory)] == [("partner", "plan_download", 1)]

    def test_auth_and_cookies_are_ignored(self, client, factory):
        """A credential neither blocks the beacon nor gets attached to the tally."""
        client.cookies.set("access_token", "not-a-token")
        response = client.post(
            EVENT,
            json={"event": "purpose_start", "channel": "other"},
            headers={"Authorization": "Bearer not-a-token"},
        )
        assert response.status_code == 204
        assert [row[1:] for row in _tallies(factory)] == [("other", "purpose_start", 1)]

    @pytest.mark.parametrize(
        "body",
        [
            {"event": "landing_view", "channel": "direct", "user_id": "secret-user"},
            {"event": "landing_view", "channel": "direct", "url": "https://x.test/secret"},
            {"event": "landing_view", "channel": "direct", "reflection": "secret thoughts"},
            {"event": "secret_event", "channel": "direct"},
            {"event": "landing_view", "channel": "secret-channel"},
            {"event": "Landing_View", "channel": "direct"},
            {"event": "landing_view ", "channel": "direct"},
            {"event": "landing_view"},
            {"event": ["secret"], "channel": "direct"},
            "secret-string",
        ],
    )
    def test_refusals_echo_nothing_and_count_nothing(self, client, factory, body):
        response = client.post(EVENT, json=body)
        assert response.status_code == 422
        assert "secret" not in response.text
        assert "Landing_View" not in response.text
        assert len(response.text) < 200
        assert response.headers["cache-control"] == "no-store"
        assert _tallies(factory) == []

    def test_malformed_json_is_refused_without_echo(self, client, factory):
        response = client.post(
            EVENT, content=b'{"event": "secret', headers={"Content-Type": "application/json"}
        )
        assert response.status_code == 422
        assert "secret" not in response.text
        assert _tallies(factory) == []

    def test_concurrent_hits_are_all_counted(self, tmp_path):
        async def scenario() -> int:
            engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'counts.db'}")
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            sessions = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

            async def hit() -> None:
                async with sessions() as session:
                    await count_event(session, "plan_created", "newsletter")

            await asyncio.gather(*(hit() for _ in range(20)))
            async with sessions() as session:
                total = (await session.execute(select(GrowthDailyCount.count))).scalar_one()
            await engine.dispose()
            return total

        assert _run(scenario()) == 20

    def test_the_beacon_has_its_own_rate_limit_bucket(self):
        limiter = RateLimitMiddleware(app=None, route_limits=DEFAULT_ROUTE_LIMITS)
        assert limiter._resolve_limits(EVENT) == (30, 60)


# ─── The admin summary ────────────────────────────────────────────────────


def _at(day: date) -> datetime:
    return datetime.combine(day, time(12), tzinfo=UTC)


@pytest.fixture()
def seeded(factory):
    """Rows on both sides of the 7, 30 and 90 day boundaries."""
    today = datetime.now(UTC).date()
    ago = lambda n: today - timedelta(days=n)  # noqa: E731
    _seed(
        factory,
        GrowthDailyCount(day=today, channel="direct", event="landing_view", count=5),
        GrowthDailyCount(day=ago(6), channel="search", event="guide_view", count=2),
        GrowthDailyCount(day=ago(7), channel="social", event="landing_view", count=9),
        GrowthDailyCount(day=ago(30), channel="other", event="plan_created", count=4),
        GrowthDailyCount(day=ago(90), channel="other", event="plan_created", count=100),
        WaitlistEntry(email="a@x.test", status="pending", interest="beta", created_at=_at(today)),
        WaitlistEntry(email="b@x.test", status="invited", interest="pro", created_at=_at(ago(3))),
        WaitlistEntry(
            email="c@x.test", status="registered", interest="founding", created_at=_at(ago(6))
        ),
        WaitlistEntry(
            email="d@x.test", status="pending", interest="blueprint", created_at=_at(ago(10))
        ),
        WaitlistEntry(email="e@x.test", status="pending", interest="beta", created_at=_at(ago(40))),
        User(id="u-today", email="u1@x.test", created_at=_at(today)),
        User(id="u-3", email="u2@x.test", created_at=_at(ago(3))),
        User(id="u-20", email="u3@x.test", created_at=_at(ago(20))),
        User(id="u-200", email="u4@x.test", created_at=_at(ago(200))),
        # Not ciphertext: if the summary ever read or decrypted a path, it would fail.
        sql=(
            "INSERT INTO purpose_paths (user_id, revision, path) VALUES "
            "('u-today', 'r1', 'not-ciphertext'), ('u-20', 'r2', 'not-ciphertext'), "
            "('u-200', 'r3', 'not-ciphertext')",
        ),
    )
    return today


@pytest.fixture()
def admin(client):
    # Not persisted, so the admin's own account never counts as a registration.
    app.dependency_overrides[get_current_admin] = lambda: User(id="admin", is_admin=True)
    return client


class TestAdminGrowth:
    def test_seven_days_is_exact(self, admin, seeded):
        today = seeded
        response = admin.get("/api/v1/admin/growth?days=7")

        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert response.json() == {
            "days": 7,
            "start_day": str(today - timedelta(days=6)),
            "end_day": str(today),
            "events": [
                {
                    "day": str(today - timedelta(days=6)),
                    "channel": "search",
                    "event": "guide_view",
                    "count": 2,
                },
                {"day": str(today), "channel": "direct", "event": "landing_view", "count": 5},
            ],
            "waitlist": {
                "total": 3,
                "pending": 1,
                "pending_backlog": 3,
                "invited": 1,
                "registered": 1,
                "by_interest": {"beta": 1, "blueprint": 0, "pro": 1, "founding": 1},
            },
            "registrations": 2,
            "saved_paths": 1,
        }

    def test_thirty_days_is_the_default(self, admin, seeded):
        today = seeded
        data = admin.get("/api/v1/admin/growth").json()

        assert data["days"] == 30
        assert data["start_day"] == str(today - timedelta(days=29))
        assert [(e["channel"], e["count"]) for e in data["events"]] == [
            ("social", 9),
            ("search", 2),
            ("direct", 5),
        ]
        assert data["waitlist"] == {
            "total": 4,
            "pending": 2,
            "pending_backlog": 3,
            "invited": 1,
            "registered": 1,
            "by_interest": {"beta": 1, "blueprint": 1, "pro": 1, "founding": 1},
        }
        assert (data["registrations"], data["saved_paths"]) == (3, 2)

    def test_ninety_days_includes_today_minus_89_only(self, admin, seeded):
        data = admin.get("/api/v1/admin/growth?days=90").json()

        assert [e["count"] for e in data["events"]] == [4, 9, 2, 5]
        assert data["waitlist"]["total"] == 5
        assert data["waitlist"]["pending_backlog"] == 3
        assert (data["registrations"], data["saved_paths"]) == (3, 2)

    def test_an_empty_period_is_all_zeros(self, admin):
        data = admin.get("/api/v1/admin/growth?days=7").json()
        assert data["events"] == []
        assert data["waitlist"]["total"] == 0
        assert data["waitlist"]["pending_backlog"] == 0
        assert data["waitlist"]["by_interest"] == {
            "beta": 0,
            "blueprint": 0,
            "pro": 0,
            "founding": 0,
        }
        assert (data["registrations"], data["saved_paths"]) == (0, 0)

    def test_pending_backlog_counts_all_time_pending_regardless_of_window(self, admin, factory):
        """pending_backlog counts every pending request including entries older than 90 days."""
        today = datetime.now(UTC).date()
        ago = lambda n: today - timedelta(days=n)  # noqa: E731
        _seed(
            factory,
            WaitlistEntry(
                email="recent@x.test", status="pending", interest="beta", created_at=_at(today)
            ),
            WaitlistEntry(
                email="month@x.test", status="pending", interest="pro", created_at=_at(ago(15))
            ),
            WaitlistEntry(
                email="ancient-pending@x.test",
                status="pending",
                interest="founding",
                created_at=_at(ago(120)),
            ),
            WaitlistEntry(
                email="ancient-invited@x.test",
                status="invited",
                interest="beta",
                created_at=_at(ago(150)),
            ),
            WaitlistEntry(
                email="ancient-registered@x.test",
                status="registered",
                interest="blueprint",
                created_at=_at(ago(180)),
            ),
        )

        seven = admin.get("/api/v1/admin/growth?days=7").json()["waitlist"]
        thirty = admin.get("/api/v1/admin/growth?days=30").json()["waitlist"]
        ninety = admin.get("/api/v1/admin/growth?days=90").json()["waitlist"]

        assert (seven["pending"], seven["pending_backlog"]) == (1, 3)
        assert (thirty["pending"], thirty["pending_backlog"]) == (2, 3)
        assert (ninety["pending"], ninety["pending_backlog"]) == (2, 3)
        assert ninety["total"] == 2

    @pytest.mark.parametrize("days", ["1", "14", "365", "0", "-7", "thirty"])
    def test_only_seven_thirty_or_ninety(self, admin, days):
        assert admin.get(f"/api/v1/admin/growth?days={days}").status_code == 422

    def test_requires_an_admin(self, client):
        assert client.get("/api/v1/admin/growth").status_code == 401
