# Session failure card board capture

Source: the attached session-failure-reasons plan, §4.2. The task checkout is based on the project branch's server failure-reason work.

The board has twelve card rows plus the expanded disclosure and today's released-failure marks, captured in light and dark. The row and header are isolated specimens of the web layout using the actual SessionMarkChips and SessionRowIcons components and the production stylesheet. The prototype patch gives AutoRetryCard and RunNeverStartedCard preview branches using the existing quota and never-started card styles and controls with the plan's new copy. The new FailureCard presentation is also used for the other classes. The patch is for capture only; the fixtures do not invoke task or session actions.

Copy and layout decisions:

- The SETUP example uses the existing ENGINE_NOT_INSTALLED reason from RunNeverStartedCard (`Claude Code isn’t installed on studio-mac`). The fixed title and actions come from the plan.
- The provider rows show the actual Auto-retry switch (label “Auto-retry”), in the off position so the failure's class mark is visible. The HARNESS armed row shows the separate grey Retrying override.
- REQUEST uses one “Show details” disclosure in the second action position. The other cards place the same disclosure below the actions.
- The original error strings, engine, account, machine, branch, countdown, reset time, task check exit codes and session identifier are illustrative fixtures, filling the plan's placeholders. The fallback body uses the sample engine error as specified.
- The old cards had extra derived copy such as retry estimates, the “This run never started” heading, and a footer with turn counts. The prototype uses the §4.2 bodies and headings in their place. No fixed plan copy was shortened to fit.
- The proposed list chips use the same tone and word as the header chips. Today's row uses the current red failure title-line icon and the header uses the current red Failed chip. Idle remains the activity state.

## Reproduce

From the repository root with workspace dependencies available and Chromium installed:

1. Apply `git apply docs/mocks/session-failure-cards/capture/prototype.patch`.
2. Run `node node_modules/vite/bin/vite.js --config docs/mocks/session-failure-cards/capture/vite.config.mjs --host 127.0.0.1 --port 5173`.
3. In another shell run `node docs/mocks/session-failure-cards/capture/capture.mjs`. It checks visible copy, mark tone and disclosure state before capturing each specimen.
4. Run `node docs/mocks/session-failure-cards/capture/board.mjs` to regenerate the HTML and four board PNGs.
5. Reverse the prototype with `git apply -R docs/mocks/session-failure-cards/capture/prototype.patch`.

Set CHROMIUM to another Chromium executable if needed. No production code is included in the board commit.
