#!/usr/bin/env bash
# ============================================================================
# Alchymine — PostgreSQL Restore Drill
# Proves a backup from backup-db.sh restores by loading it into a NEW, empty
# database. It never drops, cleans or replaces an existing database, never
# writes to the live POSTGRES_DB, and only reads the backup file.
#
# Usage:
#   ./restore-db.sh --check <backup.sql.gz>                # verify the archive; no database contact
#   ./restore-db.sh <backup.sql.gz> <restore_new_name>     # restore drill into a new database
#
# The target name must start with "restore_" and use only a-z, 0-9 and _.
# CREATE DATABASE is the existence check: if the name is taken (even by a
# drill started a moment ago) it fails and nothing is restored.
#
# Environment variables (same defaults as backup-db.sh):
#   POSTGRES_USER, POSTGRES_DB, POSTGRES_HOST, POSTGRES_PORT, POSTGRES_CONTAINER
#   REQUIRE_CONTAINER=1 refuses fallback to local PostgreSQL tools
#
# Putting a backup back into production is deliberately not scripted; see
# docs/operations/report-backups.md.
# ============================================================================
set -euo pipefail
umask 077

fail() {
    echo "ERROR: $*" >&2
    exit 1
}
usage() {
    echo "Usage: $0 --check <backup.sql.gz>" >&2
    echo "       $0 <backup.sql.gz> <restore_new_name>" >&2
    exit 2
}

CHECK_ONLY=0
TARGET_DB=""
if [ "${1:-}" = "--check" ]; then
    [ $# -eq 2 ] || usage
    CHECK_ONLY=1
    BACKUP_FILE="$2"
elif [ $# -eq 2 ]; then
    BACKUP_FILE="$1"
    TARGET_DB="$2"
elif [ $# -eq 1 ]; then
    echo "Refusing: restoring over the live database was removed. Restore into a new database instead." >&2
    usage
else
    usage
fi

# ── Configuration ────────────────────────────────────────────────────────────
POSTGRES_USER="${POSTGRES_USER:-alchymine}"
POSTGRES_DB="${POSTGRES_DB:-alchymine}"
POSTGRES_HOST="${POSTGRES_HOST:-db}"
POSTGRES_PORT="${POSTGRES_PORT:-5432}"
POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-alchymine-db}"

[[ $POSTGRES_USER =~ ^[A-Za-z_][A-Za-z0-9_-]{0,62}$ ]] || fail "POSTGRES_USER is not a plain identifier."
[[ $POSTGRES_DB =~ ^[A-Za-z_][A-Za-z0-9_-]{0,62}$ ]] || fail "POSTGRES_DB is not a plain identifier."
[[ $POSTGRES_HOST =~ ^[A-Za-z0-9/][A-Za-z0-9._/-]*$ ]] || fail "POSTGRES_HOST is not a plain host name or socket directory."
[[ $POSTGRES_PORT =~ ^[0-9]{1,5}$ ]] || fail "POSTGRES_PORT is not a port number."
[[ $POSTGRES_CONTAINER =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || fail "POSTGRES_CONTAINER is not a container name."
if [ "${CHECK_ONLY}" = 0 ]; then
    [[ $TARGET_DB =~ ^restore_[a-z0-9_]{1,55}$ ]] \
        || fail "Target must be a new name like restore_$(date +%Y%m%d) (prefix restore_, then a-z, 0-9, _)."
    [ "${TARGET_DB}" != "${POSTGRES_DB}" ] || fail "Target must not be the live database."
fi
[ -f "${BACKUP_FILE}" ] && [ -r "${BACKUP_FILE}" ] || fail "Backup file not found or not readable: ${BACKUP_FILE}"

# ── Tools: exec into the running db container, or local client tools ────────
container_running() {
    local names
    command -v docker >/dev/null 2>&1 || return 1
    names="$(docker ps --format '{{.Names}}' 2>/dev/null)" || return 1
    grep -qxF -- "${POSTGRES_CONTAINER}" <<<"${names}"
}

if container_running; then
    MODE="docker exec ${POSTGRES_CONTAINER}"
    run_pg() { docker exec -i "${POSTGRES_CONTAINER}" "$@"; }
    CONN=(-U "${POSTGRES_USER}")
    PSQL_HINT="docker exec -it ${POSTGRES_CONTAINER} psql -U ${POSTGRES_USER} -d ${TARGET_DB}"
    DROP_HINT="docker exec ${POSTGRES_CONTAINER} dropdb -U ${POSTGRES_USER} ${TARGET_DB}"
elif [[ ${REQUIRE_CONTAINER:-0} == 1 ]]; then
    fail "Expected database container is unavailable. No fallback permitted."
elif command -v pg_restore >/dev/null 2>&1 && command -v psql >/dev/null 2>&1; then
    MODE="local tools (${POSTGRES_HOST}:${POSTGRES_PORT})"
    run_pg() { "$@"; }
    CONN=(-h "${POSTGRES_HOST}" -p "${POSTGRES_PORT}" -U "${POSTGRES_USER}")
    PSQL_HINT="psql ${CONN[*]} -d ${TARGET_DB}"
    DROP_HINT="dropdb ${CONN[*]} ${TARGET_DB}"
else
    fail "Neither a running ${POSTGRES_CONTAINER} container nor local pg_restore and psql is available."
fi

# pg_restore stops reading after the table of contents; drain the rest so gzip never hits SIGPIPE.
list_archive() {
    gzip -dc -- "$1" | {
        rc=0
        run_pg pg_restore --list || rc=$?
        cat >/dev/null
        exit "${rc}"
    }
}

echo "=== Alchymine Restore Drill ==="
echo "Backup file: ${BACKUP_FILE}"
echo "Tools:       ${MODE}"
echo ""

# ── 1. Verify the archive before any database is touched ─────────────────────
gzip -t -- "${BACKUP_FILE}" || fail "Backup is not a valid gzip file; nothing was restored."
TOC="$(list_archive "${BACKUP_FILE}")" || fail "pg_restore --list cannot read the archive; nothing was restored."
DATA_ENTRIES=$(awk '/ TABLE DATA /{n++} END{print n+0}' <<<"${TOC}")
[ "${DATA_ENTRIES}" -gt 0 ] || fail "Archive holds no table data; nothing was restored."
echo "Archive OK: gzip -t and pg_restore --list pass, ${DATA_ENTRIES} table data entries."

if [ "${CHECK_ONLY}" = 1 ]; then
    echo "Check only: no database was contacted."
    exit 0
fi

# ── 2. Create the drill database (fails if the name already exists) ──────────
echo "Creating new database ${TARGET_DB}..."
run_pg psql "${CONN[@]}" -d postgres -X -q -v ON_ERROR_STOP=1 \
    -c "CREATE DATABASE \"${TARGET_DB}\" TEMPLATE template0" \
    || fail "Could not create ${TARGET_DB} (it may already exist). Nothing was restored and no database was changed."

# ── 3. Restore; stop on the first error ──────────────────────────────────────
LOG_FILE="$(mktemp "${TMPDIR:-/tmp}/alchymine-${TARGET_DB}.XXXXXX")"
echo "Restoring into ${TARGET_DB}..."
if ! gzip -dc -- "${BACKUP_FILE}" | run_pg pg_restore "${CONN[@]}" -d "${TARGET_DB}" \
    --exit-on-error --single-transaction --no-owner --no-privileges 2>"${LOG_FILE}"; then
    echo "ERROR: pg_restore failed. ${TARGET_DB} was left in place for inspection; the live database was not touched." >&2
    echo "pg_restore messages can quote private rows, so they were kept out of this output:" >&2
    echo "  ${LOG_FILE} (owner-only; delete it after reading)" >&2
    echo "Remove the drill database: ${DROP_HINT}" >&2
    exit 1
fi
rm -f -- "${LOG_FILE}"

# ── 4. Sanity-check the result (schema metadata only, no row contents) ──────
query() { run_pg psql "${CONN[@]}" -d "${TARGET_DB}" -X -A -t -q -v ON_ERROR_STOP=1 -c "$1"; }
TABLES="$(query "SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname = 'public'")" \
    || fail "Restored, but could not count tables in ${TARGET_DB}."
[[ $TABLES =~ ^[1-9][0-9]*$ ]] || fail "Restore finished but ${TARGET_DB} has no public tables."
HAS_ALEMBIC="$(query "SELECT to_regclass('public.alembic_version') IS NOT NULL")" \
    || fail "Restored, but could not check the migration table in ${TARGET_DB}."
REVISION="none"
if [ "${HAS_ALEMBIC}" = "t" ]; then
    REVISION="$(query "SELECT string_agg(version_num, ',') FROM public.alembic_version")" \
        || fail "Restored, but could not read the migration revision in ${TARGET_DB}."
fi

echo ""
echo "=== Restore drill passed ==="
echo "Database:          ${TARGET_DB} (new; ${POSTGRES_DB} was not touched)"
echo "Public tables:     ${TABLES}"
echo "Alembic revision:  ${REVISION}"
echo ""
echo "Inspect:  ${PSQL_HINT}"
echo "It holds real user data. Remove it when done:"
echo "  ${DROP_HINT}"
