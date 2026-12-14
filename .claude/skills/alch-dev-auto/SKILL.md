---
name: alch-dev-auto
description: Draft a ready-to-paste brief for a new Alchymine development session when the owner asks for a launch prompt or hands off a roadmap item. This skill writes the brief.
---

# Alchymine development brief

Read `HANDOFF.md` and the applicable project instructions. Check `git status --short --branch`, the intended base, related issues, open pull requests and the latest CI evidence you can actually access. Preserve the current checkout. Drafting a prompt does not require switching branches, changing history or publishing anything.

Check the source that governs the requested change. For business decisions use [the owner playbook](../../../docs/operations/growth.md). The [monetization roadmap](../../../docs/plans/2026-08-12-monetization-roadmap.md) records proposals. For worker, queue, data or deployment changes use [the release checklist](../../../docs/operations/purpose-release.md). Treat observed product behavior and decisions explicitly approved by the owner as stronger evidence than an old plan.

## Write one self-contained prompt

Keep the following seven parts short and specific to the task. Put the prompt in one fenced block. After it, identify assumptions the owner may want to change.

1. **Outcome and scope.** Name the person who benefits and the action they can take. State the starting branch, what may change, who owns the handoff, and what remains for the owner. Use a feature branch and a PR. Leave merging and releases to Tyler. Separate product changes from actions like publishing posts, paying for traffic, sending invitations, enabling billing or changing production data. These need explicit authorization.
2. **Constraints.** Include the applicable rules below and their testable consequences. A legacy feature name or a date in a roadmap does not prove current availability.
3. **Observed problem.** Give a reproducible symptom, issue number, relevant source paths and the evidence still missing. For example, a signup request shows interest. It cannot prove willingness to pay.
4. **First checks.** Read the handoff, inspect current branch and diff, review open work, then reproduce the behavior before choosing a fix. Respect existing changes. Check the intended base before starting a new branch and `alembic heads` before adding a migration.
5. **Implementation.** Keep one owner per file or clearly bounded area. Name dependent changes and their order. If parallel help has been requested, honor the requested providers and roles, give each an issue and non-overlapping files, keep secrets out of briefs, and ask for actual evidence. Reviewers should be independent of the change. In a shared checkout, only the coordinator stages and publishes or edits the handoff unless ownership is explicitly transferred.
6. **Verification.** Use the [test loop](../../../.agents/skills/test-loop/SKILL.md) for targeted regression tests, full gates and live local checks. Include failure and return paths. Verify new files are tracked before the final pack boundary check. Check 320px, 375px, desktop and keyboard focus for UI. Verify CI for each push, resolve failures and follow ADR-008 for progress. Only close an issue after merge, verified CI and a passing full suite. Never use a rerun to conceal a reproducible failure.
7. **Report.** Ask for the actual behavior, specific paths, counts and checks, PR and CI links where available, missing coverage and any decisions the owner still needs to make. Record the current state in `HANDOFF.md`. Distinguish implementation, review, deployment and live verification.

## Choose the relevant constraints

- For authentication, use the active account, check ownership again on writes, and test logout or a changed account in another tab. The browser uses protected cookies. Never reintroduce token reads from local storage.
- For the planner, preserve opt-in browser storage. Keep guest and account copies separate. Test stale revisions, failed saves and explicit deletion. Keep private notes out of links, event bodies, queues and logs.
- For marketing, keep the free path usable. Preserve opt-out and the narrow channel and event lists. Test disabled features as well as the happy path. A request for a beta invitation does not grant newsletter consent.
- For model use, keep usage records and quota checks at existing client boundaries. PostgreSQL owns durable cost state. Redis is a cache for those decisions. Fail closed on paid calls. The server never sends stored financial data to a model. Keep deterministic safety checks, including crisis access regardless of plan.
- For claims or outside content, distinguish evidence and tradition, preserve pack attribution and revocability, flag unreviewed health, legal and commercial copy, and verify usage rights before distributing or selling it.
- For API or report delivery, keep literal routes ahead of parameterized siblings and CORS outside rate limiting. Use a single Alembic head. Verify both sides of a rolling worker upgrade, safe retries, deletion, incomplete output and degraded dependencies. A log or an error response must never echo a private payload.
