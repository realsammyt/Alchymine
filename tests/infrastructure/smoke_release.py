"""Test published images on a new private network and fresh stores.

Run after pulling the API, worker and web images. No host ports, named
production volumes, real environment files, email keys or model credentials.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import secrets
import shutil
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
LAYERS = ("docker-compose.yml", "docker-compose.prod.yml", "docker-compose.deploy.yml")


def smoke(images: dict[str, str], directory: Path) -> None:
    docker = shutil.which("docker")
    if not docker:
        raise RuntimeError("Docker Compose is required")
    # Prevent locally exported settings and Compose overrides from leaking
    # into either interpolation or the environment of the started services.
    env = {
        key: value
        for key, value in os.environ.items()
        if key.upper()
        in {
            "PATH",
            "SYSTEMROOT",
            "PROGRAMFILES",
            "USERPROFILE",
            "HOME",
            "TEMP",
            "TMP",
            "DOCKER_CONFIG",
        }
    }
    project = "alchymine-check-" + secrets.token_hex(8)
    database = "smoke_" + secrets.token_hex(8)
    command = [docker, "compose", "-p", project, "--env-file", ".env.production"]

    def compose(*args: str, script: bytes | None = None, timeout: int = 300) -> bytes:
        return subprocess.run(  # noqa: S603 - direct invocations with fixed compose flags
            [*command, *args],
            cwd=directory,
            input=script,
            stdout=subprocess.PIPE,
            env=env,
            check=True,
            timeout=timeout,
        ).stdout

    # Render all production layers, including limits, commands and health checks,
    # from this commit. Only the scratch copy can enter the Compose project.
    (directory / "infrastructure").mkdir()
    layers = []
    for name in LAYERS:
        source = HERE.parents[1] / "infrastructure" / name
        target = directory / "infrastructure" / name
        shutil.copyfile(source, target)
        layers.extend(["-f", str(target)])
    inputs = {
        "DOMAIN": "example.org",
        # Production startup checks the presence of a reset-mail key. This
        # sentinel can't authorize a send and the network has no egress.
        "RESEND_API_KEY": "offline-smoke-only",
        "EMAIL_FROM": "fixture@example.org",
        "DEPLOY_VERSION": "0.0.0",
        "POSTGRES_DB": database,
        "POSTGRES_PASSWORD": secrets.token_hex(24),
        "REDIS_PASSWORD": secrets.token_hex(24),
        "JWT_SECRET_KEY": secrets.token_hex(32),
        "ALCHYMINE_ENCRYPTION_KEY": base64.urlsafe_b64encode(secrets.token_bytes(32)).decode(),
    }
    (directory / ".env.production").write_text("".join(f"{k}={v}\n" for k, v in inputs.items()))
    resolved = json.loads(compose(*layers, "config", "--format", "json"))
    services = {
        name: resolved["services"][name] for name in ("db", "redis", "api", "worker", "web")
    }
    for name, service in services.items():
        if name in images:
            service["image"] = images[name]
        for key in ("container_name", "build", "volumes", "restart"):
            service.pop(key, None)
        if service.get("ports") or service.get("network_mode") or service.get("privileged"):
            raise RuntimeError(f"Refusing exposed service {name}")
        service["networks"] = {"private": {}}
        service.get("deploy", {}).pop("placement", None)

    # Use only new anonymous image volumes. The project ID is random and
    # never supplied by a caller. The private network has no external route.
    (directory / "compose.json").write_text(
        json.dumps(
            {
                "services": services,
                "networks": {"private": {"internal": True}},
            }
        )
    )
    command.extend(["-f", "compose.json"])
    probe = (HERE / "report_probe.py").read_bytes()

    def run_probe(phase: str) -> None:
        result = compose(
            "run",
            "--no-deps",
            "--rm",
            "-T",
            "--pull",
            "never",
            "api",
            "python",
            "-",
            phase,
            database,
            script=probe,
        )
        print(result.decode().strip(), flush=True)

    def start(*names: str) -> None:
        compose("up", "-d", "--no-deps", "--no-build", "--wait", "--wait-timeout", "180", *names)

    try:
        start("db", "redis")
        if b"NOAUTH" not in compose("exec", "-T", "redis", "redis-cli", "ping"):
            raise RuntimeError("Redis accepted a connection without authentication")
        compose("run", "--rm", "--no-deps", "--pull", "never", "api", "alembic", "upgrade", "head")
        start("api", "web")
        run_probe("queue")
        start("worker")
        run_probe("deliver")
        logs = compose("logs", "--no-color", "api", "worker", "db", "redis", "web")
        if b"PrivateSyntheticExample" in logs:
            raise RuntimeError("Synthetic private text appeared in service logs")
        print("Release smoke passed with the production resource limits.", flush=True)
    finally:
        compose("down", "--volumes", "--timeout", "20", timeout=100)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("api", "worker", "web"):
        parser.add_argument("--" + name, required=True, help=f"Pre-pulled {name} image")
    with tempfile.TemporaryDirectory() as tmp:
        smoke(vars(parser.parse_args()), Path(tmp))
