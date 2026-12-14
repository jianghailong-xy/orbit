# 12 · Segmented control

Switch between 2–5 views or filters of the same thing, with short labels. The chosen segment is a raised block that slides.

Group: Wave 2 · inputs. Mockup: `12-segmented.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Track | muted, radius 10, padding 2 | radius 10, padding 2 |
| Segment | 28 high, 11 side, radius 8 | 30 high, 14 side |
| Small | 20 high, 7 side, radius 4 | — |
| Selected | raised surface, text-1, soft shadow | same |
| Motion | slides 200 ms; changes at once with reduced motion | same |

## Rules

- **2–5 segments** with one or two words each. More than that: Select or tabs.
- **Changes the view, not data.** It never saves anything.
- **Counts** use Count (sheet 03); muted except for needs-you.

## One implementation per client

|  |  |
|---|---|
| Web | `Segmented` (exists) |
| macOS + iOS | `OrbitSegmented` grows from `MacSegmented`, used on iOS too |
| Android | `OrbitSegmented` |
| Replaces | Apple `.pickerStyle(.segmented)` (22), `MacSegmented` (13) · Android `SegmentedButton` (35) |
| Stays native | — |
