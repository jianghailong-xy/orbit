# 07 · Text area

Several lines of text that grow with their content up to a limit. The session composer is a composite view and is not covered here.

Group: Wave 2 · inputs. Mockup: `07-text-area.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Min / max lines | 3 / 10 | 3 / 8 |
| Padding | 8 × 11 | 12 × 16 |
| Counter | 12 · text-3, from 80% of limit | 13, below the group |
| States | as Text field | as Text field |

## Rules

- **Auto-grow**, then scroll inside. The page never jumps while typing.
- **Enter makes a new line**; only the composer sends on Enter.
- **Counter only with a limit**, and only near it.

## One implementation per client

|  |  |
|---|---|
| Web | `Textarea` (exists) |
| macOS + iOS | `OrbitTextArea` over `TextEditor`/`TextField(axis: .vertical)` |
| Android | `OrbitTextArea` |
| Replaces | Apple `TextEditor` (5) · Android multi-line `OutlinedTextField` · web raw `<textarea>` (4) |
| Stays native | keyboard, dictation |
