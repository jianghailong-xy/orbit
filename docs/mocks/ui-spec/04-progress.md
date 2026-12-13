# 04 · Spinner and progress

Spinner: something is happening and we can't say how much is left. Progress bar: we can. Only one spinner per region at a time.

Group: Wave 1 · actions and status. Mockup: `04-progress.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Spinner sizes | 14 / 20 / 32 | 14 / 20 / 32 (system glyph) |
| Stroke | 2 / 2.5 / 3 | system |
| Colour | ink (text-1); text-2 inline | same |
| Bar height | 6, radius 3 | 4, radius 2 |
| Delay before showing | 300 ms | 300 ms |
| Words after | 1 s for page loads | 1 s |

## Rules

- **Wait 300 ms before showing** any spinner, so quick loads don't flash.
- **Use a skeleton** (sheet 21) when the shape of the result is known. Use a spinner when it isn't.
- **A busy button keeps its width** and swaps its icon for the spinner; never a spinner beside a button.
- **Error ends progress**: the bar turns destructive and words say what failed and offer Retry.
- The web's four-dot spinner becomes the ring, so all clients spin alike.
- **Reduced motion**: the spinner keeps turning (it is the only sign of work); an indeterminate bar pulses instead of sliding.

## One implementation per client

|  |  |
|---|---|
| Web | `Spinner` (ring), `Progress` new |
| macOS + iOS | `OrbitSpinner(size:)`, `OrbitProgress(value:)` over `ProgressView` |
| Android | `OrbitSpinner`, `OrbitProgress` over Material indicators |
| Replaces | direct `ProgressView` (249), `CircularProgressIndicator` (114), `LinearProgressIndicator` (36) with ad hoc size/tint |
| Stays native | iOS activity-indicator glyph, pull-to-refresh |
