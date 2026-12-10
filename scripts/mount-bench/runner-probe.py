#!/usr/bin/env python3
"""The runner's half of the mount benchmark's freshness row (bench.py, row 15).

Run it on the runner host, in the session's worktree, while bench.py runs in the sandbox:

    python3 scripts/mount-bench/runner-probe.py [--worktree DIR] [--timeout SECONDS]

It watches tmp/mount-bench/probe/request. Each time the sandbox writes a new nonce there, it writes
that nonce to tmp/mount-bench/probe/answer (a rename, so a reader never sees half of it). bench.py
times how long the answer takes to show through the mount; that time includes this script's poll
interval (2 ms) and its write. The request "stop" ends it.
"""
import argparse
import os
import sys
import time


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--worktree", default=os.getcwd())
    ap.add_argument("--timeout", type=float, default=4 * 3600)
    ap.add_argument("--poll", type=float, default=0.002, help="seconds between looks at the request")
    args = ap.parse_args()
    probe = os.path.join(args.worktree, "tmp", "mount-bench", "probe")
    request, answer = os.path.join(probe, "request"), os.path.join(probe, "answer")
    deadline = time.monotonic() + args.timeout
    last = None
    print(f"runner-probe: watching {request}", flush=True)
    while time.monotonic() < deadline:
        try:
            with open(request) as f:
                nonce = f.read().strip()
        except OSError:
            nonce = None
        if nonce and nonce != last:
            seen = time.monotonic()
            last = nonce
            if nonce == "stop":
                print("runner-probe: stopped", flush=True)
                return 0
            tmp = answer + ".tmp"
            # A fixed width: the sandbox's kernel may hold the old size for up to t_k.
            with open(tmp, "w") as f:
                f.write(nonce.ljust(63)[:63] + "\n")
            os.replace(tmp, answer)
            took_us = int((time.monotonic() - seen) * 1e6)
            print(f"runner-probe: answered {nonce} in {took_us} us", flush=True)
        time.sleep(args.poll)
    print("runner-probe: timed out", flush=True)
    return 1


if __name__ == "__main__":
    sys.exit(main())
