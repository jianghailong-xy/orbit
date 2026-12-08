---
title: Merging to main
summary: How finished work stages quickly, how the Policy Agent verifies candidates against your landing policy, and when merging into main waits for you.
category: projects-and-tasks
routes: [/projects/:id, /projects/:id/landings, /projects/:id/tasks/:taskId, /tasks/:id]
errors: []
platforms: [web, macos, ios, android]
common: false
updated: 2026-12-08
---

When a code task finishes, Orbit stages its commits cleanly in seconds with zero per-task CI waits. When the project coordinator submits a landing candidate for `main` (one task or a batch), an independent **Policy Agent** reads your sealed **Landing policy**, the candidate diff, and verified **Repo Wiki** guides to plan and run tailored checks before signing off. Only a verified tree (`verified tree == landed tree`) is pushed or opened as a pull request.

## Following a landing

A task or landing candidate shows where it stands:

- **Staging** / **Preparing**, then **Planning**, **Verifying**, and **Judging** while the Policy Agent plans checks, runs shell or runtime verifier steps, and signs the verdict.
- **Awaiting approval** when your policy is set to **Ask me** or the Policy Agent flags a change for human review.
- **On main** once the verified tree has landed on the target branch.
- **Already landed** or **Nothing to land** when a task produced no new commits.

A project's **Landings** window lists every landing candidate: live inspection plans, step logs and verifier evidence, intentionally skipped checks with rationale, and signed receipts.

## Merging a project into main

You set each project's **Landing policy** and **Into main** authority (**Automatic** or **Ask me**) on the **Start this project?** card and can edit them anytime under **Settings → Landing** (including optional collapsed **Hard guardrails**).

- Under **Automatic**, Orbit merges the verified tree into `main` as soon as the Policy Agent signs `PASS` (unless the Policy Agent flags it for your review).
- Under **Ask me** (or when flagged for review), a **Merge into main** card appears with the Policy Agent's verdict and receipts: press **Merge into main** to land the verified tree or **Not now** to leave it for later.
- On protected branches or when **Require GitHub PR** is pinned, Orbit opens or updates a pull request after the Policy Agent signs off.

If a landing fails, see [When a merge fails](orbit:/help/projects-and-tasks/when-a-merge-fails).

Full guide: [Onboarding, step 5](../../onboarding.md#5-organize-work-as-a-project-and-read-its-task-graph).
