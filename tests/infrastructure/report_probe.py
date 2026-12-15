"""Read on stdin inside the isolated release smoke project, never on a host."""

from __future__ import annotations

import asyncio
import base64
import json
import os
import re
import sys
import time
from urllib.parse import urlsplit

import asyncpg
import httpx
from cryptography.fernet import Fernet
from redis import Redis

from alchymine.api.auth import create_access_token
from alchymine.db.base import get_async_engine, get_async_session_factory
from alchymine.db.models import User

OWNER = "36fa1192-36c5-4a55-841c-d0f22af47bf5"
NEIGHBOUR = "907029c2-9783-4ebb-8de5-ae657b7521af"
MARKER = "PrivateSyntheticExample"


def member(user_id: str) -> httpx.Client:
    return httpx.Client(
        base_url="http://api:8000/api/v1",
        cookies={"access_token": create_access_token({"sub": user_id})},
        timeout=20,
        trust_env=False,
    )


async def queue(db: asyncpg.Connection, cipher: Fernet, owner: httpx.Client) -> None:
    assert await db.fetchval("SELECT count(*) FROM users") == 0
    engine = get_async_engine()
    async with get_async_session_factory(engine)() as session:
        for key in (OWNER, NEIGHBOUR):
            session.add(User(id=key, email=f"{key}@example.org", plan="beta", is_active=True))
        await session.commit()
    await engine.dispose()
    with httpx.Client(base_url="http://web:3000", trust_env=False, timeout=15) as web:
        for url in ("/", "/purpose", "/pricing", "/guides", "/sitemap.xml"):
            assert web.get(url).status_code == 200, url
    assert owner.get("auth/refresh/session").json()["id"] == OWNER
    assert owner.get("purpose").json()["path"] is None
    response = owner.post(
        "reports",
        json={
            "intake": {
                "full_name": MARKER + " Example",
                "birth_date": "1992-03-15",
                "intention": "family",
            },
            "user_input": "Find an activity for " + MARKER,
        },
    )
    assert response.status_code == 202, response.status_code
    row = await db.fetchrow("SELECT id, status, user_input, user_profile FROM reports")
    assert row and row["id"] == response.json()["id"] and row["status"] == "pending"
    for column in ("user_input", "user_profile"):
        value = row[column].encode()
        assert MARKER.encode() not in value and MARKER.encode() in cipher.decrypt(value)
    with Redis.from_url(os.environ["CELERY_BROKER_URL"], socket_timeout=5) as broker:
        assert broker.config_get("maxmemory-policy")["maxmemory-policy"] == "noeviction"
        messages = broker.lrange("reports", 0, -1)
        assert len(messages) == 1
        job = json.loads(messages[0])
        raw = base64.b64decode(job["body"])
        assert MARKER.encode() not in messages[0] + raw
        args, kwargs, *_ = json.loads(raw)
        assert args == [row["id"]] and not kwargs and job["headers"]["ignore_result"]
    print("Web routes, account, encrypted inputs and ID-only job verified.")


async def deliver(db: asyncpg.Connection, cipher: Fernet, owner: httpx.Client) -> None:
    deadline = time.monotonic() + 120
    while True:
        row = await db.fetchrow("SELECT id,status,result::text AS result,pdf_data FROM reports")
        assert row and row["status"] != "failed", "Report generation failed"
        if row["pdf_data"]:
            break
        if time.monotonic() >= deadline:
            raise TimeoutError("Report PDF was not delivered")
        await asyncio.sleep(1)
    assert row["status"] == "complete" and MARKER not in row["result"]
    data = json.loads(cipher.decrypt(json.loads(row["result"])))
    assert isinstance(data, dict) and data
    pdf = cipher.decrypt(row["pdf_data"])
    assert pdf.startswith(b"%PDF-") and pdf.rstrip().endswith(b"%%EOF")
    report = "reports/" + row["id"]
    assert owner.get(report).json()["result"] == data
    assert owner.get(report + "/pdf").content == pdf
    with member(NEIGHBOUR) as other:
        for path in (report, report + "/status", report + "/pdf"):
            assert other.get(path).status_code in (403, 404)
    print("Encrypted output, owner download and second-account denial verified.")


async def main(phase: str, database: str) -> None:
    url = os.environ["DATABASE_URL"].replace("postgresql+asyncpg:", "postgresql:")
    parsed = urlsplit(url)
    if (
        not __debug__
        or not re.fullmatch(r"smoke_[a-f0-9]{16}", database)
        or parsed.hostname != "db"
        or parsed.path != "/" + database
        or urlsplit(os.environ["CELERY_BROKER_URL"]).hostname != "redis"
        or os.environ.get("RESEND_API_KEY") != "offline-smoke-only"
        or any(os.environ.get(key) for key in ("ANTHROPIC_API_KEY", "GEMINI_API_KEY"))
    ):
        raise RuntimeError("This probe requires an isolated smoke database and no provider keys")
    db = await asyncpg.connect(url, timeout=10)
    try:
        cipher = Fernet(os.environ["ALCHYMINE_ENCRYPTION_KEY"])
        with member(OWNER) as owner:
            await {"queue": queue, "deliver": deliver}[phase](db, cipher, owner)
    finally:
        await db.close()


if __name__ == "__main__":
    asyncio.run(main(*sys.argv[1:]))
