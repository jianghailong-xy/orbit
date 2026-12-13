# F1 · Colour roles

Every colour a client draws comes from one of these roles. Each swatch is light \| dark. The source is web index.css + components/ui/foundation.css; a generator writes Swift (Mac and iPhone) and Kotlin from it.

Group: Foundations. Mockup: `F1-colour.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft, waiting on the owner's rulings in docs/ui-spec/README.md §6: brand #3370FF on every client, iOS sets the touch look, one set of names.

## Roles

| Role | Use | Light | Dark |
|---|---|---|---|
| bg | page canvas | #ffffff | #202023 |
| raised | cards, rows, popovers | #ffffff | #2b2b2e |
| sunken | grouped page behind cards (touch) | #f7f8fa | #17171a |
| subtle | quiet panels, read-only fields | #fafbfc | #252528 |
| hover | row hover | #f5f6f7 | #343437 |
| hover-strong | pressed row, tinted button hover | #e3e6eb | #424246 |
| muted | tracks, chips, neutral badges | #f1f1f4 | #38383c |
| elevated | menus, dialogs, sheets | #ffffff | #343437 |
| border | button frames, card edges | #dee0e3 | #424246 |
| border-subtle | dividers, card edges | #eceef1 | #343437 |
| scrim | behind modals | rgba(0,0,0,.45) | rgba(0,0,0,.6) |
| focus halo | outer ring, approved 12-13 | #adceff | rgba(91,140,255,.55) |
| focus line | 2px line, 1px surface gap inside, halo outside · ≥ 3:1 (new) | #2e64e4 | #6d99ff |
| control border | fields, checkboxes, switch off · ≥ 3:1 (new) | #8b8f95 | #7d7d7f |
| text-1 | titles, body, values | #1f2329 | #c9ced5 |
| text-2 | secondary body, descriptions | #646a73 | #aeb4bd |
| text-3 | meta, captions, placeholders · ≥ 4.5 | #6d7178 | #9a9fa8 |
| text-4 | icons and chevrons only · ≥ 3 | #8b8f95 | #858a93 |
| brand | links, selected text, icons | #2e64e4 | #6d99ff |
| brand fill | primary button, switch on, checkbox | #2e64e4 | #2e62dc |
| brand fill hover / pressed | darker, never lighter · pressed #2049B0 / #22479C | #2757cf | #2858c6 |
| brand tint | selected row, info badge | #eaf1ff | rgba(91,140,255,.16) |
| brand hover / pressed text | links and secondary buttons · lighter in dark | #2552c6 | #8fb1ff |
| selected text | on brand tint: rows, options, chips | #2552c6 | #a9c4ff |
| solid badge text | on solid tone badges | #ffffff | #16171a |
| success | text, icons, solid badges | #1a7f37 | #58c777 |
| success tint | badge, banner | #e8f6ec | rgba(46,161,33,.18) |
| warning | text, icons, solid badges | #a5600a | #e2a94a |
| warning tint | badge, banner | #fff4e6 | rgba(250,140,22,.15) |
| error / destructive text | messages, red words, Delete items, icons | #b9322d | #f2918a |
| destructive fill | behind white text only | #d5403c | #af605b |
| error tint | badge, banner, invalid ring | #fdeceb | rgba(245,74,69,.16) |
| purple (fixing) | waiting on review, repairs | #5b4bd6 | #b0a3f6 |

## Notes

Rules

**Roles, never raw colours.** A view names a role (`text-2`, `brand tint`); a hex literal outside the generated file fails the colour check.

**Readable by construction.** Text ≥ 4.5:1 and icons, control borders and the focus line ≥ 3:1 on every surface they sit on, in light, desktop dark and phone black. `contrast.mjs` checks every pair, compositing translucent colours over the surface they really sit on (a tint over a menu, a halo over a card), and fails below that.

**Brand has three jobs.** #3370FF is the identity (logo, decoration). `brand` is for words and icons; `brand fill` is behind white text. A fill gets darker on hover and press; brand text moves away from its background (darker in light, lighter in dark).

**Red has two roles.** `error` for red words; `destructive fill` only behind white text.

**Status colour always comes with words or an icon.** Colour alone never carries the state.

**Dark surfaces by density.** Desktop dark is #202023; touch dark is pure black (#000 page, #1C1C1E cards). Everything else in dark is shared.

What changes per client

**Web** (the source) changes too: text-3, brand text and fill, hover and pressed, destructive fill, a control border and the focus line, in `index.css` and `foundation.css` (dark focus today is #1D305B). Before and after on board F1c.

**macOS**: regenerated. `MacWebButtonStyle` puts white on dark `brand` #5B8CFF (3.2:1) and lightens on hover; it moves to `brand fill`, darker on hover.

**iOS**: the accent asset and every `.tint(.blue)` or `Color.accentColor` read `OrbitTokens.Palette`, which compiles for the iPhone too.

**Android**: `OrbitTheme.kt` builds its `ColorScheme` from the generated `OrbitTokens.kt`; 151 colour literals go through the check. Its menus (#252527, `OrbitMenu.kt`) and `surfaceVariant` (#292B2F) move to the phone-black values.

Decided and open

**Decided 12-13:** the dark focus ring is brand at 55% (today's #1D305B is almost invisible on #202023).

**Decided 12-13:** phones keep pure black (board F1b, option A): page and grouped page #000, cards and rows #1C1C1E, sheets and menus #2C2C2E. The dark values above are desktop's; text, brand and status are shared.
