"""Create a new .env for local development. Never replace an existing file."""

from __future__ import annotations

import base64
import os
import secrets
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def initialize(root: Path) -> None:
    """Generate independent credentials usable with either Compose or host-run clients."""
    db = secrets.token_hex(32)
    broker = secrets.token_hex(32)
    redis = f"redis://:{broker}@localhost:6379"
    values = {
        "JWT_SECRET_KEY": secrets.token_hex(32),
        "ALCHYMINE_ENCRYPTION_KEY": base64.urlsafe_b64encode(secrets.token_bytes(32)).decode(),
        "POSTGRES_PASSWORD": db,
        "REDIS_PASSWORD": broker,
        "DATABASE_URL": f"postgresql+asyncpg://alchymine:{db}@localhost:5432/alchymine",
        "REDIS_URL": f"{redis}/0",
        "REDIS_CACHE_URL": f"{redis}/1",
        "CELERY_BROKER_URL": f"{redis}/0",
        "CELERY_RESULT_BACKEND": f"{redis}/1",
        "NEXT_PUBLIC_SITE_URL": "http://localhost:3000",
    }
    template = (root / ".env.example").read_text(encoding="utf-8")
    lines = []
    for line in template.splitlines():
        key = line.partition("=")[0]
        if key in values:
            line = f"{key}={values.pop(key)}"
        lines.append(line)
    if values:
        raise ValueError("The local template is missing required settings.")
    # Request private permissions at creation time, refuse existing files and symlinks.
    fd = os.open(root / ".env", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
        stream.write("\n".join(lines) + "\n")


def main() -> int:
    try:
        initialize(ROOT)
    except FileExistsError:
        print("Kept the existing .env. Review your settings before starting the local stack.")
        return 1
    print("Created .env for local use. Keep it private and retain its encryption key.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
