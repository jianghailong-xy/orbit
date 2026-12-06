#!/usr/bin/env python3
"""Stall the runner side of this sandbox's own mount from inside the sandbox, for SECS seconds.

  stall.py <secs>

It SIGSTOPs the `ctl mount` / `ctl mount-attach` relay processes that carry the mount's stream (pods/exec processes
in this Pod, root like the command), and every new `ctl mount-attach` the runner starts to reattach, so neither the
stream nor a reattach can pass. The daemon itself keeps running. After SECS it sends SIGCONT to every process it
stopped. Run beside deploy_writer.py: past L (60 s) the daemon answers the blocked writer with an error and the
runner gives the mount up; the writer's numbers on disk then show whether anything was replayed."""
import os, signal, sys, time

secs = float(sys.argv[1])


def ts():
    return time.strftime("%H:%M:%S", time.gmtime()) + ".%03dZ" % (int(time.time() * 1000) % 1000)


def relays():
    out = {}
    for pid in os.listdir("/proc"):
        if not pid.isdigit() or int(pid) == os.getpid():
            continue
        try:
            argv = [a.decode(errors="replace") for a in open(f"/proc/{pid}/cmdline", "rb").read().split(b"\0") if a]
        except OSError:
            continue
        if "ctl" in argv and ("mount" in argv or "mount-attach" in argv):
            out[int(pid)] = " ".join(argv)
    return out


stopped = {}
end = time.monotonic() + secs
print(f"{ts()} stall start for {secs:.0f} s", flush=True)
while time.monotonic() < end:
    for pid, argv in relays().items():
        if pid not in stopped:
            try:
                os.kill(pid, signal.SIGSTOP)
                stopped[pid] = argv
                print(f"{ts()} SIGSTOP pid {pid}: {argv}", flush=True)
            except OSError as e:
                print(f"{ts()} SIGSTOP pid {pid} failed: {e}", flush=True)
    time.sleep(0.02)
for pid in stopped:
    try:
        os.kill(pid, signal.SIGCONT)
    except OSError:
        pass
print(f"{ts()} stall end: SIGCONT sent to {len(stopped)} processes", flush=True)
