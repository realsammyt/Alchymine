"""JWT authentication utilities for Alchymine API.

Provides password hashing, JWT token creation/validation, and a FastAPI
dependency for extracting the current user from a bearer token.

Configuration via environment variables:
- ``JWT_SECRET_KEY``             — HMAC signing key (required in production)
- ``JWT_ALGORITHM``              — JWT algorithm (default: HS256)
- ``ACCESS_TOKEN_EXPIRE_MINUTES``— Access token lifetime (default: 30)
- ``REFRESH_TOKEN_EXPIRE_DAYS``  — Refresh token lifetime (default: 7)
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer
from jwt import PyJWTError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from alchymine.api.deps import get_db_session
from alchymine.config import get_settings
from alchymine.db.models import User
from alchymine.llm.attribution import set_attribution

# ─── Configuration ────────────────────────────────────────────────────────
# Convenience aliases so existing call-sites (and tests that import these
# names) continue to work without changes.

_settings = get_settings()
JWT_SECRET_KEY: str = _settings.jwt_secret_key
JWT_ALGORITHM: str = _settings.jwt_algorithm
ACCESS_TOKEN_EXPIRE_MINUTES: int = _settings.access_token_expire_minutes
REFRESH_TOKEN_EXPIRE_DAYS: int = _settings.refresh_token_expire_days

# ─── Password Hashing ────────────────────────────────────────────────────

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login", auto_error=False)


def hash_password(password: str) -> str:
    """Hash a plaintext password using bcrypt.

    Parameters
    ----------
    password:
        The plaintext password to hash.

    Returns
    -------
    str
        The bcrypt hash string.
    """
    salt = bcrypt.gensalt()
    return bcrypt.hashpw(password.encode("utf-8"), salt).decode("utf-8")


def verify_password(plain: str, hashed: str) -> bool:
    """Verify a plaintext password against a bcrypt hash.

    Parameters
    ----------
    plain:
        The plaintext password to verify.
    hashed:
        The bcrypt hash to verify against.

    Returns
    -------
    bool
        True if the password matches the hash.
    """
    return bcrypt.checkpw(plain.encode("utf-8"), hashed.encode("utf-8"))


# ─── JWT Token Creation ──────────────────────────────────────────────────


def create_access_token(data: dict, expires_delta: timedelta | None = None) -> str:
    """Create a signed JWT access token.

    Parameters
    ----------
    data:
        Claims to encode in the token. Must include ``sub`` for the user ID.
    expires_delta:
        Optional custom expiration. Defaults to ``ACCESS_TOKEN_EXPIRE_MINUTES``.

    Returns
    -------
    str
        The encoded JWT string.
    """
    to_encode = data.copy()
    expire = datetime.now(UTC) + (
        expires_delta
        if expires_delta is not None
        else timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    )
    to_encode.update({"exp": expire, "type": "access"})
    return jwt.encode(to_encode, JWT_SECRET_KEY, algorithm=JWT_ALGORITHM)


def create_refresh_token(data: dict) -> str:
    """Create a signed JWT refresh token with a longer lifetime.

    Parameters
    ----------
    data:
        Claims to encode in the token. Must include ``sub`` for the user ID.

    Returns
    -------
    str
        The encoded JWT string.
    """
    to_encode = data.copy()
    now = datetime.now(UTC)
    expire = now + timedelta(days=REFRESH_TOKEN_EXPIRE_DAYS)
    to_encode.update({"exp": expire, "iat": now, "type": "refresh"})
    return jwt.encode(to_encode, JWT_SECRET_KEY, algorithm=JWT_ALGORITHM)


def decode_token(token: str) -> dict:
    """Decode and validate a JWT token.

    Parameters
    ----------
    token:
        The encoded JWT string.

    Returns
    -------
    dict
        The decoded token payload.

    Raises
    ------
    HTTPException
        If the token is expired, malformed, or invalid.
    """
    try:
        payload = jwt.decode(token, JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM])
        return payload
    except PyJWTError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc


# ─── FastAPI Dependencies ─────────────────────────────────────────────────


def decode_access_credentials(
    request: Request,
    bearer_token: str | None,
) -> dict:
    """Extract and validate an access JWT from the Bearer header or cookie.

    Checks the ``Authorization: Bearer`` header first. If absent, falls back to
    reading the ``access_token`` httpOnly cookie so cookie-based auth works
    transparently alongside legacy header-based clients.

    Performs cryptographic and claim validation only (no database query), so
    ``get_current_user``, ``get_current_admin``, ``get_current_account``, and
    the session bootstrap endpoint share one decoding path without issuing a
    second DB read per request.
    """
    token = bearer_token or request.cookies.get("access_token")
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    payload = decode_token(token)
    if payload.get("type") != "access":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token type",
            headers={"WWW-Authenticate": "Bearer"},
        )
    user_id = payload.get("sub")
    if not isinstance(user_id, str) or not user_id.strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return payload


_decode_access_credentials = decode_access_credentials


async def load_active_user_by_id(
    user_id: str, db: AsyncSession, *, hold_account: bool = False
) -> User:
    """Load the active ``User`` row for a decoded ``sub`` claim in one query."""
    lookup = select(User).where(User.id == user_id)
    if hold_account:
        # PostgreSQL FOR SHARE keeps a concurrent account deletion or
        # disable from crossing the report insert. Readers can coexist.
        lookup = lookup.with_for_update(read=True)
    result = await db.execute(lookup)
    user = result.scalar_one_or_none()

    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is disabled",
        )

    return user


async def _load_active_user(
    request: Request,
    bearer_token: str | None,
    db: AsyncSession,
) -> User:
    """Decode access credentials and load the active ``User`` row in one query."""
    payload = decode_access_credentials(request, bearer_token)
    creates_report = request.method == "POST" and request.url.path == "/api/v1/reports"
    return await load_active_user_by_id(payload["sub"], db, hold_account=creates_report)


async def get_current_user(
    request: Request,
    bearer_token: str | None = Depends(oauth2_scheme),
    db: AsyncSession = Depends(get_db_session),
) -> dict:
    """FastAPI dependency that extracts and DB-verifies the current user.

    Checks the ``Authorization: Bearer`` header first. If absent, falls back to
    reading the ``access_token`` httpOnly cookie so cookie-based auth works
    transparently alongside legacy header-based clients.

    Re-verifies that the ``users`` row named by ``sub`` still exists and is
    active so an otherwise-valid token for a deleted or disabled account fails
    authentication and cannot recreate a profile row (#319).

    Parameters
    ----------
    request:
        The incoming HTTP request (used to read cookies).
    bearer_token:
        The JWT bearer token extracted from the Authorization header, or None.
    db:
        Async database session used to verify account existence and status.

    Returns
    -------
    dict
        The decoded token payload containing at least ``sub`` (user ID).

    Raises
    ------
    HTTPException
        401 if no valid token is found or the user row no longer exists;
        403 if the account is disabled.
    """
    payload = _decode_access_credentials(request, bearer_token)
    user_id: str = payload["sub"]

    result = await db.execute(select(User.is_active).where(User.id == user_id))
    is_active = result.scalar_one_or_none()

    if is_active is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if not is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is disabled",
        )

    return payload


# ─── Admin Dependency ─────────────────────────────────────────────────────


async def get_current_admin(
    request: Request,
    bearer_token: str | None = Depends(oauth2_scheme),
    db: AsyncSession = Depends(get_db_session),
) -> User:
    """FastAPI dependency that requires the current user to be an active admin.

    Re-reads the User from the database on every request to ensure admin
    status hasn't been revoked since the JWT was issued. Uses the shared
    lightweight credential decoder so only one DB read runs per request.

    Returns the full User ORM object.

    Raises
    ------
    HTTPException
        401 if not authenticated or user no longer exists, 403 if disabled
        or not an admin.
    """
    user = await _load_active_user(request, bearer_token, db)

    if not user.is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin access required",
        )

    return user


# ─── Entitlement Dependency ───────────────────────────────────────────────


@dataclass(frozen=True, slots=True)
class Account:
    """An immutable snapshot of what this account is entitled to, right now.

    Frozen because the gates downstream read it several times per request
    (entitlement, then allowance, then the response envelope) and every read
    has to agree.
    """

    user_id: str
    email: str | None
    plan: str
    plan_status: str
    is_admin: bool
    plan_period_end: datetime | None
    trial_ends_at: datetime | None

    @property
    def effective_plan(self) -> str:
        """The plan actually in force right now.

        A lapsed window degrades to 'free' rather than keeping paid access,
        so a cancelled subscriber stops costing money at the period end
        instead of at their next token refresh.
        """
        if self.plan_period_end is None:
            return self.plan

        period_end = self.plan_period_end
        if period_end.tzinfo is None:
            # SQLite hands back naive datetimes. Everything we write is UTC.
            period_end = period_end.replace(tzinfo=UTC)

        return "free" if period_end <= datetime.now(UTC) else self.plan


async def get_current_account(
    request: Request,
    bearer_token: str | None = Depends(oauth2_scheme),
    db: AsyncSession = Depends(get_db_session),
) -> Account:
    """FastAPI dependency returning the caller's entitlement snapshot.

    The entitlement-aware sibling of :func:`get_current_admin`, minus the
    admin requirement. Uses the shared lightweight credential decoder and
    performs a single DB read per request to load the active account row,
    while :func:`get_current_user` returns only the verified JWT payload
    after checking that the account still exists and is active.

    The plan is read from Postgres on every gated request, never from the
    token. Access tokens live 30 minutes and refresh tokens 7 days, so a plan
    claim baked into a JWT would hand a cancelled subscriber a week of
    inference we are paying for.

    There is deliberately no Redis cache here. A 30 to 60 second read-through
    cache is worth adding once Stripe webhooks exist to invalidate it; until
    then one SELECT per gated request is the affordable, correct answer.

    Raises
    ------
    HTTPException
        401 if the token is missing, invalid, or names a user that no longer
        exists; 403 if the account is disabled.
    """
    user = await _load_active_user(request, bearer_token, db)

    # Attribute everything this request goes on to do to this user. The LLM
    # egress sites have no request and no session, so this ContextVar is the
    # only thing that lets a ledger row name an owner.
    #
    # No reset needed: each request runs in its own asyncio task with its own
    # copied context, so the value dies with the task and cannot be read by
    # the next request. The surface is left to the route (slice 3); an
    # unattributed surface records as "unknown" rather than blocking.
    #
    # request.state.request_id is set by RequestIdMiddleware. It is absent
    # when the dependency is called directly, or on an app that does not
    # mount the middleware, and a missing correlation id is not a reason to
    # fail an authenticated request.
    set_attribution(
        user_id=user.id,
        surface=None,
        request_id=getattr(request.state, "request_id", None),
    )

    return Account(
        user_id=user.id,
        email=user.email,
        plan=user.plan,
        plan_status=user.plan_status,
        is_admin=user.is_admin,
        plan_period_end=user.plan_period_end,
        trial_ends_at=user.trial_ends_at,
    )
