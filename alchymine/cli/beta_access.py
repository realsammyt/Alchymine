"""Grant or revoke a short, self-expiring beta evaluation for one account.

Operator-only, run from a trusted shell against the app database (issue #343).
New signups stay on ``free``; this is the one deliberate way to lift a single
invited test account onto ``beta`` for 1 to 28 days. Nothing is written unless
``--apply`` is given.

Usage::

    python -m alchymine.cli.beta_access grant  --account <uuid> --actor <admin uuid> --days 14
    python -m alchymine.cli.beta_access grant  --account <uuid> --actor <admin uuid> --days 14 --apply
    python -m alchymine.cli.beta_access revoke --account <uuid> --actor <admin uuid> [--apply]

How it stays bounded:

- The grant is ``plan='beta'`` plus ``plan_period_end``. ``Account.effective_plan``
  already degrades a lapsed window to free, so expiry needs no job.
- Spend stays under the configured beta allowance, metered per UTC calendar
  month like every plan. The tool never touches usage counters.
- Only an active, invited, clean free account qualifies: no Stripe ids, no
  trial, no billing events, no legacy unlimited beta, no current grant.
- Revoke only undoes a grant this tool made (matched against its own audit
  row) and restores ``free``.
- The write is a compare-and-set UPDATE plus an ``admin_audit_log`` row in one
  transaction. A concurrent change makes the UPDATE miss and nothing commits.

Encrypted columns are only ever tested for NULL in SQL, never loaded, and the
output names no email or other private field.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from alchymine.api.entitlements import MICROS_PER_CENT
from alchymine.config import get_settings
from alchymine.db.base import get_async_engine, get_async_session_factory
from alchymine.db.models import AdminAuditLog, BillingEvent, UsageCounter, User
from alchymine.db.usage_counters import (
    METER_SPEND_MICROS_MONTHLY,
    current_month_key,
    next_month_start,
)

ACTION_GRANT = "beta_access_grant"
ACTION_REVOKE = "beta_access_revoke"
TOOL = "cli.beta_access"
MIN_DAYS, MAX_DAYS = 1, 28


class Refused(Exception):
    """A safe, operator-readable reason nothing was (or will be) written."""


@dataclass(frozen=True)
class Change:
    action: str
    account_id: str
    actor_id: str
    current_plan: str
    current_end: datetime | None  # exactly as read, so the CAS compares like for like
    new_plan: str
    new_end: datetime | None
    days: int | None


def _utc(moment: datetime) -> datetime:
    # SQLite hands back naive datetimes; everything written here is UTC.
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def _account_id(value: str) -> str:
    try:
        if str(uuid.UUID(value)) == value:
            return value
    except ValueError:
        pass
    raise argparse.ArgumentTypeError("must be an account ID in canonical UUID form")


def _days(value: str) -> int:
    try:
        days = int(value)
    except ValueError:
        days = 0
    if not MIN_DAYS <= days <= MAX_DAYS:
        raise argparse.ArgumentTypeError(f"must be a whole number from {MIN_DAYS} to {MAX_DAYS}")
    return days


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m alchymine.cli.beta_access",
        description="Grant or revoke a self-expiring beta evaluation for one account. "
        "Dry run unless --apply.",
    )
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("grant", "revoke"):
        cmd = sub.add_parser(name)
        cmd.add_argument("--account", required=True, type=_account_id, help="target account ID")
        cmd.add_argument("--actor", required=True, type=_account_id, help="active admin ID")
        if name == "grant":
            cmd.add_argument("--days", required=True, type=_days, help="1 to 28")
        cmd.add_argument("--apply", action="store_true", help="write the change")
    return parser


async def _require_active_admin(
    session: AsyncSession, actor_id: str, account_id: str, *, lock: bool = False
) -> None:
    if actor_id == account_id:
        raise Refused("the actor cannot change their own plan")
    query = select(User.is_active, User.is_admin).where(User.id == actor_id)
    if lock:
        query = query.with_for_update(read=True)
    row = (await session.execute(query)).one_or_none()
    if row is None or not row.is_active or not row.is_admin:
        raise Refused("the actor is not an active admin")


async def _last_tool_grant_end(session: AsyncSession, account_id: str) -> datetime | None:
    """The expiry of this tool's latest grant, unless a revoke came after it."""
    row = (
        await session.execute(
            select(AdminAuditLog.action, AdminAuditLog.detail)
            .where(
                AdminAuditLog.target_type == "user",
                AdminAuditLog.target_id == account_id,
                AdminAuditLog.action.in_((ACTION_GRANT, ACTION_REVOKE)),
            )
            .order_by(AdminAuditLog.id.desc())
            .limit(1)
        )
    ).one_or_none()
    if (
        row is None
        or row.action != ACTION_GRANT
        or not isinstance(row.detail, dict)
        or row.detail.get("tool") != TOOL
    ):
        return None
    try:
        return _utc(datetime.fromisoformat(str(row.detail["expires_at"])))
    except (KeyError, ValueError):
        return None


async def evaluate(
    session: AsyncSession,
    *,
    command: str,
    account_id: str,
    actor_id: str,
    days: int | None,
    now: datetime,
) -> Change:
    """Read-only. Return the change to make, or raise :class:`Refused`."""
    await _require_active_admin(session, actor_id, account_id)

    row = (
        await session.execute(
            select(
                User.is_active,
                User.invite_code_used.is_not(None).label("invited"),
                User.plan,
                User.plan_status,
                User.plan_period_end,
                User.cancel_at_period_end,
                User.trial_ends_at.is_(None).label("no_trial"),
                User.stripe_customer_id.is_(None).label("no_customer"),
                User.stripe_subscription_id.is_(None).label("no_subscription"),
            ).where(User.id == account_id)
        )
    ).one_or_none()
    if row is None or not row.is_active:
        raise Refused("no active account with that ID")
    if not row.invited:
        raise Refused("the account did not join through an invitation")
    billing_events = (
        await session.execute(
            select(func.count()).select_from(BillingEvent).where(BillingEvent.user_id == account_id)
        )
    ).scalar_one()
    if (
        not (row.no_trial and row.no_customer and row.no_subscription)
        or billing_events
        or row.cancel_at_period_end
        or row.plan_status != "active"
    ):
        raise Refused("the account has a paid, subscription or trial association")

    end = _utc(row.plan_period_end) if row.plan_period_end is not None else None

    if command == "grant":
        assert days is not None
        if row.plan == "beta" and end is None:
            raise Refused("the account has legacy unlimited beta; leaving it unchanged")
        if row.plan == "beta" and end is not None and end > now:
            raise Refused("the account already has a current beta grant; it is not extended")
        if row.plan == "beta" and end is not None:
            raise Refused("the account has an expired beta grant; revoke it first")
        if row.plan != "free" or end is not None:
            raise Refused("the account is not on a plain free plan")
        return Change(
            action=ACTION_GRANT,
            account_id=account_id,
            actor_id=actor_id,
            current_plan=row.plan,
            current_end=row.plan_period_end,
            new_plan="beta",
            new_end=now + timedelta(days=days),
            days=days,
        )

    if row.plan != "beta" or end is None or await _last_tool_grant_end(session, account_id) != end:
        raise Refused("the account has no timed beta grant made by this tool")
    return Change(
        action=ACTION_REVOKE,
        account_id=account_id,
        actor_id=actor_id,
        current_plan=row.plan,
        current_end=row.plan_period_end,
        new_plan="free",
        new_end=None,
        days=None,
    )


async def apply(session: AsyncSession, change: Change, *, now: datetime) -> None:
    """Compare-and-set the plan and write the audit row. The caller commits."""
    await _require_active_admin(session, change.actor_id, change.account_id, lock=True)
    current_end = (
        User.plan_period_end.is_(None)
        if change.current_end is None
        else User.plan_period_end == change.current_end
    )
    result = await session.execute(
        update(User)
        .where(
            User.id == change.account_id,
            User.is_active.is_(True),
            User.invite_code_used.is_not(None),
            ~select(BillingEvent.id).where(BillingEvent.user_id == change.account_id).exists(),
            User.plan == change.current_plan,
            User.plan_status == "active",
            User.cancel_at_period_end.is_(False),
            current_end,
            User.trial_ends_at.is_(None),
            User.stripe_customer_id.is_(None),
            User.stripe_subscription_id.is_(None),
        )
        .values(plan=change.new_plan, plan_period_end=change.new_end)
        .execution_options(synchronize_session=False)
    )
    if getattr(result, "rowcount", 0) != 1:
        raise Refused("the account changed while this ran; nothing was written")

    detail: dict[str, Any] = {"tool": TOOL, "previous_plan": change.current_plan}
    if change.action == ACTION_GRANT:
        assert change.new_end is not None
        detail.update(plan="beta", days=change.days, expires_at=change.new_end.isoformat())
    else:
        assert change.current_end is not None
        previous_end = _utc(change.current_end)
        detail.update(
            plan="free",
            previous_expires_at=previous_end.isoformat(),
            expired=previous_end <= now,
        )
    session.add(
        AdminAuditLog(
            admin_id=change.actor_id,
            action=change.action,
            target_type="user",
            target_id=change.account_id,
            detail=detail,
        )
    )
    await session.flush()


async def _month_spend_micros(session: AsyncSession, account_id: str, now: datetime) -> int:
    spent = (
        await session.execute(
            select(UsageCounter.count).where(
                UsageCounter.scope == account_id,
                UsageCounter.meter == METER_SPEND_MICROS_MONTHLY,
                UsageCounter.period_key == current_month_key(now),
            )
        )
    ).scalar_one_or_none()
    return int(spent or 0)


def _evidence(change: Change, *, applied: bool, spent_micros: int, now: datetime) -> list[str]:
    allowance = get_settings().allowance_cents_for("beta")
    lines = [
        f"{'APPLIED' if applied else 'DRY RUN'}: {change.action} account={change.account_id}",
        f"  plan: {change.current_plan} -> {change.new_plan}",
    ]
    if change.new_end is not None:
        lines.append(f"  beta until {change.new_end.isoformat()} ({change.days} days), then free")
        lines.append(
            f"  beta allowance: {allowance} cents per UTC calendar month; meter resets "
            f"{next_month_start(now).isoformat()}"
        )
        if next_month_start(now) < change.new_end:
            lines.append("  note: the window crosses a month boundary, so up to two allowances")
    lines.append(f"  month-to-date spend: {spent_micros / MICROS_PER_CENT:.2f} cents (unchanged)")
    lines.append("  audit row written" if applied else "  nothing written; add --apply to commit")
    return lines


async def run(
    argv: list[str], engine: AsyncEngine | None = None, *, now: datetime | None = None
) -> int:
    """Parse, check, and (with --apply) write. Returns the process exit code."""
    args = _parser().parse_args(argv)  # bad arguments exit here, before any DB connection
    moment = (now or datetime.now(UTC)).astimezone(UTC).replace(microsecond=0)
    owned = engine is None
    bound = engine or get_async_engine()
    try:
        async with get_async_session_factory(bound)() as session:
            change = await evaluate(
                session,
                command=args.command,
                account_id=args.account,
                actor_id=args.actor,
                days=getattr(args, "days", None),
                now=moment,
            )
            if change.action == ACTION_GRANT and get_settings().allowance_cents_for("beta") <= 0:
                raise Refused("beta has no configured allowance; a grant would be unusable")
            spent = await _month_spend_micros(session, change.account_id, moment)
            if args.apply:
                await apply(session, change, now=moment)
                await session.commit()
            # Leaving the block without a commit rolls back, so a dry run writes nothing.
        print("\n".join(_evidence(change, applied=args.apply, spent_micros=spent, now=moment)))
        return 0
    except Refused as exc:
        print(f"REFUSED: {exc}", file=sys.stderr)
        return 2
    except SQLAlchemyError as exc:
        # The driver message can carry SQL parameters, so only the class is shown.
        print(
            f"ERROR: database operation failed ({type(exc).__name__}); nothing was written.",
            file=sys.stderr,
        )
        return 1
    finally:
        if owned:
            await bound.dispose()


if __name__ == "__main__":
    sys.exit(asyncio.run(run(sys.argv[1:])))
