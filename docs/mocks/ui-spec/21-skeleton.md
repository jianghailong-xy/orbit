# 21 · Skeleton

A grey stand-in for content whose shape is known, shown while it loads.

Group: Wave 3 · containers and feedback. Mockup: `21-skeleton.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Bar | 12 high, radius 4, last line 61% | 14 high |
| Shimmer | 1.4 s left → right | same |
| Reduced motion | no shimmer: plain skel colour | same |
| Colour | skel → skel-hi | same |

## Rules

- **Same shape as the real content**, so nothing jumps when it arrives.
- **Only after 300 ms**, like the spinner.
- **Decorative**: hidden from screen readers. The region says "Loading".

## One implementation per client

|  |  |
|---|---|
| Web | `Skeleton` (exists; adds row/card shapes) |
| macOS + iOS | `OrbitSkeleton` (not `.redacted`, so Mac and iOS shimmer alike) |
| Android | `OrbitSkeleton` |
| Replaces | Apple `.redacted` (5) · ad hoc grey boxes |
| Stays native | — |
