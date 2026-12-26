# Filter Settings → Sandboxes by type

The owner approved this on 2026-12-26 for web, Mac, iPhone and Android. The pictures are the web page with `prototype.patch` and sample data
(`capture.mjs`, run from `src/web/ui-migration/` against a build). The patch shows the behavior; it filters in the browser and is not the code to ship.

- The tiles sit below the two switches, on one row, and are toggle buttons. One type at a time; a second click or **Show all types** clears it.
- Everything below the tiles follows: core-hours, the chart by day, what runs now, Running and pending, and History with its count.
- The month reads "macOS · December 2026 so far", the fold "All macOS sandboxes", and an empty list "No Android sandbox is running or starting." or
  "No Android sandbox yet."
- Active previews shows for all types and for Linux only, since no other type has previews.
- At phone width a tile keeps its icon and name and drops its description.
