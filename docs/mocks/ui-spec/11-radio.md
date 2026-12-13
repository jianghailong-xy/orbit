# 11 · Radio group

Choose exactly one from 2–5 options when each needs a sentence of explanation. For short labels, use Segmented. For long lists, use Select.

Group: Wave 2 · inputs. Mockup: `11-radio.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft, waiting on the owner's rulings in docs/ui-spec/README.md §6: brand #3370FF on every client, iOS sets the touch look, one set of names.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Circle | 16; on = 5-px brand ring | touch uses a row check |
| Row gap | 12 | row 44+ high |
| Button form | Button medium metrics | use Segmented |

## Rules

- **One option is always chosen.** Pre-select the safest one.
- **Each option is a phrase**, with an optional one-sentence description.
- **Touch uses a check on the chosen row**, never radio circles.

## One implementation per client

|  |  |
|---|---|
| Web | `RadioGroup` (exists; `button` variant kept) |
| macOS + iOS | `OrbitRadioGroup`: Mac radio circles; iOS checked rows |
| Android | `OrbitRadioGroup`: checked rows (matches iOS) |
| Replaces | Apple `Picker(.radioGroup/.inline)` · Android `RadioButton` (11) |
| Stays native | — |
