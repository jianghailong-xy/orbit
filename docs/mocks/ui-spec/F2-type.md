# F2 · Type scale

Eight named steps, each with a desktop size and a touch size. Clients draw them in the system font (SF Pro, Roboto, the web's system stack); Inter stands in here. Touch sizes follow Dynamic Type / font scale; desktop sizes are fixed.

Group: Foundations. Mockup: `F2-type.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft, waiting on the owner's rulings in docs/ui-spec/README.md §6: brand #3370FF on every client, iOS sets the touch look, one set of names.

## Steps

| Step | Use | Desktop (size/line · weight) | Touch | Apple · Android name |
|---|---|---|---|---|
| Page title | page header, nav bar | 20/28 · 600 | 22/28 · 700 | .orbitPageTitle · titleLarge |
| Section title | card and dialog titles | 16/24 · 600 | 17/22 · 600 | .headline · titleMedium |
| Body | text, list titles, controls | 14/22 · 400 | 17/22 · 400 | .body · bodyLarge |
| Subtext | row second lines, descriptions | 13/20 · 400 | 15/20 · 400 | .subheadline · bodyMedium |
| Label | small buttons, badges, field help | 12/20 · 500 | 13/18 · 500 | .footnote · labelMedium |
| Meta | times, counts, captions | 12/18 · 400 | 12/16 · 400 | .caption · bodySmall |
| Overline | group headers | 11/16 · 500 | 13/18 · 400 | .caption2 · labelSmall |
| Mono | paths, branches, commands | 12/18 · 400 | 13/18 · 400 | .orbitMono · Mono |

## Notes

Rules

**Name the step, never a size.** The `font-tokens` check already bans `system(size:)` on Apple; the same check comes to Android's 121 `fontSize =` literals and to web CSS.

**Two weights in body copy**: 400 and 600. Use 500 only for labels and buttons; 700 only for touch page titles.

**Numbers that change in place** (counts, timers) use tabular figures.

What changes per client

**Web**: new `--type-*` variables. Existing CSS moves to them as each page migrates.

**Apple**: `Typography.swift` already has these steps. Mac sizes are generated from the web; iOS keeps the text styles in the right-hand column.

**Android**: the `Typography` in `OrbitTheme.kt` already copies the iOS ramp. It gets these names, and literal sizes go through the check.

Question for you

Touch body is 17 (iOS default); the web on a phone today draws 14–15. Should mobile web move to the touch column?
