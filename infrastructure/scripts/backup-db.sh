#!/usr/bin/env bash
# ============================================================================
# Alchymine — PostgreSQL Database Backup
# Writes a verified, owner-only, gzip-compressed custom-format pg_dump.
#
# Usage:
#   ./backup-db.sh                         # Backs up to ./backups/
#   ./backup-db.sh /path/to/backups        # Backs up to specified directory
#   ./backup-db.sh --dry-run [dir]         # Shows the plan; dumps, writes and deletes nothing
#
# Environment variables (from .env.production or defaults):
#   POSTGRES_USER       — database user (default: alchymine)
#   POSTGRES_DB         — database name (default: alchymine)
#   POSTGRES_HOST       — database host for local tools (default: db)
#   POSTGRES_PORT       — database port for local tools (default: 5432)
#   POSTGRES_CONTAINER  — running container to exec into (default: alchymine-db)
#   REQUIRE_CONTAINER   — set to 1 to refuse fallback to local PostgreSQL tools
#   BACKUP_RETENTION    — days to keep backups, 0 keeps all (default: 30)
#
# The dump goes to a hidden owner-only temp file, is checked with gzip -t and
# pg_restore --list, and only then gets its final <db>_<timestamp>.sql.gz
# name, so a failed run never leaves a partial or unverified archive behind.
# Old backups are pruned only after a new one has been verified.
# ============================================================================
set -euo pipefail
umask 077

fail() {
    echo "ERROR: $*" >&2
    exit 1
}

DRY_RUN=0
if [ "${1:-}" = "--dry-run" ]; then
    DRY_RUN=1
    shift
fi
if [ $# -gt 1 ]; then
    echo "Usage: $0 [--dry-run] [backup-dir]" >&2
    exit 2
fi

# ── Configuration ────────────────────────────────────────────────────────────
POSTGRES_USER="${POSTGRES_USER:-alchymine}"
POSTGRES_DB="${POSTGRES_DB:-alchymine}"
POSTGRES_HOST="${POSTGRES_HOST:-db}"
POSTGRES_PORT="${POSTGRES_PORT:-5432}"
POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-alchymine-db}"
BACKUP_RETENTION="${BACKUP_RETENTION:-30}"

BACKUP_DIR="${1:-$(dirname "$0")/../backups}"
TIMESTAMP="$(date +%Y%m%d_%H%M%S)"
BACKUP_FILE="${BACKUP_DIR}/${POSTGRES_DB}_${TIMESTAMP}.sql.gz"

[[ $POSTGRES_USER =~ ^[A-Za-z_][A-Za-z0-9_-]{0,62}$ ]] || fail "POSTGRES_USER is not a plain identifier."
[[ $POSTGRES_DB =~ ^[A-Za-z_][A-Za-z0-9_-]{0,62}$ ]] || fail "POSTGRES_DB is not a plain identifier."
[[ $POSTGRES_HOST =~ ^[A-Za-z0-9/][A-Za-z0-9._/-]*$ ]] || fail "POSTGRES_HOST is not a plain host name or socket directory."
[[ $POSTGRES_PORT =~ ^[0-9]{1,5}$ ]] || fail "POSTGRES_PORT is not a port number."
[[ $POSTGRES_CONTAINER =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || fail "POSTGRES_CONTAINER is not a container name."
[[ $BACKUP_RETENTION =~ ^[0-9]+$ ]] || fail "BACKUP_RETENTION must be a whole number of days."
[[ $BACKUP_DIR != -* ]] || fail "Backup directory must not start with '-'."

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
elif [[ ${REQUIRE_CONTAINER:-0} == 1 ]]; then
    fail "Expected database container is unavailable. No fallback permitted."
elif command -v pg_dump >/dev/null 2>&1 && command -v pg_restore >/dev/null 2>&1; then
    MODE="local pg_dump (${POSTGRES_HOST}:${POSTGRES_PORT})"
    run_pg() { "$@"; }
    CONN=(-h "${POSTGRES_HOST}" -p "${POSTGRES_PORT}" -U "${POSTGRES_USER}")
else
    fail "Neither a running ${POSTGRES_CONTAINER} container nor local pg_dump and pg_restore is available."
fi

# pg_restore stops reading after the table of contents; drain the rest so gzip never hits SIGPIPE.
list_archive() {
    gzip -dc -- "$1" | (
        rc=0
        run_pg pg_restore --list || rc=$?
        cat >/dev/null
        exit "${rc}"
    )
}

old_backups() {
    find "${BACKUP_DIR}" -maxdepth 1 -type f -name "${POSTGRES_DB}_*.sql.gz" -mtime +"${BACKUP_RETENTION}" "$@"
}

echo "=== Alchymine Database Backup ==="
echo "Timestamp:  ${TIMESTAMP}"
echo "Database:   ${POSTGRES_DB} via ${MODE}"
echo "Output:     ${BACKUP_FILE}"
echo ""

if [ "${DRY_RUN}" = 1 ]; then
    if [ "${BACKUP_RETENTION}" -gt 0 ] && [ -d "${BACKUP_DIR}" ]; then
        WOULD_DELETE=$(old_backups -print | wc -l)
        echo "Would remove ${WOULD_DELETE} backup(s) older than ${BACKUP_RETENTION} days after a verified backup."
    fi
    echo "Dry run: nothing was dumped, written or deleted."
    exit 0
fi

# ── Dump to a hidden temp file ──────────────────────────────────────────────
mkdir -p -- "${BACKUP_DIR}"
TMP_FILE="$(mktemp "${BACKUP_DIR}/.${POSTGRES_DB}_${TIMESTAMP}.XXXXXX")"
trap 'rm -f -- "${TMP_FILE}"' EXIT
trap 'exit 1' HUP INT TERM

echo "Dumping..."
run_pg pg_dump "${CONN[@]}" -d "${POSTGRES_DB}" --format=custom --no-owner --no-privileges \
    | gzip >"${TMP_FILE}" \
    || fail "pg_dump failed; no backup was written."

# ── Verify, then publish under the final name ───────────────────────────────
gzip -t -- "${TMP_FILE}" || fail "Compressed dump failed gzip -t; discarded."
list_archive "${TMP_FILE}" >/dev/null || fail "Dump failed pg_restore --list; discarded."
ln -- "${TMP_FILE}" "${BACKUP_FILE}" || fail "${BACKUP_FILE} already exists; it was not overwritten."
rm -f -- "${TMP_FILE}"

BACKUP_SIZE=$(du -h -- "${BACKUP_FILE}" | cut -f1)
echo ""
echo "Backup completed and verified (gzip -t, pg_restore --list)."
echo "File: ${BACKUP_FILE}"
echo "Size: ${BACKUP_SIZE}"

# ── Cleanup old backups ─────────────────────────────────────────────────────
if [ "${BACKUP_RETENTION}" -gt 0 ]; then
    echo ""
    echo "Cleaning up backups older than ${BACKUP_RETENTION} days..."
    DELETED=$(old_backups -delete -print | wc -l)
    echo "Removed ${DELETED} old backup(s)."
fi

echo ""
echo "=== Backup complete ==="
