# 18 · Toast

Confirms something that just happened, or reports a failure of something done in the background. It goes away by itself and never blocks.

Group: Wave 3 · containers and feedback. Mockup: `18-toast.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Surface | inverted (dark in light theme) | same |
| Size | min 40 high, max 420 wide, radius 12 | min 48, full width − 32, radius 14 |
| Duration | 4 s; 8 s with an action; errors stay until closed | same |
| Action | one word, underlined | same |
| Position | top centre | bottom |
| Motion | slides in 300 ms; fades with reduced motion | same |

## Rules

- **Only for what just happened** because of the person, or a background failure.
- **Undo beats a confirm dialog** for reversible deletes.
- **Errors stay** until closed or retried, and say what failed.
- **Never the only record**: anything important also shows on the page.

## One implementation per client

|  |  |
|---|---|
| Web | `Toast` in `components/ui` (wraps today's `feedbackPortal`) |
| macOS + iOS | `OrbitToast` via an environment `toaster` |
| Android | `OrbitToast` over a custom `SnackbarHost` |
| Replaces | web ad hoc message calls (~105 files) · Android `Snackbar`/`Toast.makeText` (18) · Apple one-off overlays |
| Stays native | VoiceOver/TalkBack announcement |
