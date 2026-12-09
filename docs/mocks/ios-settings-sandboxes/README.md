# iOS Settings → Sandboxes · Design Mockups

Mockups for adding **Settings → Sandboxes** to the iOS app, matching the Web mobile page (`src/web/src/pages/settings/SandboxesPage.tsx`, `SandboxUsageCharts.tsx`, `sandboxRows.ts`) 1:1 in structure, sections, order, and copy, rendered in the native iOS Settings sheet style (`SettingsSheet.swift`).

## Boards

- [01-board-part-1.png](01-board-part-1.png) — Settings Home entry (Personal group, after Storage) + Sandboxes page top & scrolled (Enable sandboxes, Usage hero + By day chart, Running and pending, By month, History collapsed).
- [01-board-part-2.png](01-board-part-2.png) — History → All sandboxes expanded (all 5 states, inline History timeline, `···` menu), native confirmation alerts (Turn off, Stop, Delete), and Switched Off / Empty / Conversation-changed state.
- [01-board-part-3.png](01-board-part-3.png) — Dark mode parity + open decisions to confirm before implementation.
- [01-board.png](01-board.png) — Full combined board.

## Re-render

```bash
node docs/mocks/ios-settings-sandboxes/render.mjs
```
