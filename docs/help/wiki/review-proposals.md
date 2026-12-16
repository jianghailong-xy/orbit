---
title: Review proposals
summary: Accept, edit or reject what sessions propose for the wiki, and choose how much waits for you.
category: wiki
routes: [/wiki/review, /wiki/:space/review, /wiki/:space/settings]
errors: []
platforms: [web, macos, ios, android]
common: false
updated: 2026-12-16
---

Sessions propose new wiki entries and changes as they work. Proposals that need a person wait in [Review](orbit:/wiki/review).

## Decide a proposal

Each proposal shows the entry, what it is based on and the session that proposed it. When Review lists every wiki, each card also names the wiki it belongs to.

- **Accept** applies it. Accepting makes it Confirmed.
- **Edit** lets you fix the wording before it applies.
- **Reject** turns it down. Pick a reason: **Not true**, **Not useful**, **Duplicate** or **Too specific**. The reason helps future sessions propose better.

An entry someone has challenged offers **Keep**, **Amend…** or **Retire…** instead.

A card marked **Spot check · already applied** is a change the space's review mode already made: it is live before you answer. **Accept** confirms it. **Reject** undoes it: a new entry is taken out, and a changed entry goes back to the version before the change. If you leave it, it stays.

In an Automatic space with maintenance on, maintenance checks challenges to entries you haven't written or confirmed. They don't wait for you or count in the badge. On the web, the line "handled by maintenance" at the end of Review opens them, with what maintenance last found. You can still answer any of them.

When only a file a confirmed entry points at has moved or gone, maintenance checks that challenge too. If the entry still holds, maintenance points it at the file that holds those lines now and leaves your wording and the entry's Confirmed status alone; **Revert run** undoes it. Any other finding (an entry to change, retire or look at) comes to you with maintenance's recommendation, and so does one maintenance could not check.

"Nothing is waiting for you." means Review is empty.

## Choose how much waits for you

Open **Wiki settings** for the space (`/wiki/:space/settings`) and pick a **Review mode**:

- **Manual**: every change from sessions, maintenance and imports waits for you in Review.
- **Tiered** (the default): your own words and machine-checked entries apply at once; the rest show as Unreviewed and are not sent to agents.
- **Automatic**: the System model checks each change against its sources first. Supported changes apply, partly supported ones show as Unreviewed, and the rest are rejected with a reason.

Tiered sends 1 in 10 of the changes it applies to Review as spot checks. With Automatic, **Spot-check Automatic** sends 1 in 200 of the changes it applied to Review, so you can see what it lets through.

Full guide: [Self-hosting: Wiki System model](../../self-hosting.md#wiki-system-model).
