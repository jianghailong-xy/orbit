---
title: A task can't merge to main
summary: What a landing conflict or failed Policy Agent check means, and how to get the work merged.
category: projects-and-tasks
routes: [/projects/:id, /projects/:id/landings, /projects/:id/tasks/:taskId, /tasks/:id]
errors: [landing.conflict, landing.checks-failed, landing.error]
platforms: [web, macos, ios, android]
common: true
updated: 2026-12-08
---

Before a candidate reaches `main`, Orbit prepares the combined tree and an independent Policy Agent verifies it against your **Landing policy** (running both shell checks and runtime agent verifiers). When any step fails or conflicts, nothing is pushed and your target branch stays untouched.

## What the landing shows

| Status | What happened |
| --- | --- |
| **Landing conflict** ("Could not merge · conflict") | The candidate's changes and newer changes on `main` touch the same lines. |
| **Landing checks failed** ("checks failed · exit N after …") | A shell command or runtime verifier step failed, or the Policy Agent signed `FAIL`. |
| **Step stalled** | A shell check produced no output past the idle ceiling and was stopped. |
| **Landing error** ("Stopped with an error") | Something else stopped it, such as the runner going offline. |

<!-- why: landing.error -->
The landing receipt also confirms whether anything was pushed. "Nothing was pushed" means `main` is untouched.

## What to do

<!-- why: landing.checks-failed -->
A landing check failed. Open the receipt and inspect the failing log or the Policy Agent’s notes.

<!-- why: landing.conflict -->
The candidate and the target branch changed the same lines. Open the landing receipt to find the conflicting files.

1. Open the landing from the coordinator chat, the task, or the project's **Landings** window, and inspect the Policy Agent's notes, failing log tail, or verifier screenshots.
2. For single-task failures, Orbit automatically routes the failure back to the author task's session to fix on its own branch.
3. For batch conflicts or cross-task failures, the project coordinator receives the receipts and decides whether to fix, split, or escalate.
4. You can **Cancel** an in-flight landing or open **Open Task** / **Open Coordinator** to intervene directly.

When the coordinator handles a failure, you see **Coordinator is resolving it**. If it needs human judgment — or if the coordinator stalls — the item surfaces to you in **Needs you**.

Full guide: [Merging to main](orbit:/help/projects-and-tasks/merging-to-main) and [Onboarding, step 7](../../onboarding.md#7-recovery-when-a-run-stops).
