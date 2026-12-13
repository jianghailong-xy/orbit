# F1b · Phone dark mode: keep black, or use Orbit dark?

**Decided 2026-12-13: A, keep black.** Every touch-dark panel on the component sheets uses it. Mockup: `F1b-phone-dark.png`, the same three phone screens (a list page, grouped settings, a sheet over a page) drawn both ways. Only the surfaces differ; text, brand and status colours are the same. Desktop (web, Mac) stays #202023 either way.

| Surface | A · Keep black (both phones today) | B · Orbit dark (as web and Mac) |
|---|---|---|
| Page | #000000 | #202023 |
| Grouped page | #000000 | #17171A |
| Cards, rows | #1C1C1E | #2B2B2E |
| Sheets, menus | #2C2C2E | #343437 |
| Hover / pressed | #2C2C2E / #3A3A3C | #343437 / #424246 |
| Lines | #38383A / #2C2C2E | #424246 / #343437 |

**A:** iOS's own dark system colours. Pages and cards stay as they are (Android already copies iOS); Android's menus (#252527) and `surfaceVariant` (#292B2F) move to #2C2C2E and #1C1C1E. Looks native on iPhone and saves OLED power. Cost: touch gets its own dark surface values, and phone and Mac look different side by side.

**B:** one dark palette for every client. Both phones get slightly lighter and iOS stops matching the system apps; cards stand out less from the page.

**Ruling: A** (recommended). A is what iOS does, and both phones already ship it for pages and cards; two Android surfaces move. Whether iOS sets the touch look in general is still open (README §6).

Decided on 12-13: the dark focus ring is brand at 55%.
