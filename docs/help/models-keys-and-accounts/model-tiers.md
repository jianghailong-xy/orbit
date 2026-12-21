---
title: Model tiers
summary: How Orbit picks a model by task size, and how it tries models and changes their tiers.
category: models-keys-and-accounts
routes: [/settings/providers/routing, /admin/model-tiers]
errors: []
platforms: [web, macos, ios, android]
common: false
updated: 2026-12-19
---

Tiers are task sizes: **S**, **M**, **L** and **XL**. With **Route by tier** on, Orbit picks a model for that size. The run after a failed task run goes one tier up, unless the run failed for a reason that is not the model's: a usage limit, the account, a fault of Orbit's own, a machine that cannot run the task (an engine not installed, a repository it cannot reach), or a project rule that refused the start. Those runs don't raise the tier or count toward the task's retry limit. After three of Orbit's faults, setup failures or rule refusals in a row, Orbit stops starting the task by itself and tells you; start it by hand once the cause is fixed.

[Model routing](orbit:/settings/providers/routing) has **Route by tier**, **Optimize For** and each model's tier. A tier you set there beats the server's table; Orbit never moves it.

## Which model takes a run

A task stays on its agent's own engine and account while they offer a model at the asked tier. Otherwise Orbit ranks others, subscriptions before keys. One exception: a task's first run goes to another subscription whose weekly or monthly quota is at least 20 points behind an even pace to 90% across its whole window, so that quota is spent before it resets unused (one such account takes at most every other first run an hour). Runs go at most one tier below the asked one; otherwise a task waits.

## Trying models

So that every model gets judged, some first runs of tasks accepted by a command or by evidence are drawn:

- **Own-tier exploration:** 1 in 5, at a tier with at least 2 such runs a day, goes to a model that holds the tier.
- **Tier trial:** while a model that does well at its top tier is tried one tier up, 1 in 10 at that tier goes to it.

A drawn run can leave the agent's own engine. It uses a subscription where one offers the model, and may otherwise spend an API key (exploration only until the model has 20 runs there). A failure is handled like any other. Verifications, coordinator work and SubAgents are never drawn. Its route reasons say so.

## Automatic changes

Daily, Orbit compares each model's first runs with other models' at that tier:

- A trial of 30 to 50 runs showing it is not more than 10 points worse adds the tier.
- 15 or more runs at its top tier showing it is clearly worse remove that tier. With fewer there, Orbit reads the highest tier with 15 instead. One tier goes at a time, 3 days apart or more.
- An S-only model clearly worse after 20 runs stops being picked automatically; naming it still works.
- A model clearly worse at a tier ranks last there for tasks.

Such a change is marked, for example **L · learned from 32 runs**.

## For server admins

Admins are notified. [Admin → Model tiers](orbit:/admin/model-tiers) shows records and lets you **Undo** the newest change, **Lock** a model, **Put back** one no longer picked, read its **History**, or switch off **Adaptive tiers**, **Tier trials** or **Own-tier exploration**.

Full guide: [Adaptive model tiers](../../model-tier-adaptive-design.md).
