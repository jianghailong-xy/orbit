# Android & iOS Context and Plan Usage Sheet

Board: [01-board.html](01-board.html) / [01-board.png](01-board.png)

## Decision (2026-12-06)

Owner chose **Option B** for both **Android** and **iOS** (including shared Apple plan-usage popovers/sheets):

- **Compact Context card:** Title (`Context window`), right-aligned tabular reading (orange at ≥ 75%, red at ≥ 90%), optional 4dp/4pt gauge when the window size is known, and muted token caption in one block (no divider splitting bar from label/caption). Separate `Model` row only for Cursor CLI.
- **Grouped Plan usage rows:** Antigravity buckets are grouped under uppercase family headings (`GEMINI`, `THIRD-PARTY (3P)`, or the raw group prefix for custom/model-specific buckets) with a hairline divider between groups, eliminating the redundant two-line `gemini-weekly` + `Weekly` repetition. Secondary Codex rate-limit buckets also divide cleanly by group.
- **Warning & spent emphasis:** Near-limit (`≥ 90%`) percentages and bars render in orange; spent (`100%`) percentages and bars render full-width in red.
- **Current windows & clock:** Uses `currentUsageRows` / `currentRows()` so expired/epoch-0 reset timestamps (e.g. `3p-5h`) are dropped instead of showing `Resets Thu, Jan 1`, and formats active resets on the Engines page clock (`RunnerPage.resetsLine` / `RunnerPageFormat.resetsLine`).
- **Action rows:** Accent-colored icons and titles when enabled (matching iOS).
