# Orbit UI specification: component inventory and replacement plan

Status: proposal, 2026-12-13. Nothing here is built yet; the decisions in §6 come first.

Goal: a control means the same thing and looks like one family on web, macOS, iOS and Android.
Every client draws it with **one Orbit implementation**, fed by **one set of generated values**, and a
check keeps new code from going around it.

## 1. Principles

1. **Same meaning and values, native drawing.** Roles (primary, destructive…), colours, type steps, radii
   and spacing are shared. Press feedback, focus rings, haptics, system fonts, sheets and alerts stay
   native. This is the owner's Mac ruling (native, aligned to web) applied to every client.
2. **Two densities, one spec.** *Desktop* (web at desktop width, macOS) and *touch* (iOS, Android,
   web under 768px). A spec gives both columns; nothing else differs between clients of a density.
3. **One source of values.** `src/web/src/index.css` stays the source (it already feeds the Mac through
   `scripts/gen-mac-tokens.mjs`). The generator is extended to iOS and Android; `--check` guards all three.
4. **One implementation per client per component**, named the same everywhere:
   web `components/ui/<Name>.tsx`, Apple `Views/Components/Orbit<Name>.swift` (one file for Mac and iPhone,
   density by platform), Android `ui/components/Orbit<Name>.kt`.
5. **A ratchet, not a big bang.** The raw APIs a component replaces are counted per file; the count may only
   fall. Existing screens migrate in slices; new code must use the Orbit component from day one.
6. **Board before code** (owner rule): every component gets a board under `docs/mocks/ui-spec-<name>/`
   (today on four clients | proposal) and the owner's OK before it is built.

## 2. Where each client stands (census at d642e789a4)

Counts are call sites found by grep. They show the size of each migration; they are not exact.

| | Values | Components today |
|---|---|---|
| Web | `index.css` + `components/ui/foundation.css` | 37-file `components/ui` library on Base UI with a boundary test. Gaps: 637 raw `<button>`, 42 raw `<input>`, about 30 one-off `*-btn` CSS classes, toasts outside `ui/` |
| macOS | `OrbitTokens.swift`, generated, `#if os(macOS)` | Stock SwiftUI plus `MacWebButtonStyle`, `MacSegmented` and 12 other private button styles; 10 different `cornerRadius` literals |
| iOS | **none shared**: system colours and an asset accent `#2E6BFF` | Compiles the same views as the Mac with stock styles; `Typography.swift` gives a semantic type ramp |
| Android | Hand-written `OrbitTheme.kt` (primary `#0066BE`); 151 distinct colour literals, 121 `fontSize` literals | Stock Material 3; only `OrbitDropdownMenu`/`OrbitMenuItem` are shared; 8 different corner radii |

The brand blue has three values: web/Mac `#3370FF`, iOS `#2E6BFF`, Android `#0066BE`.

## 3. Foundations (done before any component)

| # | Foundation | Web | Apple | Android | Work |
|---|---|---|---|---|---|
| F1 | Colour roles: brand, text 1–4, surfaces (base, raised, sunken, hover), border, success/warning/error/info with their tints; light and dark | source | Mac generated; iOS none | hand-written, differs | Generate for iOS (lift the `#if os(macOS)` from the generated region) and Kotlin (`OrbitTokens.kt`); `OrbitTheme.kt` maps Material roles onto them |
| F2 | Type scale (semantic steps: page title, section, list title, body, label, meta, mono) | px sizes | `Typography.swift` (Dynamic Type) | copies the iOS ramp in `OrbitTheme.kt`, plus 121 literals | One table of steps; desktop column in px/pt, touch column scalable; literal ratchet on Android, as `font-tokens` does on Apple |
| F3 | Spacing scale (4-pt steps) | ad hoc px | `OrbitTokens.Space` (Mac) | literals | Named steps, generated |
| F4 | Radius scale (control, card, panel, pill) | per component | 10 literal values | 8 literal values | Four named radii; literal ratchet |
| F5 | Borders and elevation | CSS | mixed | Surface tonal elevation | One border width, two shadow levels; Material tonal elevation off |
| F6 | Control metrics: heights sm/md/lg, minimum hit target | 24/32/40 | 24/32 Mac | Material 40/48 | Desktop 24/32/40; touch visible height per spec, hit target ≥ 44pt iOS / 48dp Android |
| F7 | Motion: durations, easing, reduced motion | CSS | implicit | implicit | Three durations; reduced-motion honoured everywhere |
| F8 | Icons: one meaning → glyph map (SF Symbol / Material / web icon) and sizes | antd icons | SF Symbols | drawables | Shared map table; glyph sets stay native |

## 4. Components to unify

Web counts are files that import the `ui/` component, plus raw elements still outside it. Apple and Android
counts are call sites. "Replaces" names the raw APIs the ratchet counts once the component exists.

### Wave 1: actions and status (most used, simplest, sets up the pipeline)

| # | Component | Web | Apple | Android | Replaces |
|---|---|---|---|---|---|
| 1 | **Button**: primary, secondary (framed), text, link, destructive; sizes; loading | `Button` 140; 637 raw `<button>` (part are row taps) | `.bordered` 156, `.borderedProminent` 131, `.borderless` 121, `.link` 13, `MacWebButtonStyle` ~80, 12 private styles | `TextButton` 446, `Button` 190, `OutlinedButton` 127, `FilledTonalButton` 18 | Apple: the stock styled button styles and private styles (`.plain` stays legal for whole-row taps). Android: all four Material buttons. Web: `<button>` with a `*-btn` class |
| 2 | **IconButton**: icon-only, plain and circle, with required accessible name | `Button` icon-only | `.plain` + image, `CirclePress` | `IconButton` 77, `FilledIconButton` 1, `SessionHeaderCircleButton`, `SheetCircleIconButton` | `IconButton`, one-off circle buttons |
| 3 | **Badge**: status label (tones as web `Badge`), count badge, filter chip | `Badge` 31 | ~33 `*Pill/*Chip/*Badge/*Tag` structs; `Capsule()` 286 (shared with other shapes) | `Badge` 51, chips 8 | private pill/chip structs |
| 4 | **Spinner & progress**: indeterminate small/medium, determinate bar | `Spinner` 54 | `ProgressView` 249 | circular 114, linear 36 | direct stock calls with ad hoc size/tint |
| 5 | **Divider** | CSS | `Divider()` 270 | `HorizontalDivider` 234 | tokens only (colour, inset); no ratchet |

### Wave 2: inputs

| # | Component | Web | Apple | Android | Replaces |
|---|---|---|---|---|---|
| 6 | **TextField**: single line, with password, number and search forms, clear button, invalid state | `Input` 38, `PasswordInput` 7, `NumberInput` 13; 42 raw `<input>` | `TextField` 111, `SecureField` 11 | `OutlinedTextField` 95, `BasicTextField` 8 (composer excluded) | raw fields outside the composer |
| 7 | **TextArea**: multi-line, auto-grow (the composer is a composite, excluded) | `Textarea` 24 | `TextEditor` 5 | `OutlinedTextField` multi-line | same |
| 8 | **Select**: pick one (or several) from a list | `Select` 21, `MultiSelect` 5, `Combobox` 4 | `Picker` 91 | `DropdownMenu`-based pickers (part of 70) | `Picker` (non-segmented), dropdown-as-picker |
| 9 | **Switch** | `Switch` 18 | `Toggle` 85 | `Switch` 36 | stock calls with ad hoc tint |
| 10 | **Checkbox** | `Checkbox` 16 | `.toggleStyle(.checkbox)` 6 (Mac) | `Checkbox` 9 | same |
| 11 | **RadioGroup** | `Radio` 12 | `Picker(.radioGroup/.inline)` | `RadioButton` 11 | same |
| 12 | **Segmented** | `Segmented` 16 | `.pickerStyle(.segmented)` 22, `MacSegmented` 13 | `SegmentedButton` 35 | all three |
| 13 | **Field**: label, help text, error message around any input | `Field` 2 + `useFormFields` | `Form` 48 (iOS grouped style stays) | ad hoc | ad hoc label/error layouts |

### Wave 3: containers and feedback

| # | Component | Web | Apple | Android | Replaces |
|---|---|---|---|---|---|
| 14 | **Card**: surface, border, radius, optional header and action | `Card` 7 + page CSS | 46 `*Card` structs | `Card` 10, `Surface` 87 | private card chrome (the domain content stays) |
| 15 | **ListRow**: title, subtitle, leading icon, trailing meta/action, selected and hover | page CSS (`.session-row` etc.) | `List` 155, `OrbitTokens.ListRow` | `ListItem` 21 + custom rows | row chrome; lists themselves stay native |
| 16 | **Alert** (inline banner): info, warning, error, with one action | `Alert` 38 | 3 `*Banner` structs + ad hoc | ad hoc | ad hoc banners |
| 17 | **EmptyState**: icon, title, one line, one action | `Empty` 3, `Result` 4 | `ContentUnavailableView` 82 | ad hoc | ad hoc empty layouts |
| 18 | **Toast**: transient confirmation or error, optional Undo | own (`feedbackPortal`), ~105 call files | 1 `*Toast` | `Snackbar`/`Toast` 18 | all three |
| 19 | **Tooltip**: desktop only (none on touch) | `Tooltip` 108 | `.help` 164 (Mac) | `TooltipBox` 6 | — (spec: wording and delay only) |
| 20 | **Avatar** | `Avatar` 7 | 3 structs | ad hoc | private avatar views |
| 21 | **Skeleton** | `Skeleton` 3 | `.redacted` 5 | ad hoc | — |

### Wave 4: overlays (unify semantics; system chrome stays)

| # | Component | Web | Apple | Android | What is unified |
|---|---|---|---|---|---|
| 22 | **ConfirmDialog**, including destructive | `ConfirmDialog` 30, `Popconfirm` 18 | `.alert` 56, `.confirmationDialog` 2 | `AlertDialog` 91 | title/body pattern, button words, destructive role and order, cancel placement; one helper per client |
| 23 | **Dialog / Sheet**: a modal task (form, picker) | `Dialog` 49 | `.sheet` 153 | `ModalBottomSheet` 29, `Dialog` | header (title, close), footer actions, sizes; desktop = centred dialog, touch = sheet |
| 24 | **Drawer / SidePanel** | `Drawer` 12, `SidePanel` 9 | Mac drawers | phone pushes a page | width, header, dismissal; touch maps to a pushed page or sheet |
| 25 | **Menu**: ⋯ and action menus, with destructive item and divider | `Menu` 40 | `Menu` 205 | `DropdownMenu` 70, `OrbitDropdownMenu` | item order rules, destructive last, icons on or off per density |
| 26 | **Popover** | `Popover` 10 | `.popover` 15 | — | anchor, width, padding |

### Deliberately not unified

- **Navigation chrome**: navigation bars, tab bars, the sidebar shell, back gestures, title bars, menu-bar
  tray, keyboard shortcuts. These follow each platform and existing page-level rulings.
- **Platform gestures and system pickers**: swipe actions, context menus, date/file/share pickers, haptics.
- **Web-only components**: `Table`, `Descriptions`, `PanelResizer`, `ImagePreview` (already aligned through
  its own boards).
- **Composite domain views**: session row, task card, composer, transcript turn, approval cards. They are
  built *from* the components above, and their layout stays with the page-alignment projects and boards
  (web is the reference for the Mac; iOS keeps its own layouts where the owner ruled so).

## 5. Replacement plan

### Phase 0: decisions and baseline

1. The owner rules on §6.
2. Add `scripts/ui-census.mjs`: for each client and each "Replaces" API it counts call sites per file and
   writes `docs/ui-spec/census.json`. Its output replaces the hand counts in §2–§4 and becomes the ratchet baseline.

### Phase 1: foundations (F1–F8)

1. Extend `gen-mac-tokens.mjs` (renamed `gen-tokens.mjs`, old name kept as a wrapper) to write the Swift file
   for both Apple targets and a Kotlin `OrbitTokens.kt`. `--check` covers all three; `client.yml` and
   `ci.yml` run it.
2. iOS: accent and stock-style tints read the generated brand. Android: `OrbitTheme.kt` builds its
   `ColorScheme`, `Typography` and `Shapes` from `OrbitTokens.kt`.
3. Radius, colour-literal and `fontSize` ratchets on Apple and Android (same shape as the `font-tokens` audit).
4. Board: one sheet per foundation showing today's four clients and the proposal, light and dark.

This phase changes colours on iOS and Android at once, so it is a release of its own with before/after shots.

### Phases 2–5: one wave each, every component by the same recipe

| Step | Output | Check |
|---|---|---|
| a. Spec | `docs/ui-spec/<name>.md`: roles, anatomy, desktop and touch sizes, every state, behaviour, accessibility, copy rules, do/don't, a mapping table to each client's implementation, the raw APIs it replaces | owner reads it with the board |
| b. Board | `docs/mocks/ui-spec-<name>/`: today on four clients, and the proposal | owner's OK |
| c. Build | the Orbit component on each client, plus a **specimen screen** showing every variant × size × state in light and dark (web: `ui-migration` fixtures; Apple: a shots test; Android: a Robolectric/Compose screenshot test) | unit tests per client; specimen shots |
| d. Ratchet | baseline counts of the replaced APIs in `docs/ui-spec/census.json`; CI fails when a file's count rises | Linux jobs: web vitest, Apple grep job in `client.yml`, Android script |
| e. Migrate | call sites in slices by page area, one task per client × area with disjoint files; behaviour, copy and test tags unchanged; before/after shots per owner rule | each slice's existing tests pass; macOS/iOS built and tested on `orbit-ws05` |
| f. Close | when a count reaches 0 the ratchet becomes a ban; the specimen screens join the parity run (web vs Mac today; iOS vs Android via the compare-android-ios skill) | parity report clean for the specimen |

Order inside a wave: web first (it is the closest and only needs its raw elements migrated), then Apple
(one implementation serves Mac and iPhone), then Android. A component can start on the next client before the
previous client's migration finishes; it cannot start before its board is approved.

### Coordination and risk

- **The open project "macOS client matches the web"** (4 open tasks) edits Mac views. Apple migrations
  in this plan start after it closes, or touch only files none of its open tasks touch.
- iOS shares the Mac's views: every Apple slice carries iPhone before/after shots, and any visible iPhone
  change needs the owner's OK.
- Each wave ships through the normal client release; a slice is small enough to revert on its own.
- Effort grows with migration size, not component size. The largest are Button and IconButton on
  Android (~860 call sites), Apple Button styles (~420 plus private styles), ProgressView (249) and
  sheets/alerts (~210 Apple, ~120 Android).

## 6. Decisions for the owner

Decided 2026-12-13:

- **Dark focus ring**: brand at 55% (today's #1D305B is almost invisible).
- **Phone dark mode**: phones keep pure black (page #000, cards #1C1C1E, sheets #2C2C2E); desktop dark stays #202023. Board `docs/mocks/ui-spec/F1b-phone-dark.png`. The token generator therefore writes touch-only dark surfaces.

Still open:

1. **Brand blue on phones**: move iOS (`#2E6BFF`) and Android (`#0066BE`, dark `#8AC6FF`) to the web's
   `#3370FF` / `#5B8CFF`? (Recommended: yes, and check contrast on the specimen.)
2. **Reference per density**: web is the reference on desktop (already ruled for the Mac). For touch, is
   iOS the reference that Android and mobile web follow? (Recommended: yes; the owner uses iOS daily, and
   Android's type ramp already copies iOS.)
3. **Variant names**: adopt one vocabulary everywhere: `primary / secondary / text / link` plus a separate
   `destructive` flag, and sizes `small / medium / large`. The web's Ant Design names `default / middle`
   would be renamed. Is the `dashed` variant kept? (Recommended: drop it; it is a secondary with a dashed
   frame, used for "Add …" rows.)
4. **Scope**: the four waves above, with the "not unified" list as written?
