# A project row whose coordinator is down, retrying, or ended

Design board for D3 of `docs/evidence-undecided-to-coordinator-design.md` (§6, task T5). Awaiting the owner's approval.

| Image | Shows |
|---|---|
| `board-1.png` | Web, today beside proposed, light and dark (screenshots of the built app) |
| `board-2.png` | iOS compact list, today beside proposed, light and dark (drawn) |
| `board-3.png` | macOS sidebar list, the same (drawn) |
| `board-4.png` | Android, the same (drawn) |
| `board-5.png` | Open choices 1–2: marker or line, and where the icon sits |
| `board-6.png` | Open choices 3–7: wording, colour, line priority, placement, after Resume |
| `board-7.png` | The rule each client implements (T6–T8), and what is not covered |

Recommended: the plain session row's Failed / Retrying icon on the title line plus “Coordinator failed” (red) /
“Coordinator retrying” (grey) on the second line; ⏸ “Coordinator ended” (amber) for the `COORDINATOR_ENDED` pause.

`prototype.patch` is the throwaway web change the “proposed” screenshots were taken from. It is not client code to
merge: it casts past a type that T1 has yet to widen and has no tests.

## Regenerating

1. Copy the tree somewhere outside the repository (`git archive HEAD package.json package-lock.json tsconfig.base.json
   src/web src/shared src/apiserver/src`), give it `node_modules`, build `src/shared`, then `vite build` it into
   `<builds>/dist-today`, apply `prototype.patch` and build into `<builds>/dist-proto`.
2. `TREE=<tree> BUILDS=<builds> FONTS=<fonts.conf with Inter> bash capture/run.sh ../shots`
3. `PLAYWRIGHT=<tree>/node_modules/playwright/index.mjs FONTS_DIR=<dir with Inter.ttf and Roboto-*.ttf> node capture/render.mjs`
