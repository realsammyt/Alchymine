# Report backups and restore drills

For the operator taking a backup before the #342 report-protection upgrade (a
forward-only data format change), and for anyone checking that the nightly
backups can actually be restored.

## What the scripts do

`infrastructure/scripts/backup-db.sh` keeps its old arguments, environment
variables and schedule. Each run follows these rules.

- writes a custom-format `pg_dump`, gzip-compressed, owner-only (files `0600`,
  new directories `0700`).
- dumps to a hidden temp file, checks it with `gzip -t` and
  `pg_restore --list`, and only then names it `<db>_<YYYYMMDD_HHMMSS>.sql.gz`.
  A failed run cannot replace an existing archive.
- prunes `<db>_*.sql.gz` files older than `BACKUP_RETENTION` days (default 30,
  `0` keeps all) from the top of the backup directory, and only after the new
  backup has passed its checks.
- has `--dry-run`, which shows the plan and how many old files would be pruned
  without dumping, writing or deleting.

`infrastructure/scripts/restore-db.sh` no longer restores over the live
database. Choose one of two modes.

- `--check <file>` checks the archive (`gzip -t`, `pg_restore --list`, table
  data present) without contacting any database.
- `<file> <restore_name>` is a restore drill. It checks the archive first, then
  runs `CREATE DATABASE` for a new database whose name starts with `restore_`.
  If that name already exists, creation fails and nothing is restored. It
  restores in one transaction and stops at the first error, then reports the
  public table count and the Alembic revision. The script only prints the
  `dropdb` command. Verify the drill name and host before removing the copy.

Both scripts run their tools inside the `alchymine-db` container with
`docker exec` when it is running, so the client matches the server version.
Set `POSTGRES_CONTAINER` to point at another container. If no such container
is running, they use local `pg_dump`/`pg_restore`/`psql` with `POSTGRES_HOST`
and `POSTGRES_PORT`. Passwords come from libpq (`~/.pgpass` or `PGPASSWORD` in
your own shell). The scripts never read `.env` files and never print a password.

Set `REQUIRE_CONTAINER=1` to stop if the specified container is unavailable.
The [hosted preflight](purpose-release.md#run-the-hosted-preflight) uses this
mode for both commands. It keeps the archive in its own owner-only directory
and runs the restore in a temporary PostgreSQL container with no external network.

They read `POSTGRES_USER` and `POSTGRES_DB` from the environment. The default
for both is `alchymine`, the same as in compose. If production uses other
names, export just those two variables before running the scripts.

## Before the upgrade (on the droplet, as `alchymine`)

```bash
cd /home/alchymine/Alchymine
bash infrastructure/scripts/backup-db.sh --dry-run backups
bash infrastructure/scripts/backup-db.sh backups
ls -l backups/
bash infrastructure/scripts/restore-db.sh --check backups/alchymine_YYYYMMDD_HHMMSS.sql.gz
```

A backup holds only what was committed when `pg_dump` started. New reports and
journal entries written after that are not in it. Take the backup right before
the upgrade, and stop writes first if you need an exact point to return to.

## Restore drill

Prefer running the drill off the droplet. An earlier host had only 2 GB of RAM
and no swap. A drill on the live server uses its memory and disk, and puts a second
copy of real user data next to the first.

Off-host, use a throwaway container on the same image as production
(`postgres:15-alpine`). A Debian-based image can sort text differently, which
affects indexes.

```bash
scp alchymine@<droplet>:/home/alchymine/Alchymine/backups/alchymine_YYYYMMDD_HHMMSS.sql.gz .
docker run -d --rm --name alchymine-drill-pg --network none \
  -e POSTGRES_USER=alchymine -e POSTGRES_HOST_AUTH_METHOD=trust postgres:15-alpine
until docker exec alchymine-drill-pg pg_isready -q -h 127.0.0.1 -U alchymine; do sleep 1; done
POSTGRES_CONTAINER=alchymine-drill-pg bash infrastructure/scripts/restore-db.sh \
  alchymine_YYYYMMDD_HHMMSS.sql.gz restore_drill_YYYYMMDD
docker stop alchymine-drill-pg   # --rm removes the container and its data
```

The container has no network and no published port. `trust` auth only applies
inside it. Delete the copied backup when you are done.

On the droplet, only if `free -m` and `df -h` show room:

```bash
bash infrastructure/scripts/restore-db.sh backups/alchymine_YYYYMMDD_HHMMSS.sql.gz restore_drill_YYYYMMDD
docker exec alchymine-db dropdb -U alchymine restore_drill_YYYYMMDD
```

A pass means the archive is readable, every object restored into a fresh
database without error, the database has public tables, and the Alembic
revision printed is the one production was on when the backup was taken.

If the restore fails, the drill database stays (empty, since the restore runs
in one transaction) and the live database is untouched. `pg_restore`'s messages
can quote private rows, so they go to an owner-only file under `$TMPDIR` whose
path the script prints. Read it, delete it, then drop the drill database.

Putting a backup back into production is a separate, reviewed manual step. No
script does it.

## Encryption key

Encrypted columns are stored in the backup as ciphertext. Reading them needs
`ALCHYMINE_ENCRYPTION_KEY`. The key is not in the backup, and these scripts
never read it.

- Keep a copy of the key somewhere other than the backups (a password manager
  or secret store). Without it, a restored database cannot decrypt those
  fields. If the key and the backups are stored together, one leak exposes both.
- Not everything is encrypted. Account and waitlist emails are plaintext, and
  report PDFs stored before the #342 change may be too. Treat every backup file
  as private user data.

## Retention and off-host copies

Backups that stay in `backups/` on the droplet are lost with the droplet.
Pull copies to a second machine or to storage you control, encrypted at rest
(for example with `age` or `gpg`), and run the drill on one of those copies
from time to time. `BACKUP_RETENTION` only prunes the on-host directory, so
off-host copies need their own retention policy.

## Limitations

- One database only. Roles and other cluster-wide settings are not in the dump.
- The fresh installer uses `umask 077` before opening `backups/backup.log`.
  Check the owner and permissions of an existing log and cron entry separately.
- A `kill -9` partway through a backup can leave a hidden
  `.alchymine_<timestamp>.XXXXXX` temp file (`0600`). It is never pruned or
  restored automatically. Delete it by hand.
- The automated script tests use stand-ins. A separate PostgreSQL 15 drill with
  synthetic data restored 26 tables at revision 0023, refused a second restore to
  the same name and verified that encrypted content could be read with the test
  key. This says nothing about your particular archive. Run the drill on that
  archive and check a known synthetic record privately with the matching key.
