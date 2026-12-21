# Review: the homepage's Wiki section

An independent read of the board in this folder (`README.md`, `section.html`, `shots/`), against the live page,
the neighbouring sections in `HomePage.tsx`, and what the wiki does (`docs/help/wiki/*.md`, `src/web/src/lib/wiki.ts`).

## Verdict

**Tweak, not replace.** The placement, the heading's first half, the three-point structure and the restraint (no
new CSS, product-true copy) are right. What the two panels show is the weak part: the heading promises that the
*next* session starts out knowing, and the picture shows only one session and a list of titles. Two alternatives
are built beside this file. I recommend **Alternative A** (`alt/`); **Alternative B** (`alt2/`) is the cheapest
set of fixes if the two-panel shape should stay.

## What works

- **Placement after `#projects`.** That section ends on "The record outlives the run", which is the sentence the
  wiki continues. Before `#cloud` is also right: machines, agents, projects and wiki are what Orbit does; cloud,
  clients and pricing are where and for how much.
- **"A wiki your agents keep."** Short, says who writes it, and "keep" carries both senses.
- **Memory across sessions is the right story.** It is the wiki's own summary line in the help center, and it is
  the pain every reader with a coding agent already has.
- **Reusing "Fix the flaky checkout test"** from the Sessions list in `#agents`. The page's fictional team stays
  one team.
- **"Read before they write" and "Yours to correct"** are good point titles, in the voice of the neighbours.

## What doesn't

Ranked by how much each costs the section.

1. **The picture does not show its own claim.** The claim is a handoff between two sessions. The left panel is one
   session that reads *and* writes; the reader has to imagine the earlier session that wrote the pitfall and the
   later one that will benefit. Nothing shows that the second session can be on another machine and another
   engine, which is the part an engine's own memory file cannot do and the part that fits this page (its previous
   three sections are about many machines and many engines).
2. **The right panel says little, four times.** Five titles, four of them ending "Anchors hold". A reader learns
   that entries have kinds, and nothing about what an entry is or why anchoring matters. Anchoring matters when
   the code changes: the product then stops giving the entry to agents until someone re-checks it
   (`WIKI_ANCHORS_NOTE`). That consequence is the difference from a notes file that rots, and neither the panel
   nor the point "Anchored to the code" states it.
3. **"Anchors hold" is not the product's word.** The wiki's lists show a checked anchor as a check mark and the
   ref it was checked at (`✓ 4db4f9f`), and the other states as "Changed" and "Missing" (`wikiAnchorMark`). The
   mock should look like the page a visitor will open after signing up.
4. **A fourth section of the same shape in a row.** `#machines`, `#agents` and `#projects` are each heading, two
   panels, three points; `#cloud` is the first to break it. The left panel is also the same component as the
   "Package the macOS release" panel two sections up. A fourth copy is where a reader starts skimming.
5. **The heading wraps to three lines on desktop with "it." alone on the last.** The neighbours take two.
6. **The left panel is half empty on desktop** (about 250px of blank card), because the right panel has five rows
   and a footer.
7. **Phone.** Every row's status wraps under its title, so the list is twice as tall and "Anchors hold" becomes a
   column of repeated words. `home-panel-head-right` is hidden at this width, so "1 waiting for review" and the
   session's machine and engine disappear.

Smaller points: the footer "A proposal applies at once or waits for your review, as you choose" and the point
"Yours to correct" say the same thing; "so a lesson is learned once" is the only abstract clause in the points.

## Recommendations

1. **Show the handoff: two sessions with the entry between them** (Alternative A). Left, the session that finds
   the pitfall and proposes it. Middle, that one entry in full: kind, title, two sentences, its anchor and the ref
   it was checked at. Right, a later session on another machine and engine that searches by path, finds it, and
   gets a green suite on the first run. `.home-three` already exists in `HomePage.css`, so this costs five small
   rules for the entry's text. It reads left to right as the heading does, breaks the two-panel run without
   inventing a new visual language, and on a phone it stacks into a timeline in the right order. The footers
   carry the heading's own words ("One session learns it", "The next one starts out knowing it") so the claim
   survives where the machine and engine labels are hidden.
2. **Say what anchoring does, in the product's words.** Second point becomes "Checked against the code. Entries
   are anchored to files and checked after every commit to main. When the code changes, agents stop getting the
   entry until it is re-checked." Use `✓ <ref>` and "Changed" in the mock.
3. **Shorten the heading's second half** to "What one session learns about a codebase, the next one starts out
   knowing." Two lines on desktop, four on a phone, same meaning.
4. Add "whichever engine or machine they run on" to the first point, replacing "so a lesson is learned once".
5. Keep the README's two open questions closed for now: no nav link (the nav holds destinations, not features),
   and no hero scene until this section has shipped and earned it.

## The alternatives

| | Desktop light | Desktop dark | Phone light | Phone dark |
|---|---|---|---|---|
| A: one lesson, two sessions (`alt/section.html`) | ![](alt/shots/desktop-light.png) | ![](alt/shots/desktop-dark.png) | ![](alt/shots/phone-light.png) | ![](alt/shots/phone-dark.png) |
| B: the board's shape, fixed (`alt2/section.html`) | ![](alt2/shots/desktop-light.png) | ![](alt2/shots/desktop-dark.png) | ![](alt2/shots/phone-light.png) | ![](alt2/shots/phone-dark.png) |

Each folder has its own `shoot.mjs`, run the same way as `capture/shoot.mjs`.

**A against the board.** A shows the claim and what an entry is. It gives up the list, so the breadth of kinds
(convention, decision, recipe) is no longer pictured, and it is about 200px taller on a phone (1399px against
1203px at 390 wide) because three panels stack instead of two.

**B against the board.** Same two panels, no new CSS. The session is the one that benefits (it names where the
pitfall came from, then proposes a recipe of its own), and the list uses the real anchor marks with one entry
"Changed · held back". It keeps the breadth of kinds and fills the left panel. It is still the fourth identical
section, and the handoff is told in one step's text instead of shown.

## Check before building either

- **Every engine can call `wiki_search`.** "Whichever engine or machine they run on" and the OpenCode-to-Claude
  Code handoff assume the wiki tools reach all nine engines. I did not verify this in the runner; if some engines
  lack them, name only the ones that have them.
- **The Confirmed tag's colour.** The mocks use the green `home-tag--ok` because the page has no blue tag; the
  product draws Confirmed in blue.
- **"Changed · held back"** in B shortens the product's "the anchored code changed on main · held back from agents
  until someone re-checks it". The words are the product's; the shortening is mine.
- **A's five CSS rules** sit in a `<style>` block in the mock and belong in `HomePage.css` when built, with the
  page's wide-screen steps (1680px and up) applied to the entry's text as they are to `.home-panel-body`.
