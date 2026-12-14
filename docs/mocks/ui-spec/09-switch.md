# 09 · Switch

Turns a setting on or off, effective at once. On every client, "on" is the ink fill (iOS default green becomes ink).

Group: Wave 2 · inputs. Mockup: `09-switch.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Size | 44 × 22 (small 28 × 16) | iOS 51 × 31 · Android 52 × 32 |
| On | ink fill | ink fill |
| Thumb | white, 18 | white, system |
| Off track | control border (≥ 3:1) | system off colour |
| Saving | 14 spinner, 8 before the switch | same |
| Placement | after the label, right edge | row trailing edge |
| Motion | thumb slides 200 ms; at once with reduced motion | system |

## Rules

- **Applies at once.** If the change needs a Save button, use a Checkbox instead.
- **The label names the setting** in its on state ("Run tasks when ready"), not the action ("Enable…").
- **Saving**: the switch moves at once and holds still while a small spinner shows beside it (native switches on iOS and Android can't draw inside their thumb, so no client does). If it fails, the switch flips back and a toast says why.
- **Disabled says why** in the row's second line.

## One implementation per client

|  |  |
|---|---|
| Web | `Switch` (exists) |
| macOS + iOS | `Toggle` + `.orbitSwitch()` style (tint ink) |
| Android | `OrbitSwitch` over Material `Switch` with Orbit colours |
| Replaces | stock `Toggle` (85) and `Switch` (36) with ad hoc tints |
| Stays native | thumb drawing and drag physics |
