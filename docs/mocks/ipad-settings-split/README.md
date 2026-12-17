# iPad Settings: two columns · design board

Owner, 2026-12-15: sent a screenshot of iPad Settings (the iPhone list in a small form sheet) and asked for an iPad design. The board is [`01-board.png`](01-board.png), source `01-board.html`. Hand-drawn and self-contained; rows, order and copy come from `SettingsHome.swift` / `SettingsCopy`; the account, machines and counts are sample data.

- A: landscape, a 1000 × 764 pt sheet. The list is on the left (account as one row, rows select instead of opening a page), and General shows on the right.
- B: Shared links at full width (created, expires, views).
- C: portrait, the right column one level deep (machine › engine). Narrow widths fall back to today's stack.

## Render

```
chromium --headless=new --no-sandbox --hide-scrollbars --window-size=2140,3330 \
  --screenshot=$PWD/01-board.png "file://$PWD/01-board.html"
```

## Open

Selected-row fill (accent or grey), whether B's wider rows ship in the first pass, and whether the sidebar's New session button gets fixed in the same pass.
