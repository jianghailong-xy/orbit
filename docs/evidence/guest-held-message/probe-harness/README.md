# Evidence probe — the guest's held message

Task 35827sd7EzytUMOKtJ5S6: the guest view reads the caller's own not-delivered messages (`GET
/api/guest-sessions/:id/turns`) and the stream's `guest_turns_changed` signal, draws a held message
with the owner's own chip or failure line, and wires Retry and Send as written to the guest door's two
translation routes. Board: `docs/mocks/guest-held-message/01-board.html` (iOS frames 1–2 are the
reference).

It builds the iPhone app's own `CompactShell` from this tree's shell and shared sources into a
throwaway app pointed at `stub.py`, a fixture API with two guest sessions of the board's own frame:
H1 holds the guest's Chinese message while it is translating, and H2 holds the same message after its
translation failed. Only the own-turn list carries the message (a held turn is not a transcript event
until it is delivered), which is what the view draws. `GuestShotTests` photographs both states and
checks the chip, the failure line and the three presses. All data is made up.

```bash
cp -R docs/evidence/guest-held-message/probe-harness .shot-probe   # at the repository root
cd .shot-probe && bash run.sh
```

The pictures land in `.shot-probe/shots/ios/` as `ios-7-held-translating.png` and
`ios-8-held-failed.png`. This probe is evidence only and is never shipped.
