# 11 · Radio group

Choose exactly one from 2–5 options when each needs a sentence of explanation. For short labels, use Segmented. For long lists, use Select.

Group: Wave 2 · inputs. Mockup: `11-radio.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Circle | 16; on = 5-px ink ring | iOS: check on the row · Android: Material radio 20 dp |
| Row gap | 12 | row 44 pt / 48 dp+ high |
| Semantics | radio group: arrow keys move, one tab stop | radio group (selected / not selected), whole row is the target |
| Button form | Button medium metrics | use Segmented |

## Rules

- **One option is always chosen.** Pre-select the safest one.
- **Each option is a phrase**, with an optional one-sentence description.
- **Touch follows the platform**: iOS shows a check on the chosen row; Android keeps Material radio circles. Both are announced as a radio group, so screen readers say "1 of 3, selected".

## One implementation per client

|  |  |
|---|---|
| Web | `RadioGroup` (exists; `button` variant kept) |
| macOS + iOS | `OrbitRadioGroup`: Mac radio circles; iOS checked rows |
| Android | `OrbitRadioGroup`: rows with Material `RadioButton` in Orbit colours, `selectableGroup` |
| Replaces | Apple `Picker(.radioGroup/.inline)` · Android bare `RadioButton` (11) |
| Stays native | Android radio circle |
