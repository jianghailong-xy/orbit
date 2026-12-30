# Guide in Ask · design boards

Interaction design for [`docs/guide-in-ask-design.md`](../../guide-in-ask-design.md) (revision 4).

| Board | What it covers |
| --- | --- |
| [`01-ask-at-the-failure.png`](01-ask-at-the-failure.png) | Stages 0 and 1: failure cards tagged with their error, Learn more and **Why?** (offline machine, signed-out engine, stopped run); Ask opened holding the failed object, a known cause answered without a model, an unclassified one answered by the model; Admin → Help feedback by origin, the test set, the rate limit; **Ask about this step** on the welcome card |
| [`02-actions-and-probes.png`](02-actions-and-probes.png) | Stages 2 and 3: an action card the server writes and the owner approves (setting change, re-send, copy a command); the first workspace through the existing setup card; probes collected on the machine, shown, then sent; when probes can't run; **Why?** beside **Fix with an agent**; the open decisions Q1–Q7 |
| [`03-entrances.png`](03-entrances.png) | Where a person opens Ask: on the failure card, in the Feishu alert and from a push, on a stuck setup step, from the account menu (the removed `?` button drawn as option B, Q8), the native apps after Q7, and two patterns not used: a floating bubble and Ask inside the agent's composer |
| [`04-guide-entrance-options.png`](04-guide-entrance-options.png) | Revision 3: the guide gets its own panel and entrance beside the Help center. The same page drawn three times, one per entrance option: A a sidebar row, B a button beside the avatar, C a button at the top right of each page; the guide's panel opened; how it and the Help center link both ways; a comparison and the name candidates (decided: no separate name). Supersedes board 03's entrance 4 (the account menu row), which now stays docs only |
| [`05-first-run-in-the-guide.png`](05-first-run-in-the-guide.png) | Owner's direction (2026-12-18): a new account lands on the guide's full-width page, with two cards inside the chat: Connect a model, or a free model for now (the OpenCode trial; a plain Skip for now while Orbit Cloud's trial switch is off, Q11 = A), then Orbit Cloud's setup card; a free model chosen and a question before the button; the end of onboarding on Create workspace, on the free model and on a connected one; the rules (who lands there, Skip setup and Q10, Orbit Cloud preparing, own computer, no DeepSeek key, what can write, cost) |
| [`06-guide-button-redesign.png`](06-guide-button-redesign.png) | A bigger button for the entrance beside the avatar: A labelled, B a larger icon, C its own row, each with its clickable area, hover, open, dark and collapsed states. Decided (owner, 2026-12-23): B. Draws from the web app's `index.css`; render with Chrome's `--allow-file-access-from-files` |
| [`07-assistant-that-acts.png`](07-assistant-that-acts.png) | Revision 4, proposed 2026-12-24: the assistant sets up, manages and troubleshoots. Changing one machine's Max Concurrent; visible lookups, a fix and its check; an unknown error read before it is sent; a setup checklist and the hand-off to a session; everything it can and never does; the session composer and the panel's alignment; decisions Q12–Q14 |
| [`08-bug-reports-and-requests.png`](08-bug-reports-and-requests.png) | Section 4.9, 2026-12-29: the assistant collects a bug report or a feature request and offers a Send feedback card; sent, sent by an admin, and failed; the task an admin gets; Still stuck without Report on GitHub; the flow from message to task; the rules |
| [`09-user-feedback.png`](09-user-feedback.png) | Section 4.9, proposed 2026-12-29, replaces 08 part 3: Admin → User feedback, one report with its status, note and optional task; pasted screenshots; the answer on the sender's card; the rules |
| [`10-user-feedback-detail.png`](10-user-feedback-detail.png) | Section 4.9, proposed 2026-12-30, replaces 09 part 2: one report with its sessions and their state on the page, no Task card; New session carries the report as an attachment and the session links back; the other states; the rules |
| [`11-feedback-updates.png`](11-feedback-updates.png) | Section 4.9, built 2026-12-30, replaces Reply in 10: updates on a report. The sender's red dot on ✦ and the message in their panel; the admin's history of updates; an admin's agent writes one through a link that comes with the report, with no MCP tool or CLI command; the rules |
| [`12-feedback-card.png`](12-feedback-card.png) | Section 4.9, proposed 2026-12-30, replaces the sender's card in 11 part 1: the title as the heading, newest update first with one red dot each, read ones folded, no names; an earlier draft folds once a later one exists |

**Decided (owner, 2026-12-18):** the entrance is a ✦ button beside the avatar (Q8 = B, board 04 B, board 03 ②), and
the guide answers only on the server's configured DeepSeek key (Q1 = A). Later the same day: the guide has no separate name (Q9), and every account has an Orbit Cloud runner from sign-in, so first run has no computer step; the guide takes a new account only as far as a created workspace; and its first step is a model, or a free one for now (board 05).
Boards 01–03 are drawn in the guide's own panel (board 04 ④): its ✦ mark and title, new conversation and history,
"Ask the guide", "Reads only · asks before changing", and the foot that links to the Help center.

Web, light theme only. The native clients have no help center yet; when they get one is decision Q7. Every
string in the frames and the notes is English. People and machine names are made up.

`kit.css` is a copy of `docs/mocks/help-center/kit.css`, so the drawer matches that board; `board.css` adds this
board's pieces.

Re-render with a local Google Chrome (no Playwright needed; `CHROME` overrides the browser path):

```bash
node capture/render.mjs 01-ask-at-the-failure.html 01-ask-at-the-failure.png
node capture/render.mjs 02-actions-and-probes.html 02-actions-and-probes.png
node capture/render.mjs 03-entrances.html 03-entrances.png
node capture/render.mjs 04-guide-entrance-options.html 04-guide-entrance-options.png
node capture/render.mjs 05-first-run-in-the-guide.html 05-first-run-in-the-guide.png
node capture/render.mjs 07-assistant-that-acts.html 07-assistant-that-acts.png
node capture/render.mjs 08-bug-reports-and-requests.html 08-bug-reports-and-requests.png
```
