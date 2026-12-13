# F3 · Space, shape, elevation, size, motion, icons

The non-colour values every component on later sheets is measured in.

Group: Foundations. Mockup: `F3-shape-space-motion.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Notes

Spacing · 4-pt steps

2hairline gaps4icon ↔ text in badges8control gap, icon ↔ label12row padding, list gaps16card padding, touch page margin20dialog padding, desktop page margin24section gap32page section gap40empty-state padding

Radius

xs · 4badges (small), codesm · 6small buttons and fieldsmd · 10buttons, fields, selects, segmented, cards (desktop)lg · 12large controls, popovers, toastscard (touch) · 14touch cardssheet (touch) · 16system sheet corners (about 16)pop · 18menus, select lists, dialogspill · ∞chips, switches, avatars

Today the web already matches: buttons, fields and selects are 10 (small 6, large 12), menus 18, popovers 12. Apple uses 10 different literals and Android 8 everywhere; both move to these steps.

Elevation · three levels, no others

0 · FlatPage and rows. Separation by colour and 1px lines.

1 · RaisedCards. Border-subtle and a 1px shadow (light only).

2 · FloatingMenus, popovers, dialogs, toasts, sheets. Shadow plus scrim when modal.

Android turns off Material tonal elevation (`surfaceTint`), so a raised surface keeps the same colour as on the other clients.

Control size and hit target

DesktopTouch

small · 24 · 30 ·

medium (default) · 32 · 36 ·

large · 40 · 50 ·

minimum hit target · the control itself · 44 pt iOS · 48 dp Android, never overlapping a neighbour's ·

list row · 52 · 60 (44 pt / 48 dp minimum) ·

menu item · 38 · 44 pt / 48 dp ·

text field · 32 · 44 pt / 48 dp ·

On touch, a control drawn smaller than the hit target keeps its look. Its tappable area grows invisibly (dashed outline on later sheets).

Motion

TokenValueUse

fast · 120 ms ease-out · hover, press, colour changes ·

base · 200 ms ease-out · switch, checkbox, segmented slide, fold ·

slow · 300 ms cubic(.2,.8,.2,1) · dialogs, drawers, sheets, toasts ·

reduced motion · see right · all clients honour the system setting ·

Reduced motion · what each moving thing does instead

ThingNormallyWith reduced motion

spinner · turns · keeps turning (it is the only sign of work) ·

progress bar · fills; indeterminate slides · fills; indeterminate pulses opacity ·

skeleton · shimmer 1.4 s · still grey, no shimmer ·

segmented, switch, checkbox · slide 200 ms · change at once ·

toast · slides in · fades in ·

dialog, sheet, drawer · scale or slide 300 ms · fade 150 ms ·

Icons · glyph sets stay native, meaning is shared

MeaningWebApple (SF Symbol)Android

add · PlusOutlined · plus · Add ·

more actions · MoreOutlined · ellipsis · MoreVert → MoreHoriz ·

delete · DeleteOutlined · trash · Delete ·

close · CloseOutlined · xmark · Close ·

settings · SettingOutlined · gearshape · Settings ·

sizes · 14 / 16 / 20 · 13 / 15 / 17 pt (text-relative) · 16 / 20 / 24 dp ·

The full map (about 60 meanings) is a table in the spec. Android moves its ⋮ to ⋯ so the "more" glyph matches the other clients.
