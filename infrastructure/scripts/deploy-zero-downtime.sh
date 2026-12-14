#!/usr/bin/env bash
# ============================================================================
# Alchymine — Rolling deployment with a guarded report format transition
#
# Pulls pre-built GHCR images, starts temporary containers alongside the
# existing stack and checks them before switching nginx. Once a new API
# accepts encrypted reports, recovery must use a compatible worker and API.
#
# Usage: deploy-zero-downtime.sh <version> [release-directory web-origin revision]
# A version alone requires compatible, previously installed operator files.
# ============================================================================

set +x
set -euo pipefail
umask 077
# Keep writing the local recovery log if the SSH reader disconnects.
trap '' HUP

# ── Configuration ────────────────────────────────────────────────────────────

VERSION="${1:?Usage: deploy-zero-downtime.sh <version>}"
RELEASE_DIR="${2:-}"
BUILT_SITE="${3:-}"
REVISION="${4:-}"

if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z]+\.[0-9]+)?$ ]]; then
  echo "Unsupported release version" >&2
  exit 1
fi
export DEPLOY_VERSION="$VERSION"
APP_DIR="/home/alchymine/Alchymine"
INFRA_DIR="${APP_DIR}/infrastructure"
NGINX_CONF="${INFRA_DIR}/nginx/nginx.conf"
NGINX_CONF_BAK="${NGINX_CONF}.deploy-bak"
ENV_FILE="${APP_DIR}/.env.production"

DEPLOY_LOG_DIR="${APP_DIR}/deploys"
LOG_FILE="${DEPLOY_LOG_DIR}/deploy-${VERSION}-$(date +%Y%m%d-%H%M%S).log"

VERSION_FILE="${APP_DIR}/.deployed-version"
PREV_VERSION_FILE="${APP_DIR}/.previous-version"

IMAGE_PREFIX="ghcr.io/realsammyt/alchymine"

dc() {
  docker compose --env-file "$ENV_FILE" \
    -f "$INFRA_DIR/docker-compose.yml" -f "$INFRA_DIR/docker-compose.prod.yml" \
    -f "$INFRA_DIR/docker-compose.deploy.yml" "$@"
}

# ── State tracking for rollback ──────────────────────────────────────────────

PHASE="init"
TEMPS_RUNNING=false
FORWARD_ONLY=false
WORKER_STOPPED=false

# ── Logging ──────────────────────────────────────────────────────────────────

mkdir -p "$DEPLOY_LOG_DIR"
exec > >(tee -p -a "$LOG_FILE") 2>&1

log()  { echo "[$(date '+%H:%M:%S')] $*"; }
err()  { echo "[$(date '+%H:%M:%S')] ERROR: $*" >&2; }

# ── Rollback on failure ─────────────────────────────────────────────────────

rollback() {
  local exit_code=$1
  trap - EXIT INT TERM
  set +e
  err "Deploy failed at phase '${PHASE}' (exit ${exit_code})"

  if $FORWARD_ONLY; then
    err "The new API may have accepted encrypted reports. Keep temporary containers running."
    err "Restore the new worker, API and web from this version, then test and reload the saved nginx config."
    err "See docs/operations/purpose-release.md before resuming."
    exit "$exit_code"
  fi

  # No new writer has been exposed yet. Resume the same worker image.
  if [[ -f "$NGINX_CONF_BAK" ]]; then
    if ! cat "$NGINX_CONF_BAK" > "$NGINX_CONF"; then
      err "Unable to restore the primary configuration. Preserve the backup and recover manually."
      exit "$exit_code"
    fi
  fi
  if $WORKER_STOPPED; then
    docker start alchymine-worker || err "Restart the previous worker manually."
  fi
  # Only clean up containers this attempt created.
  if $TEMPS_RUNNING; then
    log "Removing temp containers..."
    docker rm -f alchymine-api-tmp alchymine-web-tmp 2>/dev/null || true
    TEMPS_RUNNING=false
    log "Temp containers removed"
  fi

  rm -f "$NGINX_CONF_BAK"
  log "No traffic switch attempted. Check the existing services. Installed files and migrations may remain."
  exit "$exit_code"
}

# A previous interrupted switch may still be serving real traffic. Do not
# recycle it, prune unrelated images or remove a rollback version.
exec 9>"$DEPLOY_LOG_DIR/deploy.lock"
flock -n 9 || { err "Another release is in progress"; exit 1; }
if [[ -e "$NGINX_CONF_BAK" ]] || docker container inspect alchymine-api-tmp >/dev/null 2>&1 ||
    docker container inspect alchymine-web-tmp >/dev/null 2>&1; then
  err "An earlier release needs recovery. See docs/operations/purpose-release.md."
  exit 1
fi
# A half-CPU nginx gets one worker. Reserve headroom for the two temporary
# services and image unpacking. This is a conservative pilot threshold,
# not a substitute for checking the host during a representative load.
available_kib=$(awk '/^MemAvailable:|^SwapFree:/ { total += $2 } END { printf "%.0f", total }' /proc/meminfo)
if (( available_kib < 1572864 )); then
  err "Less than 1.5 GiB of available RAM plus free swap. See docs/operations/purpose-release.md."
  exit 1
fi
on_exit() {
  local result=$?
  if (( result != 0 )); then rollback "$result"; fi
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Existing installations may still have single-file mounts pointing to
# unlinked files after a previous tar extraction, even with identical bytes.
# The rollout runs on the Linux host of the local Docker daemon.
verify_bind() {
  local host=$1 mounted=$2 identity
  if [[ ! -f "$host" || -L "$host" ]] ||
      ! identity=$(docker exec alchymine-nginx stat -c '%d:%i' "$mounted") ||
      [[ -z "$identity" || "$identity" != "$(stat -c '%d:%i' "$host")" ]]; then
    err "Stale nginx bind mount at $mounted. Check both files and recreate nginx before retrying. See docs/operations/purpose-release.md."
    return 1
  fi
}

check_primary_config() {
  local file=$1
  if ! grep -Eq '^[[:space:]]*add_header X-Alchymine-Route primary;' "$file" ||
      ! grep -Eq '^[[:space:]]*server api:8000;' "$file" ||
      ! grep -Eq '^[[:space:]]*server web:3000;' "$file"; then
    err "Missing primary route marker or upstream. Install the matching release files before proceeding."
    return 1
  fi
}

check_compose() {
  # Never print rendered settings or exceptions that can contain credentials.
  if ! "$@" config --quiet >/dev/null 2>&1; then
    err "Invalid release Compose configuration. Check the plugin version, existing data keys, RESEND_API_KEY and EMAIL_FROM privately."
    return 1
  fi
  if ! "$@" run -T --rm --no-deps --pull never api python -c '
from alchymine.config import get_settings
from alchymine.db.encryption import verify_encryption_key
settings = get_settings()
verify_encryption_key()
if settings.environment != "production" or not settings.resend_api_key.strip() or not settings.email_from.strip():
    raise SystemExit(1)
' >/dev/null 2>&1; then
    err "API settings preflight failed. Verify the production environment, encryption key format, mail settings and image. Do not replace the original key."
    return 1
  fi
}

worker_state() {
  # Listing distinguishes a missing worker from an unavailable daemon.
  docker ps --all --filter 'name=^/alchymine-worker$' --format '{{.State}}'
}

# nginx -s reload signals the master asynchronously. Inspect a fresh
# connection to the active HTTP listener before retiring its old upstream.
verify_route() {
  local expected=$1 current
  for _ in $(seq 1 30); do
    current=$(docker exec alchymine-nginx wget -S -O /dev/null -T 2 http://127.0.0.1/nginx-health 2>&1 || true)
    if grep -qiE "^[[:space:]]*X-Alchymine-Route:[[:space:]]+${expected}[[:space:]]*$" <<< "$current"; then
      return 0
    fi
    sleep 1
  done
  err "Could not verify the $expected nginx route. Preserve both sets of containers."
  return 1
}
DISK_AVAIL=$(df -h /var/lib/docker | awk 'NR==2{print $4}')
log "  Available disk space: ${DISK_AVAIL}"

# ── Main deploy sequence ────────────────────────────────────────────────────

log "=========================================="
log "Starting zero-downtime deploy of v${VERSION}"
log "=========================================="

# Save previous version for rollback
if [ -f "$VERSION_FILE" ]; then
  cp "$VERSION_FILE" "$PREV_VERSION_FILE"
  log "Previous version: $(cat "$PREV_VERSION_FILE")"
else
  log "First deploy — no previous version to roll back to"
fi

# ── Step 1: Pull GHCR images ────────────────────────────────────────────────
PHASE="pull"
log "Step 1/8: Pulling GHCR images..."

for svc in api web worker; do
  log "  Pulling ${IMAGE_PREFIX}-${svc}:${VERSION}..."
  timeout --kill-after=30s 900 docker pull "${IMAGE_PREFIX}-${svc}:${VERSION}"
  if [[ -n "$REVISION" ]]; then
    image_revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "${IMAGE_PREFIX}-${svc}:${VERSION}")
    [[ "$image_revision" == "$REVISION" ]] || {
      err "Release commit mismatch for ${svc}"
      false
    }
  fi
done

log "All images pulled successfully"

PHASE="configuration"
for container in alchymine-nginx alchymine-api alchymine-web; do
  if [[ "$(docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null)" != true ]]; then
    err "$container must be running for a rolling upgrade. See the maintenance procedure in docs/operations/purpose-release.md."
    exit 1
  fi
done
verify_bind "$NGINX_CONF" /etc/nginx/nginx.conf
verify_bind "$INFRA_DIR/nginx/ssl-params.conf" /etc/nginx/conf.d/ssl-params.conf
if [[ "$(docker compose run --help)" != *"--pull"* || "$(docker compose up --help)" != *"--wait-timeout"* ]]; then
  err "Update Docker Compose before deploying. The run --pull and up --wait-timeout flags are required."
  exit 1
fi
state=$(worker_state)
case "$state" in
  running|exited|created|"") ;;
  *) err "Check the existing report worker before rolling out. State: $state"; exit 1 ;;
esac
if [[ -n "$RELEASE_DIR" ]]; then
  candidate="$RELEASE_DIR/infrastructure"
  check_primary_config "$candidate/nginx/nginx.conf"
  check_compose docker compose --env-file "$ENV_FILE" \
    -f "$candidate/docker-compose.yml" -f "$candidate/docker-compose.prod.yml" \
    -f "$candidate/docker-compose.deploy.yml"
  bash "$RELEASE_DIR/infrastructure/scripts/install-release-files.sh" "$RELEASE_DIR" "$APP_DIR" "$BUILT_SITE"
else
  check_primary_config "$NGINX_CONF"
  check_compose dc
fi
dc config --quiet >/dev/null 2>&1
docker exec alchymine-nginx nginx -t
docker exec alchymine-nginx cat /etc/nginx/nginx.conf | cmp -s - "$NGINX_CONF" || {
  err "nginx cannot read the installed configuration. Check the bind mount before retrying."
  exit 1
}
check_primary_config "$NGINX_CONF"

# ── Step 1b: Run database migrations ─────────────────────────────────────────
PHASE="migrations"
log "Step 1b/8: Running database migrations..."

# Compose resolves settings as data. Never source a production env file or
# guess a revision on a failed database connection or an unversioned schema.
dc run --rm --no-deps --pull never --name alchymine-migrate api alembic upgrade head
log "Database migrations complete"

# ── Step 2: Start temporary containers ───────────────────────────────────────
PHASE="start-temps"
log "Step 2/8: Starting temporary containers..."

# The same service configuration supplies credentials and networks to the
# temporary API. No secret-bearing URLs need to appear in process arguments.
TEMPS_RUNNING=true
dc run -d --no-deps --pull never --name alchymine-api-tmp api \
  uvicorn alchymine.api.main:app --host 0.0.0.0 --port 8000 --workers 1 \
  --loop uvloop --http httptools --log-level warning --no-access-log
dc run -d --no-deps --pull never --name alchymine-web-tmp web
docker update --restart unless-stopped alchymine-api-tmp alchymine-web-tmp
log "Temp containers started"

# ── Step 3: Health-check temp containers ─────────────────────────────────────
PHASE="health-check-temps"
log "Step 3/8: Health-checking temp containers..."

# API health check — max 60s
for i in $(seq 1 30); do
  if docker exec alchymine-api-tmp \
    python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3)" \
    2>/dev/null; then
    log "  Temp API is healthy"
    break
  fi
  if [ "$i" = "30" ]; then
    err "Temp API failed health check after 60s"
    false  # triggers EXIT trap for rollback
  fi
  sleep 2
done

# Web health check — max 40s
for i in $(seq 1 20); do
  if docker exec alchymine-web-tmp \
    node -e "require('http').get('http://127.0.0.1:3000/api/health', (r) => { process.exit(r.statusCode === 200 ? 0 : 1) }).setTimeout(3000, () => process.exit(1)).on('error', () => process.exit(1))" \
    2>/dev/null; then
    log "  Temp web is healthy"
    break
  fi
  if [ "$i" = "20" ]; then
    err "Temp web failed health check after 40s"
    false  # triggers EXIT trap for rollback
  fi
  sleep 2
done

log "All temp containers healthy"

# ── Step 4: Swap nginx to temp containers ────────────────────────────────────
# Keep the original upstream configuration on disk throughout the drain.
# A stopped legacy consumer must stay stopped even across a daemon restart.
PHASE="drain-worker"
state=$(worker_state)
case "$state" in
  running)
    docker update --restart unless-stopped alchymine-worker
    WORKER_STOPPED=true
    docker stop --timeout 650 alchymine-worker
    ;;
  exited|created)
    docker update --restart=no alchymine-worker
    log "The existing report worker was already stopped."
    ;;
  "") log "No existing report worker to drain." ;;
  *) err "Unexpected worker state during the drain: $state"; exit 1 ;;
esac
state=$(worker_state)
if [[ -n "$state" && "$state" != exited && "$state" != created ]]; then
  err "The old worker has not stopped. Keeping traffic on primary."
  exit 1
fi

PHASE="nginx-swap-to-temps"
log "Step 4/8: Swapping nginx to temp containers..."

# A single-file bind mount follows the inode. Replacing it with sed -i
# would make the host and the running nginx read different configurations.
cp "$NGINX_CONF" "$NGINX_CONF_BAK"
sed -e 's/server web:3000/server alchymine-web-tmp:3000/' \
    -e 's/server api:8000/server alchymine-api-tmp:8000/' \
    -e 's/X-Alchymine-Route primary;/X-Alchymine-Route standby;/' \
    "$NGINX_CONF_BAK" > "$NGINX_CONF"
docker exec alchymine-nginx cat /etc/nginx/nginx.conf | cmp -s - "$NGINX_CONF"

# Verify sed replacements actually occurred
grep -Eq '^[[:space:]]*add_header X-Alchymine-Route standby;' "$NGINX_CONF" || {
  err "The standby routing marker is missing. Keeping traffic on primary."
  exit 1
}
grep -q 'server alchymine-web-tmp:3000' "$NGINX_CONF" || {
  err "sed replacement for web upstream failed — nginx.conf format may have changed"
  cp "$NGINX_CONF_BAK" "$NGINX_CONF"
  false
}
grep -q 'server alchymine-api-tmp:8000' "$NGINX_CONF" || {
  err "sed replacement for api upstream failed — nginx.conf format may have changed"
  cp "$NGINX_CONF_BAK" "$NGINX_CONF"
  false
}

if docker exec alchymine-nginx nginx -t 2>&1; then
  PHASE="activate-temps"
  # Even a failed client command can mean the server received the signal.
  # From this instruction on, never restart an incompatible old worker.
  FORWARD_ONLY=true
  docker exec alchymine-nginx nginx -s reload
  verify_route standby
  log "Nginx now routing to temp containers"
else
  err "Nginx config test failed — restoring original"
  cp "$NGINX_CONF_BAK" "$NGINX_CONF"
  false  # triggers EXIT trap for rollback
fi

# ── Step 5: Recreate compose services with new images ────────────────────────
PHASE="compose-recreate"
log "Step 5/8: Recreating compose services with new images..."

dc up -d --no-deps --no-build --force-recreate --wait --wait-timeout 180 worker
WORKER_STOPPED=false
dc up -d --no-deps --no-build --force-recreate api web

# Wait for compose containers to become healthy (max 180s)
log "Waiting for compose containers to become healthy..."
for i in $(seq 1 90); do
  API_HEALTH=$(docker inspect --format='{{.State.Health.Status}}' alchymine-api 2>/dev/null || echo "starting")
  WEB_HEALTH=$(docker inspect --format='{{.State.Health.Status}}' alchymine-web 2>/dev/null || echo "starting")

  if [ "$API_HEALTH" = "healthy" ] && [ "$WEB_HEALTH" = "healthy" ]; then
    log "  Compose containers are healthy (api=$API_HEALTH, web=$WEB_HEALTH)"
    break
  fi

  if [ "$i" = "90" ]; then
    err "Compose containers not healthy after 180s (api=$API_HEALTH, web=$WEB_HEALTH)"
    err "Temp containers are still serving traffic via nginx."
    false  # Keep the new API and web running while the operator recovers.
  fi

  # Log progress every 10s
  if [ "$((i % 5))" = "0" ]; then
    log "  Waiting... api=$API_HEALTH web=$WEB_HEALTH ($((i * 2))s / 180s)"
  fi
  sleep 2
done

# ── Step 6: Swap nginx back to compose services ─────────────────────────────
PHASE="nginx-swap-to-compose"
log "Step 6/8: Swapping nginx back to compose services..."

cat "$NGINX_CONF_BAK" > "$NGINX_CONF"
docker exec alchymine-nginx cat /etc/nginx/nginx.conf | cmp -s - "$NGINX_CONF"

if docker exec alchymine-nginx nginx -t 2>&1; then
  docker exec alchymine-nginx nginx -s reload
  verify_route primary
  log "Nginx now routing to compose services"
else
  err "Nginx config test failed on restore — temp containers still serving"
  err "Follow docs/operations/purpose-release.md to validate and restore primary routing."
  false  # triggers EXIT trap
fi

# ── Step 7: Cleanup ─────────────────────────────────────────────────────────
PHASE="cleanup"
log "Step 7/8: Cleanup..."

# Allow in-flight requests and the API shutdown hooks to finish. A container
# blocked beyond the grace period still leaves a log and recovery evidence.
docker stop --timeout 120 alchymine-api-tmp alchymine-web-tmp
docker rm alchymine-api-tmp alchymine-web-tmp
TEMPS_RUNNING=false

rm -f "$NGINX_CONF_BAK"

# Keep rollback images. Disk maintenance is separate from a release.
echo "${VERSION}" > "$VERSION_FILE"

log "=========================================="
log "Deploy complete: v${VERSION} is live"
log "=========================================="
