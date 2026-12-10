#!/usr/bin/env python3
"""Checked writes for the direct-path lab (lab.sh cut): files whose every byte is known, written on the mount while
the direct path is cut, then read back on both sides and compared with what was written.

    check.py small DIR [--files N]   N files of 4 KiB from one process (default 2,000), and a log appended once per file
    check.py big DIR [--mib N]       one file of N MiB (default 512), 1 MiB per write, fsync at the end
    check.py manifest DIR            the sha256 and size of every file under DIR, sorted
    check.py expect [--files N] [--mib N]   the manifest both parts must leave
"""
import argparse
import hashlib
import os
import sys

MIB = 1 << 20


def small_bytes(i):
    return hashlib.sha256(b"small-%d" % i).digest() * 128  # 4 KiB


def big_block(j):
    return hashlib.sha256(b"big-%d" % j).digest() * (MIB // 32)


def small(d, n):
    os.makedirs(os.path.join(d, "small"), exist_ok=True)
    with open(os.path.join(d, "log"), "ab") as log:
        for i in range(1, n + 1):
            with open(os.path.join(d, "small", f"f{i}"), "wb") as f:
                f.write(small_bytes(i))
            log.write(b"f%d\n" % i)
            log.flush()  # one append per file: a resent append that ran twice would show
            if i % 500 == 0:
                print(f"small: {i} of {n}", flush=True)


def big(d, mib):
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "big"), "wb") as f:
        for j in range(mib):
            f.write(big_block(j))
            if (j + 1) % 128 == 0:
                print(f"big: {j + 1} of {mib} MiB", flush=True)
        f.flush()
        os.fsync(f.fileno())


def manifest(d):
    lines = []
    for root, _, names in os.walk(d):
        for name in names:
            p = os.path.join(root, name)
            h = hashlib.sha256()
            with open(p, "rb") as f:
                while True:
                    b = f.read(MIB)
                    if not b:
                        break
                    h.update(b)
            lines.append(f"{h.hexdigest()} {os.path.getsize(p)} {os.path.relpath(p, d)}")
    return sorted(lines)


def expect(n, mib):
    lines = []
    for i in range(1, n + 1):
        lines.append(f"{hashlib.sha256(small_bytes(i)).hexdigest()} 4096 small/f{i}")
    log = b"".join(b"f%d\n" % i for i in range(1, n + 1))
    lines.append(f"{hashlib.sha256(log).hexdigest()} {len(log)} log")
    h = hashlib.sha256()
    for j in range(mib):
        h.update(big_block(j))
    lines.append(f"{h.hexdigest()} {mib * MIB} big")
    return sorted(lines)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("part", choices=["small", "big", "manifest", "expect"])
    ap.add_argument("dir", nargs="?")
    ap.add_argument("--files", type=int, default=2000)
    ap.add_argument("--mib", type=int, default=512)
    a = ap.parse_args()
    if a.part == "small":
        small(a.dir, a.files)
    elif a.part == "big":
        big(a.dir, a.mib)
    else:
        print("\n".join(manifest(a.dir) if a.part == "manifest" else expect(a.files, a.mib)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
