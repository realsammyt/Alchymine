"""Exercise a copy of the rollout with fake containers and no real host paths."""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "infrastructure" / "scripts"
ROLLOUT = SCRIPTS / "deploy-zero-downtime.sh"
FAKE_DOCKER = r"""#!/bin/bash
echo "$*" >> "$WORK/calls"
case "$*" in
  "container inspect "*) [[ $FAIL_AT == interrupted ]] ;;
  "inspect -f "*)
    if [[ $FAIL_AT == offline && $* == *alchymine-web ]]; then echo false; else echo true; fi ;;
  "ps --all --filter "*)
    if [[ $FAIL_AT == daemon ]]; then exit 1; fi
    [[ ! -f $WORK/worker ]] || cat "$WORK/worker" ;;
  "update --restart unless-stopped alchymine-worker")
    [[ -f $WORK/worker ]] ;;
  "stop --timeout 650 alchymine-worker")
    if [[ $FAIL_AT != still_running ]]; then echo exited > "$WORK/worker"; fi ;;
  "compose run --help") [[ $FAIL_AT == plugin ]] || echo --pull ;;
  "compose up --help") echo --wait-timeout ;;
  "compose "*" config --quiet")
    if [[ $FAIL_AT == invalid_compose ]]; then echo secret-marker >&2; exit 1; fi ;;
  "compose "*" api python -c "*)
    if [[ $FAIL_AT == invalid_settings ]]; then echo secret-marker >&2; exit 1; fi ;;
  "exec alchymine-nginx stat "*)
    file=${!#}
    if [[ $FAIL_AT == "detached_${file##*/}" ]]; then
      echo 99999:99999
    else
      stat -c '%d:%i' "$WORK/infrastructure/nginx/${file##*/}"
    fi ;;
  "image inspect "*) [[ $FAIL_AT == revision ]] && echo stale || echo expected ;;
  *"alembic upgrade head"*) [[ $FAIL_AT != migration ]] ;;
  "exec -i alchymine-nginx sh "*)
    cat > "$WORK/candidate"
    [[ $FAIL_AT != certificate ]] ;;
  "exec alchymine-nginx cat /etc/nginx/conf.d/ssl-params.conf")
    cat "$WORK/infrastructure/nginx/ssl-params.conf" ;;
  "exec alchymine-nginx cat "*) cat "$WORK/infrastructure/nginx/nginx.conf" ;;
  "exec alchymine-nginx nginx -t")
    [[ $FAIL_AT != config || ! -e "$WORK/infrastructure/nginx/nginx.conf.deploy-bak" ]] ;;
  "exec alchymine-nginx nginx -s reload") [[ $FAIL_AT != switch ]] ;;
  "exec alchymine-nginx wget "*)
    if grep -q 'Route standby;' "$WORK/infrastructure/nginx/nginx.conf"; then
      echo "  X-Alchymine-Route: standby"
    elif [[ $FAIL_AT == old_route ]]; then
      echo "  X-Alchymine-Route: standby"
    else
      echo "  X-Alchymine-Route: primary"
    fi ;;
  *" --wait-timeout 180 worker") [[ $FAIL_AT != replacement ]] ;;
  "inspect --format="*) echo healthy ;;
  *) exit 0 ;;
esac
"""


class ProductionFiles(unittest.TestCase):
    def test_first_install_does_not_reuse_secrets_or_skip_migrations(self) -> None:
        script = (SCRIPTS / "deploy-digitalocean.sh").read_text(encoding="utf-8")
        self.assertLess(
            script.index("Existing production settings"), script.index("apt-get update")
        )
        self.assertLess(script.index("umask 077"), script.index('cat > "${ENV_FILE}"'))
        self.assertIn("set -o noclobber", script)
        self.assertNotIn("ANTHROPIC_API_KEY:-not set", script)
        self.assertIn("FRONTEND_URL=https://${DOMAIN}", script)
        self.assertLess(script.index("alembic upgrade head"), script.index("--wait-timeout 240"))

    def test_release_keeps_secrets_out_of_commands_and_preserves_rollback_data(self) -> None:
        script = ROLLOUT.read_text(encoding="utf-8")
        for forbidden in ("alembic stamp", 'source "$ENV_FILE"', "PASSWORD}", " prune "):
            self.assertNotIn(
                forbidden,
                "\n".join(line for line in script.splitlines() if not line.strip().startswith("#")),
            )
        for filename in ("deploy-digitalocean.sh", "deploy-zero-downtime.sh", "init-ssl.sh"):
            self.assertNotIn('source "', (SCRIPTS / filename).read_text(encoding="utf-8"))


@unittest.skipUnless(
    os.name == "posix" and shutil.which("bash") and shutil.which("flock"),
    "Rollout requires Linux Bash and flock",
)
class Rollout(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)
        self.script = self.work / "test-rollout.sh"
        content = ROLLOUT.read_text(encoding="utf-8")
        content = content.replace('APP_DIR="/home/alchymine/Alchymine"', 'APP_DIR="$WORK"')
        content = content.replace("/proc/meminfo", '"$WORK/meminfo"')
        self.assertNotIn("/home/alchymine", content)
        self.script.write_text(content, encoding="utf-8")
        self.conf = self.work / "infrastructure" / "nginx" / "nginx.conf"
        self.conf.parent.mkdir(parents=True)
        self.original = (
            "server api:8000;\nserver web:3000;\nadd_header X-Alchymine-Route primary;\n"
        )
        self.conf.write_text(self.original, encoding="utf-8")
        self.ssl = self.conf.with_name("ssl-params.conf")
        self.ssl.write_text("previous\n")
        self.worker = self.work / "worker"
        self.worker.write_text("running\n")
        self.inode = self.conf.stat().st_ino
        for name, source in {
            "docker": FAKE_DOCKER,
            "df": "#!/bin/sh\necho disk\necho test\n",
            "sleep": "#!/bin/sh\nexit 0\n",
        }.items():
            tool = self.work / name
            tool.write_text(source, encoding="utf-8")
            tool.chmod(0o700)

    def deploy(self, failure: str = "", *args: str) -> str:
        (self.work / "meminfo").write_text(
            "MemAvailable: 81234 kB\nSwapFree: 0 kB\n"
            if failure == "memory"
            else "MemAvailable: 712345 kB\nSwapFree: 1200000 kB\n",
            encoding="utf-8",
        )
        # The harness only runs the copied script. Do not inherit the host
        # environment, credentials, Compose context or executable search path.
        result = subprocess.run(  # noqa: S603 - fixed shell and isolated copy of this repo's script
            ["/bin/bash", str(self.script), "1.2.3", *args],
            cwd=self.work,
            env={"WORK": str(self.work), "PATH": f"{self.work}:/bin:/usr/bin", "FAIL_AT": failure},
            text=True,
            capture_output=True,
            timeout=12,
            check=False,
        )
        self.assertEqual(result.returncode == 0, not failure, result.stdout + result.stderr)
        self.output = result.stdout + result.stderr
        return (self.work / "calls").read_text(encoding="utf-8")

    def test_old_worker_cannot_receive_new_messages_after_cutover(self) -> None:
        calls = self.deploy()
        self.assertLess(calls.index("alembic upgrade head"), calls.index("stop --timeout 650"))
        self.assertLess(calls.index("stop --timeout 650"), calls.index("nginx -s reload"))
        self.assertLess(calls.index("--wait-timeout 180 worker"), calls.rindex("nginx -s reload"))
        self.assertNotIn("-pdf:", calls)
        self.assertIn("update --restart unless-stopped alchymine-api-tmp", calls)
        self.assertIn("update --restart unless-stopped alchymine-worker", calls)
        self.assertLess(calls.rindex("nginx -s reload"), calls.rindex("wget -S"))
        self.assertLess(calls.rindex("wget -S"), calls.index("stop --timeout 120"))
        self.assertLess(calls.index("stop --timeout 120"), calls.index("rm alchymine-api-tmp"))
        self.assertNotIn("rm -f", calls)
        self.assertEqual(self.conf.read_text(), self.original)
        self.assertEqual(self.conf.stat().st_ino, self.inode)
        self.assertEqual((self.work / ".deployed-version").read_text().strip(), "1.2.3")

    def stage_archive(self, extra: str = "") -> tuple[str, str, str]:
        checkout = self.work / "checkout"
        scripts = checkout / "infrastructure" / "scripts"
        scripts.mkdir(parents=True)
        (scripts / "install-release-files.sh").write_text(
            (SCRIPTS / "install-release-files.sh").read_text(encoding="utf-8"), encoding="utf-8"
        )
        (checkout / "docs" / "operations").mkdir(parents=True)
        (checkout / ".env.production.example").write_text("DOMAIN=alchymine.com\n")
        (checkout / ".env.production").write_text("wrong")
        nginx = scripts.parent / "nginx"
        nginx.mkdir()
        (nginx / "nginx.conf").write_text(
            self.original
            + "include /etc/nginx/conf.d/ssl-params.conf;\n"
            + "ssl_certificate /etc/letsencrypt/live/alchymine.com/fullchain.pem;\n"
        )
        (nginx / "ssl-params.conf").write_text(
            "ssl_trusted_certificate /etc/letsencrypt/live/alchymine.com/chain.pem;\n"
        )
        self.ssl_inode = self.ssl.stat().st_ino
        (self.work / ".env.production").write_text(
            "DOMAIN=beta.example.org\r\n"
            "UNRELATED=$(touch SHOULD_NOT_EXIST)\n"
            "FRONTEND_URL=https://beta.example.org\n" + extra
        )
        return str(checkout), "https://beta.example.org", "expected"

    def test_custom_domain_in_both_configs_and_mount_inodes_survive(self) -> None:
        calls = self.deploy("", *self.stage_archive())
        self.assertEqual(calls.count("image inspect "), 3)
        self.assertLess(calls.index("exec -i alchymine-nginx"), calls.index("alembic upgrade"))
        self.assertEqual(self.conf.stat().st_ino, self.inode)
        self.assertEqual(self.ssl.stat().st_ino, self.ssl_inode)
        self.assertIn("beta.example.org/fullchain.pem", self.conf.read_text())
        self.assertIn("beta.example.org/chain.pem", self.ssl.read_text())
        self.assertEqual((self.work / "candidate").read_text().count("/live/beta.example.org/"), 2)
        self.assertFalse((self.work / "SHOULD_NOT_EXIST").exists())
        self.assertIn("UNRELATED=", (self.work / ".env.production").read_text())
        self.assertLess(calls.index(" config --quiet"), calls.index("exec -i alchymine-nginx"))
        self.assertLess(calls.index("verify_encryption_key()"), calls.index("alembic upgrade"))
        self.assertIn("checkout/infrastructure/docker-compose.prod.yml", calls)

    def test_stale_bind_detected_before_install_even_for_identical_contents(self) -> None:
        args = self.stage_archive()
        for path in (self.conf, self.ssl):
            with self.subTest(path=path.name):
                calls = self.deploy(f"detached_{path.name}", *args)
                self.assertIn("Stale nginx bind mount", self.output)
                self.assertNotIn("alembic upgrade", calls)
                self.assertNotIn("stop --timeout", calls)
                self.assertEqual(self.conf.read_text(), self.original)
                self.assertEqual(self.ssl.read_text(), "previous\n")

    def test_prerequisites_fail_before_install_or_migration_without_private_output(self) -> None:
        args = self.stage_archive()
        for problem in ("invalid_compose", "invalid_settings", "plugin", "offline", "daemon"):
            with self.subTest(problem=problem):
                calls = self.deploy(problem, *args)
                self.assertNotIn("secret-marker", self.output)
                self.assertNotIn("exec -i alchymine-nginx", calls)
                self.assertNotIn("alembic upgrade", calls)
                self.assertEqual(self.conf.read_text(), self.original)
                self.assertEqual(self.ssl.read_text(), "previous\n")

    def test_legacy_config_cannot_cross_the_traffic_switch(self) -> None:
        self.conf.write_text(self.original.replace("add_header X-Alchymine-Route primary;", ""))
        calls = self.deploy("missing_marker")
        self.assertIn("Missing primary route marker", self.output)
        self.assertNotIn("alembic upgrade", calls)
        self.assertNotIn("stop --timeout", calls)
        self.assertNotIn("nginx -s reload", calls)

    def test_rollout_handles_missing_worker(self) -> None:
        self.worker.unlink()
        calls = self.deploy()
        self.assertNotIn("update --restart unless-stopped alchymine-worker", calls)
        self.assertNotIn("stop --timeout 650", calls)
        self.assertIn("--wait-timeout 180 worker", calls)

    def test_rollback_does_not_revive_a_previously_stopped_worker(self) -> None:
        self.worker.write_text("exited\n")
        calls = self.deploy("config")
        self.assertNotIn("stop --timeout 650", calls)
        self.assertNotIn("start alchymine-worker", calls)
        self.assertNotIn("nginx -s reload", calls)

    def test_a_worker_that_did_not_stop_prevents_activation(self) -> None:
        calls = self.deploy("still_running")
        self.assertNotIn("nginx -s reload", calls)
        self.assertNotIn("--force-recreate", calls)

    def test_wrong_origin_rejected_before_touching_the_website(self) -> None:
        calls = self.deploy(
            "wrong_origin", *self.stage_archive("NEXT_PUBLIC_SITE_URL=https://other.org")
        )
        self.assertEqual(self.conf.read_text(), self.original)
        self.assertNotIn("alembic upgrade", calls)

    def test_ambiguous_settings_rejected(self) -> None:
        calls = self.deploy("ambiguous", *self.stage_archive("export DOMAIN=other.org"))
        self.assertNotIn("alembic upgrade", calls)

    def test_rejected_certificate_leaves_both_files_intact(self) -> None:
        calls = self.deploy("certificate", *self.stage_archive())
        self.assertEqual(self.conf.read_text(), self.original)
        self.assertEqual(self.ssl.read_text(), "previous\n")
        self.assertNotIn("alembic upgrade", calls)

    def test_mismatched_image_revision_cannot_modify_the_host_or_database(self) -> None:
        calls = self.deploy("revision", *self.stage_archive())
        self.assertNotIn("exec -i alchymine-nginx", calls)
        self.assertNotIn("alembic upgrade", calls)
        self.assertEqual(self.conf.read_text(), self.original)

    def test_migration_failure_never_exposes_an_incompatible_writer(self) -> None:
        calls = self.deploy("migration")
        self.assertNotIn("stop --timeout", calls)
        self.assertNotIn("nginx -s reload", calls)
        self.assertNotIn("--name alchymine-api-tmp", calls)

    def test_memory_preflight_leaves_the_live_services_alone(self) -> None:
        calls = self.deploy("memory")
        self.assertNotIn("pull ", calls)
        self.assertNotIn("alembic upgrade", calls)
        self.assertNotIn("stop ", calls)

    def test_rejected_config_resumes_original_worker(self) -> None:
        calls = self.deploy("config")
        self.assertIn("start alchymine-worker", calls)
        self.assertEqual(self.conf.read_text(), self.original)
        self.assertNotIn("--force-recreate", calls)

    def test_unconfirmed_reload_never_launches_an_incompatible_worker(self) -> None:
        calls = self.deploy("switch")
        self.assertNotIn("start alchymine-worker", calls)
        self.assertNotIn("rm -f", calls)
        self.assertIn("standby", self.conf.read_text())
        self.assertTrue(Path(str(self.conf) + ".deploy-bak").exists())

    def test_old_workers_are_kept_if_the_restored_route_is_not_verified(self) -> None:
        calls = self.deploy("old_route")
        self.assertNotIn("stop --timeout 120", calls)
        self.assertTrue(Path(str(self.conf) + ".deploy-bak").exists())
        self.assertFalse((self.work / ".deployed-version").exists())

    def test_failed_new_worker_keeps_new_api_and_recovery_config(self) -> None:
        calls = self.deploy("replacement")
        self.assertNotIn("start alchymine-worker", calls)
        self.assertNotIn("rm -f", calls)
        self.assertIn("alchymine-api-tmp", self.conf.read_text())
        self.assertEqual(Path(str(self.conf) + ".deploy-bak").read_text(), self.original)
        self.assertFalse((self.work / ".deployed-version").exists())

    def test_previous_interrupted_switch_is_left_alone(self) -> None:
        calls = self.deploy("interrupted")
        self.assertNotIn("rm -f", calls)
        self.assertNotIn("pull ", calls)


if __name__ == "__main__":
    unittest.main()
