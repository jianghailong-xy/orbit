# Homepage: a Wiki section

The homepage (orbitd.io, `src/web/src/pages/HomePage.tsx`) introduces machines, agents, projects, Orbit Cloud,
the clients and pricing, but never the Wiki: today it appears only as one sidebar item in the hero picture and one
word in the pricing list. This board proposes a section of its own.

## Where

A new `#wiki` section between **Give them a project, not a prompt** (`#projects`) and **Orbit Cloud** (`#cloud`).
The Wiki is what carries a project's lessons from one session to the next, so it follows the projects story and
comes before the platform sections.

## What

It has the same shape as the three sections before it: a two-part heading, two panels and three points. It uses
only classes that HomePage.css already has, so it adds no CSS.

- **Heading**: "A wiki your agents keep. What one session learns about a codebase is written down, so the next one
  starts out knowing it."
- **Left panel (a session at work)**: before changing the checkout tests, the agent runs `wiki_search` on
  `test/checkout/`, finds the pitfall, fixes the test, then proposes a new entry for what it found.
- **Right panel (the wiki itself)**: one space (`api-server`) with entries of four kinds, each showing whether its
  anchors hold, plus one proposal waiting for review. The panel's footer says that the review mode is the owner's
  choice.
- **Points**: *Read before they write* (search by file path before a change), *Anchored to the code* (anchors
  re-checked as the code moves), *Yours to correct* (Review, and the chat on every page).

All copy follows `docs/help/wiki/what-the-wiki-is.md` and `chat-on-a-wiki-page.md`: it claims nothing the
product doesn't do.

Also when built: one line in the JSON-LD `featureList` (`src/web/src/lib/homeSeo.ts`), and `wiki` added to the
section order that `App.home.test.tsx` pins.

## Shots

Shots are rendered into the live homepage, using its real stylesheet, by `capture/shoot.mjs`:

| | Light | Dark |
|---|---|---|
| Desktop 1440 | ![](shots/desktop-light.png) | ![](shots/desktop-dark.png) |
| Phone 390 | ![](shots/phone-light.png) | ![](shots/phone-dark.png) |

## Open questions

1. Should the nav bar get a **Wiki** link (next to Download · Docs · Pricing)? The board leaves the nav bar as it is.
2. Should the Wiki also become a scene in the hero's pinned picture? The board leaves the hero as it is.

## Alternative C: the value as a diagram (`alt3/`)

The owner felt that A and B, like the original, don't say what the Wiki is worth. C leads with the value, "Agents that
don't start from zero.", and draws it as a flow:

1. Sessions on different engines and machines do the work, and each one learns something.
2. Those lessons are written down, as they go, in a wiki that keeps itself. It is drawn as the Wiki's real numbered
   directory, and each page carries a status. *Rewriting · 3 sessions* shows that it maintains itself: the server
   reads finished sessions and rewrites the pages they touched. *Checked · 4db4f9f* and *Code changed ·
   re-checking* show that it checks itself after every commit to main (owner, 2026-12-21: a directory in place of
   the entry list).
3. Every new session starts with those lessons, whatever engine it runs on.

The three points name what CLAUDE.md and AGENTS.md files don't give you: nobody has to write it, one memory serves
every engine, and it doesn't go stale. The claims follow `WIKI_ANCHORS_NOTE` and `WIKI_WARN_ANCHOR_CHANGED` in
`src/web/src/lib/wiki.ts`, and the push at session start in `docs/wiki-design.md` §0.4. Building it needs the
`.hw-` rules in its `<style>` block (about 50 lines) moved into HomePage.css.
