"""Release preflight contracts. No live Docker daemon, mail delivery or store."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import Mock, call

import pytest
from cryptography import x509
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

from infrastructure.scripts import release_preflight as pre

_run_command = pre.run


@pytest.fixture(autouse=True)
def isolated(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("RELEASE_BACKUP_PROBE", raising=False)
    monkeypatch.setattr(pre, "run", Mock(side_effect=AssertionError("unmocked command")))
    monkeypatch.setattr(
        pre.http.client, "HTTPSConnection", Mock(side_effect=AssertionError("network"))
    )


def test_certificate_checks_expiry_and_requires_an_explicit_name_match(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cert = b"fixture"
    expiry = call("openssl", "x509", "-noout", "-checkend", "0", data=cert)
    host = call("openssl", "x509", "-noout", "-checkhost", "alchymine.com", data=cert)
    for result in (
        b"",
        b"Certificate will not expire",
        b"Hostname alchymine.com does NOT match certificate",
        b"Hostname other.test does match certificate",
        subprocess.CalledProcessError(1, "openssl"),
    ):
        run = Mock(side_effect=[b"Certificate will not expire", result])
        monkeypatch.setattr(pre, "run", run)
        with pytest.raises(pre.Refusal, match="covers alchymine.com"):
            pre.check_certificate(cert)
        assert run.call_args_list == [expiry, host]
    run = Mock(side_effect=subprocess.CalledProcessError(1, "openssl", stderr=b"private"))
    monkeypatch.setattr(pre, "run", run)
    with pytest.raises(pre.Refusal, match="expired") as err:
        pre.check_certificate(cert)
    assert "private" not in str(err.value)
    assert run.call_args_list == [expiry]


@pytest.mark.skipif(not shutil.which("openssl"), reason="requires the OpenSSL CLI")
def test_real_openssl_accepts_only_current_site_certificates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pre, "run", _run_command)
    now = datetime.now(UTC)
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "alchymine.com")])

    def certificate(host: str, days: int) -> bytes:
        return (
            x509.CertificateBuilder()
            .subject_name(name)
            .issuer_name(name)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(days=2))
            .not_valid_after(now + timedelta(days=days))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName(host)]), critical=False)
            .sign(key, hashes.SHA256())
            .public_bytes(serialization.Encoding.PEM)
        )

    good = certificate("alchymine.com", 1)
    other = certificate("other.test", 1)
    pre.check_certificate(good + other)
    with pytest.raises(pre.Refusal, match="covers alchymine.com"):
        pre.check_certificate(other + good)
    for bad in (certificate("alchymine.com", -1), b"unreadable"):
        with pytest.raises(pre.Refusal, match="expired"):
            pre.check_certificate(bad)


@pytest.mark.parametrize("sender", [b"", b"EMAIL_FROM=\n", b"EMAIL_FROM=noreply@alchymine.app\n"])
def test_defaults_preserve_all_other_settings_and_are_idempotent(sender: bytes) -> None:
    keep = b"# private\r\nALCHYMINE_ENCRYPTION_KEY=leave$it==\r\nJWT_SECRET_KEY='keep # this'\r\n"
    original = keep + sender
    assert pre.candidate(original, False) == original
    updated = pre.candidate(original, True)
    assert keep in updated and updated.count(b"EMAIL_FROM=") == 1
    assert b"EMAIL_FROM=noreply@alchymine.com\n" in updated
    assert b"FRONTEND_URL=https://alchymine.com\n" in updated
    assert pre.candidate(updated, True) == updated


@pytest.mark.parametrize(
    "setting",
    [
        b"DOMAIN=other.invalid",
        b"export FRONTEND_URL=https://alchymine.com",
        b"DOMAIN=alchymine.com\nDOMAIN=alchymine.com",
        b"EMAIL_FROM=a\nEMAIL_FROM=b",
        b"NEXT_PUBLIC_SITE_URL=https://alchymine.com/",
    ],
)
def test_ambiguous_host_settings_fail_without_echo(setting: bytes) -> None:
    with pytest.raises(pre.Refusal) as err:
        pre.candidate(setting, True)
    assert setting.decode() not in str(err.value)


def test_custom_sender_and_unrelated_last_line_survive() -> None:
    source = b"EMAIL_FROM=admin@alchymine.com\nKEEP=last"
    assert pre.candidate(source, True).startswith(source + b"\n")


@pytest.mark.parametrize(
    "status,domain,state,accepted",
    [
        (200, "alchymine.com", "verified", True),
        (302, "alchymine.com", "verified", False),
        (403, "alchymine.com", "verified", False),
        (200, "alchymine.com", "pending", False),
        (200, "example.com", "verified", False),
    ],
)
def test_sender_check_is_read_only_and_rejects_redirects(
    monkeypatch: pytest.MonkeyPatch, status: int, domain: str, state: str, accepted: bool
) -> None:
    provider = Mock()
    monkeypatch.setattr(pre.http.client, "HTTPSConnection", provider)
    response = provider.return_value.getresponse.return_value
    response.status = status
    response.read.return_value = json.dumps({"data": [{"name": domain, "status": state}]}).encode()
    config = {"EMAIL_FROM": pre.SENDER, "RESEND_API_KEY": "re_private_case"}
    if accepted:
        pre.verify_sender(config)
    else:
        with pytest.raises(pre.Refusal) as err:
            pre.verify_sender(config)
        assert config["RESEND_API_KEY"] not in str(err.value)
    provider.assert_called_once_with("api.resend.com", timeout=12)
    assert provider.return_value.request.call_count == 1
    assert provider.return_value.request.call_args.args == ("GET", "/domains?limit=100")


def settings() -> dict:
    env = {
        "FRONTEND_URL": pre.SITE,
        "ENVIRONMENT": "production",
        "ALLOWED_ORIGINS": pre.SITE,
        "BLUEPRINT_SANDBOX_ENABLED": "false",
        "ALCHYMINE_ENCRYPTION_KEY": "fake",
        "JWT_SECRET_KEY": "fake",
        "DATABASE_URL": "local",
        "CELERY_BROKER_URL": "local",
    }
    return {n: {"environment": dict(env)} for n in ("api", "worker")}


@pytest.mark.parametrize(
    "key", ["JWT_SECRET_KEY", "DATABASE_URL", "CELERY_BROKER_URL", "ALCHYMINE_ENCRYPTION_KEY"]
)
def test_candidate_must_preserve_both_running_services(
    monkeypatch: pytest.MonkeyPatch, key: str
) -> None:
    candidate = settings()
    active = settings()
    active["worker"]["environment"][key] = "should-never-be-logged"
    monkeypatch.setattr(pre, "active_env", lambda n: active[n]["environment"])
    with pytest.raises(pre.Refusal) as err:
        pre.verify_settings(candidate)
    assert key in str(err.value) and "should-never-be-logged" not in str(err.value)


@pytest.mark.parametrize(
    "key,value",
    [
        ("BLUEPRINT_SANDBOX_ENABLED", "true"),
        ("STRIPE_TEST_SECRET_KEY", "unsafe"),
        ("ALLOWED_ORIGINS", "https://alchymine.com,*"),
        ("FRONTEND_URL", "http://localhost"),
    ],
)
def test_no_checkout_or_foreign_origins(key: str, value: str) -> None:
    service = settings()
    service["api"]["environment"][key] = value
    with pytest.raises(pre.Refusal):
        pre.verify_settings(service)


def test_probe_is_only_a_sealed_marker(monkeypatch: pytest.MonkeyPatch) -> None:
    for value in ("", "not-a-key", "line\nbreak", "$(id)", "gAAAA" + "a" * 100):
        monkeypatch.setenv("RELEASE_BACKUP_PROBE", value)
        with pytest.raises(pre.Refusal):
            pre.backup_probe()
    token = Fernet(Fernet.generate_key()).encrypt(b"release probe")
    monkeypatch.setenv("RELEASE_BACKUP_PROBE", token.decode())
    assert pre.backup_probe() == token


@pytest.mark.skipif(os.name != "posix", reason="the production host uses Unix permissions")
def test_backup_is_private_and_cannot_prune_other_archives(monkeypatch: pytest.MonkeyPatch) -> None:
    parent = Path("backups")
    parent.mkdir(mode=0o700)
    existing = parent / "old.sql.gz"
    existing.write_bytes(b"stay")

    def fake_backup(*args: str, **kwargs: object) -> bytes:
        if args[1].endswith("backup-db.sh"):
            archive = Path(args[2]) / "case.sql.gz"
            archive.write_bytes(b"synthetic")
            archive.chmod(0o600)
        return b""

    runner = Mock(side_effect=fake_backup)
    monkeypatch.setattr(pre, "run", runner)
    parent.chmod(0o770)
    with pytest.raises(pre.Refusal, match="write permissions"):
        pre.make_backup("fixture", "fixture")
    runner.assert_not_called()
    parent.chmod(0o700)
    archive = pre.make_backup("fixture", "fixture")
    assert archive.parent.resolve().parent == parent.resolve()
    assert archive.parent.stat().st_mode & 0o777 == 0o700
    assert existing.read_bytes() == b"stay"
    assert runner.call_count == 2
    assert runner.call_args.args[-2:] == ("--check", str(archive))
    for command in runner.call_args_list:
        env = command.kwargs["env"]
        assert env["BACKUP_RETENTION"] == "0"
        assert env["REQUIRE_CONTAINER"] == "1"
        assert env["POSTGRES_CONTAINER"] == "alchymine-db"


def test_postgres_has_no_external_network_and_is_removed_on_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cid = "b" * 64
    command = Mock(side_effect=[cid.encode(), b"", b""])
    monkeypatch.setattr(pre, "docker", command)
    monkeypatch.setattr(pre, "inspect", lambda *_: "sha256:" + "a" * 64)
    with pytest.raises(RuntimeError, match="restore failed"):
        with pre.isolated_postgres("fixture") as (name, identity):
            assert name.startswith("alchymine-drill-")
            assert identity == cid
            raise RuntimeError("restore failed")
    args = command.call_args_list[0].args
    assert {"--network=none", "--log-driver=none", "--rm", "--pull=never"}.issubset(args)
    assert not {"--volume", "--mount", "-v", "-p", "--publish"}.intersection(args)
    assert command.call_args_list[-1] == call("stop", "--timeout", "30", cid)


def test_no_writes_or_migrations_can_target_production(monkeypatch: pytest.MonkeyPatch) -> None:
    for container, db in (("alchymine-db", "restore_fixture"), ("alchymine-drill-1", "alchymine")):
        with pytest.raises(pre.Refusal):
            pre.query(container, "fixture", db, "test", readonly=False)
    with pytest.raises(pre.Refusal):
        pre.migrate_clone("0" * 64, "fixture", "alchymine")
    command = Mock(return_value=b"0019\n24\n")
    monkeypatch.setattr(pre, "docker", command)
    assert pre.schema("alchymine-db", "fixture", "alchymine") == ("0019", 24)
    assert "default_transaction_read_only=on" in " ".join(command.call_args.args)
    monkeypatch.setattr(pre, "inspect", lambda *_: "sha256:" + "a" * 64)
    pre.migrate_clone("b" * 64, "fixture", "restore_" + "a" * 16)
    args = command.call_args.args
    assert "--network=container:" + "b" * 64 in args
    assert "--read-only" in args and "--env-file" not in args
    assert all(x.endswith(",readonly") for x in args if x.startswith("type=bind"))
    assert "DATABASE_URL=postgresql+asyncpg://fixture@127.0.0.1:5432/restore_" + "a" * 16 in args


def test_prepare_requires_a_successful_rehearsal(monkeypatch: pytest.MonkeyPatch) -> None:
    pre.ENV_FILE.write_bytes(b"JWT_SECRET_KEY=private")
    prepare = Mock()
    rehearsal = Mock(side_effect=pre.Refusal("restore failed"))
    for name, obj in {
        "health": Mock(),
        "check_mounts": Mock(return_value=True),
        "inspect": Mock(return_value=pre.LEGACY_API),
        "live_database": Mock(return_value=("role", "db", ("0019", 24))),
        "verify_settings": Mock(),
        "compose_settings_from_bytes": Mock(return_value=settings()),
        "prepare_legacy": prepare,
        "rehearse": rehearsal,
        "backup_probe": Mock(),
    }.items():
        monkeypatch.setattr(pre, name, obj)
    with pytest.raises(pre.Refusal, match="Prepare the legacy"):
        pre.main("inspect")
    rehearsal.assert_not_called()
    with pytest.raises(pre.Refusal, match="restore failed"):
        pre.main("prepare-legacy")
    prepare.assert_not_called()
    rehearsal.assert_called_once_with("role", "db", ("0019", 24))
    assert pre.ENV_FILE.read_bytes() == b"JWT_SECRET_KEY=private"


def test_refuse_configuration_change_during_drill(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(pre, "inspect", Mock(return_value=pre.LEGACY_API))
    pre.ENV_FILE.write_bytes(b"owner override")
    with pytest.raises(pre.Refusal, match="configuration changed"):
        pre.prepare_legacy(b"prior", b"replacement", False, {})
    assert pre.ENV_FILE.read_bytes() == b"owner override"


def test_no_restart_for_current_mounts(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(pre, "inspect", Mock(return_value=pre.LEGACY_API))
    monkeypatch.setattr(pre, "check_mounts", Mock(return_value=False))
    monkeypatch.setattr(pre, "compose_settings", Mock(return_value=settings()))
    original = b"JWT_SECRET_KEY=unchanged\n"
    pre.ENV_FILE.write_bytes(original)
    pre.prepare_legacy(original, pre.candidate(original, True), False, settings())
    assert pre.ENV_FILE.read_bytes().startswith(original)
    if os.name == "posix":
        assert pre.ENV_FILE.stat().st_mode & 0o777 == 0o600


def test_only_nginx_recreated_after_checking_new_mounts(monkeypatch: pytest.MonkeyPatch) -> None:
    cmd = ["compose", "-p", "case"]
    docker = Mock()
    monkeypatch.setattr(pre, "docker", docker)
    monkeypatch.setattr(pre, "legacy_proxy_command", Mock(return_value=cmd))
    monkeypatch.setattr(pre, "inspect", Mock(side_effect=[pre.LEGACY_API, "current", "current"]))
    monkeypatch.setattr(pre, "check_mounts", Mock(side_effect=[True, True, False]))
    pre.ENV_FILE.write_bytes(b"unchanged")
    pre.prepare_legacy(b"unchanged", b"unchanged", True, {})
    assert docker.call_args_list[0].args == (
        *cmd,
        "run",
        "--rm",
        "--no-deps",
        "--pull",
        "never",
        "-T",
        "nginx",
        "nginx",
        "-t",
    )
    up = docker.call_args_list[1].args
    assert up[-1] == "nginx" and {"--no-deps", "--no-build", "--force-recreate", "--wait"}.issubset(
        up
    )
    assert all(c.kwargs["env"] == {"DEPLOY_VERSION": "0.26.2"} for c in docker.call_args_list)


def test_failed_proxy_syntax_check_leaves_serving_container_alone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    docker = Mock(side_effect=subprocess.CalledProcessError(1, "proxy validation"))
    monkeypatch.setattr(pre, "docker", docker)
    monkeypatch.setattr(pre, "legacy_proxy_command", Mock(return_value=["compose"]))
    monkeypatch.setattr(pre, "inspect", Mock(return_value="current"))
    with pytest.raises(subprocess.CalledProcessError):
        pre.refresh_proxy()
    assert docker.call_count == 1
    assert docker.call_args.args[-1] == "-t"


def test_legacy_proxy_refuses_altered_compose_file(monkeypatch: pytest.MonkeyPatch) -> None:
    labels = {"com.docker.compose.project": "test", "com.docker.compose.service": "nginx"}
    monkeypatch.setattr(pre, "inspect", Mock(return_value=json.dumps(labels)))
    Path("infrastructure").mkdir()
    Path("infrastructure/docker-compose.yml").write_text("services: {}")
    with pytest.raises(pre.Refusal, match="Compose files differ"):
        pre.legacy_proxy_command()


def test_different_mounted_bytes_block_a_restart(monkeypatch: pytest.MonkeyPatch) -> None:
    src = Path("infrastructure/nginx/nginx.conf")
    src.parent.mkdir(parents=True)
    src.write_bytes(b"host copy")
    mounts = [
        {
            "Type": "bind",
            "RW": False,
            "Destination": "/etc/nginx/nginx.conf",
            "Source": str(src.absolute()),
        }
    ]
    monkeypatch.setattr(pre, "inspect", Mock(return_value=json.dumps(mounts)))
    docker = Mock(return_value=b"distinct private bytes")
    monkeypatch.setattr(pre, "docker", docker)
    with pytest.raises(pre.Refusal, match="files differ") as error:
        pre.check_mounts()
    assert "private" not in str(error.value)
    docker.assert_called_once_with("exec", "alchymine-nginx", "cat", "/etc/nginx/nginx.conf")


def test_cli_failures_never_print_commands_or_private_output(tmp_path: Path) -> None:
    path = pre.SCRIPTS / "release_preflight.py"
    marker = "synthetic-private-value"
    # Force docker ps to fail after reading the mode. No production tools can run.
    env = {"PATH": str(tmp_path), "HOME": str(tmp_path)}
    if os.name == "nt":
        env["SYSTEMROOT"] = os.environ["SYSTEMROOT"]
    pre.ENV_FILE.write_text(marker)
    pre.ENV_FILE.chmod(0o600)
    result = subprocess.run(  # noqa: S603 - isolated interpreter with an empty tool path
        [sys.executable, "-I", str(path), "inspect"],
        env=env,
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert result.returncode != 0
    assert marker not in result.stdout + result.stderr
    assert "Traceback" not in result.stderr
