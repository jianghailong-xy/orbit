# 06 · Text field

One line of text. Password, number and search are forms of it, not separate components. The label and messages around it come from Field (sheet 13).

Group: Wave 2 · inputs. Mockup: `06-text-field.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft, waiting on the owner's rulings in docs/ui-spec/README.md §6: brand #3370FF on every client, iOS sets the touch look, one set of names.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Height s / m / l | 24 / 32 / 40 | — / 44 / 50 |
| Radius | 8 (small 6) | 10 |
| Padding | 11 (small 7) | 12 |
| Text / placeholder | 14 · text-1 / text-4 | 17 |
| Focus | brand border + 3-px brand-tint ring | brand border |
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
| Web | `Input`, `PasswordInput`, `NumberInput` (exist); radius 6 → 8 |
| macOS + iOS | `OrbitTextField(kind: .plain/.search/.secure/.number)` |
| Android | `OrbitTextField(kind)` over `BasicTextField` |
| Replaces | web raw `<input>` (42) · Apple `TextField` (111), `SecureField` (11) with ad hoc frames · Android `OutlinedTextField` (95), `BasicTextField` (8) |
| Stays native | keyboard types, autofill, iOS clear button, text selection |
