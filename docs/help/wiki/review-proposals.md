---
title: Review proposals
summary: Accept, edit or reject what sessions propose for the wiki, and choose how much waits for you.
category: wiki
routes: [/wiki/:space/review, /wiki/:space/settings]
errors: []
platforms: [web, macos, ios, android]
common: false
updated: 2026-12-21
---

Sessions propose new wiki entries and changes as they work. Proposals that need a person wait in **Review**. Each [wiki](orbit:/wiki) has its own Review, for its own proposals: open it from that wiki's **Activity**.

## Decide a proposal

Each proposal shows the entry, what it is based on and the session that proposed it.

- **Accept** applies it. Accepting makes it Confirmed.
- **Edit** lets you fix the wording before it applies.
- **Reject** turns it down. Pick a reason: **Not true**, **Not useful**, **Duplicate** or **Too specific**. The reason helps future sessions propose better.

An entry someone has challenged offers **Keep**, **Amend…** or **Retire…** instead.

A card marked **Spot check · already applied** is a change the space's review mode already made: it is live before you answer. **Accept** confirms it. **Reject** undoes it: a new entry is taken out, and a changed entry goes back to the version before the change. If you leave it, it stays.

In an Automatic space with maintenance on, maintenance settles challenges itself, including challenges to entries you wrote or confirmed. It reads the repository, following names into the files they lead to, then keeps the entry (pointing it at the file that holds those lines now, if a file moved), amends it with new wording, or retires it. The entry keeps its trust, and the new wording is recorded as maintenance's, not yours. A principle's wording changes only after you answer a question about it. These challenges don't wait for you or count in the badge. On the web, the line "handled by maintenance" at the end of Review opens them, with what maintenance last found. You can still answer any of them.

"Nothing is waiting for you." means Review is empty.

## Answer maintenance's question

Maintenance asks you only what the repository can't tell it: what you mean, want or prefer. It looks up facts about the code, the tests and the history itself, and when the evidence leans one way it decides that way. You can undo each change. When it needs you, it asks one question in Review. The question says what maintenance found and which answer it suggests, and why. The suggested answer is listed first. Press an answer, or type your own and press **Send**. Your answer goes back to maintenance, which continues from what it found and settles the entry soon after.

On the web, the question shows in Review. The macOS, iOS and Android apps show the challenge with **Keep**, **Amend…** and **Retire…**, so you can settle it yourself there.

## Undo what maintenance settled

A run's page lists the entries it changed or retired to settle challenges under **Settled challenges**, with the reason and what each entry said before. **Undo** takes back one of them. **Revert run** takes back the whole run. Either way, the entry keeps the trust it had.

## Choose how much waits for you

Open **Wiki settings** for the space (`/wiki/:space/settings`) and pick a **Review mode**:

- **Manual**: every change from sessions, maintenance and imports waits for you in Review.
- **Tiered**: your own words and machine-checked entries apply at once; the rest show as Unreviewed and are not sent to agents.
- **Automatic** (the default): the System model checks each change against its sources first. Supported changes apply, partly supported ones show as Unreviewed, and the rest are rejected with a reason. This includes changes to entries you wrote or confirmed: only a change based on web content still waits for you.

Tiered sends 1 in 10 of the changes it applies to Review as spot checks. In Automatic, maintenance handles 1-in-200 spot checks on its own in the background without sending Spot check cards to Review.

In Automatic, maintenance also takes changes sessions propose to the wiki's plan, new documents and categories included. On its next run it applies each one to the plan in force, confirms the new version and writes the documents. In the plan's version menu that version reads "Change maintenance accepted" and "confirmed by maintenance". A change that fails the plan's checks, or one proposed while a draft waits for you to confirm, stays for you.

Full guide: [Self-hosting: Wiki System model](../../self-hosting.md#wiki-system-model).
