# Releasing Purpose Path and encrypted reports

Use this checklist on an existing Alchymine installation before the first release with migrations 0020 through 0023. Keep a copy off the host. For a fresh server start with the [deployment guide](../guides/deployment-guide.md). Never launch a second stack on top of an existing installation.

## Before approving a release

1. Use the exact reviewed commit with passing CI, including the worker image, the mobile browser tests and the pack boundary. Confirm that the repository variable `NEXT_PUBLIC_SITE_URL` is the lowercase HTTPS origin that will serve this release. It defaults to `https://alchymine.com`. Keep `NEXT_PUBLIC_API_URL` empty for same-origin requests. Rebuild the social assets and both worksheets for any other domain using [the asset instructions](../marketing/assets.md).
2. Verify the production host and the container registry against the release environment. The release job runs on publication of a stable GitHub release. A prerelease builds and tests images without switching production. A tag, a merge or a passing test suite alone doesn't roll this out.
3. Verify DNS and the existing certificate, free disk for images plus the dump and working space, and room for two additional containers. The script refuses to start below **1.5 GiB of available RAM plus free swap**. Size the host for actual load as well. Under sustained pressure resize first. One older 2 GB host had no swap. Measure again.
4. Use a current Docker Compose v2 supporting `!reset`, `run --pull never` and `up --wait`. Confirm GNU tar, tee, timeout, cmp and flock are present. Use the `alchymine` account in `/home/alchymine/Alchymine`. Keep `.env.production` mode 0600 and readable by the deploy account. Compare setting **names** to [the sample](../../.env.production.example). Don't source the file or print the resolved Compose environment.
5. Keep `ALCHYMINE_ENCRYPTION_KEY` and `JWT_SECRET_KEY` unchanged. Verify the API and worker use the same values. Check that a separately protected copy of the encryption key opens a known synthetic record on the restored database. A fresh key cannot recover old data. Preserve existing database and Redis credentials. For new setups generate separate URL-safe credentials.
6. Set `DOMAIN`, `FRONTEND_URL` and `NEXT_PUBLIC_SITE_URL` once each as unquoted literals without a final slash. For the default domain the latter two are `https://alchymine.com`. Restrict `ALLOWED_ORIGINS` accordingly. Check `RESEND_API_KEY`, a verified `EMAIL_FROM` and a monitored `FEEDBACK_NOTIFY_EMAIL` (falls back to `ADMIN_EMAIL`). Have someone check `/admin/feedback` even when mail fails. Keep Stripe credentials off the production host.
7. Follow the [backup and restore drill](report-backups.md). Use an isolated restore, match the revision and table count, and test migrations there before the production change. Archive and key stay separate. Quiesce writes if an exact point-in-time copy is required.

On a proxied origin, check [the trusted edge settings](../guides/deployment-guide.md#what-proxied-means) and compare the current IPv4 and IPv6 ranges with nginx. A changed proxy range can make independent visitors share a limit.

### Check an older installation

Deployment now requires `RESEND_API_KEY` and a verified `EMAIL_FROM` even on hosts set up before reset mail existed. A blank key blocks API startup. The release checks presence and key format, but it cannot prove inbox delivery or decryptability of old records. Prove both on a protected copy. Keep the existing data key. The 448 MiB production worker runs a single slot even if an old file sets `CELERY_WORKER_CONCURRENCY=2` or `4`. Remove that obsolete override. A larger pool needs a separate measured memory budget.

The rolling path needs a local Linux Docker daemon, working nginx, API and web containers and the existing healthy data services. Check the running mounts against the **current** host files before releasing. Some older updates replaced files underneath single-file bind mounts. Equal content alone cannot detect this.

```bash
cd /home/alchymine/Alchymine
docker ps -a --filter name=alchymine- --format '{{.Names}} {{.Status}}'
stat -c '%d:%i %n' infrastructure/nginx/{nginx.conf,ssl-params.conf}
docker exec alchymine-nginx stat -c '%d:%i %n' /etc/nginx/nginx.conf /etc/nginx/conf.d/ssl-params.conf
```

Match the device and inode for each pair. For a mismatch, first rule out an interrupted release. Preserve both configurations and check upstreams, certificates and domain. During a maintenance window use the **currently serving** version's Compose project and exact nginx image to test the intended mounts with `dc run --rm --no-deps --pull never nginx nginx -t`. Only after that passes, use `dc up -d --no-deps --no-build --pull never --force-recreate nginx`, repeat the comparison and check the public origin. The host shell below defines `dc`. This briefly interrupts traffic. If either upstream is unavailable, follow the [maintenance procedure](#maintenance-when-the-site-is-already-down).

The rolling path accepts an absent or stopped worker. Check why it stopped and inspect queue depth first. A failed rollout only restarts a worker it stopped itself. After a successful upgrade confirm a PDF can be delivered by the new worker. If a legacy `alchymine-pdf` container remains, verify its identity and that nothing else uses it. Disable its restart policy and retire that one container during maintenance. Moving the service into an optional Compose profile does not stop an existing copy.

### Verify the deployment channel

Set `DEPLOY_HOST_FINGERPRINT` in the GitHub production environment. [Verify the key selected by the SSH action](../guides/deployment-guide.md#deployment-secrets) through the provider console. It can differ from the key your terminal selects. The Diagnose workflow is read-only. It cannot install, rotate credentials, restart services or recover a deployment.

Pass `--env-file .env.production` for Compose interpolation. The API and worker each receive an explicit list of variables. An extra setting in that file does not automatically reach a container. Check a new setting in [the service definitions](../../infrastructure/docker-compose.yml) and the [production overrides](../../infrastructure/docker-compose.prod.yml) before relying on it. The new Redis definition passes a hashed default-user ACL on stdin, requires authentication and uses `noeviction`. Check that unauthenticated requests fail, the health check succeeds and memory has headroom. Queue writes can fail at the limit. Treat those failures as urgent, and never clear the queue to make space. See [Redis memory management](https://redis.io/docs/latest/develop/reference/eviction/).

### Run the hosted preflight

For the existing `alchymine.com` installation, open **Actions → Release preflight → Run workflow** on the default branch. Check the run’s commit against the release candidate. The workflow takes the deployment locks and uses a separate source archive. It cannot publish a release. Choose the operation for this maintenance window.

| Operation | What happens |
| --- | --- |
| `inspect` | Check service health, resources, certificate, nginx mounts, configuration and key continuity. Check the sender domain with a read-only Resend request. Count outstanding jobs and read the live schema. No backup, mail or service changes. |
| `rehearse` | Also take a protected backup and restore it on the same host in a disposable PostgreSQL container without external networking. Compare revision and public table count, migrate the copy to 0023, check the sealed marker and confirm the source revision and table count stayed unchanged. |
| `prepare-legacy` | Only for 0.26.2. Repeat the rehearsal before making any changes. Fill missing public URL settings and correct an absent, blank or obsolete default sender to `noreply@alchymine.com`. If identical files have stale mounts, syntax-test fresh mounts and recreate only nginx with its existing image and Compose project. Expect a brief traffic interruption in that case. |

The first two operations stop with a preparation notice when the older installation still needs changes. Different nginx file contents, unexpected Compose files during proxy replacement or changed credentials require manual review. Never retry a failed switch blindly. Check the existing upstream and the public site before publishing. The application rollout leaves the running Redis and nginx images in place. Schedule their upgrades separately.

Before a rehearsal, seal the public phrase `release probe` on a trusted machine using the separately protected copy of the existing Fernet key. This example needs Python with `cryptography` and an authenticated GitHub CLI. It passes only ciphertext to GitHub. The worker checks it after migration without reading any customer record. A mismatch blocks preparation. If the saved key is missing, recover the original from trusted storage before proceeding.

```bash
python3 - <<'PY'
from getpass import getpass
from subprocess import run
from cryptography.fernet import Fernet

marker = Fernet(getpass("Existing data encryption key: ").encode()).encrypt(b"release probe")
run(["gh", "secret", "set", "RELEASE_BACKUP_PROBE", "--env", "production",
     "-R", "realsammyt/Alchymine"], input=marker, check=True)
PY
```

Each drill keeps a separate `0600` archive under `backups/release-*/` on the host. Review these directories under the backup retention policy. Routine top-level pruning skips them. The archive contains private data. Keep it out of CI artifacts and protect an off-host copy separately. If a run is interrupted, check for a leftover `alchymine-drill-*` container before retrying. Confirm its exact identity and that the run has ended before stopping it. For a manual drill, follow [the backup guide](report-backups.md).

### Rehearse with the exact images

The release job pulls the current base and rebuilds the runtime layer for each image to refresh system packages. See [Docker’s cache rules](https://docs.docker.com/build/cache/invalidation/). On a trusted test machine with Docker Compose, pull the three candidate tags from GHCR and verify their revision labels against the reviewed commit. Substitute the reviewed numeric tag for `VERSION`. Run from that commit's repository root.

```bash
: "${VERSION:?Set the reviewed version without v}"
IMAGE_PREFIX=ghcr.io/realsammyt/alchymine
python3 tests/infrastructure/smoke_release.py \
  --api "$IMAGE_PREFIX-api:$VERSION" \
  --worker "$IMAGE_PREFIX-worker:$VERSION" \
  --web "$IMAGE_PREFIX-web:$VERSION"
```

The check uses generated credentials, fresh stores, no published ports and an internal network. It queues a report with the worker stopped, examines the encrypted inputs and ID-only job, then starts the worker and checks the PDF and account isolation. It cleans up its own containers and volumes. It cannot validate the deployed TLS certificate, provider delivery, a real backup or live payment behavior. A failed rehearsal blocks switching production.

### Host shell

Run from the application root. Replace the version below with the reviewed image tag without its leading `v`. For recovery use the release that began the switch even if `.deployed-version` still names the previous version.

```bash
cd /home/alchymine/Alchymine
export DEPLOY_VERSION=0.0.0  # replace before running
dc() {
  docker compose --env-file .env.production \
    -f infrastructure/docker-compose.yml \
    -f infrastructure/docker-compose.prod.yml \
    -f infrastructure/docker-compose.deploy.yml "$@"
}
dc config --quiet
dc ps
free -m
df -h /var/lib/docker .
docker compose version
```

## Migration check

Check the current database first. The second query applies only if revision 0018 has landed. Substitute the configured PostgreSQL role and database if different.

```bash
dc exec -T db psql -X -v ON_ERROR_STOP=1 -U alchymine -d alchymine <<'SQL'
SELECT version_num FROM alembic_version;
SELECT count(*) AS duplicate_completions FROM (
  SELECT user_id, practice_log_id FROM integration_entries
  WHERE practice_log_id IS NOT NULL
  GROUP BY user_id, practice_log_id HAVING count(*) > 1
) grouped;
SQL
```

If the count is nonzero, stop. Resolve [#290](https://github.com/realsammyt/Alchymine/issues/290) with a reviewed, backed-up cleanup that preserves writing. Migration 0019 refuses to discard duplicate reflections. Investigate an unknown revision or missing version table on an existing database. Never guess a stamp. Confirm one Alembic head and a successful `alembic upgrade head` on the isolated copy.

| Revision | Change |
| --- | --- |
| 0019 | One integration entry per account and completed practice |
| 0020 | One encrypted purpose path per account |
| 0021 | Daily event totals and optional waitlist interest |
| 0022 | SQLite admin audit key compatibility |
| 0023 | Separate saved markers for self-check and reading prompts |

The report and assessment changes also include an application-level format change. New private fields are encrypted on write. Historical plaintext remains readable and isn't automatically rewritten. Existing Redis jobs and results may contain old payloads until consumed or expired. Protect the queue and backups as private data. Never flush a production queue to clear a warning.

## Maintenance when the site is already down

Use a supervised maintenance window if an existing server has lost its API, web or nginx container. For a partially switched deployment follow [Recovery](#recovery) instead. Keep new traffic at a maintenance page. Confirm no release runs, take both locks as in Recovery, and verify the mounted database, Redis and certificate volumes belong to this installation. Never initialize empty replacements. Keep the current Compose project name. Confirm a protected backup and resolve the migration checks above first.

1. Stop any remaining application writers and scheduled producers. Drain the old worker with `docker stop --timeout 650 alchymine-worker` only if present and running. Disable restart on the old application containers before the change. Confirm the broker has no other consumers of the report queue. Leave the healthy database and Redis running.
2. Prepare a separate copy of the approved release's operator files. Render its two nginx files for the actual domain, including certificate paths. Preserve the previous files off the active paths. Install only the reviewed `infrastructure` directory, `docs/operations` and `.env.production.example` into the existing installation. Keep `.env.production` intact. Use the host shell above with the target version. Never copy a repository over a live bind mount.
3. Privately check `dc config --quiet`. Pull the API, worker, web and nginx images. Verify the three application images' `org.opencontainers.image.revision` labels against the approved commit. Verify the app settings before migration. Run each command separately and stop on any failure. The first command suppresses settings errors that could contain values.

   ```bash
   dc run --rm --no-deps --pull never api python -c 'from alchymine.config import get_settings; from alchymine.db.encryption import verify_encryption_key; get_settings(); verify_encryption_key()' >/dev/null 2>&1
   dc run --rm --no-deps --pull never api alembic upgrade head
   dc up -d --no-deps --no-build --force-recreate --wait --wait-timeout 180 worker
   dc up -d --no-deps --no-build --force-recreate --wait --wait-timeout 180 api web
   dc run --rm --no-deps --pull never nginx nginx -t
   dc up -d --no-deps --no-build --force-recreate --wait --wait-timeout 180 nginx
   ```

4. From the first new worker start, recover forward with compatible images only. Keep traffic paused on failure. Confirm revision 0023, the primary route, both mount identities and the checks below. Record the successful version as described in Recovery, then restore inbound traffic.

## What switches

The release job stages the selected commit and checks each image revision. The host script verifies existing mounts, [renders the candidate Compose configuration](https://docs.docker.com/reference/cli/docker/compose/config/) privately and checks the API settings. It tests the rendered nginx configuration before installing files in place. Then it runs Alembic, checks the temporary API and web, and drains the old worker for up to 650 seconds. Reports can queue during the drain. The new worker understands old job arguments and new report-ID-only jobs. The old worker cannot run the latter. An old API cannot read the new encrypted report fields.

The first attempted nginx reload to the temporary upstreams is the **roll-forward boundary**. After it, recover with the same compatible release or a reviewed fix. Treat uncertain routing as having crossed the boundary. Never bring back an older worker, check out an older tree over the live mounts, run `compose down` or downgrade a production database during recovery.

The script verifies a fresh `X-Alchymine-Route: standby` response, brings up the new worker before the permanent API and web, then checks `primary` before retiring temporary containers. It leaves evidence on a failure after cutover. An interrupted SSH client can leave the remote command running. Check `deploys/deploy-*.log`, the lock files and container state before doing anything else. Keep logs private.

The rolling script replaces **only worker, API and web**. Changes to the running nginx image, Redis process settings and database container require a separate supervised maintenance window. Before that window verify volume names and backups, stop incoming writes, drain work and keep the existing volumes. Use the pinned Compose configuration above. Pull reviewed infrastructure images first. Apply any database and Redis changes before restarting their clients, then recreate nginx after both upstreams are healthy. Verify Redis uses `noeviction` and watch its memory. At the limit, writes can fail and callers need a clear retry path. See [Redis eviction policies](https://redis.io/docs/latest/develop/reference/eviction/).

## Recovery

1. Confirm the previous run has exited. From the same application root and shell as above, take both locks in the release job's order. Exit this shell to relinquish them when finished. If either lock is held, inspect the active run first.

   ```bash
   exec 8>deploys/archive.lock
   flock -n 8 || exit 1
   exec 9>deploys/deploy.lock
   flock -n 9 || exit 1
   dc ps -a
   docker ps -a --filter name=alchymine- --format '{{.Names}} {{.Image}} {{.Status}}'
   docker exec alchymine-nginx wget -S -O /dev/null -T 2 http://127.0.0.1/nginx-health 2>&1 |
     grep -i X-Alchymine-Route
   ```

2. If the log proves the switch was never attempted, check that primary traffic and the previously running worker recovered. The failure handler normally restores both. If release files changed, check the in-container config and host file still agree. Preserve the backup and any serving containers if in doubt. Resolve the original fault before retrying.
3. Once a switch may have been attempted, keep the serving temporary pair. Check that the installed Compose files, `DEPLOY_VERSION` and all three OCI `org.opencontainers.image.revision` labels match the approved commit. Verify migration 0023. If routing has already returned to healthy primary services on the approved images, skip recreation. Otherwise, after addressing the failure, restore the permanent services in this order. Do one step at a time and stop on any error.

   ```bash
   dc up -d --no-deps --no-build --force-recreate --wait --wait-timeout 180 worker
   dc up -d --no-deps --no-build --force-recreate --wait --wait-timeout 180 api web
   ```

4. Confirm `nginx.conf.deploy-bak` is the tested primary config with `server api:8000` and `server web:3000`. If absent, verify the current primary file against the reviewed release rendered for this domain. Restore a saved file **in place** so the running single-file bind keeps its inode. Never use `mv` or `sed -i` on a mounted file.

   ```bash
   conf=infrastructure/nginx/nginx.conf
   test -s "$conf.deploy-bak" || exit 1
   grep -q 'X-Alchymine-Route primary;' "$conf.deploy-bak" || exit 1
   cat "$conf.deploy-bak" > "$conf" || exit 1
   docker exec alchymine-nginx cat /etc/nginx/nginx.conf | cmp - "$conf"
   docker exec alchymine-nginx nginx -t && docker exec alchymine-nginx nginx -s reload
   docker exec alchymine-nginx wget -S -O /dev/null -T 2 http://127.0.0.1/nginx-health 2>&1 |
     grep -i 'X-Alchymine-Route: primary'
   ```

   A reload is asynchronous. Recheck on a fresh connection for up to 30 seconds. If the files differ, reload fails or traffic doesn't reach primary, preserve both pairs and the backup. Investigate the bind, upstream health, certificate or host resources before continuing. A missing backup must never be used with a redirection that could truncate the mounted file.

5. Smoke-test the public origin and authenticated report worker as below. Confirm no new traffic hits the temporary containers and allow existing streams to finish. Only then retire the named temporary containers, skipping any already removed. Record the version after success.

   ```bash
   docker stop --timeout 120 alchymine-api-tmp alchymine-web-tmp
   docker rm alchymine-api-tmp alchymine-web-tmp
   printf '%s\n' "$DEPLOY_VERSION" > .deployed-version
   rm -f infrastructure/nginx/nginx.conf.deploy-bak
   ```

## Verification and queue checks

- Check all thirteen entries in `/sitemap.xml` over HTTPS, including `/`, `/purpose`, `/guides`, its six articles, `/pricing`, `/blueprint-example`, `/about` and `/privacy`. Fetch `/share.png` and both worksheet PDFs. The anonymous session endpoint `/api/v1/auth/refresh/session` should return 200 with JSON `null` and `Cache-Control: no-store`. Private pages must stay out of the sitemap.
- On an isolated copy, use two synthetic accounts and an offline mail sink. Make a private guest plan, opt in to a local copy, sign in and import by explicit choice. Verify owner-only access and a stale-tab conflict. Check the short assessment, a Practice return visit, keyboard scrolling on the 90-day Journey chart, and removal of a test request with a separate code revocation. Check analytics opt-out before any public promotion.
- With a test account permitted to generate reports, check a queued job contains just its ID in an isolated broker. Confirm completion and a readable PDF for the owner and denied access for another account. Verify a known marker stays out of raw stored report fields and logs. Keep paid providers disabled for the drill. Never inspect queued bodies or private report values on production. In production, use the admin-only `GET /api/v1/reports/diagnose` and these read-only counts.

```bash
dc exec -T api python - <<'PY'
from redis import Redis
from alchymine.config import get_settings
broker = Redis.from_url(get_settings().celery_broker_url, socket_timeout=5)
for queue in ("reports", "celery"):
    print(queue, broker.llen(queue))
PY
dc exec -T db psql -X -v ON_ERROR_STOP=1 -U alchymine -d alchymine <<'SQL'
SELECT status, count(*) AS total,
       count(*) FILTER (WHERE updated_at < now() - interval '11 minutes') AS older_than_11m
FROM reports WHERE status IN ('pending', 'generating') GROUP BY status;
SQL
```

Queue lengths exclude in-flight work. Compare counts over time with worker health and recent failures. A row older than 11 minutes calls for investigation. An eligible redelivery can reclaim a stale generating row, but no timer enqueues it. An old consumer can acknowledge an incompatible message and leave a pending row with no job. Verify delivery history and the absence of active work before a reviewed, owner-scoped retry. Never replay a queue in bulk.

## Operator access

Only on a completely empty installation, use `dc exec api python -m alchymine.cli.bootstrap_admin --initialize` from a trusted interactive terminal. Supply an inbox you control and a unique password at the prompts. The program refuses redirected input and checks again under a database lock. The first admin is on the free plan. Sign in and open `/admin/growth`. No setup code is published.

If accounts already exist, independently verify the identity of the intended active account before promotion. Confirm `ADMIN_EMAIL` inside the API names that account exactly. The separate `dc exec api python -m alchymine.cli.bootstrap_admin` command promotes that existing account. Changing the setting alone won't grant privileges. Treat a refusal as a reason to check the installation and identity. Never delete accounts to rerun initialization.

## Limited beta access

The planner and the member assessment summary work on the free plan. Invitations don't grant paid features. If a consenting tester needs a cost-limited report trial, check `/admin/usage`, the current spend breaker, the usage ledger and the approved budget first. Use a trusted operator shell. Only an active admin can be named as the actor. The command checks that ID but shell access itself is privileged. Verify the person making the change independently.

```bash
dc exec -T api python -m alchymine.cli.beta_access grant --actor "$ADMIN_ID" --account "$TESTER_ID" --days 7
dc exec -T api python -m alchymine.cli.beta_access revoke --actor "$ADMIN_ID" --account "$TESTER_ID"
```

Each command previews one action. Append `--apply` only to the reviewed action. Grants last 1 to 28 days and apply to a different active invited free account with no trial, subscription or billing history. No automatic renewals. An expired grant loses access even before cleanup. Revoke a previous grant from this tool before granting again. Both writes are audited. Avoid copying identifiers into campaign notes.

The default beta allowance is 555 US cents of metered usage per UTC month. A grant crossing a month boundary can draw from two allowances. Use actual configured values and leave headroom for in-flight work and unmetered expenses. These controls aren't a guaranteed ceiling on a provider invoice. Review the [owner playbook](growth.md) before inviting another group.

## Checkout rehearsal

Production forces the rehearsal off. No public page takes payment. Use a separate development or staging database, test credentials, a dedicated Stripe test endpoint and a synthetic admin. Don't put secrets in a browser bundle, command history or logs.

1. Explicitly set `ENVIRONMENT=staging` or `development`, `BLUEPRINT_SANDBOX_ENABLED=true`, `STRIPE_TEST_SECRET_KEY` (`sk_test_` or `rk_test_`), `STRIPE_TEST_WEBHOOK_SECRET` (`whsec_`), and a bare lowercase HTTPS `FRONTEND_URL`. No path, trailing slash or query. Only development permits HTTP on localhost or 127.0.0.1. Restart the API. A failed configuration check disables the rehearsal.
2. Configure `POST /api/v1/checkout-sandbox/webhook` for `checkout.session.completed` in the test environment. Keep that endpoint separate from unrelated checkouts. Use the signing secret for that endpoint. See [Stripe testing](https://docs.stripe.com/testing) and [webhook signatures](https://docs.stripe.com/webhooks/signature).
3. Sign in to `/admin/usage` on exactly that origin. Record the previous verified time. Start a new attempt. Check the Stripe-hosted page shows a one-time USD 33.00 test amount. Use only Stripe test data. Cancel one attempt and verify the time doesn't change. Complete a fresh test card attempt.
4. A return URL is insufficient. Wait for the matching signed, paid test event. Confirm one updated `last_verified_at` for the initiating admin in `GET /api/v1/admin/checkout-sandbox`, unchanged for a second admin. Replay the same event in Stripe test mode and verify the receipt remains single. Confirm no plan, allowance, report or entitlement changed. Check that public pricing still offers interest only.
5. Disable the rehearsal, remove its credentials and disable its dedicated endpoint. Confirm the admin status is disabled again. Account for retained test attempts and receipts when retiring a staging database.

The webhook accepts signatures within five minutes, verifies the issued test session, amount, currency, mode and reference, and only records a paid completion. Delayed payment methods aren't part of this drill. A retry of the same attempt reuses its original session. Begin a fresh attempt after expiry. Rotating the JWT secret changes the keyed references and disconnects old receipts. Live sales require a separate approval and fulfilment path. See [the launch decisions](growth.md).
