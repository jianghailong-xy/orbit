# 24 · Drawer and side panel

Shows one object's details, or a longer edit, beside the page it came from. On touch the same content is a pushed page.

Group: Wave 4 · overlays. Mockup: `24-drawer.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Width | 400 (wide 560), from the right | full screen, pushed |
| Header | 56 high, title 16 · 600, ⋯ and ✕ | nav bar |
| Footer | right-aligned actions | Save in nav bar |
| Shadow | level 2 + scrim; none when docked | system |

## Rules

- **Keeps the page in view**; use it when the person will glance back at the list.
- **Closes with Esc, ✕, or a click on the scrim**; asks first if there are unsaved edits.
- **Opening it scrolls the source row into view** and keeps it selected.

## One implementation per client

|  |  |
|---|---|
| Web | `Drawer`, `SidePanel` (exist) |
| macOS + iOS | Mac `OrbitDrawer` (overlay or inspector); iOS pushes a page |
| Android | pushes a page |
| Replaces | Mac sheets used as drawers |
| Stays native | navigation push on phones |
