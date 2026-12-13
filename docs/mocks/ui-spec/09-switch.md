# 09 · Switch

Turns a setting on or off, effective at once. On every client, "on" is brand fill (iOS default green becomes brand).

Group: Wave 2 · inputs. Mockup: `09-switch.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft, waiting on the owner's rulings in docs/ui-spec/README.md §6: brand #3370FF on every client, iOS sets the touch look, one set of names.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Size | 44 × 22 (small 28 × 16) | iOS 51 × 31 · Android 52 × 32 |
| On | brand fill | brand fill |
| Off | text at 25% | same |
| Thumb | white, 18 | white, system |
| Placement | after the label, right edge | row trailing edge |

## Rules

- **Applies at once.** If the change needs a Save button, use a Checkbox instead.
- **The label names the setting** in its on state ("Run tasks when ready"), not the action ("Enable…").
- **Saving**: the thumb shows a spinner; if it fails, the switch flips back and a toast says why.
- **Disabled says why** in the row's second line.

## One implementation per client

|  |  |
|---|---|
| Web | `Switch` (exists) |
| macOS + iOS | `Toggle` + `.orbitSwitch()` style (tint brand) |
| Android | `OrbitSwitch` over Material `Switch` with Orbit colours |
| Replaces | stock `Toggle` (85) and `Switch` (36) with ad hoc tints |
| Stays native | thumb drawing and drag physics |
