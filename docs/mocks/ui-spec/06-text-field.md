# 06 · Text field

One line of text. Password, number and search are forms of it, not separate components. The label and messages around it come from Field (sheet 13).

Group: Wave 2 · inputs. Mockup: `06-text-field.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Height s / m / l | 24 / 32 / 40 | — / 44 / 50 (48 dp minimum on Android) |
| Radius s / m / l | 6 / 10 / 12 | 10 |
| Padding | 11 (small 7) | 12 |
| Text / placeholder | 14 · text-1 / text-3 | 17 |
| Label | above, 14 · 500 (Field, sheet 13) | above, 15; or the grouped row |
| Focus | 2-px ink line + soft halo | ink line |
| Invalid | destructive border; message below | same |
| Clear button | 16 circle, only when filled | same (iOS native clear) |

## Rules

- **Every field has a visible label** or sits in a row that names it. Placeholder is an example, never the label.
- **Validate on change after the first blur**; never mark a field red before the person typed.
- **Messages are one sentence** that says how to fix it.
- **Read-only** looks quiet and offers Copy; disabled means it can't be used right now, and says why nearby.
- **Secrets** use the password form: shown masked, with a Show toggle.

## One implementation per client

|  |  |
|---|---|
| Web | `Input`, `PasswordInput`, `NumberInput` (exist; metrics unchanged, colours from F1) |
| macOS + iOS | `OrbitTextField(kind: .plain/.search/.secure/.number)` |
| Android | `OrbitTextField(kind)` over `BasicTextField` |
| Replaces | web raw `<input>` (42) · Apple `TextField` (111), `SecureField` (11) with ad hoc frames · Android `OutlinedTextField` (95), `BasicTextField` (8) |
| Stays native | keyboard types, autofill, iOS clear button, text selection |
