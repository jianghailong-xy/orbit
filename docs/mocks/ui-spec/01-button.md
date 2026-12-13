# 01 · Button

A labelled action. Four kinds by emphasis, plus a destructive flag that works on any kind. At most one primary button per surface.

Group: Wave 1 · actions and status. Mockup: `01-button.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Height s / m / l | 24 / 32 / 40 | 30 / 36 / 50 |
| Padding (side) | 7 / 15 / 15 | 12 / 16 / 20 |
| Radius s / m / l | 6 / 10 / 12 | 8 / 10 / 14 |
| Label | 14 / 14 / 16 · 400 (the web today) | 15 / 15 / 17 · 500 (proposed) |
| Hit target | the button | 44 pt iOS · 48 dp Android |
| Icon ↔ label | 8 | 6 |
| Focus | 2-px ink line, 1-px gap, soft halo | system (keyboard only) |
| Loading | spinner replaces icon; 65% | same; label may change |

## Rules

- **One primary per surface** (a page, card, dialog or sheet). Use secondary for the rest; text for low-weight actions in toolbars and rows.
- **Destructive is a flag, not a kind.** In a dialog the destructive action is primary + destructive, the one red fill. In a row it is text + destructive: ink words with the trash icon, no red.
- **Order:** desktop footer right-aligned, Cancel then confirm. Touch stacks full-width, primary on top.
- **Labels are verbs** ("Delete project"), never "OK" or "Yes".
- **Loading** keeps the width, blocks a second press, and announces busy.
- **Don't** use link for actions that change data; link is for navigation.

## One implementation per client

|  |  |
|---|---|
| Web | `components/ui/Button`: one set of names (primary / secondary / text / link + `destructive`; small / medium / large); `dashed` dropped; `default` / `middle` stay as counted aliases |
| macOS + iOS | `OrbitButtonStyle(.primary, size:)` grows from `MacWebButtonStyle`; density by platform |
| Android | `OrbitButton(kind, size, destructive)` over Material `Button` |
| Replaces | Web `*-btn` classes · Apple `.bordered`, `.borderedProminent`, `.borderless`, `.link`, 12 private styles · Android `TextButton`, `Button`, `OutlinedButton`, `FilledTonalButton` |
| Stays native | press feedback (Android ripple, iOS highlight), haptics, keyboard and VoiceOver/TalkBack |
