# 22 · Confirm dialog

Asks before doing something that can't be undone. Each platform draws it with its own system alert; the words, order and destructive role are shared.

Group: Wave 4 · overlays. Mockup: `22-confirm-dialog.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Width | 440 (wide 520) | system |
| Radius / padding | 18 / 20 × 24 | system |
| Title | question, 16 · 600 | system title |
| Body | consequence, 14 · text-2 | system |
| Action roles | cancel · confirm · destructive confirm · acknowledge | same roles |
| Button order | web and Mac: right-aligned, Cancel then confirm | iOS and Android: each system's own order from the roles |
| Focus | opens on Cancel for destructive, on confirm otherwise; returns to the opener on close | system |

## Rules

- **Title is the question** with the object's name. Body says what happens and whether it can be undone.
- **The confirm button repeats the verb** ("Delete project"), never "OK".
- **Reversible? Don't ask.** Do it and offer Undo in a Toast.
- **Escape / Cancel / tapping outside** never confirms. While it is submitting, nothing closes it.
- **Shared roles, native order.** Each client passes the same roles (cancel, confirm, destructive, acknowledge); the platform decides where each button goes.
- **Failure stays in the dialog** with one sentence and Try again; it never closes silently. On Apple a native alert can't stay open, so a confirm whose action can fail or takes time uses the Orbit modal; quick ones stay native alerts.
- **A notice** (nothing to confirm) has one acknowledge button.
- Popconfirm (small anchored confirm) on web becomes this dialog, so every client asks the same way.

## One implementation per client

|  |  |
|---|---|
| Web | `ConfirmDialog` (exists); `Popconfirm` retires |
| macOS + iOS | `.orbitConfirm(_:)` over native `.alert` for confirms that finish at once and for notices; a SwiftUI modal with Orbit content when the dialog must stay open through submitting and a retry (native alerts close when an action runs) |
| Android | `OrbitConfirmDialog` over `AlertDialog` |
| Replaces | web `Popconfirm` (18) · Apple direct `.alert` (56) · Android direct `AlertDialog` (91) |
| Stays native | alert chrome, button order, keyboard (Esc/Return) |
