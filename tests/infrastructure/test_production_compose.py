"""Render the real local and release overlays in isolation. Never read an operator's .env."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest
from cryptography.fernet import Fernet
from dotenv import dotenv_values

from scripts.init_local import initialize

ROOT = Path(__file__).resolve().parents[2]
LAYERS = ("docker-compose.yml", "docker-compose.prod.yml", "docker-compose.deploy.yml")


def compose_config(folder: Path, filename: str, layers: tuple[str, ...]) -> dict:
    docker = shutil.which("docker")
    if not docker:
        pytest.skip("The Docker Compose CLI isn't installed")
    env = {
        key: value
        for key, value in os.environ.items()
        if key.upper()
        in {"PATH", "SYSTEMROOT", "PROGRAMFILES", "USERPROFILE", "HOME", "TEMP", "TMP"}
    }
    if subprocess.run(  # noqa: S603 - absolute local executable, fixed arguments
        [docker, "compose", "version"], env=env, capture_output=True, timeout=20
    ).returncode:
        pytest.skip("Docker is installed without the Compose plugin")

    infra = folder / "infrastructure"
    infra.mkdir()
    command = [docker, "compose", "-p", "release-check", "--env-file", filename]
    for name in layers:
        target = infra / name
        shutil.copyfile(ROOT / "infrastructure" / name, target)
        command.extend(("-f", str(target)))
    rendered = subprocess.run(  # noqa: S603 - fixed flags and isolated fixture inputs
        [*command, "config", "--format", "json"],
        cwd=folder,
        capture_output=True,
        check=True,
        timeout=30,
        env=env,
    )
    return json.loads(rendered.stdout)


def production_config(folder: Path, *, omit: str | None = None) -> dict:
    # Include out-of-scope settings and deliberately conflicting sandbox flags.
    settings = (
        "DEPLOY_VERSION=9.8.7\n"
        "DOMAIN=pilot.example.org\n"
        "JWT_SECRET_KEY=fixture-signing-key\n"
        "ALCHYMINE_ENCRYPTION_KEY=fixture-encryption-key\n"
        "POSTGRES_PASSWORD=fixture-db\n"
        "REDIS_PASSWORD=fixture-broker\n"
        "RESEND_API_KEY=fixture-mail\n"
        "EMAIL_FROM=fixture@example.org\n"
        "CELERY_WORKER_CONCURRENCY=4\n"
        "FEEDBACK_NOTIFY_EMAIL=feedback@example.org\n"
        "ADMIN_EMAIL=admin@example.org\n"
        "GLOBAL_DAILY_LLM_CALL_CEILING=73\n"
        "BLUEPRINT_SANDBOX_ENABLED=true\n"
        "STRIPE_TEST_SECRET_KEY=fixture-stripe\n"
        "STRIPE_TEST_WEBHOOK_SECRET=fixture-webhook\n"
        "UNRELATED_OPERATOR_SETTING=fixture-other\n"
    )
    (folder / ".env.production").write_text(
        "".join(line for line in settings.splitlines(keepends=True) if line.split("=")[0] != omit)
    )
    return compose_config(folder, ".env.production", LAYERS)


@pytest.mark.parametrize("key", ["RESEND_API_KEY", "EMAIL_FROM", "ALCHYMINE_ENCRYPTION_KEY"])
def test_incomplete_production_settings_stop_before_startup(tmp_path: Path, key: str) -> None:
    with pytest.raises(subprocess.CalledProcessError) as rejection:
        production_config(tmp_path, omit=key)
    assert key.encode() in rejection.value.stderr
    assert b"fixture-" not in rejection.value.stderr


def test_release_service_boundaries(tmp_path: Path) -> None:
    services = production_config(tmp_path)["services"]
    assert "pdf-service" not in services
    assert {s for s, config in services.items() if config.get("ports")} == {"nginx"}
    for name in ("worker", "api", "web"):
        assert services[name]["image"] == f"ghcr.io/realsammyt/alchymine-{name}:9.8.7"
    for name, config in services.items():
        serialized = json.dumps(config)
        assert "fixture-other" not in serialized
        assert "fixture-stripe" not in serialized
        assert "fixture-webhook" not in serialized
        assert ("fixture-mail" in serialized) == (name == "api")
        assert ("fixture-signing-key" in serialized) == (name in {"api", "worker"})
        assert ("fixture-encryption-key" in serialized) == (name in {"api", "worker"})
        assert ("fixture-db" in serialized) == (name in {"api", "worker", "db"})
        assert ("fixture-broker" in serialized) == (name in {"api", "worker", "redis"})
    for name in ("api", "worker"):
        env = services[name]["environment"]
        assert env["ENVIRONMENT"] == "production"
        assert env["GLOBAL_DAILY_LLM_CALL_CEILING"] == "73"
        assert env["CELERY_BROKER_URL"] == "redis://:fixture-broker@redis:6379/0"
    api = services["api"]["environment"]
    assert api["EMAIL_FROM"] == "fixture@example.org"
    assert "--concurrency=1" in services["worker"]["command"]
    assert api["BLUEPRINT_SANDBOX_ENABLED"] == "false"
    assert api["FRONTEND_URL"] == "https://pilot.example.org"
    assert api["ADMIN_EMAIL"] == "admin@example.org"
    assert api["FEEDBACK_NOTIFY_EMAIL"] == "feedback@example.org"
    redis = services["redis"]
    assert redis["environment"]["REDIS_MEMORY"] == "192mb"
    assert "--maxmemory-policy noeviction" in redis["command"][-1]
    assert "fixture-broker" not in json.dumps(redis["command"])
    assert "fixture-broker" not in json.dumps(redis["healthcheck"])
    assert "REDISCLI_AUTH" in redis["healthcheck"]["test"][-1]


def local_install(folder: Path) -> dict[str, str | None]:
    shutil.copyfile(ROOT / ".env.example", folder / ".env.example")
    initialize(folder)
    return dict(dotenv_values(folder / ".env", interpolate=False))


def test_local_credentials_are_private_unique_and_never_overwritten(tmp_path: Path) -> None:
    settings = local_install(tmp_path)
    config = tmp_path / ".env"
    original = config.read_bytes()
    with pytest.raises(FileExistsError):
        initialize(tmp_path)
    assert config.read_bytes() == original
    if os.name == "posix":
        assert config.stat().st_mode & 0o077 == 0
    second = tmp_path / "other"
    second.mkdir()
    other = local_install(second)
    keys = ["ALCHYMINE_ENCRYPTION_KEY", "POSTGRES_PASSWORD", "REDIS_PASSWORD", "JWT_SECRET_KEY"]
    assert len({v[k] for v in (settings, other) for k in keys}) == 8
    Fernet(settings[keys[0]].encode())
    assert settings["DATABASE_URL"] == (
        f"postgresql+asyncpg://alchymine:{settings['POSTGRES_PASSWORD']}@localhost:5432/alchymine"
    )
    assert settings["REDIS_URL"] == settings["CELERY_BROKER_URL"]
    assert settings["REDIS_CACHE_URL"] == settings["CELERY_RESULT_BACKEND"]
    assert settings["REDIS_URL"] == f"redis://:{settings['REDIS_PASSWORD']}@localhost:6379/0"
    assert not any(settings[k] for k in ("ANTHROPIC_API_KEY", "GEMINI_API_KEY", "RESEND_API_KEY"))


def test_quick_start_uses_matching_services_and_local_origins(tmp_path: Path) -> None:
    settings = local_install(tmp_path)
    services = compose_config(tmp_path, ".env", (LAYERS[0], "docker-compose.dev.yml"))["services"]
    assert set(services) == {"web", "api", "worker", "db", "redis"}
    for service in services.values():
        for binding in service.get("ports", []):
            assert binding["host_ip"] == "127.0.0.1"
    web_service = services["web"]
    assert "/api/health" in web_service["healthcheck"]["test"][-1]
    limits = web_service["deploy"]["resources"]["limits"]
    assert int(limits["memory"]) >= 1024**3
    assert float(limits["cpus"]) >= 1.0
    web = web_service["environment"]
    assert web["NEXT_PUBLIC_SITE_URL"] == "http://localhost:3000"
    assert web["NEXT_PUBLIC_API_URL"] == "http://localhost:8000"
    assert json.loads(services["api"]["environment"]["ALLOWED_ORIGINS"]) == [
        web["NEXT_PUBLIC_SITE_URL"]
    ]
    for name in ("api", "worker"):
        env = services[name]["environment"]
        assert env["ENVIRONMENT"] == "development"
        assert env["LLM_BACKEND"] == "none"
        assert env["DATABASE_URL"] == settings["DATABASE_URL"].replace("localhost", "db")
        assert env["CELERY_BROKER_URL"] == settings["REDIS_URL"].replace("localhost", "redis")
        assert env["ALCHYMINE_ENCRYPTION_KEY"] == settings["ALCHYMINE_ENCRYPTION_KEY"]
