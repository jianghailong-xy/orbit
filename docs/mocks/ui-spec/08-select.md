# 08 · Select

Pick one (or a few) from a known list. On desktop it is a field that opens a list. On touch it is a row that opens the system menu, or a full list page when there are more than about seven options.

Group: Wave 2 · inputs. Mockup: `08-select.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft, waiting on the owner's rulings in docs/ui-spec/README.md §6: brand #3370FF on every client, iOS sets the touch look, one set of names.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Trigger | Text field metrics + chevron | grouped row, value in text-3 |
| List | radius 18, padding 8, shadow level 2 | system menu, or pushed page |
| Option | 38 high, 15, radius 10, padding 7 × 12 | 44 pt / 48 dp high, 17 |
| Selected | brand tint + check | check in brand |
| Group header | 13 · text-3, padding 5 × 12 | 13 · grouped-list header |
| Free entry | Combobox: typed text + suggestions | text field + suggestion list |

## Rules

- **2–3 short options in view?** Use Segmented (sheet 12) instead.
- **More than ~7 options** get a search field at the top (desktop) or a pushed page (touch).
- **Disabled options say why** ("No key") instead of disappearing.
- **Several values** show as removable tags; more than three collapse to "+N".
- **Free entry** (a model name, a guest's email) is a Combobox: suggestions filter as you type, and the first row offers exactly what was typed. Enter takes it.

## One implementation per client

|  |  |
|---|---|
| Web | `Select`, `MultiSelect`, `Combobox` (exist) |
| macOS + iOS | `OrbitSelect`: Mac a pop-up field; iOS a `Menu` row or a pushed list |
| Android | `OrbitSelect`: a row with `OrbitDropdownMenu`, or a pushed list |
| Replaces | Apple `Picker` (91, non-segmented) · Android dropdowns used as pickers · web raw `<select>` (5) |
| Stays native | iOS/Android menu chrome, Mac pop-up behaviour |
