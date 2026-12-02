# The start card as one system

Status: approved. The owner accepted every recommendation on the board on 2026-12-01.

This document is the written rule set for the "Start this project?" card on every client: web, iOS (iPhone), iPadOS, macOS and Android. It is transcribed from the approved board [`docs/mocks/start-review-system/01-board.html`](../mocks/start-review-system/01-board.html), whose script draws every frame from these rules. Where the board and this text ever disagree, the board's script is the reference and this text is the bug.

Builds on:

- [`docs/mocks/start-card-redesign`](../mocks/start-card-redesign/) — principles, screens and spec of the card.
- [`docs/mocks/start-card-web-width`](../mocks/start-card-web-width/01-board.html) — the card at different web widths.
- [`docs/mocks/landing-measured`](../mocks/landing-measured/board.html) — the landing settings on the card; ruling D1 (no-line request) is used below.
- [`docs/mocks/start-review-graph-left`](../mocks/start-review-graph-left/02-board.html) — board 02: the plan graph on the left of the wide layout (live on web at `8bf56a7e68`).

The four owner decisions on the board, all taken as recommended:

1. One column keeps the order header → decision → plan (A → B → C), also at regular width.
2. A plan too big for one column is a fixed-height preview that opens the full-screen graph.
3. Settings are one row per setting with in-place editors, now.
4. All four clients follow, so the rules and the parity tests are written once.

All copy is English. Every string quoted below is the exact text a client draws.

## 1. Two surfaces

### 1.1 The conversation preview

The preview is the card in the conversation. It has three states.

| State | Content |
| --- | --- |
| Live (waiting for the owner) | Heading `START_PROJECT_TITLE`; the summary line `startPreviewSummary(project, criteria, tasks)` (`<project> · N criteria · N tasks`); a footer row `START_VIEW_DETAILS_AND_ACT` with a `›` at the right, drawn in the accent colour. |
| Stale (the request changed after the card was drawn) | The same heading and summary line; one reason line under it, `START_REQUEST_GONE`; a footer row `START_VIEW_DETAILS` with `›`, drawn in the muted colour. Pressing it still opens the review. |
| Started | The record the conversation already draws after a start, not a question; drawn neutral (grey border, white fill). It is not redefined here. |

All copy comes from the named constants and functions in `src/web/src/lib/projectStart.ts` (and its OrbitKit and Android counterparts); a client never invents new text. Strings quoted in this document in backticks that are not such names are illustrative. |

A live preview is accented (blue border, tinted fill); the started record is neutral (grey border, white fill). The whole preview is one press target.

### 1.2 The review surface

There is exactly one review surface. Every entry point opens it, with the same content and the same rules:

- the conversation preview (live or stale),
- the project panel's `Review and start`,
- the project page's own `Start…`.

Rules for the surface:

- It is a dialog or sheet (see section 8 for the container per client).
- **No nested framed card.** Inside the review there is no card border, no card heading, no second title. The content is drawn straight on the surface.
- **One heading**: the surface's own title `START_PROJECT_TITLE`, with the `FROM ORBIT` badge next to it.
- The close control is `✕` on desktop dialogs and `Close` on a phone sheet.

## 2. Three zones, one order

The document inside the review always has these zones in this order (top to bottom in one column; see section 3 for the wide arrangement):

| Zone | Name | Content |
| --- | --- | --- |
| A | Header | Project name; who asked and when: `startAskedLine(ago)` (`START_COORDINATOR_ASKED` + age). |
| B | Decision | A section head `COORDINATOR` (like the other zone heads, on every client) above the coordinator's own words (quote box, with `More`); `startDoneWhenHead(N)` (every criterion is listed, each clamped to 2 lines; the `Read all N in full` link appears only while a clamp hides text, so a folded list never invites signing unread); `How it runs` (the settings, section 5). |
| C | Plan | `Plan · N tasks`, the graph or the list (section 4), and `View tasks ›`. |

The **footer is pinned** to the bottom of the surface and never scrolls with the content. It holds, top to bottom: the stale reason (only when stale), the buttons, and one note line `Starts <first tasks> now · confirms these N criteria · seal <id>`.

The order A → B → C is the same at compact and regular width. The plan is not moved ahead of B at regular width: one column has one order, which is easy to remember and to test.

## 3. Three layouts, chosen by the review surface's own width

The layout is chosen by the width of the **review surface itself**, not by the device or the browser window. A web dialog in a 1400 px window that is 640 px wide uses compact.

| Layout | Surface width | Arrangement |
| --- | --- | --- |
| Compact | `< 720` | One column: A, B, C. Phones and very narrow windows. |
| Regular | `720` to `< 1100` | One column: A, B, C. iPad portrait, split view, small windows, web below 1200. |
| Wide | `>= 1100` | A across the top (full width); below it two columns: **C on the left, 680 wide; B on the right**. Each column scrolls on its own. A has a bottom divider; the columns are separated by a divider. |

Boundaries: 720 belongs to regular; 1100 belongs to wide.

Units are each platform's layout unit and the numbers are the same: **px** on web, **pt** on iOS, iPadOS and macOS, **dp** on Android. The widths are the shared constants in section 7, with a parity test on each client.

In the wide layout the plan column is exactly 680 and the decision column takes the rest (web: `grid-template-columns: minmax(0, 680px) minmax(0, 1fr)`).

## 4. The plan rule

One rule decides how zone C draws. The inputs are: does the client have drawable graph data, and does the whole graph fit the plan area.

**Plan area** is the width of the plan's own container (the wide left column, or the single column) less its padding.

1. **Fits → fitted whole.** If the whole graph can be drawn at a scale of `>= 0.7` of the plan area width (that is, the scale needed to fit the widest level into the area is at least 0.7), draw the whole graph, as tall as it needs to be, no scrolling inside the plan. The scale is `min(1, fit scale)`: never above natural size (web `planStripHeight` uses `Math.min(1, …)`, the graph `maxZoom` is 1). A `⤢` control opens the full-screen graph.
2. **Wide and not fitting → pannable graph.** In the wide layout the graph is drawn in the left column at scale `0.75`, panned and zoomable, opened at its **frontier** (the ready tasks) near the top, filling the column's height. It carries the chip `N tasks · N ready to run · zoom out for the whole plan`, the `⤢` control, and zoom controls `+`, `−`, fit.
3. **One column and not fitting → fixed-height preview.** In compact and regular layouts the graph is drawn as a preview of fixed height **260** (px, pt, dp), opened at its frontier, not pannable inside (it scrolls with the page, so an in-canvas drag would fight the sheet's scroll). It shows `Open the whole graph ⤢` at the bottom, and a press anywhere on it opens the full-screen graph. These are the same words on every client, for touch and for pointer alike.
4. **No drawable graph → level list.** Only when the client cannot draw the graph: no graph data (an older server), a folded or truncated read of the plan, or the graph code failed to load. The list shows `startPlanHead(N, levels)`, every level (`1  T1 · T6  2 in parallel`, or `2  T2  <title>`, illustrative), then `START_VIEW_TASKS` and `START_TASK_GRAPH ⤢`.

The list is never chosen because the graph is big or the screen is small; only because there is no graph to draw. Every graph variant ends with `View tasks ›`.

## 5. The settings rule (`How it runs`)

- **One row per setting**: the name at the left, its current value and a `›` at the right. Nothing is written under a row.
- **A press opens that setting's editor in place**: the row expands where it is (the editor, then its hint). Only one editor is open at a time; there is no separate screen or dialog.
- **Hints live only in menus and editors.** A hint (for example `Runs before merging into main. Times out after 5400 seconds.`) is shown inside the open editor or the menu, never permanently under a row.
- **`Comes to you` stays under `Automatic`.** Automatic is a switch; its consequence (`COMES TO YOU`, the list of things that still reach the owner) is drawn directly under it as a tinted block, because it is the switch's consequence.
- **A request with no line** (no project line is attached) draws one row only: `Lands on the project's branch when a task commits`. There is no line picker. This is ruling D1 of [`docs/mocks/landing-measured`](../mocks/landing-measured/board.html).
- **`Delivery` only appears on a MAIN line** (tasks go straight into main).

- **`Automatic` sentence.** Every client draws the line `Automatic is on by default. The rest is the coordinator's suggestion. You can change any of these later on the project page.` under the settings rows, where the web draws it today.
- **`Main branch`** opens its editor in place at the row, in each platform's native form: a web menu, an iOS or macOS picker or menu, an Android dropdown. An in-row picker and a menu both meet the rule.
- **`Merge check` editor** holds the command and `Times out after … seconds` on every client. A client without the timeout field has a regression.

Rows, in order, for a request with a project line: `Automatic` (switch) with `Comes to you`; `Tasks land on` (`A project branch ›`); `Main branch` (`main ›`); `Landing check` (`Uses merge check ›`); `Merge check` (`None ›`, or `Set ⌄` when open, with a command editor and its hint); `At most` (`3 tasks at a time ›`).

This restores the one-row-per-setting change that was earlier withdrawn; the owner decided on 2026-12-01 to do it now.

## 6. The action rule and the states

- **One header.** Every entry point's review on every client has a single header: the title, the `FROM ORBIT` badge and Close. There is no second window or navigation title and no extra close bar.
- **Buttons** are `Chat about this` (secondary, left) and `Start the project` (primary, rightmost). The order is the same at every width; it never flips.
- On a **phone** (compact layout) the two buttons sit side by side and are **equal width**. On wider surfaces they are right-aligned at natural width and the primary carries the key hint `⏎`.
- **Enter / Return starts the project only while the review is open** (and Start is enabled). It does nothing from the conversation preview or elsewhere.
- **The owner's own `Start…`** (from the project page; nobody asked) has **no `Chat about this`**, and zone A says `startNobodyAskedLine(hasCoordinator)` (`START_NOBODY_ASKED`, plus `START_NO_COORDINATOR_YET` when there is no coordinator) instead of `startAskedLine(ago)`. The coordinator's quote is not drawn.
- **Stale**: the reason `START_REQUEST_GONE` (the same text as in the preview) is drawn **above the footer buttons** (left-aligned, warning colour); `Start the project` is **disabled** (dimmed); the owner can still read everything and may still use Chat.

| State | Chat about this | Start the project | Zone A line | Extra |
| --- | --- | --- | --- | --- |
| Coordinator asked | yes | enabled | `startAskedLine(ago)` | coordinator quote shown |
| Owner's own `Start…` | no | enabled | `startNobodyAskedLine(hasCoordinator)` | no quote |
| Asked, opened outside the conversation (project panel, the project's sessions page: no composer) | no (only where it can be sent into the coordinator's conversation) | enabled | `startAskedLine(ago)` | footer shows only `Start the project`; coordinator quote shown |
| Stale | yes | disabled | as the state it was drawn in | `START_REQUEST_GONE` above the footer |

## 7. Shared numbers

Every client names these as constants and a parity test pins them to this table.

| Name | Value | Meaning |
| --- | --- | --- |
| Compact upper bound | `720` | Layout is compact below it; regular from it. |
| Wide lower bound | `1100` | Layout is wide from it; regular below it. |
| Wide plan column | `680` | Width of the left (plan) column in the wide layout. |
| Fit scale | `0.7` | A whole-graph fit is accepted at this scale of the plan area or larger. |
| Pannable scale | `0.75` | The starting scale of the pannable graph. |
| Preview height | `260` | Fixed height of the one-column plan preview. |

Units: px (web), pt (iOS, iPadOS, macOS), dp (Android).

## 8. Per client

| Client | The review is | Layouts it can reach | Plan not fitting |
| --- | --- | --- | --- |
| Web | A dialog; at windows `>= 1200` at most 1320 wide. On a phone browser, a bottom sheet. | Compact, regular, wide | Wide: pannable graph in the left column. One column: fixed-height preview that opens the full-screen graph. |
| iOS (iPhone) | A sheet, large detent. | Compact | Fixed-height preview, opens the full-screen graph. |
| iPadOS | A sheet: portrait is a form-style sheet, landscape a page-style sheet. | Regular, wide | As web. |
| macOS | A sheet, minimum 720 × 560, resizable up to 1320 × 820. | Regular, wide | As web. |
| Android | A full-screen sheet. | Compact (a tablet in landscape reaches wide) | Fixed-height preview, opens the full-screen graph. |

Each client chooses its layout from its review surface's width (section 3), not from the device class, so a narrow macOS sheet is regular and a wide Android tablet sheet is wide.

## 9. What changes from today

From the board's last table, the work per client:

- **Web**: choose the layout by the dialog's width (today by the window); remove the framed card nested in the dialog; one button order; the one-column plan rule; one row per setting.
- **iOS**: Chat before Start (today Start comes first); the plan rule (today it falls back to the list); one row per setting.
- **iPadOS**: the wide two-column layout; the rest as iOS.
- **macOS**: the wide two-column layout; the sheet sizes above; the rest as iOS.
- **Android**: check whether the conversation preview draws the whole card today; the rest as iOS.

The shared numbers and the parity tests are filed as their own task.
