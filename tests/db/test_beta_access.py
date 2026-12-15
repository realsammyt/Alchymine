"""Operator beta-access CLI (issue #343), on synthetic in-memory SQLite only."""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from alchymine.api.auth import Account
from alchymine.cli import beta_access
from alchymine.config import get_settings
from alchymine.db.models import AdminAuditLog, BillingEvent, UsageCounter, User
from alchymine.db.usage_counters import METER_SPEND_MICROS_MONTHLY, current_month_key

# Real time, so Account.effective_plan (which reads the clock) agrees with it.
NOW = datetime.now(UTC).replace(microsecond=0)


@pytest.fixture(autouse=True)
def _fresh_settings() -> Iterator[None]:
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


async def _add_user(engine: AsyncEngine, **fields: Any) -> str:
    user_id = str(uuid.uuid4())
    values: dict[str, Any] = {"invite_code_used": "SYNTH-INVITE", "plan": "free"}
    values.update(fields)
    async with async_sessionmaker(engine)() as session:
        session.add(User(id=user_id, **values))
        await session.commit()
    return user_id


async def _user(engine: AsyncEngine, user_id: str) -> Any:
    async with async_sessionmaker(engine)() as session:
        return (
            await session.execute(
                select(User.plan, User.plan_period_end, User.plan_status).where(User.id == user_id)
            )
        ).one()


async def _audit_rows(engine: AsyncEngine) -> list[Any]:
    async with async_sessionmaker(engine)() as session:
        return list(
            (await session.execute(select(AdminAuditLog).order_by(AdminAuditLog.id))).scalars()
        )


@pytest.fixture
async def admin(engine: AsyncEngine) -> str:
    return await _add_user(engine, is_admin=True, invite_code_used=None)


@pytest.fixture
async def member(engine: AsyncEngine) -> str:
    return await _add_user(engine)


async def _grant(
    engine: AsyncEngine, member: str, admin: str, *extra: str, days: str = "14"
) -> int:
    argv = ["grant", "--account", member, "--actor", admin, "--days", days, *extra]
    return await beta_access.run(argv, engine, now=NOW)


async def _revoke(engine: AsyncEngine, member: str, admin: str, *extra: str) -> int:
    return await beta_access.run(["revoke", "--account", member, "--actor", admin, *extra], engine)


def _account(row: Any, user_id: str) -> Account:
    return Account(
        user_id=user_id,
        email=None,
        plan=row.plan,
        plan_status=row.plan_status,
        is_admin=False,
        plan_period_end=row.plan_period_end,
        trial_ends_at=None,
    )


class TestGrant:
    async def test_dry_run_writes_nothing_and_shows_allowance(
        self, engine: AsyncEngine, admin: str, member: str, capsys: pytest.CaptureFixture[str]
    ) -> None:
        assert await _grant(engine, member, admin) == 0

        out = capsys.readouterr().out
        assert "DRY RUN" in out
        assert f"{get_settings().allowance_cents_for('beta')} cents per UTC calendar month" in out
        assert "@" not in out  # no address of any kind
        assert (await _user(engine, member)).plan == "free"
        assert await _audit_rows(engine) == []

    async def test_apply_grants_bounded_beta_with_audit(
        self, engine: AsyncEngine, admin: str, member: str, capsys: pytest.CaptureFixture[str]
    ) -> None:
        assert await _grant(engine, member, admin, "--apply", days="7") == 0

        row = await _user(engine, member)
        assert row.plan == "beta"
        assert row.plan_period_end.replace(tzinfo=UTC) == NOW + timedelta(days=7)
        # Within the window the existing gate sees beta.
        assert _account(row, member).effective_plan == "beta"

        [audit] = await _audit_rows(engine)
        assert (audit.admin_id, audit.action, audit.target_id) == (
            admin,
            beta_access.ACTION_GRANT,
            member,
        )
        assert set(audit.detail) == {"tool", "previous_plan", "plan", "days", "expires_at"}
        assert "APPLIED" in capsys.readouterr().out

    async def test_grant_expires_to_free_without_any_job(
        self, engine: AsyncEngine, admin: str, member: str
    ) -> None:
        await beta_access.run(
            ["grant", "--account", member, "--actor", admin, "--days", "1", "--apply"],
            engine,
            now=datetime.now(UTC) - timedelta(days=2),
        )
        row = await _user(engine, member)
        assert row.plan == "beta"
        assert _account(row, member).effective_plan == "free"

    @pytest.mark.parametrize("days", ["0", "29", "-1", "x"])
    async def test_days_outside_1_to_28_are_rejected(
        self, engine: AsyncEngine, admin: str, member: str, days: str
    ) -> None:
        with pytest.raises(SystemExit):
            await _grant(engine, member, admin, "--apply", days=days)
        assert (await _user(engine, member)).plan == "free"

    async def test_days_is_required(self, engine: AsyncEngine, admin: str, member: str) -> None:
        with pytest.raises(SystemExit):
            await beta_access.run(["grant", "--account", member, "--actor", admin], engine)

    @pytest.mark.parametrize("value", ["someone@example.test", "not-a-uuid", ""])
    async def test_account_must_be_an_opaque_id(
        self, engine: AsyncEngine, admin: str, value: str
    ) -> None:
        with pytest.raises(SystemExit):
            await _grant(engine, value, admin, "--apply")

    async def test_zero_beta_allowance_refuses(
        self, engine: AsyncEngine, admin: str, member: str, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv("PLAN_ALLOWANCE_CENTS", "free:0,beta:0")
        get_settings.cache_clear()
        assert await _grant(engine, member, admin, "--apply") == 2
        assert (await _user(engine, member)).plan == "free"


class TestRefusals:
    @pytest.mark.parametrize(
        "fields",
        [
            {"invite_code_used": None},
            {"is_active": False},
            {"plan": "beta"},  # legacy unlimited beta
            {"plan": "pro"},
            {"plan": "founding", "plan_period_end": NOW + timedelta(days=20)},
            {"plan": "free", "plan_period_end": NOW + timedelta(days=3)},
            {"plan_status": "trialing"},
            {"trial_ends_at": NOW + timedelta(days=3)},
            {"stripe_customer_id": "cus_synthetic"},
            {"stripe_subscription_id": "sub_synthetic"},
            {"cancel_at_period_end": True},
        ],
    )
    async def test_ineligible_accounts_are_left_alone(
        self, engine: AsyncEngine, admin: str, fields: dict[str, Any]
    ) -> None:
        target = await _add_user(engine, **fields)
        before = await _user(engine, target)

        assert await _grant(engine, target, admin, "--apply") == 2

        assert await _user(engine, target) == before
        assert await _audit_rows(engine) == []

    async def test_billing_event_counts_as_paid(
        self, engine: AsyncEngine, admin: str, member: str
    ) -> None:
        async with async_sessionmaker(engine)() as session:
            session.add(BillingEvent(stripe_event_id="evt_synth", event_type="x", user_id=member))
            await session.commit()
        assert await _grant(engine, member, admin, "--apply") == 2
        assert (await _user(engine, member)).plan == "free"

    async def test_unknown_account(self, engine: AsyncEngine, admin: str) -> None:
        assert await _grant(engine, str(uuid.uuid4()), admin, "--apply") == 2

    @pytest.mark.parametrize(
        "actor_fields",
        [None, {"is_admin": False}, {"is_admin": True, "is_active": False}],
    )
    async def test_actor_must_be_an_active_admin(
        self, engine: AsyncEngine, member: str, actor_fields: dict[str, Any] | None
    ) -> None:
        actor = (
            str(uuid.uuid4()) if actor_fields is None else await _add_user(engine, **actor_fields)
        )
        assert await _grant(engine, member, actor, "--apply") == 2
        assert (await _user(engine, member)).plan == "free"

    async def test_actor_cannot_target_themselves(self, engine: AsyncEngine) -> None:
        admin = await _add_user(engine, is_admin=True)  # invited, free, and admin
        assert await _grant(engine, admin, admin, "--apply") == 2
        assert (await _user(engine, admin)).plan == "free"

    async def test_current_grant_is_not_extended_or_overridden(
        self, engine: AsyncEngine, admin: str, member: str
    ) -> None:
        assert await _grant(engine, member, admin, "--apply", days="3") == 0
        first = await _user(engine, member)

        assert await _grant(engine, member, admin, "--apply", days="28") == 2

        assert await _user(engine, member) == first
        assert len(await _audit_rows(engine)) == 1

    async def test_other_accounts_are_untouched(
        self, engine: AsyncEngine, admin: str, member: str
    ) -> None:
        bystander = await _add_user(engine)
        assert await _grant(engine, member, admin, "--apply") == 0
        assert (await _user(engine, bystander)).plan == "free"


class TestConcurrencyAndRollback:
    @pytest.mark.parametrize("disable_admin", [True, False])
    async def test_rechecks_eligibility_at_write_time(
        self, engine: AsyncEngine, admin: str, member: str, disable_admin: bool
    ) -> None:
        factory = async_sessionmaker(engine, expire_on_commit=False)
        async with factory() as session:
            change = await beta_access.evaluate(
                session, command="grant", account_id=member, actor_id=admin, days=5, now=NOW
            )
        async with factory.begin() as other:
            if disable_admin:
                await other.execute(update(User).where(User.id == admin).values(is_admin=False))
            else:
                await other.execute(
                    update(User).where(User.id == member).values(invite_code_used=None)
                )
        async with factory() as session:
            with pytest.raises(beta_access.Refused):
                await beta_access.apply(session, change, now=NOW)
        assert (await _user(engine, member)).plan == "free"
        assert await _audit_rows(engine) == []

    async def test_collision_between_check_and_write_commits_nothing(
        self, engine: AsyncEngine, admin: str, member: str
    ) -> None:
        factory = async_sessionmaker(engine, expire_on_commit=False)
        async with factory() as session:
            change = await beta_access.evaluate(
                session, command="grant", account_id=member, actor_id=admin, days=5, now=NOW
            )
            await session.rollback()

        # Another operator wins the race.
        async with factory() as other:
            await other.execute(update(User).where(User.id == member).values(plan="pro"))
            await other.commit()

        async with factory() as session:
            with pytest.raises(beta_access.Refused):
                await beta_access.apply(session, change, now=NOW)

        assert (await _user(engine, member)).plan == "pro"
        assert await _audit_rows(engine) == []

    async def test_failed_audit_write_rolls_back_the_plan(
        self, engine: AsyncEngine, admin: str, member: str, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        def broken(*args: Any, **kwargs: Any) -> None:
            raise RuntimeError("synthetic audit failure")

        monkeypatch.setattr(beta_access, "AdminAuditLog", broken)

        with pytest.raises(RuntimeError):
            await _grant(engine, member, admin, "--apply")

        assert (await _user(engine, member)).plan == "free"
        assert await _audit_rows(engine) == []


class TestRevoke:
    async def test_revoke_restores_free_and_keeps_usage(
        self, engine: AsyncEngine, admin: str, member: str
    ) -> None:
        assert await _grant(engine, member, admin, "--apply") == 0
        month = current_month_key()
        async with async_sessionmaker(engine)() as session:
            session.add(
                UsageCounter(
                    scope=member, meter=METER_SPEND_MICROS_MONTHLY, period_key=month, count=12_345
                )
            )
            await session.commit()

        assert await _revoke(engine, member, admin) == 0  # dry run
        assert (await _user(engine, member)).plan == "beta"

        assert await _revoke(engine, member, admin, "--apply") == 0

        row = await _user(engine, member)
        assert (row.plan, row.plan_period_end, row.plan_status) == ("free", None, "active")
        async with async_sessionmaker(engine)() as session:
            count = (await session.execute(select(UsageCounter.count))).scalar_one()
        assert count == 12_345
        actions = [a.action for a in await _audit_rows(engine)]
        assert actions == [beta_access.ACTION_GRANT, beta_access.ACTION_REVOKE]

    async def test_revoke_then_grant_again(
        self, engine: AsyncEngine, admin: str, member: str
    ) -> None:
        assert await _grant(engine, member, admin, "--apply") == 0
        assert await _revoke(engine, member, admin, "--apply") == 0
        assert await _revoke(engine, member, admin, "--apply") == 2  # nothing left to revoke
        assert await _grant(engine, member, admin, "--apply") == 0

    async def test_revoke_refuses_legacy_beta(self, engine: AsyncEngine, admin: str) -> None:
        legacy = await _add_user(engine, plan="beta")
        assert await _revoke(engine, legacy, admin, "--apply") == 2
        assert (await _user(engine, legacy)).plan == "beta"

    async def test_revoke_refuses_timed_beta_not_made_by_the_tool(
        self, engine: AsyncEngine, admin: str
    ) -> None:
        other = await _add_user(engine, plan="beta", plan_period_end=NOW + timedelta(days=10))
        assert await _revoke(engine, other, admin, "--apply") == 2
        assert (await _user(engine, other)).plan == "beta"

    async def test_revoke_refuses_when_window_was_changed_elsewhere(
        self, engine: AsyncEngine, admin: str, member: str
    ) -> None:
        assert await _grant(engine, member, admin, "--apply") == 0
        async with async_sessionmaker(engine)() as session:
            await session.execute(
                update(User)
                .where(User.id == member)
                .values(plan_period_end=NOW + timedelta(days=90))
            )
            await session.commit()
        assert await _revoke(engine, member, admin, "--apply") == 2
        assert (await _user(engine, member)).plan == "beta"

    async def test_expired_grant_must_be_revoked_before_regrant(
        self, engine: AsyncEngine, admin: str, member: str
    ) -> None:
        past = datetime.now(UTC) - timedelta(days=5)
        argv = ["grant", "--account", member, "--actor", admin, "--days", "1", "--apply"]
        assert await beta_access.run(argv, engine, now=past) == 0

        assert await _grant(engine, member, admin, "--apply") == 2
        assert await _revoke(engine, member, admin, "--apply") == 0
        assert (await _user(engine, member)).plan == "free"
