# Recurring tasks · design review board

For [`docs/recurring-tasks-design.md`](../../recurring-tasks-design.md) (proposal, 2026-12-13; nothing decided).

| Board | What |
| --- | --- |
| [`01-model.png`](01-model.png) | Today's two pipelines vs one task with many runs; one run end to end; where each field goes |
| [`02-screens.png`](02-screens.png) | iOS (reference): Tasks row, the recurring task's page with its Runs, one run, the Scheduled timeline |
| [`03-decisions.png`](03-decisions.png) | D1–D4 with a recommendation each, the order of work, known risks |

Hand-drawn HTML over `board.css` (ink first, colour only for state, per ui-spec F1d). Demo data throughout.
Render: `UISPEC_KIT=/mnt/tmp/uispec-kit UISPEC_CHROME=<chrome-headless-shell> node docs/mocks/recurring-tasks/render.mjs`.
