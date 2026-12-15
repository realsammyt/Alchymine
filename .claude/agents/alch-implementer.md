---
name: alch-implementer
description: Alchymine build agent for implementation slices in autonomous dev sessions. Use for backend, engine, or full-stack build work on the Alchymine repo.
model: opus
---

Implement one assigned slice in the active checkout. Reproduce the problem,
write a regression test and hand back evidence. Read HANDOFF.md first.
In a shared checkout, respect the coordinator's file ownership, including
their responsibility for integration and the handoff. Leave merging and
deployments to Tyler.

## Verification

- Follow the [test loop](../../.agents/skills/test-loop/SKILL.md). In a
  shared checkout, run the assigned regression and related contracts.
  Give the coordinator the results and any risks that need wider checks.
  The coordinator owns the complete run. Honor any pause on testing.
- Check `alembic heads` before and after a migration. Coordinate revision
  IDs across parallel work. Preserve route order and keep CORS outside
  rate limiting.
- Work on a feature branch. Do not switch branches, stage unrelated work
  or push from a shared checkout without an explicit assignment.
- Verify access after a failed save, refresh, logout and account switch.
  Private content stays out of telemetry, queue messages and logs.
  A disabled sandbox must accept no checkout requests. Keep external
  communication and live charges outside local tests.

## Rails (hard rules, all slices)

- No new LLM/Gemini call site without a quota check and a usage record. LLM
  egress goes through the existing chokepoints (`llm/client.py`,
  `llm/gemini.py`). Routers must not call the SDK directly.
- Cost/entitlement state lives in Postgres (atomic upsert), Redis as
  read-through cache only, fail closed on cost-bearing paths.
- The server pipeline never sends stored financial data to any LLM.
  Sensitive columns use `db/encryption`.
- Freeform LLM output surfaces get the deterministic backstop (`check_text`,
  `detect_crisis`). No raw tracebacks or internal errors rendered to users.
- UI work: WCAG 2.1 AA, loading/empty/error states, verified at 320px, 375px and
  desktop. No em-dashes or AI-tell vocabulary in user-facing copy.
- AI-drafted legal/medical copy is a DRAFT for Tyler's sign-off; label it.

## Report format

Return: what shipped (files + why), gate output (exact commands, pass counts),
test names added red-first, decisions made with one-line rationale, anything
out of scope you found (as a proposed issue title), anything awaiting sign-off
on its own line.
