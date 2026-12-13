# Orbit UI specification: component inventory and replacement plan

Status: proposal, revised 2026-12-13 after an outside review (gpt-6.3-astra). Nothing here is built yet; the
decisions in §6 come first. The proposal sheets are in `docs/mocks/ui-spec/` (`NN-name.png` + `.md`, built by
`build.mjs` from `spec.css`, checked by `contrast.mjs`).

Goal: a control means the same thing and looks like one family on web, macOS, iOS and Android.
Every client draws it with **one Orbit implementation**, fed by **one set of generated values**, and a
check keeps new code from going around it.

## 1. Principles

1. **Same meaning and values, native drawing.** Roles (primary, destructive…), colours, type steps, radii
   and spacing are shared. Press feedback, focus rings, haptics, system fonts, sheets and alerts stay
   native. This is the owner's Mac ruling (native, aligned to web) applied to every client.
2. **Two densities, one spec.** *Desktop* (web at desktop width, macOS) and *touch* (iOS, Android,
   web under 768px). A spec gives both columns. Inside a density, clients differ only where a sheet names a
   platform exception (Android's 48 dp targets, Material radio circles and dialog button order; native Apple alerts).
3. **One source of values.** The web's `src/web/src/index.css` and `components/ui/foundation.css` stay the source
   (they already feed the Mac through `scripts/gen-mac-tokens.mjs`). The generator is extended to iOS and Android
   (§5); `--check` guards all three.
4. **One implementation per client per component**, named the same everywhere:
   web `components/ui/<Name>.tsx`, Apple `Views/Components/Orbit<Name>.swift` (one file for Mac and iPhone,
   density by platform), Android `ui/components/Orbit<Name>.kt`.
5. **A ratchet, not a big bang.** The raw APIs a component replaces are counted per file; the count may only
   fall. Existing screens migrate in slices; new code must use the Orbit component from day one.
6. **Board before code** (owner rule): every component's proposal sheet is `docs/mocks/ui-spec/<NN-name>.png`.
   Before it is built it also gets a "today on four clients" board beside it, and the owner's OK.
7. **Readable by construction.** Text ≥ 4.5:1; icons, control borders and the focus line ≥ 3:1, on every
   surface in light, desktop dark and phone black. `contrast.mjs` checks the reference palette today; the
   generator's palette tests (Swift, Kotlin) check the shipped one.
8. **Shared internals where the spec is shared.** Button and IconButton are one implementation per client
   (an icon-only form, not a second component). TextField and TextArea share their frame (border, focus,
   invalid, disabled); only the editing view differs.

## 2. Where each client stands (census at d642e789a4)

Counts are call sites found by grep over product sources (tests, previews and generated files excluded). They
show the size of each migration; they are not exact. Raw counts mix meanings: some raw `<button>` are whole-row
taps, 8 raw `<input>` are hidden `type="file"` pickers. Phase 0's census classifies them (§5).

| | Values | Components today |
|---|---|---|
| Web | `index.css` + `components/ui/foundation.css` | `components/ui` library on Base UI (40 non-test top-level `.tsx` files) with a boundary test. Gaps: 637 raw `<button>`, 42 raw `<input>`, about 30 one-off `*-btn` CSS classes, toasts outside `ui/` |
| macOS | `OrbitTokens.swift`, generated, `#if os(macOS)` | Stock SwiftUI plus `MacWebButtonStyle`, `MacSegmented` and 12 other private button styles; 10 different `cornerRadius` literals |
| iOS | **none shared**: system colours and an asset accent `#2E6BFF` | Compiles the same views as the Mac with stock styles; `Typography.swift` gives a semantic type ramp |
| Android | Hand-written `OrbitTheme.kt` (primary `#0066BE`); 151 distinct colour literals, 121 `fontSize` literals | Stock Material 3; only `OrbitDropdownMenu`/`OrbitMenuItem` are shared; 8 different corner radii |

The brand blue has three values: web/Mac `#3370FF`, iOS `#2E6BFF`, Android `#0066BE`.

## 3. Foundations (done before any component)

| # | Foundation | Web | Apple | Android | Work |
|---|---|---|---|---|---|
| F1 | Colour roles: brand identity, brand (text) and brand fill, text 1–4, surfaces, border, control border, focus line and halo, error text vs destructive fill, status tints; light, desktop dark, phone black. The readable values change the web too (board F1c) | source | Mac generated; iOS none | hand-written, differs | Generate for iOS (lift the `#if os(macOS)` from the generated region) and Kotlin (`OrbitTokens.kt`); `OrbitTheme.kt` maps Material roles onto them |
| F2 | Type scale (semantic steps: page title, section, list title, body, label, meta, mono) | px sizes | `Typography.swift` (Dynamic Type) | copies the iOS ramp in `OrbitTheme.kt`, plus 121 literals | One table of steps; desktop column in px/pt, touch column scalable; literal ratchet on Android, as `font-tokens` does on Apple |
| F3 | Spacing scale (4-pt steps) | ad hoc px | `OrbitTokens.Space` (Mac) | literals | Named steps, generated |
| F4 | Radius scale: sm 6, md 10, lg 12, touch card 14, pop 18, pill (web values; touch sheets use the system's) | matches already | 10 literal values | 8 literal values | Named radii; literal ratchet |
| F5 | Borders and elevation | CSS | mixed | Surface tonal elevation | One border width, two shadow levels; Material tonal elevation off |
| F6 | Control metrics: heights sm/md/lg, minimum hit target | 24/32/40 | 24/32 Mac | Material 40/48 | Desktop 24/32/40; touch visible height per spec, hit target ≥ 44pt iOS / 48dp Android |
| F7 | Motion: durations, easing, reduced motion | CSS | implicit | implicit | Three durations; a per-component reduced-motion table (F3): spinner keeps turning, skeleton stops, slides become instant or fades |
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
| 8 | **Select**: pick one (or several) from a list; Combobox when the list needs search; Autocomplete for free entry with suggestions (`SessionGuests.tsx`), where Enter still submits | `Select` 21, `MultiSelect` 5, `Combobox` 4 | `Picker` 91 | `DropdownMenu`-based pickers (part of 70) | `Picker` (non-segmented), dropdown-as-picker |
| 9 | **Switch** | `Switch` 18 | `Toggle` 85 | `Switch` 36 | stock calls with ad hoc tint |
| 10 | **Checkbox** | `Checkbox` 16 | `.toggleStyle(.checkbox)` 6 (Mac) | `Checkbox` 9 | same |
| 11 | **RadioGroup**: Mac circles, iOS checked rows, Android Material circles; one radio-group semantics | `Radio` 12 | `Picker(.radioGroup/.inline)` | `RadioButton` 11 | same |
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
| 22 | **ConfirmDialog**, including destructive, acknowledge-only notice, submitting lock, inline retry (on Apple: native alert when it finishes at once, an Orbit modal when it must stay open) | `ConfirmDialog` 30, `Popconfirm` 18 | `.alert` 56, `.confirmationDialog` 2 | `AlertDialog` 91 (some are forms, e.g. "Add a label" in `SessionSettingsPage.kt`: those are Dialogs) | title/body pattern, button words, action roles (cancel, confirm, destructive, acknowledge); each platform orders the buttons; focus return |
| 23 | **Dialog / Sheet**: a modal task (form, picker); Esc, focus return, at most one nested confirm | `Dialog` 49 | `.sheet` 153 | `ModalBottomSheet` 29, `Dialog` | header (title, close), footer actions, sizes; desktop = centred dialog, touch = sheet |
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

### Phase 0: decisions, baseline, frozen reference

1. The owner rules on §6 and approves the foundation sheets (F1, F1b, F1c, F2, F3).
2. **Freeze the reference**: the web's values at the commit where F1–F3 land are the reference; later web
   changes to a shared token go through the generator and its tests like any other client.
3. **Census** (`scripts/ui-census.mjs`): for each client and each "Replaces" API it lists call sites per file and
   **classifies each by meaning**, not by API name: a hidden file `<input>` (`AdminGithubPage.tsx`) is not a
   text field, a checkbox `<input>` (`MachineSetupCard.tsx`) is a Checkbox, an `AlertDialog` holding a form
   is a Dialog. Classification rules live in the script; anything it can't classify is listed for review.
   Output: `docs/ui-spec/census.json`, which replaces the hand counts in §2–§4 and is the ratchet baseline.
4. **Coordinate with "macOS client matches the web"** (open project, 4 tasks): Apple work in this plan starts
   after it closes, or touches only files none of its open tasks touch. Its parity shots are rerun on
   `orbit-ws05` after every Mac token change, so its "matches the web" result stays true.

### Phase 1: foundations (F1–F8)

**The generator** (`scripts/gen-tokens.mjs`; `gen-mac-tokens.mjs` stays as a wrapper):

- **Reads both CSS sources**: `index.css` and `components/ui/foundation.css`, with explicit scopes:
  light (`:root`), desktop dark (`:root[data-theme='dark']`), and touch dark (the phone-black surfaces, which have no
  CSS scope today and get one). A token missing from a scope is an error, never a silent fallback.
- **Writes Swift in two parts**: shared values (colours, type steps, radii, spacing) compiled for macOS and iOS,
  and Mac-only values (window chrome, `OrbitTextScale` sizes) still inside `#if os(macOS)`. Writes Kotlin
  `OrbitTokens.kt` for Android.
- **Tests the shipped palette**: a generated XCTest and a JVM unit test recompute every contrast pair
  `contrast.mjs` checks, on the values each client really compiles. `--check` fails on drift.
- **Runs in CI**: `--check` and `contrast.mjs` in `client.yml` (Linux); the Swift test on `orbit-ws05`; the
  Kotlin test in the Android job.

Then: iOS accent and stock tints read the generated brand; Android's `OrbitTheme.kt` builds `ColorScheme`,
`Typography` and `Shapes` from `OrbitTokens.kt` (including menus and `surfaceVariant`, F1b); radius,
colour-literal and `fontSize` ratchets on Apple and Android.

This phase changes visible colours on **all four** clients (web included, board F1c), so it is a release of
its own with before/after shots on each.

### The ratchet

- **Counts by meaning**, from the census classification, per file.
- **Baseline only falls**: CI fails when a file's count rises, and a lower count is written back to
  `census.json` in the same change (so it can't creep back up).
- **Added lines are checked too**: a diff that adds a call to a replaced API fails even if the file's total
  stayed the same (one removed elsewhere), so moved or changed calls are caught.
- **Reviewed exceptions**: a call that must stay raw (a native control the spec keeps, a test harness) is
  listed in `docs/ui-spec/exceptions.json` with file, API, reason and who approved it. No inline comments to
  silence the check.
- When a count reaches 0 everywhere, the ratchet becomes a ban.

### Phases 2–5: one wave each, every component by the same recipe

| Step | Output | Check |
|---|---|---|
| a. Spec | the sheet's `.md` grows into the full spec: roles, anatomy, both densities, every state, behaviour, accessibility, copy, mapping to each client, the APIs it replaces | owner reads it with the board |
| b. Board | the proposal sheet plus a "today on four clients" board | owner's OK |
| c. Build | the Orbit component on each client, plus a **specimen screen** of every variant × size × state in light and dark (web: `ui-migration` fixtures; Apple: a shots test; Android: a Compose screenshot test) | unit tests; specimen shots |
| d. Ratchet | the component's replaced APIs join the census and the ratchet | Linux jobs: web vitest, Apple grep in `client.yml`, Android script |
| e. Migrate | call sites in slices by page area, one task per client × area with disjoint files; behaviour, copy and test tags unchanged; before/after shots | each slice's tests pass; macOS/iOS built and tested on `orbit-ws05` |
| f. Close | the specimen screens join the parity runs (web vs Mac; iOS vs Android via compare-android-ios) | parity report clean for the specimen |

**Accessibility gates** for step c, every component: largest text size (iOS accessibility sizes, Android font
scale 2.0, browser zoom 200%) with no clipped text; forced-colours / increased contrast on web and Mac; screen
reader names and roles; keyboard and focus order on desktop; reduced motion per F3.

**Order:**

- Inside a wave: web first, then Apple (one implementation serves Mac and iPhone), then Android. A component
  may start on the next client before the previous client's migration ends, never before its board is approved.
- Wave 2 starts with **Field**, because every input sits in one; then TextField and TextArea (shared frame),
  then the rest.
- **Renames keep compatibility aliases.** The web's `variant="default"` and `size="middle"` keep working as
  aliases of `secondary` / `medium` while call sites move; the aliases are counted by the ratchet and removed at 0.
  `LinkButton` keeps rendering an `<a>` (navigation semantics); only its look is shared.
- `dashed` has two uses (`ProviderConnectPage.tsx:1008`, `WorkspaceSettingsPage.tsx:892`); if §6.3 drops it,
  both become secondary with a plus icon in the same slice.

### Coordination and risk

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

- **Colour direction: B, ink first** (board `docs/mocks/ui-spec/F1d-ink-state-colour.png`). Primary buttons,
  switches, checkboxes, selection and links are ink; keyboard focus is ink too (2-px line, 1-px gap, soft grey halo).
  Blue remains only for the logo (and "an agent is working" if status keeps hues). This replaces question 1 below
  (one brand blue on controls) and reshapes F1c: the web's controls turn ink rather than a darker blue.
  Tokens: `.t-light.ink` / `.t-dark.ink` in `spec.css`; `contrast.mjs` checks them.
- **Status colours: S2, no hues** (board `F1e-status-colour.png`). Needs you is a solid ink badge, failed is
  outlined, running and done are quiet grey with their icons; error messages and invalid fields are ink with an icon.
  The only red left is the destructive fill (Delete buttons); blue is only the logo. Focus is ink (2-px line, 1-px
  gap, soft halo), replacing the "brand at 55%" ring. Every component sheet is drawn this way (`.ink.st-ink`).

Still open:

1. ~~**Brand blue on phones**~~ (superseded by B): one brand on every client: identity `#3370FF` for the logo and decoration, and the
   readable roles from F1 (`#2E64E4` light, `#6D99FF` / fill `#2E62DC` dark) for words and filled controls.
   iOS (`#2E6BFF`) and Android (`#0066BE`, dark `#8AC6FF`) move to them. (Recommended: yes. Condition: the
   generator's palette tests pass on both phones before it ships.)
2. **Reference per density**: web is the reference on desktop (already ruled for the Mac). For touch, is iOS
   the reference that Android and mobile web follow? (Recommended: yes, with the platform exceptions the sheets
   already make: Android keeps Material radio circles, its ripple, its dialog button order and 48 dp targets.)
3. **Variant names**: one vocabulary everywhere: `primary / secondary / text / link` plus a separate
   `destructive` flag, and sizes `small / medium / large`. Drop `dashed`? (Recommended: yes to both. Condition:
   the web keeps `default` / `middle` as counted aliases until no call site uses them.)
4. **Readable palette on the web** (board F1c): the web's meta text, brand, primary hover, destructive fill,
   field borders and switch-off colour change so every pair passes `contrast.mjs`. (Recommended: yes; it is the
   one change here the web sees before any component work.)
5. **Scope**: the four waves above, with the "not unified" list as written?
