# Alchymine

**Turn a question about your purpose into one small experiment.**

## What is Alchymine?

If you're wondering whether teaching suits you, try explaining one skill to a friend this week. What would you look for afterward? Did you enjoy the preparation, the conversation, or neither? Alchymine helps you choose a manageable action, record what happened and decide what to keep, change or let go.

- Open `/purpose` without an account. Start with a question or one of the [guided examples](alchymine/web/src/app/(public)/guides). Finish two experiments and you can look across them for what keeps coming back. Print your plan, add calendar reminders or save a copy that opens on another device. You choose whether to keep a copy in this browser.
- Invited members can save a private plan across devices. Try the short assessment without providing a name or birth details. Bring one idea into your plan without sending your answers to the planner.
- Explore five perspectives on your experiment through personal patterns, wellbeing, money, creative practice and alternative interpretations. Symbolic traditions are offered for reflection. You're free to skip them.
- Try the [printable worksheet](alchymine/web/public/purpose-worksheet.pdf) offline. The [Blueprint example](alchymine/web/src/app/(public)/blueprint-example) is a fictional demonstration of a proposed offer. There is no public checkout.

The project builds on [healing-swarm-skills](https://github.com/realsammyt/healing-swarm-skills). See the [license and commercial contact](#license).

## Quick Start

For an empty local setup, install Python 3.11+ and Docker with Compose v2. Use a fresh checkout and a shell without production settings. Run these commands from the repository root in Bash. The setup command uses the Python standard library. It generates distinct credentials, leaves paid integrations disabled and refuses to overwrite `.env`. If the file already exists, reconcile it with [the template](.env.example) before continuing. Keep its encryption key with the installation.

```bash
python scripts/init_local.py
local_stack() {
  docker compose --env-file .env -f infrastructure/docker-compose.yml \
    -f infrastructure/docker-compose.dev.yml "$@"
}
local_stack build
local_stack up -d --wait db redis
local_stack run --rm --no-deps api alembic upgrade head
local_stack up -d --wait
```

Open [the planner](http://localhost:3000/purpose) or the [local API documentation](http://localhost:8000/docs). The first development build can take a minute. To create the first administrator on an **empty** database, run this once in an interactive terminal.

```bash
local_stack exec api python -m alchymine.cli.bootstrap_admin --initialize
```

Sign in at [localhost](http://localhost:3000) and open `/admin/growth`. Use `/admin/invite-codes` to make a code for a local test account. No outgoing email service is needed. Stop with `local_stack down`. Keep the data volumes and `.env` together for the next run.

## Architecture

The planner works directly in the browser. The FastAPI service stores member data, and Celery handles report generation and PDF rendering. The following design diagrams show the original five-system architecture. See the [release notes for operators](docs/operations/purpose-release.md) for current runtime requirements.

### System Overview

![System Architecture](docs/diagrams/01-system-architecture.png)

<details>
<summary><strong>Report request lifecycle</strong></summary>

![Information Flow](docs/diagrams/02-information-flow.png)

The API commits encrypted inputs before queuing a report ID. The worker reads the inputs from the database, runs the report pipeline and stores the encrypted results for the owner.

</details>

<details>
<summary><strong>User Journey</strong></summary>

![User Journey](docs/diagrams/03-user-journey.png)

The original member flow is optional. Visitors can now go straight to the free planner, and members can use the assessment without requesting a full report.

</details>

<details>
<summary><strong>Original functions matrix</strong></summary>

![Current Functions](docs/diagrams/04-current-functions.png)

</details>

Editable diagrams and the historical roadmap are in [docs/diagrams](docs/diagrams).

## Tech Stack

| Layer      | Technology                                                          |
| ---------- | ------------------------------------------------------------------- |
| Engine     | Python 3.11+ (numerology, astrology, wealth, creative, perspective) |
| API        | FastAPI + Celery + Redis                                            |
| Frontend   | Next.js 15+ (App Router), React, TypeScript, Tailwind CSS           |
| Database   | PostgreSQL 15+                                                      |
| Agents     | CrewAI + LangGraph + MCP                                            |
| LLM        | Claude API (recommended) + Ollama fallback                          |
| PDF        | Playwright in the worker                                                |
| Deployment | Docker Compose → DigitalOcean                                       |

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). Run checks in an isolated Python environment with test-only settings. Use a separate shell from any production work and leave `TEST_COUNTER_DATABASE_URL` unset.

```bash
python -m pip install -e ".[dev]"
python -m ruff check alchymine/ scripts/
python -m ruff format --check alchymine/ scripts/
python -m mypy alchymine/ scripts/
CELERY_ALWAYS_EAGER=true python -m pytest tests/ -v --tb=short --durations=25 -n 2 --dist loadfile --max-worker-restart=0 -W error::pytest.PytestUnhandledThreadExceptionWarning
(cd alchymine/web && npm ci && npm run lint && npm run type-check && npm test -- --runInBand && npm run build)
```

While editing, run a single test directly, for example `CELERY_ALWAYS_EAGER=true python -m pytest tests/api/test_purpose_path.py -xq`. The [test loop](.agents/skills/test-loop/SKILL.md) covers serial debugging, worker limits and the optional PostgreSQL checks.

## Deployment

Use the [fresh install guide](docs/guides/deployment-guide.md) for a new host and the [release and recovery checklist](docs/operations/purpose-release.md) for an existing installation. Test [encrypted backup recovery](docs/operations/report-backups.md) before accepting member data.

Publishing a stable release builds API, worker and web images. The release workflow tests them together on a private network before deployment. The new queue format and encrypted output require a coordinated switch. Recovery after the switch goes forward to compatible images. The diagnostic workflow reports health without changing the host.

## Project Tracking

Use [open issues](https://github.com/realsammyt/Alchymine/issues) for current work and the [operator playbook](docs/operations/growth.md) for the launch plan, measurements and pricing decisions. The owner can test an invitation cohort with [time-limited beta access](docs/operations/purpose-release.md) before offering any paid product.

## Ethics

- **Choice.** A plan belongs to its author. No public payment, marketing signup or personal assessment is required to try one.
- **Privacy.** Guest storage is optional and visible to others using the same browser profile. Account paths and new report contents are encrypted in the database. Older records can still contain plaintext. The [privacy page](alchymine/web/src/app/(public)/privacy/page.tsx) explains public event counts, opting out and contact choices.
- **Limits.** No health or financial guarantees. See the [practice review notes](docs/operations/skill-review.md) for evidence labels, attribution and safe alternatives.
- **Access.** Test keyboard operation, small screens and readable printouts alongside automated checks. Report barriers through the feedback form.

## License

CC-BY-NC-SA 4.0. See [LICENSE](LICENSE).

For commercial licensing: tyler@tylersammy.com
