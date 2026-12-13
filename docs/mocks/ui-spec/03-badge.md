# 03 · Badge, count and chip

Badge: a short, read-only status label. Count: a number on an icon or tab. Chip: a pressable filter or choice. These three cover all of today's pills, tags and chips.

Group: Wave 1 · actions and status. Mockup: `03-badge.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft, waiting on the owner's rulings in docs/ui-spec/README.md §6: brand #3370FF on every client, iOS sets the touch look, one set of names.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Badge height | 22 (small 18) | 24 (small 18) |
| Badge text | 12 · 500 | 13 · 500 |
| Badge radius | 6 (small 5) | 7 |
| Count | 18 high, pill, 11 · 600 | 20 high, 12 · 600 |
| Chip | 28 high, pill, 13 | 32 high, pill, 15 |
| Chip selected | brand tint + brand border + check | same |

## Rules

- **Tinted is the default.** Use solid only for one state that must stand out in a dense list (Failed). Outline is for tags a person added.
- **Words carry the state**; colour backs them up. "Done" not "✓".
- **Badges are not pressable.** If it filters or opens something, it is a Chip.
- **Count shows 99+** above 99, and nothing at 0.
- The six tones are fixed. Web's blue/green/orange/gold presets map onto them.

## One implementation per client

|  |  |
|---|---|
| Web | `Badge` (exists; tones collapse to six), `Count`, `Chip` new |
| macOS + iOS | `OrbitBadge(tone:)`, `OrbitCount`, `OrbitChip` |
| Android | `OrbitBadge`, `OrbitCount`, `OrbitChip` |
| Replaces | Apple ~33 private `*Pill/*Chip/*Badge/*Tag` views · Android `Badge`, `FilterChip`, `AssistChip` · web per-page tag CSS |
| Stays native | tab-bar badges (system) |
