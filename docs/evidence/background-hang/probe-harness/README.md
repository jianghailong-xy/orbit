# TEMPORARY evidence probe — never merged

Two TestFlight 0.1.261 (17217) reports from 12-02 (00:53 and 09:38) are watchdog kills in the background
(`0x8BADF00D`, scene-update, 10 s), with the main thread busy in a SwiftUI graph update driven by a layout pass.
The 00:53 sample was inside `ComposerView.addMenu`'s `UIPasteboard.hasImages`. This probe tries to reproduce the
condition in the Simulator and profile it.

It builds the iPhone app's own `CompactShell` from the tree's shell and shared sources into a throwaway app pointed at
`stub.py` (one RUNNING session, S1, whose 300-round transcript grows by a round every second once the test turns that on), with OrbitiOSApp's
background checkpoint and `MainStallWatch`, which posts every main-thread stall of 100 ms or more to the stub.
`BackgroundHangTests` opens S1, waits with nothing arriving, turns the growth on and waits again, stops it to find and
type into the composer, starts it again, presses Home, waits, and comes back. During every stall the app samples its own
main thread (frame-pointer walks, `stacks.log`, counted per phase in `stacks-summary.txt`: `sample(1)` read no stacks from
a Simulator process and an lldb attach stopped the app), and while the app is away `run.sh` switches the simulator's
appearance twice, as iOS does for its snapshots. Stalls in a phase after the app was suspended include the suspension itself.

To run it: copy this directory to `.bh-probe/` at the repo root and `client.probe.yml` to
`.github/workflows/client.yml` on a `probe/background-hang` branch, and push. All data is made up.
