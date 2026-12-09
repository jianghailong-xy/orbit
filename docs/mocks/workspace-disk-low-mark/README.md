# Board: a workspace whose sessions Keep Free holds

[board.png](board.png) (source [board.html](board.html), regenerate with `cd capture && python3 gen.py && node render.mjs`).
Design only: nothing under `src/` changes here.

A session held for low disk (`queuedReason disk_below_floor`) is Queued, its second line says "Low disk space" in grey,
and its workspace row draws nothing (`WorkspaceNavigationStatusLogic` counts Needs you and spins for Running only;
board [session-display-three-states](../session-display-three-states/README.md)). On 2026-11-29 four orbit-ws05
sessions waited 9–12 h unnoticed.

Options drawn (Mac; the other clients follow the chosen rule):

- Workspace row: A today · **B amber badge on the folder's corner (recommended)** · C amber "Low disk" in the trailing
  slot · D count held sessions as Needs you (breaks the three-states rule that group membership does not change).
- Session rows: S1 today (grey line) · **S2 the "Low disk space" line turns amber (recommended)**.
- Open: show the badge while a session is held for disk (recommended), or whenever the runner warns of low disk.
