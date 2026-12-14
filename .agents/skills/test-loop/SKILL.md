---
name: test-loop
description: Diagnose and fix Alchymine regressions. Accepts python, frontend, public, all or a specific test path. Runs focused checks before expanding to the project gates.
---

# Alchymine test loop

Read `HANDOFF.md`, active project instructions and `git status --short --branch`. Keep changes by others intact. Use a synthetic test environment, never production credentials, the live waitlist, mail delivery or a paid model. Inspect `.github/workflows/ci.yml` if these commands drift.

## Coordinate a shared checkout

If the user has stopped testing, leave test execution, collection, service startup and CI paused. Review source and existing logs only. Record the last finished check and any interrupted run.

- Each contributor owns a specific regression and the adjacent contract tests. For example, a planner save change needs both account-switch and stale-revision coverage. Return the affected paths, commands, counts, failures and outstanding risks. Flag shared fixtures, migrations and API contract changes for the coordinator.
- One coordinator owns the full gates for the integrated changes. Wait for overlapping edits to settle before starting them. Record the staged tree with `git write-tree` and check for unstaged changes before attributing results to that tree. If inputs changed during verification, identify the affected checks and rerun them against the final inputs. Keep every required pre-commit and CI check.

## Brief Neon for a timing review

Use this brief when the owner requests Neon. Pass only the relevant file paths and sanitized evidence. CI keeps `test-results-python-<version>/junit-results.xml` for seven days. Check the revision and environment before drawing conclusions from it.

> Read the available logs, CI workflow and fixtures. Do not edit files, collect or execute tests, or trigger CI. Identify repeated runs and rank the slowest measured suites. Separate measured costs from hypotheses. Trace one candidate to its source lines. Propose the smallest reversible change, the checks that protect it and a reason to reject it.

Use the [duration report](https://docs.pytest.org/en/stable/how-to/usage.html#profiling-test-execution-duration) from the full run. Check setup, calls and teardown. Group JUnit times by module to find small costs repeated across many cases. Compare the same test IDs and environment, including worker count. Change one variable at a time. Reject a speedup that loses coverage, adds skips or makes results depend on order.

Keep a fresh database for every test. Share only the empty schema or immutable migration image. Keep independent connections for races and an empty-database migration check. Keep full-cost password checks on registration, login, reset and hashing tests. If a test uses settings cached across calls, clear the cache on teardown. Mock paid services at the provider boundary.

Use `api_sessions` for ordinary API tests. Use `migration_db` or `migration_config` for in-process upgrades so Alembic leaves the worker's privacy filters and log capture intact. For a simulated connection refusal, enter `with database_outage:` after installing the test engine. The fixture checks that the code actually attempted a connection.

## Choose the smallest reproducer

Use the repo venv (`.venv\Scripts\python.exe` on Windows, `.venv/bin/python` on Linux). Examples below use PowerShell. Check dependency versions against the lockfiles. Use `npm ci` for a clean web install and avoid sharing a live dev server's `.next` directory with a production build.

- A Python path runs with `$env:CELERY_ALWAYS_EAGER='true'` then `.venv\Scripts\python.exe -m pytest path::test_name -v --tb=short`. An end-to-end queue check needs a real worker and eager mode off.
- A frontend path runs from `alchymine/web` with `npm test -- --runInBand --runTestsByPath src/path/to/test.tsx`. Pass a path relative to that directory.
- `public` uses a production web build with same-origin API and `NEXT_PUBLIC_SITE_URL=https://alchymine.com`. From `tests/e2e` run `npm ci --ignore-scripts`, `npx --no-install playwright install --only-shell chromium` and `npm test`. The runner starts a loopback server, stubs the API and rejects unexpected traffic. Use `E2E_WEB_ROOT` only to point to another local copy of the build. The smoke suite covers public behavior, not API integration.
- For explicit `python`, `frontend` or `all`, use the matching gates below. With no scope, start with the affected paths. Reserve the complete run for integration. An empty selection, an interrupted run or a known failing test is not a pass.

## Repair and prove

1. Record the failing behavior and the smallest relevant example. Add a regression test that fails for the right reason. Check whether a missing service, timezone, blocked storage or stale fixture explains it.
2. Trace the actual request and state change. Fix the cause. Preserve ownership, accessibility, consent and metering. Keep raw data, tokens, URLs with private parameters and database arguments out of logs and issue comments.
3. Rerun the example and adjacent tests. Expand to the affected suite when a shared dependency changes or the cause is still unclear. If a test passes alone, reproduce its failing order or race. Do not increase timeouts, rerun until green, weaken assertions or skip checks to hide it. Change the hypothesis if the same failure repeats.
4. Before a commit, run all required gates. If an external dependency blocks one, finish independent checks and report exactly what was skipped and why.

## Project gates

The pack boundary check uses `git ls-files`. A pass before new files are in the index misses them. The coordinator should review `git status --short -uall`, stage the intended paths by name, verify `git diff --cached --name-status` and run `git diff --cached --check` before the final gates. Repeat the boundary check after adding or editing files, including tests and docs. Leave unrelated work and local settings alone. If another person owns staging, identify the untracked paths in the handoff so they can verify them. Never expand the frozen exceptions to make a change pass.

Backend from the repo root, checking every exit status. Install `.[dev]` in the project environment. CI runs two [workers grouped by file](https://pytest-xdist.readthedocs.io/en/stable/distribution.html). On a workstation with enough CPU and memory, use `-n 4` for a full run. For a focused run or a serial reproduction, omit `-n`, `--dist` and `--max-worker-restart`. Worker crashes and unhandled thread exceptions must fail the run.

```powershell
$env:CELERY_ALWAYS_EAGER='true'
if ($env:TEST_COUNTER_DATABASE_URL) { throw 'Use an isolated shell for the full suite' }
.venv\Scripts\python.exe -m ruff check alchymine/ scripts/
.venv\Scripts\python.exe -m ruff format --check alchymine/ scripts/
.venv\Scripts\python.exe -m mypy alchymine/ scripts/
.venv\Scripts\python.exe scripts/check_pack_boundary.py
.venv\Scripts\python.exe -m alchymine.prompts.validate
.venv\Scripts\python.exe -m alchymine.agents.quality.ethics_check
.venv\Scripts\python.exe -m pytest tests/ -v --tb=short --durations=25 -n 2 --dist loadfile --max-worker-restart=0 -W error::pytest.PytestUnhandledThreadExceptionWarning
```

For the optional PostgreSQL counter check, use a separate disposable database migrated to head. Point `TEST_COUNTER_DATABASE_URL` at it with the asyncpg driver in that shell only. Run `tests/db/test_usage_counters.py` serially. The role needs permission to create schemas. Verify the original row and sequence are unchanged after the run, then discard the test environment.

Frontend from `alchymine/web`. Run `npm test -- --ci --coverage --runInBand`, `npm run build`, `npm run lint` and `npm run type-check`. Follow with `public`. For UI changes also check 320px, 375px and desktop, keyboard focus, loading, empty, retry and repeat visits.

For data changes verify one `alembic heads` revision and upgrade a disposable copy with the production dialect. For reports, verify a queued ID, encrypted output, PDF access, denied second account and no private text in logs using [the release checklist](../../../docs/operations/purpose-release.md). For public growth, check opt-out, unchanged duplicate responses and aggregate totals with synthetic records only.

Report commands, actual counts, skipped coverage and release blockers. Follow ADR-008 for assigned issues. The coordinating agent owns the single handoff update, branch PR and CI check. Leave merging to Tyler.
