"""Authentication router — register, login, refresh, logout, password reset, and user info endpoints.

Endpoints:
- ``POST /auth/register``        — Create a new user and return tokens (+ set httpOnly cookies).
- ``POST /auth/login``           — Authenticate and return tokens (+ set httpOnly cookies).
- ``POST /auth/logout``          — Clear auth cookies.
- ``POST /auth/refresh``         — Exchange a refresh token for a new access token.
- ``GET  /auth/refresh/session`` — Bootstrap current browser session (200 null when anonymous).
- ``GET  /auth/me``              — Return current user info (protected).
- ``POST /auth/forgot-password`` — Request a password reset token.
- ``POST /auth/reset-password``  — Reset password using a valid token.
- ``POST /auth/waitlist``        — Join the public waitlist (no-store, scrubbed 422s).
"""

from __future__ import annotations

import hashlib
import logging
import secrets
from collections.abc import AsyncGenerator, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response, status
from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, EmailStr, Field
from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from alchymine.api.auth import (
    create_access_token,
    create_refresh_token,
    decode_access_credentials,
    decode_token,
    get_current_user,
    hash_password,
    load_active_user_by_id,
    oauth2_scheme,
    verify_password,
)
from alchymine.api.deps import get_db_session
from alchymine.api.scrubbed import ScrubbedRoute
from alchymine.config import get_settings
from alchymine.db.models import InviteCode, User, WaitlistEntry
from alchymine.email import send_password_reset_email

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth")

# ─── Pydantic Schemas ────────────────────────────────────────────────────


class RegisterRequest(BaseModel):
    """Request body for user registration."""

    email: EmailStr
    password: str = Field(..., min_length=8, description="Password (min 8 characters)")
    promo_code: str = Field(..., description="Invitation code required for signup")


class LoginRequest(BaseModel):
    """Request body for user login."""

    email: EmailStr
    password: str


class RefreshRequest(BaseModel):
    """Request body for token refresh.

    ``refresh_token`` is optional when a ``refresh_token`` httpOnly cookie is
    present on the request — the endpoint will fall back to reading the cookie.
    """

    refresh_token: str | None = None


class TokenResponse(BaseModel):
    """Response containing access and refresh tokens."""

    access_token: str
    refresh_token: str
    token_type: str = "bearer"  # noqa: S105


class ForgotPasswordRequest(BaseModel):
    """Request body for password reset request."""

    email: EmailStr


class ResetPasswordRequest(BaseModel):
    """Request body for password reset."""

    token: str
    new_password: str = Field(..., min_length=8, description="New password (min 8 characters)")


class MessageResponse(BaseModel):
    """Generic message response."""

    message: str


def _bounded(value: object) -> object:
    # Refuse oversized input before the email parser spends time on it.
    if isinstance(value, str) and len(value) > 320:
        raise ValueError("too long")
    return value


WaitlistInterest = Literal["beta", "blueprint", "pro", "founding"]


class WaitlistRequest(BaseModel):
    """Request body for public waitlist signup."""

    model_config = ConfigDict(extra="forbid")

    # Stored lowercased, so case and surrounding spaces never make a second row.
    email: Annotated[
        EmailStr, BeforeValidator(_bounded), AfterValidator(str.lower), Field(max_length=254)
    ]
    interest: WaitlistInterest = "beta"


class WaitlistResponse(BaseModel):
    """Response for waitlist signup.

    ``already_registered`` stays in the shape for existing clients but is
    always false: the answer must not reveal whether an address was listed.
    """

    message: str
    already_registered: bool = False


class UserResponse(BaseModel):
    """Response containing user information."""

    id: str
    email: str
    version: str
    created_at: str
    is_admin: bool = False


# ─── Database Session Dependency ──────────────────────────────────────────
# Uses the centralized get_db_session from alchymine.api.deps.
# Alias kept for backward compatibility with tests that import get_db.
get_db = get_db_session


# ─── Cookie helpers ───────────────────────────────────────────────────────

_ACCESS_TOKEN_MAX_AGE = 1800  # 30 minutes
_REFRESH_TOKEN_MAX_AGE = 7 * 24 * 60 * 60  # 7 days


def _set_auth_cookies(response: Response, access_token: str, refresh_token: str) -> None:
    """Attach httpOnly auth cookies to *response* (in addition to the JSON body)."""
    settings = get_settings()
    secure = settings.environment != "development"
    response.set_cookie(
        key="access_token",
        value=access_token,
        httponly=True,
        secure=secure,
        samesite="lax",
        max_age=_ACCESS_TOKEN_MAX_AGE,
        path="/",
    )
    response.set_cookie(
        key="refresh_token",
        value=refresh_token,
        httponly=True,
        secure=secure,
        samesite="lax",
        max_age=_REFRESH_TOKEN_MAX_AGE,
        path="/api/v1/auth/refresh",
    )


def _clear_auth_cookies(response: Response) -> None:
    """Remove auth cookies from the client."""
    response.delete_cookie(key="access_token", path="/")
    response.delete_cookie(key="refresh_token", path="/api/v1/auth/refresh")


def _build_user_response(user: User) -> UserResponse:
    """Serialize an active ``User`` row to the shared ``UserResponse`` contract."""
    return UserResponse(
        id=user.id,
        email=user.email or "",
        version=user.version,
        created_at=str(user.created_at),
        is_admin=user.is_admin,
    )


# ─── Endpoints ────────────────────────────────────────────────────────────


@router.post("/register", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
async def register(
    body: RegisterRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> TokenResponse:
    """Register a new user.

    Creates the user in the database, hashes the password, and returns
    an access token + refresh token pair.

    Returns 403 if the promo code is invalid.
    Returns 409 if the email is already registered.
    """
    # Validate invite code from DB (atomic: validate + increment in one UPDATE)
    result = await db.execute(
        update(InviteCode)
        .where(
            InviteCode.code == body.promo_code,
            InviteCode.is_active.is_(True),
            InviteCode.uses_count < InviteCode.max_uses,
            or_(InviteCode.expires_at.is_(None), InviteCode.expires_at > func.now()),
        )
        .values(uses_count=InviteCode.uses_count + 1)
        .returning(InviteCode)
    )
    invite_code_row = result.scalar_one_or_none()
    if invite_code_row is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid, expired, or fully used invitation code",
        )

    # Check for existing user
    result = await db.execute(select(User).where(User.email == body.email))
    existing = result.scalar_one_or_none()
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email already registered",
        )

    # Create user
    user = User(
        email=body.email,
        password_hash=hash_password(body.password),
        invite_code_used=invite_code_row.code,
    )
    db.add(user)

    # Neither the code (a credential) nor the address goes in the log.
    logger.info(
        "Invite code id=%d redeemed (%d/%d uses)",
        invite_code_row.id,
        invite_code_row.uses_count,
        invite_code_row.max_uses,
    )

    await db.commit()
    await db.refresh(user)
    # Read before the best-effort step: a rollback there expires the instance.
    token_data = {"sub": user.id, "email": user.email}

    # Best-effort: whatever code they used, a waitlisted address is now registered.
    # One conditional UPDATE, case-insensitive so rows stored before
    # lowercasing still match.
    try:
        await db.execute(
            update(WaitlistEntry)
            .where(
                func.lower(WaitlistEntry.email) == body.email.lower(),
                WaitlistEntry.status != "registered",
            )
            .values(status="registered")
            .execution_options(synchronize_session=False)
        )
        await db.commit()
    except Exception as exc:
        await db.rollback()
        # The type only: a database error's text carries the bound address.
        logger.error(
            "Could not mark a waitlist entry registered (%s); registration continues",
            type(exc).__name__,
        )

    # Generate tokens
    access_token = create_access_token(token_data)
    refresh_token = create_refresh_token(token_data)

    _set_auth_cookies(response, access_token, refresh_token)

    return TokenResponse(
        access_token=access_token,
        refresh_token=refresh_token,
    )


@router.post("/login", response_model=TokenResponse)
async def login(
    body: LoginRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> TokenResponse:
    """Authenticate a user and return tokens.

    Validates email + password against the database and returns
    an access token + refresh token pair.

    Returns 401 if credentials are invalid.
    """
    result = await db.execute(select(User).where(User.email == body.email))
    user = result.scalar_one_or_none()

    if user is None or user.password_hash is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )

    if not verify_password(body.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )
    if not user.is_active:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Account is disabled")

    user.last_login_at = datetime.now(UTC)
    await db.commit()

    # Generate tokens
    token_data = {"sub": user.id, "email": user.email}
    access_token = create_access_token(token_data)
    refresh_token = create_refresh_token(token_data)

    _set_auth_cookies(response, access_token, refresh_token)

    return TokenResponse(
        access_token=access_token,
        refresh_token=refresh_token,
    )


@router.post("/logout", response_model=MessageResponse)
async def logout(response: Response) -> MessageResponse:
    """Clear auth cookies to log the user out.

    This removes the httpOnly access and refresh token cookies from the
    client.  Callers using header-based auth should also discard their
    locally stored tokens.
    """
    _clear_auth_cookies(response)
    return MessageResponse(message="Logged out successfully.")


@router.post("/refresh", response_model=TokenResponse)
async def refresh(
    request: Request,
    response: Response,
    body: RefreshRequest,
    db: AsyncSession = Depends(get_db),
) -> TokenResponse:
    """Exchange a refresh token for a new access token.

    Accepts the refresh token from either the JSON body or the ``refresh_token``
    httpOnly cookie.  Validates the token, verifies the user still exists, checks
    that the token was issued after the last password change, and returns a new
    access + refresh token pair (also setting fresh cookies).

    Returns 401 if the refresh token is invalid, the user no longer exists, or
    the token predates the most recent password change.
    """
    raw_refresh = body.refresh_token or request.cookies.get("refresh_token")
    if not raw_refresh:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token is required",
        )

    payload = decode_token(raw_refresh)

    # Ensure it is a refresh token
    if payload.get("type") != "refresh":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token type — expected refresh token",
        )

    user_id = payload.get("sub")
    if not isinstance(user_id, str) or not user_id.strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
        )

    # Verify user still exists
    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User no longer exists",
        )
    if not user.is_active:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Account is disabled")

    # Reject tokens issued before (or at the same second as) the last
    # password change.  JWT ``iat`` is an integer epoch, so we truncate
    # ``password_changed_at`` to whole seconds for a fair comparison.
    # Using ``<=`` means tokens minted in the same calendar second as
    # the change are also revoked — the user must log in again, which
    # is the safe default.
    if user.password_changed_at is not None:
        token_iat = payload.get("iat")
        changed_at = user.password_changed_at
        if changed_at.tzinfo is None:
            changed_at = changed_at.replace(tzinfo=UTC)
        changed_at_truncated = changed_at.replace(microsecond=0)
        if token_iat is None or datetime.fromtimestamp(token_iat, tz=UTC) <= changed_at_truncated:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Token has been revoked — please log in again",
            )

    # Issue new tokens
    token_data = {"sub": user.id, "email": user.email}
    access_token = create_access_token(token_data)
    new_refresh_token = create_refresh_token(token_data)

    _set_auth_cookies(response, access_token, new_refresh_token)

    return TokenResponse(
        access_token=access_token,
        refresh_token=new_refresh_token,
    )


@router.get("/refresh/session", response_model=UserResponse | None)
async def get_session(
    request: Request,
    response: Response,
    bearer_token: str | None = Depends(oauth2_scheme),
) -> UserResponse | None:
    """Bootstrap the current browser session without forcing anonymous 401s.

    Lives under ``/api/v1/auth/refresh`` so browsers send both ``access_token``
    (path ``/``) and ``refresh_token`` (path ``/api/v1/auth/refresh``) without
    widening refresh-cookie scope.

    - No credentials at all (no Authorization header, no ``access_token`` cookie,
      no ``refresh_token`` cookie): returns ``200 null`` with ``no-store`` and
      performs no database lookup.
    - Valid active access token: returns the same ``UserResponse`` as ``/auth/me``.
    - Missing/expired/invalid access token when any credential (including a
      ``refresh_token`` cookie) is present: returns ``401`` with no DB lookup so
      browser clients run their coalesced ``POST /auth/refresh`` and retry.
    - Disabled account returns ``403``; deleted account returns ``401``.
    """
    response.headers["Cache-Control"] = "no-store"

    has_auth_header = bool((request.headers.get("authorization") or "").strip())
    has_access_cookie = bool(request.cookies.get("access_token"))
    has_refresh_cookie = bool(request.cookies.get("refresh_token"))
    if not (has_auth_header or has_access_cookie or has_refresh_cookie):
        return None

    payload = decode_access_credentials(request, bearer_token)
    # Defer the session until credentials validate. Overrides here implement
    # the same async generator contract as get_db, including cleanup on error.
    provider: Callable[[], AsyncGenerator[AsyncSession, None]] = (
        request.app.dependency_overrides.get(get_db, get_db)
    )
    async with asynccontextmanager(provider)() as db:
        user = await load_active_user_by_id(payload["sub"], db)
        return _build_user_response(user)


@router.get("/me", response_model=UserResponse)
async def get_me(
    current_user: dict = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> UserResponse:
    """Return the current authenticated user's information.

    Requires a valid access token in the Authorization header.
    """
    user_id = current_user.get("sub")
    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()

    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found",
        )

    return _build_user_response(user)


# ─── Password Reset ──────────────────────────────────────────────────────

RESET_TOKEN_EXPIRE_MINUTES = 60


def _hash_reset_token(token: str) -> str:
    """Hash a reset token for storage (prevents DB leak → account takeover)."""
    return hashlib.sha256(token.encode()).hexdigest()


@router.post("/forgot-password", response_model=MessageResponse)
async def forgot_password(
    body: ForgotPasswordRequest,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
) -> MessageResponse:
    """Request a password reset.

    Always returns a success message regardless of whether the email exists
    (prevents email enumeration). If the email exists, a reset token is
    generated. Store only its hash and send the secret in the email.
    """
    result = await db.execute(select(User).where(User.email == body.email))
    user = result.scalar_one_or_none()

    if user is not None:
        # Generate a secure token
        raw_token = secrets.token_urlsafe(32)
        user.password_reset_token = _hash_reset_token(raw_token)
        user.password_reset_expires = datetime.now(UTC) + timedelta(
            minutes=RESET_TOKEN_EXPIRE_MINUTES,
        )
        await db.commit()

        # Send the reset email (fire-and-forget via BackgroundTasks)
        background_tasks.add_task(send_password_reset_email, body.email, raw_token)

    return MessageResponse(
        message="If an account exists with that email, password reset instructions have been sent.",
    )


@router.post("/reset-password", response_model=MessageResponse)
async def reset_password(
    body: ResetPasswordRequest,
    db: AsyncSession = Depends(get_db),
) -> MessageResponse:
    """Reset a password using a valid reset token.

    Validates the token, checks expiry, and updates the password.
    The token is single-use and cleared after a successful reset.
    """
    token_hash = _hash_reset_token(body.token)

    result = await db.execute(select(User).where(User.password_reset_token == token_hash))
    user = result.scalar_one_or_none()

    if user is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired reset token",
        )

    # Compare expiry — handle both tz-aware and naive datetimes (SQLite returns naive)
    now = datetime.now(UTC)
    expires = user.password_reset_expires
    if expires is not None and expires.tzinfo is None:
        expires = expires.replace(tzinfo=UTC)
    if expires is None or expires < now:
        # Clear the expired token
        user.password_reset_token = None
        user.password_reset_expires = None
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired reset token",
        )

    # Update password, record the change timestamp (invalidates existing refresh tokens),
    # and clear the one-time reset token.
    user.password_hash = hash_password(body.new_password)
    user.password_changed_at = datetime.now(UTC)
    user.password_reset_token = None
    user.password_reset_expires = None
    await db.commit()

    return MessageResponse(message="Password has been reset successfully.")


# ─── Waitlist ─────────────────────────────────────────────────────────────


WAITLIST_MESSAGE = "You're on the waitlist — we'll be in touch."


async def join_waitlist(
    body: WaitlistRequest,
    db: AsyncSession = Depends(get_db),
) -> WaitlistResponse:
    """Add an email to the public waitlist.

    Always the same 200, so the answer never says whether the address was
    already listed. An existing row is never touched: its status, invite
    and original interest stay as they are.

    Race-safe: concurrent submits of one address meet the unique index and
    ``ON CONFLICT DO NOTHING`` keeps the first. The case-insensitive check
    before it covers rows stored before addresses were lowercased.
    """
    listed = await db.execute(
        select(WaitlistEntry.id).where(func.lower(WaitlistEntry.email) == body.email).limit(1)
    )
    if listed.scalar_one_or_none() is None:
        insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
        await db.execute(
            insert(WaitlistEntry)
            .values(email=body.email, interest=body.interest)
            .on_conflict_do_nothing(index_elements=["email"])
        )
        await db.commit()

    return WaitlistResponse(message=WAITLIST_MESSAGE)


router.add_api_route(
    "/waitlist",
    join_waitlist,
    methods=["POST"],
    response_model=WaitlistResponse,
    route_class_override=ScrubbedRoute,
)
