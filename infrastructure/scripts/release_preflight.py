"""Verify a hosted Alchymine upgrade without exposing the archive or credentials.

Run from a separate, reviewed source archive, with the installed app as cwd.
The only writable database used by the rehearsal is a new networkless container.
"""

from __future__ import annotations

import contextlib
import hashlib
import http.client
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
from collections.abc import Iterator
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "infrastructure/scripts"
SITE = "https://alchymine.com"
SENDER = "noreply@alchymine.com"
LEGACY_API = "ghcr.io/realsammyt/alchymine-api:0.26.2"
ENV_FILE = Path(".env.production")
PHASE = "startup"


class Refusal(Exception):
    """Fixed operator messages only. Never pass command output to this exception."""


def require(condition: object, message: str) -> None:
    if not condition:
        raise Refusal(message)


def phase(name: str) -> None:
    global PHASE
    PHASE = name
    print(f"Checking {name}", flush=True)


def run(
    *args: str, data: bytes = b"", env: dict[str, str] | None = None, timeout: int = 60
) -> bytes:
    # Rendered Compose settings, docker inspect, SQL errors and even the text of a
    # failed command can contain private data. Nothing here inherits the log stream.
    clean = {key: os.environ[key] for key in ("PATH", "HOME") if key in os.environ}
    return subprocess.run(  # noqa: S603 - fixed operator commands without shell execution
        args,
        input=data,
        capture_output=True,
        check=True,
        timeout=timeout,
        env={**clean, **(env or {})},
    ).stdout


def docker(
    *args: str, data: bytes = b"", env: dict[str, str] | None = None, timeout: int = 60
) -> bytes:
    return run("docker", *args, data=data, env=env, timeout=timeout)


def inspect(service: str, field: str) -> str:
    return docker("inspect", "--format", field, "alchymine-" + service).decode().strip()


def active_env(service: str) -> dict[str, str]:
    entries = json.loads(inspect(service, "{{json .Config.Env}}"))
    return dict(item.split("=", 1) for item in entries if "=" in item)


def compose_settings(path: Path) -> dict:
    layers: list[str] = []
    for name in ("docker-compose.yml", "docker-compose.prod.yml", "docker-compose.deploy.yml"):
        layers.extend(("-f", str(ROOT / "infrastructure" / name)))
    raw = docker(
        "compose",
        "--env-file",
        str(path.resolve()),
        *layers,
        "config",
        "--format",
        "json",
        env={"DEPLOY_VERSION": "0.0.0"},
    )
    return json.loads(raw)["services"]


def verify_sender(api: dict) -> None:
    sender = api.get("EMAIL_FROM", "")
    require(
        re.fullmatch(r"[^<>\s@]+@alchymine\.com", sender), "Check the production sender domain."
    )
    key = api.get("RESEND_API_KEY", "")
    require(key.startswith("re_") and key.strip() == key, "Check the Resend key.")
    # A direct GET to one fixed provider. Never forward this credential on redirects.
    with contextlib.closing(http.client.HTTPSConnection("api.resend.com", timeout=12)) as conn:
        conn.request(
            "GET",
            "/domains?limit=100",
            headers={
                "Authorization": "Bearer " + key,
                "User-Agent": "Alchymine-Release-Preflight",
            },
        )
        response = conn.getresponse()
        require(response.status == 200, "Resend domain status unavailable. Check key permissions.")
        domains = json.loads(response.read(512_000))["data"]
    require(
        any(d.get("name") == "alchymine.com" and d.get("status") == "verified" for d in domains),
        "The production sender domain is not verified.",
    )


def candidate(original: bytes, legacy: bool) -> bytes:
    """Backfill only the old installation's missing site defaults and obsolete sender."""
    if not legacy:
        return original
    lines = original.decode().splitlines(keepends=True)
    defaults = {
        "DOMAIN": "alchymine.com",
        "FRONTEND_URL": SITE,
        "NEXT_PUBLIC_SITE_URL": SITE,
        "EMAIL_FROM": SENDER,
    }
    changes = []
    for name, default in defaults.items():
        matches = [
            i
            for i, line in enumerate(lines)
            if re.match(rf"^\s*(?:export\s+)?{name}(?:\s|=|:|$)", line)
        ]
        require(len(matches) <= 1, "Resolve repeated launch settings privately.")
        if not matches:
            changes.append(f"{name}={default}\n")
            continue
        i = matches[0]
        line = lines[i].rstrip("\r\n")
        if name == "EMAIL_FROM" and line in ("EMAIL_FROM=", "EMAIL_FROM=noreply@alchymine.app"):
            lines[i] = f"EMAIL_FROM={default}\n"
        elif name != "EMAIL_FROM":
            require(line == f"{name}={default}", "The configured URL differs from the release.")
    result = "".join(lines)
    if changes and not result.endswith("\n"):
        result += "\n"
    return (result + "".join(changes)).encode()


def verify_settings(services: dict) -> None:
    api = services["api"]["environment"]
    require(
        api["FRONTEND_URL"] == SITE and api["ENVIRONMENT"] == "production",
        "Check the site URL and environment.",
    )
    origins = {s.strip().strip('"') for s in api["ALLOWED_ORIGINS"].strip("[]").split(",")}
    require(
        SITE in origins and origins <= {SITE, "https://www.alchymine.com"},
        "Review allowed origins.",
    )
    require(
        api["BLUEPRINT_SANDBOX_ENABLED"] == "false"
        and not api.get("STRIPE_TEST_SECRET_KEY")
        and not api.get("STRIPE_TEST_WEBHOOK_SECRET"),
        "Checkout must stay off.",
    )
    for service in ("api", "worker"):
        active = active_env(service)
        expected = services[service]["environment"]
        for key in (
            "ALCHYMINE_ENCRYPTION_KEY",
            "JWT_SECRET_KEY",
            "DATABASE_URL",
            "CELERY_BROKER_URL",
        ):
            require(
                api.get(key) and api[key] == active.get(key) == expected.get(key),
                f"Preserve {key} across the running and candidate API and worker.",
            )
    if not (api.get("FEEDBACK_NOTIFY_EMAIL") or api.get("ADMIN_EMAIL")):
        print("Review feedback in the admin dashboard. No notification mailbox set.")
    phase("Resend sender domain")
    verify_sender(api)


def check_mounts() -> bool:
    """A stale inode may be rebound only when the two copies are byte-identical."""
    stale = False
    mounts = json.loads(inspect("nginx", "{{json .Mounts}}"))
    for name, target in (
        ("nginx.conf", "/etc/nginx/nginx.conf"),
        ("ssl-params.conf", "/etc/nginx/conf.d/ssl-params.conf"),
    ):
        src = Path("infrastructure/nginx") / name
        require(
            src.is_file()
            and not src.is_symlink()
            and any(
                m["Type"] == "bind"
                and not m["RW"]
                and m["Destination"] == target
                and m["Source"] == str(src.absolute())
                for m in mounts
            ),
            "Unexpected nginx mount. Inspect it manually.",
        )
        actual = docker("exec", "alchymine-nginx", "cat", target)
        require(
            src.read_bytes() == actual,
            "The active and installed nginx files differ. Stop for review.",
        )
        stat = src.stat()
        mounted = docker("exec", "alchymine-nginx", "stat", "-c", "%d:%i", target).decode().strip()
        stale |= mounted != f"{stat.st_dev}:{stat.st_ino}"
    docker("exec", "alchymine-nginx", "nginx", "-t")
    return stale


def query(container: str, role: str, db: str, sql: str, *, readonly: bool = True) -> bytes:
    flags = "-c statement_timeout=15000"
    if readonly:
        flags += " -c default_transaction_read_only=on"
    else:
        require(
            container.startswith("alchymine-drill-") and db.startswith("restore_"),
            "A write was attempted outside the drill.",
        )
    return docker(
        "exec",
        "-i",
        "-e",
        "PGOPTIONS=" + flags,
        container,
        "psql",
        "-XqAt",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        role,
        "-d",
        db,
        data=sql.encode(),
    ).strip()


def schema(container: str, role: str, db: str) -> tuple[str, int]:
    revision, count = (
        query(
            container,
            role,
            db,
            """
        SELECT version_num FROM alembic_version;
        SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname='public';
    """,
        )
        .decode()
        .splitlines()
    )
    require(re.fullmatch(r"[0-9]{4}", revision) and int(count) > 0, "Unknown schema.")
    return revision, int(count)


def live_database() -> tuple[str, str, tuple[str, int]]:
    active = active_env("db")
    role, db = active["POSTGRES_USER"], active["POSTGRES_DB"]
    require(
        all(re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,62}", x) for x in (role, db)),
        "Review the PostgreSQL identifiers.",
    )
    source = schema("alchymine-db", role, db)
    print(f"Live revision {source[0]}, {source[1]} tables.")
    require(
        source[0] in {"0019", "0020", "0021", "0022", "0023"},
        "Unexpected baseline. Review the migration history.",
    )
    counts = query(
        "alchymine-db",
        role,
        db,
        """
        SELECT count(*) FROM (SELECT user_id, practice_log_id FROM integration_entries
          WHERE practice_log_id IS NOT NULL GROUP BY user_id, practice_log_id HAVING count(*) > 1) d;
        SELECT count(*) FROM reports WHERE status IN ('pending','generating');
        SELECT pg_database_size(current_database());
    """,
    ).splitlines()
    duplicates, inflight, size = map(int, counts)
    require(not duplicates, "Resolve duplicate completions without dropping reflections.")
    print(f"No duplicate completions. Reports pending or generating: {inflight}.")
    require(shutil.disk_usage(".").free > 3 * size + 2**31, "Insufficient backup space.")
    require(
        shutil.disk_usage("/var/lib/docker").free > 3 * size + 2**32, "Insufficient Docker space."
    )
    return role, db, source


def make_backup(role: str, db: str) -> Path:
    # Never prune backups. Never let the fallback to host PostgreSQL tools select a database.
    base = Path("backups")
    base.mkdir(mode=0o700, exist_ok=True)
    require(
        not base.is_symlink()
        and base.stat().st_uid == os.getuid()
        and not base.stat().st_mode & 0o022,
        "Review the backup directory ownership and write permissions.",
    )
    folder = Path(tempfile.mkdtemp(prefix="release-", dir=base))
    env = {
        "POSTGRES_USER": role,
        "POSTGRES_DB": db,
        "BACKUP_RETENTION": "0",
        "POSTGRES_CONTAINER": "alchymine-db",
        "REQUIRE_CONTAINER": "1",
    }
    run("bash", str(SCRIPTS / "backup-db.sh"), str(folder), env=env, timeout=360)
    (archive,) = folder.glob("*.sql.gz")
    require(
        archive.is_file() and not archive.is_symlink() and archive.stat().st_mode & 0o777 == 0o600,
        "Check archive permissions.",
    )
    run("bash", str(SCRIPTS / "restore-db.sh"), "--check", str(archive), env=env, timeout=120)
    print(f"Protected backup retained under backups/{folder.name}/, archive verified.", flush=True)
    return archive


@contextlib.contextmanager
def isolated_postgres(role: str) -> Iterator[tuple[str, str]]:
    image = inspect("db", "{{.Image}}")
    require(re.fullmatch("sha256:[a-f0-9]{64}", image), "Check the running PostgreSQL image.")
    name = "alchymine-drill-" + secrets.token_hex(8)
    cid = (
        docker(
            "run",
            "--detach",
            "--rm",
            "--pull=never",
            "--name",
            name,
            "--network=none",
            "--log-driver=none",
            "--memory=384m",
            "--cpus=0.5",
            "--no-healthcheck",
            "-e",
            "POSTGRES_USER=" + role,
            "-e",
            "POSTGRES_DB=postgres",
            "-e",
            "POSTGRES_HOST_AUTH_METHOD=trust",
            image,
        )
        .decode()
        .strip()
    )
    require(re.fullmatch("[0-9a-f]{64}", cid), "Check the drill container.")
    try:
        for _ in range(60):
            try:
                docker(
                    "exec", cid, "pg_isready", "-q", "-h", "127.0.0.1", "-U", role, "-d", "postgres"
                )
                break
            except subprocess.CalledProcessError:
                time.sleep(1)
        else:
            raise Refusal("The drill database did not start.")
        yield name, cid
    finally:
        # Exact ID returned by our own run. --rm retires only the disposable anonymous volume.
        docker("stop", "--timeout", "30", cid)


def migrate_clone(cid: str, role: str, db: str) -> None:
    require(
        re.fullmatch("[0-9a-f]{64}", cid) and re.fullmatch("restore_[0-9a-f]{16}", db),
        "Invalid isolated migration destination.",
    )
    image = inspect("api", "{{.Image}}")
    require(re.fullmatch("sha256:[a-f0-9]{64}", image), "Check the running API image.")
    # Use the installed Python runtime with this exact revision's source mounted read-only.
    # Only the drill's loopback interface exists. No application env file is mounted.
    docker(
        "run",
        "--rm",
        "--pull=never",
        "--network=container:" + cid,
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--no-healthcheck",
        "--memory=384m",
        "--cpus=0.5",
        "--log-driver=none",
        "--mount",
        f"type=bind,source={ROOT}/alchymine,target=/app/alchymine,readonly",
        "--mount",
        f"type=bind,source={ROOT}/alembic.ini,target=/app/alembic.ini,readonly",
        "-e",
        f"DATABASE_URL=postgresql+asyncpg://{role}@127.0.0.1:5432/{db}",
        image,
        "alembic",
        "upgrade",
        "head",
        timeout=240,
    )


def rehearse(role: str, db: str, source: tuple[str, int]) -> None:
    phase("protected backup")
    archive = make_backup(role, db)
    phase("isolated restore")
    target = "restore_" + secrets.token_hex(8)
    with isolated_postgres(role) as (name, cid):
        with tempfile.TemporaryDirectory() as logs:
            run(
                "bash",
                str(SCRIPTS / "restore-db.sh"),
                str(archive),
                target,
                env={
                    "POSTGRES_CONTAINER": name,
                    "POSTGRES_USER": role,
                    "POSTGRES_DB": db,
                    "TMPDIR": logs,
                    "REQUIRE_CONTAINER": "1",
                },
                timeout=360,
            )
        require(schema(name, role, target) == source, "Restored revision or table count differs.")
        phase("migration and key continuity on the restored copy")
        # The separately held key never leaves its storage location. Only the
        # sealed public test phrase goes through the restored, disposable DB.
        token = backup_probe()
        query(
            name,
            role,
            target,
            "CREATE SCHEMA release_probe; CREATE TABLE release_probe.marker (value text); "
            "COPY release_probe.marker FROM STDIN;\n" + token.decode() + "\n\\.\n",
            readonly=False,
        )
        migrate_clone(cid, role, target)
        restored = schema(name, role, target)
        require(restored[0] == "0023", "Review the candidate revision.")
        marker = query(name, role, target, "SELECT value FROM release_probe.marker;")
        docker(
            "exec",
            "-i",
            "alchymine-worker",
            "python",
            "-c",
            "import os,sys; from cryptography.fernet import Fernet; "
            "v=Fernet(os.environ['ALCHYMINE_ENCRYPTION_KEY']).decrypt(sys.stdin.buffer.read()); "
            "sys.exit(v!=b'release probe')",
            data=marker,
        )
    require(schema("alchymine-db", role, db) == source, "The live schema changed during rehearsal.")
    print("Restore, migration to 0023 and key round trip passed. Live schema unchanged.")


def backup_probe() -> bytes:
    probe = os.environ.get("RELEASE_BACKUP_PROBE", "").encode("ascii")
    require(
        re.fullmatch(rb"gAAAA[A-Za-z0-9_-]{93}==", probe),
        "Supply the Fernet test marker from the separately stored encryption key.",
    )
    return probe


def check_certificate(cert: bytes) -> None:
    # OpenSSL 3.0 exits after -checkend, even when -checkhost is also supplied.
    # A name mismatch alone can exit zero, so require its affirmative result.
    try:
        run("openssl", "x509", "-noout", "-checkend", "0", data=cert)
    except subprocess.CalledProcessError:
        raise Refusal("The TLS certificate is expired or could not be read.") from None
    mismatch = "Could not confirm the TLS certificate covers alchymine.com."
    try:
        result = run("openssl", "x509", "-noout", "-checkhost", "alchymine.com", data=cert)
    except subprocess.CalledProcessError:
        raise Refusal(mismatch) from None
    require(result.strip() == b"Hostname alchymine.com does match certificate", mismatch)


def health() -> None:
    phase("installation, resources and services")
    require(
        ENV_FILE.is_file()
        and not ENV_FILE.is_symlink()
        and ENV_FILE.stat().st_uid == os.getuid()
        and ENV_FILE.stat().st_mode & 0o777 == 0o600,
        "Check ownership and mode 0600 of the environment file.",
    )
    require(
        not Path("infrastructure/nginx/nginx.conf.deploy-bak").exists(),
        "Recover the prior release before checking a new one.",
    )
    running = docker("ps", "-a", "--format", "{{.Names}}").splitlines()
    require(
        not {b"alchymine-api-tmp", b"alchymine-web-tmp"}.intersection(running),
        "A cutover is incomplete.",
    )
    available = sum(
        int(line.split()[1])
        for line in Path("/proc/meminfo").read_text().splitlines()
        if line.startswith(("MemAvailable:", "SwapFree:"))
    )
    require(available >= 1572864, "Less than 1.5 GiB of available memory and free swap.")
    for service in ("api", "web", "worker", "db", "redis", "nginx"):
        require(
            inspect(service, "{{.State.Health.Status}}") == "healthy", f"Check {service} health."
        )
    require(
        b"--pull" in docker("compose", "run", "--help")
        and b"--wait-timeout" in docker("compose", "up", "--help"),
        "Check Docker Compose support.",
    )
    cert = docker(
        "exec", "alchymine-nginx", "cat", "/etc/letsencrypt/live/alchymine.com/fullchain.pem"
    )
    check_certificate(cert)
    phase("broker headroom")
    report = docker(
        "exec",
        "-i",
        "alchymine-api",
        "python",
        "-",
        data=b"""
import os
from redis import Redis
with Redis.from_url(os.environ['CELERY_BROKER_URL'],socket_timeout=5,socket_connect_timeout=5) as broker:
    info=broker.info('memory')
    print(broker.llen('reports'), broker.llen('celery'), info['used_memory'],
          info['maxmemory'], int(info['maxmemory_policy']=='noeviction'))
""",
    )
    reports, other, used, limit, safe = map(int, report.split())
    print(f"Queued reports: {reports}. Other jobs: {other}.")
    require(limit and 5 * used < 4 * limit, "Check Redis capacity before deployment.")
    if not safe:
        print("Legacy Redis eviction policy detected. Plan the separate broker upgrade.")


def prepare_legacy(original: bytes, updated: bytes, stale: bool, checked: dict) -> None:
    phase("legacy host preparation")
    require(
        inspect("api", "{{.Config.Image}}") == LEGACY_API,
        "Only the 0.26.2 installation can use this step.",
    )
    require(ENV_FILE.read_bytes() == original, "The host configuration changed. Inspect again.")
    require(check_mounts() == stale, "The nginx mounts changed. Inspect again.")
    if original != updated:
        # Preserve the original key material and all unrelated lines.
        with tempfile.TemporaryDirectory(dir=".") as tmp:
            replacement = Path(tmp) / "settings"
            replacement.write_bytes(updated)
            replacement.chmod(0o600)
            require(
                compose_settings(replacement) == checked, "Settings did not render consistently."
            )
            os.replace(replacement, ENV_FILE)
        print("Applied verified sender or missing public URL defaults for the next deployment.")
    if stale:
        refresh_proxy()


# SHA-256 of the three tracked files in v0.26.2 (5e3a98e). A different
# installation needs its own maintenance review before touching nginx.
LEGACY_LAYERS = {
    "docker-compose.yml": "b5be78a2439419333eb34daa6b4d5853c7bf4181ab8c79791c30c80b7193ddfe",
    "docker-compose.prod.yml": "a08c2dfc1e68a99ab168103e4e3c61ec3fb64990c7eec6b2c8727c6d9d3592c2",
    "docker-compose.deploy.yml": "b546d0a9ec76236810eed3aea9d63bf5cb91d8b301f2870ff24d9c6edacef54e",
}


def legacy_proxy_command() -> list[str]:
    labels = json.loads(inspect("nginx", "{{json .Config.Labels}}"))
    project = labels.get("com.docker.compose.project", "")
    require(
        labels.get("com.docker.compose.service") == "nginx"
        and re.fullmatch("[a-z0-9][a-z0-9_-]*", project),
        "Unexpected proxy project.",
    )
    cmd = ["compose", "-p", project, "--env-file", str(ENV_FILE.resolve())]
    for name, digest in LEGACY_LAYERS.items():
        path = Path("infrastructure") / name
        require(
            not path.is_symlink() and hashlib.sha256(path.read_bytes()).hexdigest() == digest,
            "Legacy Compose files differ. Review the proxy manually.",
        )
        cmd.extend(["-f", str(path.absolute())])
    config = json.loads(
        docker(*cmd, "config", "--format", "json", env={"DEPLOY_VERSION": "0.26.2"})
    )
    proxy = config["services"]["nginx"]
    require(
        proxy["container_name"] == "alchymine-nginx"
        and proxy["image"] == "nginx:1.25-alpine"
        and docker("image", "inspect", "--format", "{{.Id}}", proxy["image"]).decode().strip()
        == inspect("nginx", "{{.Image}}"),
        "The existing proxy image must match the local 0.26.2 Compose image.",
    )
    active = json.loads(inspect("nginx", "{{json .Mounts}}"))
    volumes = {m["Destination"]: m["Name"] for m in active if m["Type"] == "volume" and not m["RW"]}
    expected = {
        m["target"]: config["volumes"][m["source"]]["name"]
        for m in proxy["volumes"]
        if m["type"] == "volume"
    }
    require(volumes == expected and len(expected) == 2, "Certificate or challenge volumes differ.")
    networks = json.loads(inspect("nginx", "{{json .NetworkSettings.Networks}}"))
    require(
        set(networks) == {config["networks"][name]["name"] for name in proxy["networks"]},
        "Proxy networks differ.",
    )
    return cmd


def refresh_proxy() -> None:
    # Recreate just the proxy with the existing Compose project. A plain restart
    # can retain a deleted bind source. Test fresh mounts without publishing ports.
    phase("reattaching identical nginx files")
    cmd = legacy_proxy_command()
    env = {"DEPLOY_VERSION": "0.26.2"}
    active = inspect("nginx", "{{.Id}}")
    docker(
        *cmd, "run", "--rm", "--no-deps", "--pull", "never", "-T", "nginx", "nginx", "-t", env=env
    )
    require(
        check_mounts() and inspect("nginx", "{{.Id}}") == active and legacy_proxy_command() == cmd,
        "Configuration changed during the proxy test.",
    )
    docker(
        *cmd,
        "up",
        "-d",
        "--no-deps",
        "--no-build",
        "--pull",
        "never",
        "--force-recreate",
        "--wait",
        "--wait-timeout",
        "90",
        "nginx",
        env=env,
        timeout=135,
    )
    require(not check_mounts(), "Proxy mounts are stale. Review the maintenance instructions.")
    print("The existing proxy image is healthy with current mounts.")


def compose_settings_from_bytes(content: bytes) -> dict:
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "candidate.env"
        path.write_bytes(content)
        return compose_settings(path)


def main(operation: str) -> None:
    require(operation in ("inspect", "rehearse", "prepare-legacy"), "Unknown operation.")
    require(ROOT != Path.cwd(), "Run from a separate reviewed archive.")
    health()
    phase("nginx file identity")
    stale = check_mounts()
    if stale:
        print(
            "Stale nginx bind mounts with identical contents. A brief proxy replacement is required."
        )
    phase("production Compose settings and key continuity")
    legacy = inspect("api", "{{.Config.Image}}") == LEGACY_API
    original = ENV_FILE.read_bytes()
    updated = candidate(original, legacy)
    if updated != original:
        print("Legacy sender or missing site settings require preparation.")
    if operation == "prepare-legacy":
        require(legacy, "Legacy preparation applies only to 0.26.2.")
    checked = compose_settings_from_bytes(updated)
    verify_settings(checked)
    phase("live database in read-only mode")
    role, db, source = live_database()
    if operation != "inspect":
        backup_probe()
        rehearse(role, db, source)
    if operation == "prepare-legacy":
        prepare_legacy(original, updated, stale, checked)
        verify_settings(compose_settings(ENV_FILE))
    else:
        require(not stale and updated == original, "Prepare the legacy host before publishing.")
    print("Preflight passed. Inspection alone does not replace a backup rehearsal.")


if __name__ == "__main__":
    os.umask(0o077)
    try:
        main(sys.argv[1])
    except Refusal as exc:
        print(f"Stopped: {exc}", file=sys.stderr)
        sys.exit(1)
    except Exception:
        # Exceptions may contain values, database rows or commands. Keep Actions private.
        print(f"Stopped during {PHASE}. Check the release guide on the host.", file=sys.stderr)
        sys.exit(1)
