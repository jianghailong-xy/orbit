# F1 · Colour roles

Decided 12-13: B, ink first, and status without hues (S2). Controls, selection, links and focus are ink; state is carried by icon, words and fill vs outline. Colour is left for three things: the logo, the delete button, and avatars. Each swatch is light \| dark. Source: web index.css + components/ui/foundation.css; a generator writes Swift (Mac and iPhone) and Kotlin from it.

Group: Foundations. Mockup: `F1-colour.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Roles

| Role | Use | Light | Dark |
|---|---|---|---|
| bg | page canvas | #ffffff | #202023 |
| raised | cards, rows, popovers | #ffffff | #2b2b2e |
| sunken | grouped page behind cards (touch) | #f7f8fa | #17171a |
| subtle | quiet panels, read-only fields | #fafbfc | #252528 |
| hover | row hover | #f5f6f7 | #343437 |
| hover-strong | pressed row, tinted button hover | #e3e6eb | #424246 |
| muted | tracks, chips, quiet badges, status tints | #f1f1f4 | #38383c |
| elevated | menus, dialogs, sheets | #ffffff | #343437 |
| border | button frames, card edges | #dee0e3 | #424246 |
| border-subtle | dividers, card edges | #eceef1 | #343437 |
| scrim | behind modals | rgba(0,0,0,.45) | rgba(0,0,0,.6) |
| control border | fields, checkboxes, switch off · ≥ 3:1 | #8b8f95 | #7d7d7f |
| text-1 | titles, body, values | #1f2329 | #c9ced5 |
| text-2 | secondary body, descriptions, quiet status | #646a73 | #aeb4bd |
| text-3 | meta, captions, placeholders · ≥ 4.5 | #6d7178 | #9a9fa8 |
| text-4 | icons and chevrons only · ≥ 3 | #8b8f95 | #858a93 |
| ink fill | primary button, switch on, checkbox · words in page colour | #1f2329 | #e6e8eb |
| ink fill hover / pressed | lighter in light, brighter in dark · pressed #000 / #C9CED5 | #3a3f47 | #ffffff |
| ink text | links (underlined), selected titles, secondary button words | #1f2329 | #e6e8eb |
| selected tint | selected rows, options, chips | #eceef1 | rgba(255,255,255,.08) |
| focus line | 2 px, 1-px gap inside · ≥ 3:1 | #1f2329 | #e6e8eb |
| focus halo | soft, outside the line | rgba(31,35,41,.16) | rgba(230,232,235,.22) |
| destructive fill | the one red: Delete buttons only, behind white | #aa4941 | #a7463e |

## Notes

Rules

**Roles, never raw colours.** A view names a role (`text-2`, `ink fill`); a hex literal outside the generated file fails the colour check.

**Readable by construction.** Text ≥ 4.5:1 and icons, control borders and the focus line ≥ 3:1 on every surface they sit on, in light, desktop dark and phone black. `contrast.mjs` composites each colour over the surface it really sits on and fails below that.

**State never rests on colour.** Every state has its icon and its words; "needs you" is the only solid badge, so it is the one thing a glance finds.

**One red.** Only the destructive fill is red, because deleting is the one thing that can't be undone. Red words, red borders and red icons are gone.

**Blue is the logo.** #3370FF stays in the app icon and the mark; no control uses it.

**Dark surfaces by density.** Desktop dark is #202023; touch dark is pure black (#000 page, #1C1C1E cards). Everything else in dark is shared.

What changes per client

**Web** (the source): buttons, switches, checkboxes, selection, links and focus go ink; status tints go quiet; red words go ink with their icon. Before and after on board F1c.

**macOS**: regenerated. `MacWebButtonStyle`'s blue fill becomes ink; `.tint` and accent read the ink role.

**iOS**: the accent asset becomes ink, so system controls (switches, nav-bar buttons) follow; destructive alert buttons keep the system red.

**Android**: `OrbitTheme.kt`'s primary becomes ink from the generated `OrbitTokens.kt`; 151 colour literals go through the check. Menus (#252527) and `surfaceVariant` (#292B2F) move to the phone-black values.

Decided

**12-13:** B, ink first (board F1d), and status without hues, S2 (board F1e).

**12-13:** focus is ink with a soft halo; it replaces the earlier "brand at 55%" ring.

**12-13:** phones keep pure black (board F1b): page #000, cards #1C1C1E, sheets and menus #2C2C2E.
