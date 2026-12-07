#!/usr/bin/env python3
"""Sandbox side of the staleness walk: for i in 1..N, write i to the mount's walk-stale/req, then poll every 2 ms
until the runner's change is seen by stat (size == i), listing (n<i> listed) and read (content == %08d i).
Each figure is on the sandbox's clock alone, and includes the runner loop's 5 ms poll and its own writes."""
import os, sys, time, statistics
root = sys.argv[1] if len(sys.argv) > 1 else "/mnt/worktree"
n = int(sys.argv[2]) if len(sys.argv) > 2 else 30
d = os.path.join(root, "walk-stale")
res = {"stat": [], "listing": [], "read": []}
for i in range(1, n + 1):
    t0 = time.monotonic()
    with open(os.path.join(d, "req"), "w") as f:
        f.write(str(i))
    seen = {}
    while len(seen) < 3 and time.monotonic() - t0 < 30:
        t = time.monotonic() - t0
        if "stat" not in seen and os.stat(os.path.join(d, "size")).st_size == i:
            seen["stat"] = t
        if "listing" not in seen and ("n%d" % i) in os.listdir(os.path.join(d, "list")):
            seen["listing"] = t
        if "read" not in seen:
            with open(os.path.join(d, "read")) as f:
                if f.read() == "%08d" % i:
                    seen["read"] = t
        time.sleep(0.002)
    for k in res:
        res[k].append(seen.get(k, float("inf")))
    print(f"{i:3d} stat={seen.get('stat', -1):.3f}s listing={seen.get('listing', -1):.3f}s read={seen.get('read', -1):.3f}s", flush=True)
    time.sleep(0.5)
with open(os.path.join(d, "req"), "w") as f:
    f.write("END")
for k, v in res.items():
    v = sorted(v)
    print(f"{k}: n={len(v)} min={v[0]:.3f}s median={statistics.median(v):.3f}s p90={v[int(len(v) * 0.9) - 1]:.3f}s max={v[-1]:.3f}s")
