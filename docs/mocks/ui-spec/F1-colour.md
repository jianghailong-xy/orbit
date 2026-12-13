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
| border | control frames | #dee0e3 | #424246 |
| border-subtle | dividers, card edges | #eceef1 | #343437 |
| scrim | behind modals | rgba(0,0,0,.45) | rgba(0,0,0,.6) |
| focus ring | 3px, 1px offset; dark decided 12-13 | #adceff | rgba(91,140,255,.55) |
| text-1 | titles, body, values | #1f2329 | #c9ced5 |
| text-2 | secondary body, descriptions | #646a73 | #a7adb6 |
| text-3 | meta, captions, icons | #8f959e | #9a9fa8 |
| text-4 | placeholders, chevrons | #a8acb3 | #858a93 |
| brand | links, selected text, icons | #3370ff | #5b8cff |
| brand fill | primary button, switch on, checkbox | #3370ff | #2e62dc |
| brand fill hover / pressed | desktop hover, all pressed | #5c92ff | #2850ad |
| brand tint | selected row, info badge | #eaf1ff | rgba(91,140,255,.16) |
| success | text / solid | #1a7f37 | #4ac26b |
| success tint | badge, banner | #e8f6ec | rgba(46,161,33,.18) |
| warning | text / solid #FA8C16 | #c2710c | #e0a23b |
| warning tint | badge, banner | #fff4e6 | rgba(250,140,22,.15) |
| error | error text and messages | #cf3b35 | #f0837b |
| destructive fill | destructive buttons and menu items | #f54a45 | #cf726c |
| error tint | badge, banner, invalid ring | #fdeceb | rgba(245,74,69,.16) |
| purple (fixing) | waiting on review, repairs | #5b4bd6 | #a99bf5 |

## Notes

Rules

**Roles, never raw colours.** A view names a role (`text-2`, `brand tint`); a hex literal outside the generated file fails the colour check.

**Brand is one hue.** Use `brand` for text and icons, and `brand fill` behind white text. In dark mode they differ: #5B8CFF for text, #2E62DC behind white text, so white keeps its contrast.

**Status colour always comes with words or an icon.** Colour alone never carries the state.

**Dark surfaces by density.** Desktop dark is #202023; touch dark is pure black (#000 page, #1C1C1E cards). Everything else in dark is shared.

What changes per client

**Web**: nothing. It is the source.

**macOS**: nothing. Already generated.

**iOS**: the accent asset and every `.tint(.blue)` or `Color.accentColor` read `OrbitTokens.Palette`, which compiles for the iPhone too.

**Android**: `OrbitTheme.kt` builds its `ColorScheme` from the generated `OrbitTokens.kt`; 151 colour literals go through the check.

Decided and open

**Decided 12-13:** the dark focus ring is brand at 55% (today's #1D305B is almost invisible on #202023).

**Decided 12-13:** phones keep pure black (board F1b, option A): page and grouped page #000, cards and rows #1C1C1E, sheets and menus #2C2C2E. The dark values above are desktop's; text, brand and status are shared.
