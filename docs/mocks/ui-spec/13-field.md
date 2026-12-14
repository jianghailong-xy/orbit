# 13 · Field and form layout

The frame around any input: label, control, help, message. Desktop forms stack the label above the control. Touch forms use grouped rows.

Group: Wave 2 · inputs. Mockup: `13-field.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Label | 14 · 500, 8 above control | row leading text, 17 |
| Required / optional | * in text-2 / "Optional" text-3 | mark only optional |
| Help & message | 12, 6 below; message replaces help | group footer, 13 |
| Field gap | 20 | row 44+ / group gap 32 |
| Actions | right-aligned under the form | full-width primary at bottom |

## Rules

- **Mark the rarer case**: if most fields are required, mark only the optional ones.
- **One error message per field**; it replaces the help text while it shows.
- **Submitting with errors** scrolls to and focuses the first invalid field.
- **Agent-first**: prefer a conversation over a form. A form is for secrets and for confirming what an agent proposed.

## One implementation per client

|  |  |
|---|---|
| Web | `Field` + `useFormFields` (exist) |
| macOS + iOS | `OrbitField` (Mac stacked) · iOS `Form` grouped rows with `OrbitFieldMessage` |
| Android | `OrbitField`, `OrbitFormGroup` |
| Replaces | ad hoc label/error stacks on every client |
| Stays native | iOS grouped Form style |
