#!/usr/bin/env python3
"""A prober in its own process (not forked from the writer): every 0.5 s for SECS seconds it starts
/bin/true, `stat` of the mount's root and `go version` (a Go binary, whose runtime reads /proc/self/mountinfo
at start), and logs every start over 0.3 s. At the end: how many of each, the slowest, and how many were slow."""
import subprocess, sys, time
root, secs = sys.argv[1], float(sys.argv[2])
def ts(): return time.strftime("%H:%M:%S", time.gmtime()) + ".%03dZ" % (int(time.time() * 1000) % 1000)
cmds = {"true": ["/bin/true"], "stat-root": ["stat", "-c", "%i", root], "go-version": ["/usr/local/go/bin/go", "version"]}
stats = {k: [0, 0.0, 0] for k in cmds}
end = time.monotonic() + secs
print(f"{ts()} prober start", flush=True)
while time.monotonic() < end:
    for k, argv in cmds.items():
        t = time.monotonic(); subprocess.run(argv, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); dt = time.monotonic() - t
        s = stats[k]; s[0] += 1; s[1] = max(s[1], dt)
        if dt > 0.3: s[2] += 1; print(f"{ts()} {k} took {dt:.3f}s", flush=True)
    time.sleep(0.5)
for k, (n, mx, slow) in stats.items():
    print(f"{ts()} {k}: started {n}, slowest {mx:.3f}s, over 0.3 s: {slow}")
