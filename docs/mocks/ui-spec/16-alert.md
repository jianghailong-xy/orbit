# 16 · Alert banner

A message that stays on the page until its cause is gone: a state to know about, with at most one action. It is not for anything that just happened; that is a Toast (sheet 18).

Group: Wave 3 · containers and feedback. Mockup: `16-alert.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Compact | 9 × 12 padding, icon 16, radius 10 | same, 15 text |
| With title | 14 × 16, icon 20, title 600 | same |
| Colours | quiet tint + border; the icon names the state | same |
| Action | one, secondary small or link | one |
| Close | only when dismissing is safe | same |

## Rules

- **It stays until the cause is gone**; closable only if ignoring it is safe.
- **One sentence, then one action.** Title + description only when the consequence needs saying.
- **Place it where the problem is**: page top for page-wide, inside the card for one object.
- **Don't** use it for success after an action; that is a Toast.

## One implementation per client

|  |  |
|---|---|
| Web | `Alert` (exists; adds success) |
| macOS + iOS | `OrbitAlertBanner(kind:)` |
| Android | `OrbitAlertBanner` |
| Replaces | Apple 3 `*Banner` views + ad hoc HStacks · Android ad hoc rows |
| Stays native | — |
