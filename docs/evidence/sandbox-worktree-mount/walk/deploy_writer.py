#!/usr/bin/env python3
"""Writer across a deploy: appends numbered lines to <mount>/walk-deploy/lines.txt (one O_APPEND write each, every
50 ms) for SECS seconds, logging every write that fails or takes over 0.3 s. Beside it, a prober starts new
processes (/bin/true, and stat of the mount's root) every 0.5 s and logs any start that takes over 0.3 s
(the SUP-ROOT step). At the end: attempts, successes, failures, and the lines on disk checked for duplicates,
gaps and order."""
import errno, os, subprocess, sys, threading, time
root, secs = sys.argv[1], float(sys.argv[2])
d = os.path.join(root, "walk-deploy"); os.makedirs(d, exist_ok=True)
path = os.path.join(d, "lines.txt")
def ts(): return time.strftime("%H:%M:%S", time.gmtime()) + ".%03dZ" % (int(time.time() * 1000) % 1000)
end = time.monotonic() + secs
probe = {"n": 0, "max_true": 0.0, "max_stat": 0.0}
def prober():
    while time.monotonic() < end:
        for name, argv in (("true", ["/bin/true"]), ("stat", ["stat", "-c", "%i", root])):
            t = time.monotonic(); subprocess.run(argv, stdout=subprocess.DEVNULL); dt = time.monotonic() - t
            probe["max_" + name] = max(probe["max_" + name], dt); probe["n"] += 1
            if dt > 0.3: print(f"{ts()} new process {name} took {dt:.3f}s", flush=True)
        time.sleep(0.5)
threading.Thread(target=prober, daemon=True).start()
fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o644)
i = ok = 0; failed = []; slow = 0; worst = 0.0
print(f"{ts()} writer start", flush=True)
while time.monotonic() < end:
    i += 1; t = time.monotonic()
    try:
        os.write(fd, f"{i}\n".encode()); ok += 1
    except OSError as e:
        failed.append(i); print(f"{ts()} write {i} failed: {errno.errorcode.get(e.errno, e.errno)}", flush=True)
        try: os.close(fd)
        except OSError: pass
        time.sleep(0.5)
        try: fd = os.open(path, os.O_WRONLY | os.O_APPEND)
        except OSError as e2: print(f"{ts()} reopen failed: {e2}", flush=True)
    dt = time.monotonic() - t; worst = max(worst, dt)
    if dt > 0.3: slow += 1; print(f"{ts()} write {i} took {dt:.3f}s", flush=True)
    time.sleep(0.05)
os.close(fd)
time.sleep(1)
lines = open(path).read().split("\n")[:-1]
nums = [int(x) for x in lines]
dups = len(nums) - len(set(nums))
missing_ok = sorted(set(range(1, i + 1)) - set(failed) - set(nums))
in_order = nums == sorted(nums)
print(f"{ts()} attempts={i} succeeded={ok} failed={len(failed)} {failed} slowest_write={worst:.3f}s writes_over_0.3s={slow}")
print(f"lines_on_disk={len(nums)} duplicates={dups} succeeded_but_missing={missing_ok[:20]} in_order={in_order} failed_numbers_on_disk={[x for x in failed if x in set(nums)]}")
print(f"new processes started={probe['n']} slowest /bin/true={probe['max_true']:.3f}s slowest stat of the root={probe['max_stat']:.3f}s")
