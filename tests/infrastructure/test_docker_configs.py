"""Tests for Docker Compose and Dockerfile configuration files.

Validates that all infrastructure configuration files:
- Are valid YAML/Dockerfile syntax
- Define all required services with health checks
- Include resource limits and restart policies
- Reference Dockerfiles that exist
- CI workflow has required jobs
"""

from __future__ import annotations

import ipaddress
import re
from pathlib import Path

import pytest
import yaml

# ─── Paths ────────────────────────────────────────────────────────────────────

# The tests live at tests/infrastructure/, project root is two levels up.
PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
INFRA_DIR = PROJECT_ROOT / "infrastructure"
GITHUB_DIR = PROJECT_ROOT / ".github"


# ─── Helpers ──────────────────────────────────────────────────────────────────


def load_yaml(path: Path) -> dict:
    """Load and parse a YAML file, raising a clear error on failure."""
    assert path.exists(), f"YAML file does not exist: {path}"
    with open(path) as f:
        data = yaml.safe_load(f)
    assert isinstance(data, dict), f"YAML file did not parse as a mapping: {path}"
    return data


def production_compose() -> dict:
    class ComposeLoader(yaml.SafeLoader):
        pass

    # Distinguish an inherited empty port list from an explicit reset.
    ComposeLoader.add_constructor("!reset", lambda loader, node: "reset")
    loader = ComposeLoader((INFRA_DIR / "docker-compose.prod.yml").read_text())
    try:
        return loader.get_single_data()
    finally:
        loader.dispose()


# ─── docker-compose.yml ──────────────────────────────────────────────────────


class TestDockerComposeYml:
    """Tests for the production docker-compose.yml."""

    @pytest.fixture(autouse=True)
    def _load(self) -> None:
        self.compose = load_yaml(INFRA_DIR / "docker-compose.yml")

    def test_is_valid_yaml(self) -> None:
        """docker-compose.yml parses as valid YAML."""
        assert self.compose is not None

    def test_has_services_key(self) -> None:
        """Top-level 'services' key exists."""
        assert "services" in self.compose

    def test_required_services_defined(self) -> None:
        """All five required services are present: api, web, db, redis, worker."""
        services = set(self.compose["services"].keys())
        required = {"api", "web", "db", "redis", "worker"}
        missing = required - services
        assert not missing, f"Missing required services: {missing}"

    @pytest.mark.parametrize("service", ["api", "web", "db", "redis", "worker"])
    def test_healthcheck_configured(self, service: str) -> None:
        """Every required service has a healthcheck block."""
        svc = self.compose["services"][service]
        assert "healthcheck" in svc, f"Service '{service}' is missing a healthcheck"
        hc = svc["healthcheck"]
        assert "test" in hc, f"Service '{service}' healthcheck is missing 'test'"

    @pytest.mark.parametrize("service", ["api", "web", "db", "redis", "worker"])
    def test_restart_policy(self, service: str) -> None:
        """Every service has a restart policy."""
        svc = self.compose["services"][service]
        assert "restart" in svc, f"Service '{service}' is missing restart policy"

    @pytest.mark.parametrize("service", ["api", "web", "db", "redis", "worker"])
    def test_resource_limits(self, service: str) -> None:
        """Every service has resource limits defined under deploy.resources.limits."""
        svc = self.compose["services"][service]
        assert "deploy" in svc, f"Service '{service}' is missing deploy block"
        deploy = svc["deploy"]
        assert "resources" in deploy, f"Service '{service}' is missing deploy.resources"
        resources = deploy["resources"]
        assert "limits" in resources, f"Service '{service}' is missing deploy.resources.limits"
        limits = resources["limits"]
        assert "memory" in limits, f"Service '{service}' is missing memory limit"

    def test_named_volumes(self) -> None:
        """Named volumes are defined for db and redis data persistence."""
        assert "volumes" in self.compose, "Top-level 'volumes' key missing"
        volumes = set(self.compose["volumes"].keys())
        assert "db_data" in volumes, "Missing named volume: db_data"
        assert "redis_data" in volumes, "Missing named volume: redis_data"

    def test_internal_network(self) -> None:
        """A named network is defined for inter-service communication."""
        assert "networks" in self.compose, "Top-level 'networks' key missing"
        networks = self.compose["networks"]
        assert len(networks) >= 1, "At least one network should be defined"

    def test_api_exposes_port_8000(self) -> None:
        """API service exposes port 8000."""
        api = self.compose["services"]["api"]
        ports = api.get("ports", [])
        port_strs = [str(p) for p in ports]
        assert any("8000" in p for p in port_strs), "API should expose port 8000"

    def test_web_exposes_port_3000(self) -> None:
        """Web service exposes port 3000."""
        web = self.compose["services"]["web"]
        ports = web.get("ports", [])
        port_strs = [str(p) for p in ports]
        assert any("3000" in p for p in port_strs), "Web should expose port 3000"

    def test_db_uses_postgres_15(self) -> None:
        """DB service uses PostgreSQL 15."""
        db = self.compose["services"]["db"]
        image = db.get("image", "")
        assert "postgres:15" in image, f"DB should use postgres:15, got: {image}"

    def test_redis_uses_redis_7(self) -> None:
        """Redis service uses Redis 7."""
        redis_svc = self.compose["services"]["redis"]
        image = redis_svc.get("image", "")
        assert "redis:7" in image, f"Redis should use redis:7, got: {image}"

    def test_broker_cannot_evict_accepted_report_jobs(self) -> None:
        prod = production_compose()
        broker = self.compose["services"]["redis"]
        assert "--maxmemory-policy noeviction" in broker["command"][-1]
        assert "--requirepass" not in broker["command"][-1]
        assert "REDISCLI_AUTH" in broker["healthcheck"]["test"][-1]
        assert "command" not in prod["services"]["redis"]
        assert prod["services"]["redis"]["environment"]["REDIS_MEMORY"] == "192mb"

    def test_rollout_memory_and_legacy_pdf_service(self) -> None:
        services = self.compose["services"]
        assert services["pdf-service"]["profiles"] == ["legacy-pdf"]
        for service in ("api", "worker"):
            assert "PDF_SERVICE_TOKEN" not in str(services[service]["environment"])
        assert "worker_processes 1;" in (INFRA_DIR / "nginx/nginx.conf").read_text()
        assert "X-Alchymine-Route primary;" in (INFRA_DIR / "nginx/nginx.conf").read_text()

    def test_edge_accepts_only_scoped_address_ranges_and_minimizes_access_logs(self) -> None:
        config = (INFRA_DIR / "nginx/nginx.conf").read_text()
        assert "real_ip_header CF-Connecting-IP;" in config
        assert "real_ip_recursive off;" in config
        peers = [
            ipaddress.ip_network(raw) for raw in re.findall(r"set_real_ip_from\s+([^;]+);", config)
        ]
        assert {net.version for net in peers} == {4, 6}
        assert all(net.is_global and net.prefixlen > 0 for net in peers)
        assert len(peers) == len(set(peers))
        assert "limit_req_zone $binary_remote_addr" in config
        forwarded = re.findall(r"proxy_set_header\s+X-Forwarded-For\s+([^;]+);", config)
        assert forwarded and set(forwarded) == {"$remote_addr"}
        line = config.split("log_format main", 1)[1].split(";", 1)[0]
        assert set(re.findall(r"\$\w+", line)) == {
            "$time_local",
            "$service",
            "$request_method",
            "$status",
            "$body_bytes_sent",
            "$request_time",
        }

    def test_worker_can_consume_and_render_report_jobs(self) -> None:
        worker = self.compose["services"]["worker"]
        assert worker["build"]["dockerfile"] == "infrastructure/docker/Dockerfile.worker"
        assert "--queues=celery,reports" in worker["command"]
        content = (INFRA_DIR / "docker/Dockerfile.worker").read_text()
        assert "PLAYWRIGHT_BROWSERS_PATH=/opt/playwright" in content
        assert "playwright install" in content
        assert "USER alchymine" in content

    def test_direct_ports_stay_on_this_host(self) -> None:
        for service in ("api", "web"):
            for port in self.compose["services"][service]["ports"]:
                assert port.startswith("127.0.0.1:")

    def test_production_secrets_and_public_ports_are_scoped(self) -> None:
        prod = production_compose()
        for service in ("api", "worker", "web", "db", "pdf-service", "redis"):
            assert "env_file" not in prod["services"][service]
        for service in ("web", "api"):
            assert prod["services"][service]["ports"] == "reset"
        assert "RESEND_API_KEY" not in str(self.compose["services"]["worker"]["environment"])


# ─── docker-compose.dev.yml ──────────────────────────────────────────────────


class TestDockerComposeDevYml:
    """Tests for the dev override docker-compose.dev.yml."""

    @pytest.fixture(autouse=True)
    def _load(self) -> None:
        self.compose = load_yaml(INFRA_DIR / "docker-compose.dev.yml")

    def test_is_valid_yaml(self) -> None:
        """docker-compose.dev.yml parses as valid YAML."""
        assert self.compose is not None

    def test_has_services_key(self) -> None:
        """Top-level 'services' key exists."""
        assert "services" in self.compose

    def test_api_has_volume_mounts(self) -> None:
        """API service has volume mounts for live reload."""
        api = self.compose["services"].get("api", {})
        assert "volumes" in api, "Dev API should have volume mounts"
        assert len(api["volumes"]) > 0, "Dev API should have at least one volume mount"

    def test_web_has_volume_mounts(self) -> None:
        """Web service has volume mounts for live reload."""
        web = self.compose["services"].get("web", {})
        assert "volumes" in web, "Dev web should have volume mounts"

    def test_debug_port_exposed(self) -> None:
        """API debug port (5678) is exposed for debugpy."""
        api = self.compose["services"].get("api", {})
        ports = [str(p) for p in api.get("ports", [])]
        assert any("5678" in p for p in ports), "Dev API should expose debug port 5678"

    def test_dev_worker_consumes_reports(self) -> None:
        assert "--queues=celery,reports" in self.compose["services"]["worker"]["command"]


# ─── Dockerfiles ──────────────────────────────────────────────────────────────


class TestDockerfiles:
    """Validate that Dockerfiles exist and contain required directives."""

    DOCKER_DIR = INFRA_DIR / "docker"

    def test_dockerfile_api_exists(self) -> None:
        """Dockerfile.api exists."""
        path = self.DOCKER_DIR / "Dockerfile.api"
        assert path.exists(), f"Dockerfile.api not found at {path}"

    def test_dockerfile_web_exists(self) -> None:
        """Dockerfile.web exists."""
        path = self.DOCKER_DIR / "Dockerfile.web"
        assert path.exists(), f"Dockerfile.web not found at {path}"

    def test_dockerfile_api_is_multistage(self) -> None:
        """Dockerfile.api uses multi-stage build (multiple FROM instructions)."""
        content = (self.DOCKER_DIR / "Dockerfile.api").read_text()
        from_count = sum(1 for line in content.splitlines() if line.strip().startswith("FROM "))
        assert from_count >= 2, f"Expected multi-stage (>=2 FROM), got {from_count}"

    def test_dockerfile_web_is_multistage(self) -> None:
        """Dockerfile.web uses multi-stage build (multiple FROM instructions)."""
        content = (self.DOCKER_DIR / "Dockerfile.web").read_text()
        from_count = sum(1 for line in content.splitlines() if line.strip().startswith("FROM "))
        assert from_count >= 2, f"Expected multi-stage (>=2 FROM), got {from_count}"

    def test_dockerfile_api_base_python311(self) -> None:
        """Dockerfile.api uses python:3.11-slim as base."""
        content = (self.DOCKER_DIR / "Dockerfile.api").read_text()
        assert "python:3.11-slim" in content, "Dockerfile.api should use python:3.11-slim"

    def test_dockerfile_web_base_node22(self) -> None:
        """Dockerfile.web uses node:22-alpine as base."""
        content = (self.DOCKER_DIR / "Dockerfile.web").read_text()
        assert "node:22-alpine" in content, "Dockerfile.web should use node:22-alpine"

    def test_no_dockerfile_uses_node20(self) -> None:
        """Node 20 is EOL and never got the eMudhra distrust fix."""
        for f in self.DOCKER_DIR.glob("Dockerfile.*"):
            assert "node:20" not in f.read_text(), f"{f.name} still uses node:20"

    def test_dockerfile_api_non_root_user(self) -> None:
        """Dockerfile.api runs as non-root user."""
        content = (self.DOCKER_DIR / "Dockerfile.api").read_text()
        assert "USER " in content, "Dockerfile.api should switch to non-root USER"
        user_lines = [
            line.strip() for line in content.splitlines() if line.strip().startswith("USER ")
        ]
        assert user_lines, "No USER directive found"
        for line in user_lines:
            user = line.split()[1]
            assert user != "root", "Dockerfile.api should not run as root"

    def test_dockerfile_web_non_root_user(self) -> None:
        """Dockerfile.web runs as non-root user."""
        content = (self.DOCKER_DIR / "Dockerfile.web").read_text()
        assert "USER " in content, "Dockerfile.web should switch to non-root USER"
        user_lines = [
            line.strip() for line in content.splitlines() if line.strip().startswith("USER ")
        ]
        assert user_lines, "No USER directive found"
        for line in user_lines:
            user = line.split()[1]
            assert user != "root", "Dockerfile.web should not run as root"

    def test_dockerfile_api_healthcheck(self) -> None:
        """Dockerfile.api has a HEALTHCHECK instruction."""
        content = (self.DOCKER_DIR / "Dockerfile.api").read_text()
        assert "HEALTHCHECK" in content, "Dockerfile.api should have HEALTHCHECK"
        assert "8000" in content, "Dockerfile.api HEALTHCHECK should reference port 8000"

    def test_dockerfile_web_healthcheck(self) -> None:
        """Dockerfile.web has a HEALTHCHECK instruction."""
        content = (self.DOCKER_DIR / "Dockerfile.web").read_text()
        assert "HEALTHCHECK" in content, "Dockerfile.web should have HEALTHCHECK"
        assert "3000" in content, "Dockerfile.web HEALTHCHECK should reference port 3000"

    def test_dockerfile_api_exposes_8000(self) -> None:
        """Dockerfile.api EXPOSEs port 8000."""
        content = (self.DOCKER_DIR / "Dockerfile.api").read_text()
        assert "EXPOSE 8000" in content, "Dockerfile.api should EXPOSE 8000"

    def test_dockerfile_web_exposes_3000(self) -> None:
        """Dockerfile.web EXPOSEs port 3000."""
        content = (self.DOCKER_DIR / "Dockerfile.web").read_text()
        assert "EXPOSE 3000" in content, "Dockerfile.web should EXPOSE 3000"


# ─── CI Workflow ──────────────────────────────────────────────────────────────


class TestCIWorkflow:
    """Validate the GitHub Actions CI workflow configuration."""

    @pytest.fixture(autouse=True)
    def _load(self) -> None:
        self.ci = load_yaml(GITHUB_DIR / "workflows" / "ci.yml")

    def test_is_valid_yaml(self) -> None:
        """ci.yml parses as valid YAML."""
        assert self.ci is not None

    def test_has_name(self) -> None:
        """CI workflow has a name."""
        assert "name" in self.ci

    def test_triggers_on_push_to_main(self) -> None:
        """CI triggers on push to main."""
        on = self.ci.get("on", self.ci.get(True, {}))
        push = on.get("push", {})
        branches = push.get("branches", [])
        assert "main" in branches, f"CI should trigger on push to main, got: {branches}"

    def test_triggers_on_pull_requests(self) -> None:
        """CI triggers on pull requests."""
        on = self.ci.get("on", self.ci.get(True, {}))
        assert "pull_request" in on, "CI should trigger on pull_request"

    def test_has_jobs_key(self) -> None:
        """CI workflow defines jobs."""
        assert "jobs" in self.ci

    def test_required_jobs_present(self) -> None:
        """CI has all required job types: lint, type-check, test-python, test-frontend."""
        jobs = set(self.ci["jobs"].keys())
        required = {
            "lint",
            "type-check",
            "test-python",
            "test-frontend",
        }
        missing = required - jobs
        assert not missing, f"CI missing required jobs: {missing}"

    def test_lint_job_runs_ruff(self) -> None:
        """Lint job runs ruff check and ruff format --check."""
        lint = self.ci["jobs"]["lint"]
        steps_yaml = yaml.dump(lint.get("steps", []))
        assert "ruff check" in steps_yaml, "Lint job should run 'ruff check'"
        assert "ruff format" in steps_yaml, "Lint job should run 'ruff format --check'"

    def test_type_check_job_runs_mypy(self) -> None:
        """Type check job runs mypy."""
        tc = self.ci["jobs"]["type-check"]
        steps_yaml = yaml.dump(tc.get("steps", []))
        assert "mypy" in steps_yaml, "Type check job should run mypy"

    def test_test_python_job_runs_pytest(self) -> None:
        """Test Python job runs pytest with coverage."""
        tp = self.ci["jobs"]["test-python"]
        steps_yaml = yaml.dump(tp.get("steps", []))
        assert "pytest" in steps_yaml, "Test Python job should run pytest"

    def test_test_frontend_job_runs_npm_test(self) -> None:
        """Test frontend job runs npm test."""
        tf = self.ci["jobs"]["test-frontend"]
        steps_yaml = yaml.dump(tf.get("steps", []))
        assert "npm test" in steps_yaml or "npm run test" in steps_yaml, (
            "Test frontend job should run npm test"
        )

    def test_ethics_check_in_test_python(self) -> None:
        """Ethics check runs as a step inside the test-python job."""
        tp = self.ci["jobs"]["test-python"]
        steps_yaml = yaml.dump(tp.get("steps", []))
        assert "ethics" in steps_yaml.lower(), "test-python job should include ethics check step"

    def test_python_matrix_versions(self) -> None:
        """Test Python job uses a matrix with Python 3.11 and 3.12."""
        tp = self.ci["jobs"]["test-python"]
        strategy = tp.get("strategy", {})
        matrix = strategy.get("matrix", {})
        python_versions = matrix.get("python-version", [])
        assert "3.11" in python_versions, "Python matrix should include 3.11"
        assert "3.12" in python_versions, "Python matrix should include 3.12"

    def test_test_results_artifact_upload(self) -> None:
        """Test Python job uploads test results as artifact."""
        tp = self.ci["jobs"]["test-python"]
        steps_yaml = yaml.dump(tp.get("steps", []))
        assert "upload-artifact" in steps_yaml, "Test Python should upload test results artifact"


# ─── Release Workflow ─────────────────────────────────────────────────────────


class TestReleaseWorkflow:
    """Validate the GitHub Actions release workflow."""

    @pytest.fixture(autouse=True)
    def _load(self) -> None:
        self.release = load_yaml(GITHUB_DIR / "workflows" / "release.yml")

    def test_is_valid_yaml(self) -> None:
        """release.yml parses as valid YAML."""
        assert self.release is not None

    def test_triggers_on_release_published(self) -> None:
        """Release triggers when a GitHub Release is published."""
        on = self.release.get("on", self.release.get(True, {}))
        release = on.get("release", {})
        types = release.get("types", [])
        assert "published" in types, f"Release should trigger on release published, got: {types}"

    def test_has_build_job(self) -> None:
        """Release has a build/push job for Docker images."""
        jobs = self.release["jobs"]
        build_jobs = [k for k in jobs if "build" in k.lower() or "push" in k.lower()]
        assert build_jobs, "Release should have a build/push job"

    def test_has_deploy_job(self) -> None:
        """Release has a deploy job for production deployment."""
        jobs = self.release["jobs"]
        deploy_jobs = [k for k in jobs if "deploy" in k.lower()]
        assert deploy_jobs, "Release should have a deploy job"

    def test_has_release_update_job(self) -> None:
        """Release has a job to update the GitHub Release with Docker image info."""
        jobs = self.release["jobs"]
        release_jobs = [k for k in jobs if "release" in k.lower()]
        assert release_jobs, "Release should have a release update job"

    # ─── Prepare Release Workflow ────────────────────────────────────────────────

    def test_stable_deploy_requires_the_release_rehearsal(self) -> None:
        jobs = self.release["jobs"]
        deploy = jobs["deploy"]
        assert "smoke-test" in deploy["needs"]
        assert deploy["if"] == "needs.validate.outputs.is_prerelease == 'false'"
        smoke = "\n".join(step.get("run", "") for step in jobs["smoke-test"]["steps"])
        assert "org.opencontainers.image.revision" in smoke
        assert "tests/infrastructure/smoke_release.py" in smoke
        for image in ("api", "worker", "web"):
            assert f'--{image} "$IMAGE_PREFIX-{image}:$VERSION"' in smoke


@pytest.mark.parametrize(
    ("workflow", "job"),
    [("release", "deploy"), ("diagnose", "inspect"), ("release-preflight", "verify")],
)
def test_production_access_checks_the_ssh_server_identity(workflow: str, job: str) -> None:
    config = load_yaml(GITHUB_DIR / "workflows" / f"{workflow}.yml")["jobs"][job]
    assert config["environment"] == "production"
    steps = config["steps"]
    pin = "${{ secrets.DEPLOY_HOST_FINGERPRINT }}"
    ssh = next(step for step in steps if step.get("uses", "").startswith("appleboy/ssh-action@"))
    assert ssh["with"]["fingerprint"] == pin
    assert any(
        step.get("env", {}).get("HOST_FINGERPRINT") == pin
        and "^SHA256:" in step["run"]
        and "exit 1" in step["run"]
        for step in steps[: steps.index(ssh)]
    )


def test_preflight_is_manual_with_fixed_operations_and_release_locks() -> None:
    config = load_yaml(GITHUB_DIR / "workflows" / "release-preflight.yml")
    triggers = config.get("on", config.get(True, {}))
    assert list(triggers) == ["workflow_dispatch"]
    fields = triggers["workflow_dispatch"]["inputs"]
    assert list(fields) == ["operation"]
    assert fields["operation"]["default"] == "inspect"
    assert fields["operation"]["options"] == ["inspect", "rehearse", "prepare-legacy"]
    assert config["permissions"] == {}
    job = config["jobs"]["verify"]
    assert (
        job["if"]
        == "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)"
    )
    ssh = next(step["with"] for step in job["steps"] if "with" in step)
    script = ssh["script"]
    assert "${{ inputs.operation }}" not in script
    assert "${{ github.sha }}" in script
    assert "archive/$revision.tar.gz" in script
    assert (
        script.index("flock -n 8")
        < script.index("flock -n 9")
        < script.index("release_preflight.py")
    )
    for unsafe in ("sudo", "docker logs", "git pull", "source .env", "set -x"):
        assert unsafe not in script


def test_production_diagnostics_are_read_only_and_fixed() -> None:
    config = load_yaml(GITHUB_DIR / "workflows" / "diagnose.yml")
    inspect = config["jobs"]["inspect"]
    assert config["permissions"] == {}
    assert "github.event.repository.default_branch" in inspect["if"]
    entry = next(step["with"] for step in inspect["steps"] if "with" in step)
    script = entry["script"]
    assert "nginx-health" in script and "api-tmp" in script
    for forbidden in (
        "${{",
        ".env",
        "docker logs",
        "docker inspect",
        "restart",
        "recreate",
        "prune",
        "docker rm",
        "sudo",
        "compose up",
    ):
        assert forbidden not in script


def test_ci_has_no_repository_write_access_or_automatic_failure_comments() -> None:
    workflow = load_yaml(GITHUB_DIR / "workflows" / "ci.yml")
    assert workflow["permissions"] == {"contents": "read"}
    for job in workflow["jobs"].values():
        assert "write" not in job.get("permissions", {}).values()
        assert "gh pr comment" not in str(job)


class TestPrepareReleaseWorkflow:
    """Validate the GitHub Actions prepare-release workflow."""

    @pytest.fixture(autouse=True)
    def _load(self) -> None:
        self.workflow = load_yaml(GITHUB_DIR / "workflows" / "prepare-release.yml")

    def test_is_valid_yaml(self) -> None:
        """prepare-release.yml parses as valid YAML."""
        assert self.workflow is not None

    def test_triggers_on_push_to_main(self) -> None:
        """Prepare-release triggers on push to main."""
        on = self.workflow.get("on", self.workflow.get(True, {}))
        push = on.get("push", {})
        branches = push.get("branches", [])
        assert "main" in branches, f"Should trigger on push to main, got: {branches}"

    def test_creates_draft_release(self) -> None:
        """Prepare-release creates a draft GitHub Release."""
        jobs_yaml = yaml.dump(self.workflow.get("jobs", {}))
        assert "draft" in jobs_yaml.lower(), "Should create a draft release"

    def test_generates_changelog(self) -> None:
        """Prepare-release generates a changelog."""
        jobs_yaml = yaml.dump(self.workflow.get("jobs", {}))
        assert "changelog" in jobs_yaml.lower(), "Should include changelog generation"
