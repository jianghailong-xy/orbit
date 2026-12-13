# 15 · List row

One item in a list: leading icon or avatar, title, optional second line, trailing meta or action. Session, task and project rows are built from this frame.

Group: Wave 3 · containers and feedback. Mockup: `15-list-row.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Height | 52 (one line 36) | 60 (one line 44 pt iOS / 48 dp Android) |
| Padding | 8 × 14, radius 6, no dividers | 8 × 14, inset dividers |
| Leading | 28 square, radius 8 | 28–32 |
| Title / second | 14 · 500 / 13 · text-3 | 17 · 500 / 15 |
| Meta | 12 · text-3 | 15 |
| Selected | neutral tint, ink title | same |

## Rules

- **Whole row is the target.** One tap or click opens it; secondary actions sit in ⋯ or appear on hover.
- **Two lines at standard text sizes**, each truncated. At the largest text sizes (iOS accessibility sizes, Android font scale ≥ 1.5) the title may wrap to two lines and the row grows; it never clips.
- **Status shows once**: a dot or a badge, not both.
- **Touch-only gestures** (swipe, long-press) are shortcuts: every action is also in ⋯.

## One implementation per client

|  |  |
|---|---|
| Web | `ListRow` new (from `.session-row` metrics) |
| macOS + iOS | `OrbitListRow` (grows from `OrbitTokens.ListRow`) |
| Android | `OrbitListRow` |
| Replaces | per-feature row chrome on every client (Android `ListItem` 21 + custom rows) |
| Stays native | List/LazyColumn scrolling, swipe actions, context menus |
