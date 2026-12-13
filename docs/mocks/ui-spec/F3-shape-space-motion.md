# F3 · Space, shape, elevation, size, motion, icons

The non-colour values every component on later sheets is measured in.

Group: Foundations. Mockup: `F3-shape-space-motion.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft, waiting on the owner's rulings in docs/ui-spec/README.md §6: brand #3370FF on every client, iOS sets the touch look, one set of names.

## Notes

Spacing · 4-pt steps

2hairline gaps4icon ↔ text in badges8control gap, icon ↔ label12row padding, list gaps16card padding, touch page margin20dialog padding, desktop page margin24section gap32page section gap40empty-state padding

Radius

xs · 4badges (small), codesm · 6small controlsfield · 8text fields, selectsmd · 10buttons, segmented, cards (desktop), toastslg · 12large controls, panelscard (touch) · 14touch cards, sheetspop · 18menus, dialogs, popoverspill · ∞chips, switches, avatars

Today: web Button 10, but Input/Select 6; Apple uses 10 different literals; Android 8. The sheet gives fields 8 on desktop and 10 on touch, so a field and its button line up.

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

minimum hit target · the control itself · 44 pt iOS · 48 dp Android ·

list row · 52 · 60 (44 minimum) ·

menu item · 36 · 44 ·

On touch, a control drawn smaller than the hit target keeps its look. Its tappable area grows invisibly (dashed outline on later sheets).

Motion

TokenValueUse

fast · 120 ms ease-out · hover, press, colour changes ·

base · 200 ms ease-out · switch, checkbox, segmented slide, fold ·

slow · 300 ms cubic(.2,.8,.2,1) · dialogs, drawers, sheets, toasts ·

reduced motion · cross-fade only · all clients honour the system setting ·

Icons · glyph sets stay native, meaning is shared

MeaningWebApple (SF Symbol)Android

add · PlusOutlined · plus · Add ·

more actions · MoreOutlined · ellipsis · MoreVert → MoreHoriz ·

delete · DeleteOutlined · trash · Delete ·

close · CloseOutlined · xmark · Close ·

settings · SettingOutlined · gearshape · Settings ·

sizes · 14 / 16 / 20 · 13 / 15 / 17 pt (text-relative) · 16 / 20 / 24 dp ·

The full map (about 60 meanings) is a table in the spec. Android moves its ⋮ to ⋯ so the "more" glyph matches the other clients.
