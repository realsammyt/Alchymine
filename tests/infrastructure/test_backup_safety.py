"""Exercise copies of the backup and restore-drill scripts against fake tools.

Every database and container command is a fake in a temp dir that shadows the
real one on PATH, the environment is replaced (no real PG*/DOCKER_* settings
leak in), and DOCKER_HOST points at a socket that does not exist.
"""

from __future__ import annotations

import gzip
import hashlib
import os
import re
import shutil
import stat
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "infrastructure" / "scripts"
FAKED = ("docker", "pg_dump", "pg_restore", "psql", "dropdb", "createdb")
ARCHIVE = b"PGDMP fake archive\n" + b"\0" * 200_000  # > a pipe buffer once decompressed
FAKE = r"""#!/bin/bash
tool=${0##*/}
printf '%s %s\n' "$tool" "$*" >> "$WORK/calls"
case "$tool" in
  docker)
    case "$1" in
      ps) for name in $FAKE_CONTAINERS; do echo "$name"; done ;;
      exec) shift; [ "$1" = -i ] && shift; shift; exec "$@" ;;
      *) exit 99 ;;
    esac ;;
  pg_dump)
    [ "$FAIL_AT" = dump ] && { printf 'PGDMP partial'; exit 1; }
    [ "$FAIL_AT" = garbage ] && { printf 'not an archive'; exit 0; }
    printf 'PGDMP fake archive\n'; head -c 200000 /dev/zero ;;
  pg_restore)
    if [[ " $* " == *" --list "* ]]; then
      IFS= read -r first; [ "$first" = "PGDMP fake archive" ] || exit 1
      printf ';\n; Archive created by fake\n3; 0 16385 TABLE DATA public users alchymine\n'
      exit 0  # like the real one: stops reading after the table of contents
    fi
    cat > /dev/null
    if [ "$FAIL_AT" = restore ]; then
      echo 'pg_restore: error: COPY users, line 1: "private-row-value"' >&2; exit 1
    fi ;;
  psql)
    sql=""
    while [ $# -gt 0 ]; do [ "$1" = -c ] && { sql=$2; shift; }; shift; done
    case "$sql" in
      "CREATE DATABASE "*)
        name=${sql#*\"}; name=${name%%\"*}
        mkdir "$WORK/dbs/$name" 2>/dev/null || { echo "ERROR: database exists" >&2; exit 1; } ;;
      *pg_tables*) echo "${FAKE_TABLES-3}" ;;
      *to_regclass*) echo t ;;
      *alembic_version*) echo 0019_test ;;
      *) exit 98 ;;
    esac ;;
  *) exit 97 ;;
esac
"""
LIVE_DB_FLAGS = re.compile(r"-d alchymine(\s|$)")


class ScriptText(unittest.TestCase):
    def test_no_destructive_or_unsafe_constructs(self) -> None:
        for name in ("backup-db.sh", "restore-db.sh"):
            text = (SCRIPTS / name).read_text(encoding="utf-8")
            code = "\n".join(
                line for line in text.splitlines() if not line.lstrip().startswith("#")
            )
            with self.subTest(script=name):
                self.assertNotIn("\r", text)
                self.assertIn("set -euo pipefail", code)
                self.assertIn("umask 077", code)
                self.assertIsNone(re.search(r"(?i)\bDROP\s+(DATABASE|TABLE|SCHEMA)\b", code))
                self.assertIsNone(re.search(r"(?m)^\s*(source|\.)\s", code))
                for forbidden in ("eval ", "--clean", "|| true", "read -p", "PGPASSWORD"):
                    self.assertNotIn(forbidden, code)


@unittest.skipUnless(
    os.name == "posix" and shutil.which("bash") and shutil.which("gzip"),
    "Backup scripts need Linux Bash and gzip",
)
class BackupScripts(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)
        self.scripts = self.work / "infrastructure" / "scripts"
        self.scripts.mkdir(parents=True)
        for name in ("backup-db.sh", "restore-db.sh"):
            shutil.copy(SCRIPTS / name, self.scripts / name)
        bin_dir = self.work / "bin"
        bin_dir.mkdir()
        (bin_dir / "fake").write_text(FAKE, encoding="utf-8")
        (bin_dir / "fake").chmod(0o755)
        for tool in FAKED:
            (bin_dir / tool).symlink_to(bin_dir / "fake")
        for sub in ("dbs", "tmp"):
            (self.work / sub).mkdir()
        self.backups = self.work / "backups"
        self.env = {
            "PATH": f"{bin_dir}:/usr/bin:/bin",
            "WORK": str(self.work),
            "HOME": str(self.work),
            "TMPDIR": str(self.work / "tmp"),
            "LC_ALL": "C",
            "DOCKER_HOST": "unix:///nonexistent/docker.sock",
            "PGHOST": "db.invalid",
            "PGPASSFILE": "/nonexistent",
            "POSTGRES_HOST": "db.invalid",
        }
        for tool in FAKED:  # guard: never reach a real client
            self.assertEqual(shutil.which(tool, path=self.env["PATH"]), str(bin_dir / tool))

    def run_script(self, name: str, *args: str, **env: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(  # noqa: S603 - fixed script copy, fake tools only
            ["bash", str(self.scripts / name), *args],  # noqa: S607
            env={**self.env, **env},
            capture_output=True,
            text=True,
            timeout=60,
            stdin=subprocess.DEVNULL,
        )

    def calls(self) -> str:
        path = self.work / "calls"
        return path.read_text(encoding="utf-8") if path.exists() else ""

    def old_file(self, name: str) -> Path:
        self.backups.mkdir(exist_ok=True)
        path = self.backups / name
        path.write_bytes(gzip.compress(ARCHIVE))
        old = time.time() - 40 * 86400
        os.utime(path, (old, old))
        return path

    def archive(self, data: bytes | None = None) -> Path:
        path = self.work / "alchymine_20261201_030000.sql.gz"
        path.write_bytes(gzip.compress(ARCHIVE) if data is None else data)
        path.chmod(0o600)
        return path

    # ── backup-db.sh ────────────────────────────────────────────────────────

    def test_backup_writes_one_verified_owner_only_archive(self) -> None:
        result = self.run_script("backup-db.sh", str(self.backups))
        self.assertEqual(result.returncode, 0, result.stderr)
        files = [p.name for p in self.backups.iterdir()]
        self.assertEqual(len(files), 1, files)
        self.assertRegex(files[0], r"^alchymine_\d{8}_\d{6}\.sql\.gz$")
        archive = self.backups / files[0]
        self.assertEqual(stat.S_IMODE(archive.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(self.backups.stat().st_mode), 0o700)
        self.assertEqual(gzip.decompress(archive.read_bytes()), ARCHIVE)
        calls = self.calls()
        self.assertIn(
            "pg_dump -h db.invalid -p 5432 -U alchymine -d alchymine "
            "--format=custom --no-owner --no-privileges",
            calls,
        )
        self.assertIn("pg_restore --list", calls)

    def test_default_directory_is_unchanged(self) -> None:
        result = self.run_script("backup-db.sh")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(list((self.work / "infrastructure" / "backups").iterdir())), 1)

    def test_failed_or_unverifiable_dump_leaves_nothing_and_prunes_nothing(self) -> None:
        old = self.old_file("alchymine_20200101_000000.sql.gz")
        for failure in ("dump", "garbage"):
            with self.subTest(failure=failure):
                result = self.run_script("backup-db.sh", str(self.backups), FAIL_AT=failure)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(list(self.backups.iterdir()), [old])

    def test_retention_prunes_only_old_backups_of_this_database(self) -> None:
        mine = self.old_file("alchymine_20200101_000000.sql.gz")
        kept = [self.old_file("other_20200101_000000.sql.gz"), self.old_file("notes.txt")]
        result = self.run_script("backup-db.sh", str(self.backups), BACKUP_RETENTION="0")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(mine.exists())
        time.sleep(1)  # next timestamp
        result = self.run_script("backup-db.sh", str(self.backups))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Removed 1 old backup(s).", result.stdout)
        self.assertFalse(mine.exists())
        self.assertTrue(all(path.exists() for path in kept))
        self.assertEqual(len(list(self.backups.glob("alchymine_*.sql.gz"))), 2)

    def test_dry_run_dumps_writes_and_deletes_nothing(self) -> None:
        old = self.old_file("alchymine_20200101_000000.sql.gz")
        result = self.run_script("backup-db.sh", "--dry-run", str(self.backups))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Would remove 1 backup(s)", result.stdout)
        self.assertEqual(list(self.backups.iterdir()), [old])
        self.assertNotIn("pg_dump", self.calls())

    def test_container_mode_needs_the_exact_container_name(self) -> None:
        self.run_script("backup-db.sh", str(self.backups), FAKE_CONTAINERS="alchymine-db-old")
        self.assertNotIn("docker exec", self.calls())
        time.sleep(1)
        result = self.run_script("backup-db.sh", str(self.backups), FAKE_CONTAINERS="alchymine-db")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("docker exec -i alchymine-db pg_dump -U alchymine -d alchymine", self.calls())

    def test_required_container_never_falls_back_to_local_database(self) -> None:
        archive = str(self.archive(ARCHIVE))
        for name, args in (
            ("backup-db.sh", (str(self.backups),)),
            ("restore-db.sh", (archive, "restore_drill")),
        ):
            with self.subTest(name=name):
                result = self.run_script(
                    name, *args, REQUIRE_CONTAINER="1", FAKE_CONTAINERS="other-db"
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("No fallback", result.stderr)
                for tool in ("psql", "pg_dump", "pg_restore"):
                    self.assertNotIn(tool, self.calls())

    def test_bad_settings_are_rejected_before_any_tool_runs(self) -> None:
        for env in (
            {"POSTGRES_DB": "x;rm -rf ~"},
            {"POSTGRES_DB": "*"},
            {"POSTGRES_USER": "-oops"},
            {"POSTGRES_HOST": "db host"},
            {"POSTGRES_PORT": "54a"},
            {"POSTGRES_CONTAINER": "../db"},
            {"BACKUP_RETENTION": "30d"},
        ):
            with self.subTest(env=env):
                result = self.run_script("backup-db.sh", str(self.backups), **env)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.calls(), "")
                self.assertFalse(self.backups.exists())

    # ── restore-db.sh ───────────────────────────────────────────────────────

    def test_legacy_and_unsafe_targets_are_refused_untouched(self) -> None:
        archive = str(self.archive())
        for args, env in (
            ([archive], {}),
            ([archive, "alchymine"], {}),
            ([archive, "postgres"], {}),
            ([archive, "restore_"], {}),
            ([archive, "Restore_x"], {}),
            ([archive, 'restore_x"; DROP DATABASE alchymine; --'], {}),
            ([archive, "restore_live"], {"POSTGRES_DB": "restore_live"}),
            ([str(self.work / "missing.sql.gz"), "restore_x"], {}),
            (["--check"], {}),
            ([], {}),
        ):
            with self.subTest(args=args):
                result = self.run_script("restore-db.sh", *args, **env)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.calls(), "")

    def test_bad_archive_stops_before_any_database_contact(self) -> None:
        good = gzip.compress(ARCHIVE)
        for label, data in (
            ("plain", b"PGDMP not gzipped\n"),
            ("not-an-archive", gzip.compress(b"garbage\n")),
            ("truncated", good[: len(good) // 2]),
        ):
            with self.subTest(archive=label):
                result = self.run_script("restore-db.sh", str(self.archive(data)), "restore_x")
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn("psql", self.calls())
                self.assertEqual(list((self.work / "dbs").iterdir()), [])

    def test_check_mode_never_contacts_a_database(self) -> None:
        result = self.run_script("restore-db.sh", "--check", str(self.archive()))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("1 table data entries", result.stdout)
        self.assertIn("pg_restore --list", self.calls())
        self.assertNotIn("psql", self.calls())

    def test_drill_restores_only_into_a_new_database(self) -> None:
        archive = self.archive()
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        result = self.run_script("restore-db.sh", str(archive), "restore_drill1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Public tables:     3", result.stdout)
        self.assertIn("Alembic revision:  0019_test", result.stdout)
        calls = self.calls()
        self.assertIn('CREATE DATABASE "restore_drill1" TEMPLATE template0', calls)
        self.assertIn(
            "pg_restore -h db.invalid -p 5432 -U alchymine -d restore_drill1 "
            "--exit-on-error --single-transaction --no-owner --no-privileges",
            calls,
        )
        self.assertIsNone(LIVE_DB_FLAGS.search(calls))
        self.assertNotIn("dropdb", calls)
        self.assertNotRegex(calls, r"(?i)drop |--clean")
        self.assertEqual(hashlib.sha256(archive.read_bytes()).hexdigest(), digest)
        self.assertEqual(stat.S_IMODE(archive.stat().st_mode), 0o600)

        again = self.run_script("restore-db.sh", str(archive), "restore_drill1")
        self.assertNotEqual(again.returncode, 0)
        self.assertEqual(self.calls().count("pg_restore -h"), 1)

    def test_existing_target_is_never_restored_into(self) -> None:
        (self.work / "dbs" / "restore_taken").mkdir()
        result = self.run_script(
            "restore-db.sh", str(self.archive()), "restore_taken", FAKE_CONTAINERS="alchymine-db"
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("docker exec -i alchymine-db psql -U alchymine -d postgres", self.calls())
        self.assertNotIn("-d restore_taken", self.calls())

    def test_failed_restore_is_reported_without_echoing_rows(self) -> None:
        result = self.run_script(
            "restore-db.sh", str(self.archive()), "restore_x", FAIL_AT="restore"
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("private-row-value", result.stdout + result.stderr)
        (log,) = (self.work / "tmp").iterdir()
        self.assertEqual(stat.S_IMODE(log.stat().st_mode), 0o600)
        self.assertIn("private-row-value", log.read_text(encoding="utf-8"))

    def test_empty_restore_fails(self) -> None:
        result = self.run_script("restore-db.sh", str(self.archive()), "restore_x", FAKE_TABLES="0")
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("drill passed", result.stdout)


if __name__ == "__main__":
    unittest.main()
