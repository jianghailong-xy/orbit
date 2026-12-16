#!/usr/bin/env python3
"""SMT yield on .3 for a compiler workload, measured without rebooting and without more than two threads.

Runs on .3 itself, read-only apart from a scratch directory in /dev/shm that it removes.

Phase 1, census: samples /proc/stat every 5 s for CENSUS seconds and reports how many of the 8 hardware threads were
busy (not idle, not iowait), and how often both threads of a core were busy.

Phase 2, probe: ROUNDS rounds. In each round, for each core k in CORES:
  single  one gcc loop pinned to thread k for WINDOW seconds; thread k+4, its sibling, carries whatever the node runs.
  pair    two gcc loops, pinned to k and k+4, for WINDOW seconds.
Each loop reports compiles finished and the CPU time its compilers used. CPU time per compile is the per-thread cost:
it rises when the sibling thread is busy, and the time the thread waits for others is not in it.
For a single, the sibling's busy share over the window is read from /proc/stat, so the cost can be fitted against it
and read at an idle sibling (share 0).
"""
import json
import os
import resource
import shutil
import subprocess
import sys
import tempfile
import time

CENSUS = int(os.environ.get("CENSUS", "300"))
ROUNDS = int(os.environ.get("ROUNDS", "6"))
WINDOW = float(os.environ.get("WINDOW", "10"))
CORES = [1, 2, 3]  # thread 0 takes most interrupts; its sibling is 4
SIB = {k: k + 4 for k in range(4)}


def stat():
    out = {}
    with open("/proc/stat") as f:
        for line in f:
            if line.startswith("cpu") and line[3].isdigit():
                p = line.split()
                v = list(map(int, p[1:]))
                idle = v[3] + v[4]  # idle + iowait
                out[int(p[0][3:])] = (sum(v[:8]), idle)
    return out


def busy_share(a, b, cpu):
    dt = b[cpu][0] - a[cpu][0]
    di = b[cpu][1] - a[cpu][1]
    return (dt - di) / dt if dt else 0.0


def census():
    samples = []
    prev = stat()
    end = time.time() + CENSUS
    while time.time() < end:
        time.sleep(5)
        cur = stat()
        shares = {c: busy_share(prev, cur, c) for c in cur}
        samples.append(shares)
        prev = cur
    n = len(samples)
    threads = [sum(s.values()) for s in samples]
    both = [sum(min(s[k], s[k + 4]) for k in range(4)) for s in samples]
    cores = [sum(max(s[k], s[k + 4]) for k in range(4)) for s in samples]
    threads_sorted = sorted(threads)
    return {
        "samples": n,
        "busy_threads_mean": round(sum(threads) / n, 2),
        "busy_threads_p10": round(threads_sorted[n // 10], 2),
        "busy_threads_p50": round(threads_sorted[n // 2], 2),
        "busy_threads_p90": round(threads_sorted[(9 * n) // 10], 2),
        "share_of_samples_over_4_threads": round(sum(t > 4 for t in threads) / n, 3),
        "busy_cores_mean": round(sum(cores) / n, 2),
        "both_siblings_busy_core_equivalents_mean": round(sum(both) / n, 2),
    }


SRC = """
#include <stdint.h>
#include <string.h>
"""


def make_source(path):
    parts = [SRC]
    for i in range(int(os.environ.get("FUNCS", "250"))):
        parts.append(f"""
typedef struct s{i} {{ int a[{8 + i % 13}]; double d; char name[{16 + i % 7}]; }} s{i}_t;
static int helper{i}(s{i}_t *s, int n) {{
  int acc = {i};
  for (int j = 0; j < n; j++) {{
    switch ((j + {i}) % 7) {{
      case 0: acc += s->a[j % {8 + i % 13}] * {i % 11 + 1}; break;
      case 1: acc ^= (int)(s->d * j); break;
      case 2: acc -= (int)strlen(s->name); break;
      case 3: s->a[(j * 3) % {8 + i % 13}] = acc; break;
      case 4: acc = (acc << 1) | (acc >> 31); break;
      case 5: s->d += acc * 0.5; break;
      default: acc += j;
    }}
  }}
  return acc;
}}
int fn{i}(int n) {{
  s{i}_t s; memset(&s, 0, sizeof s); s.d = {i}.5;
  int r = 0;
  for (int k = 0; k < n; k++) r += helper{i}(&s, k + {i % 5});
  return r;
}}
""")
    with open(path, "w") as f:
        f.write("".join(parts))


def loop(cpu, src, obj, deadline):
    """Fork a worker pinned to cpu; it compiles until deadline and writes 'count cpu_seconds' to a pipe."""
    r, w = os.pipe()
    pid = os.fork()
    if pid == 0:
        os.close(r)
        os.sched_setaffinity(0, {cpu})
        count = 0
        r0 = resource.getrusage(resource.RUSAGE_CHILDREN)
        while time.time() < deadline:
            subprocess.run(["gcc", "-O2", "-c", src, "-o", obj], check=True)
            count += 1
        r1 = resource.getrusage(resource.RUSAGE_CHILDREN)
        cpu_s = (r1.ru_utime - r0.ru_utime) + (r1.ru_stime - r0.ru_stime)
        os.write(w, f"{count} {cpu_s}".encode())
        os._exit(0)
    os.close(w)
    return pid, r


def collect(handle):
    pid, r = handle
    data = b""
    while True:
        chunk = os.read(r, 100)
        if not chunk:
            break
        data += chunk
    os.close(r)
    os.waitpid(pid, 0)
    count, cpu_s = data.split()
    return int(count), float(cpu_s)


def mhz():
    vals = []
    with open("/proc/cpuinfo") as f:
        for line in f:
            if line.startswith("cpu MHz"):
                vals.append(float(line.split(":")[1]))
    return round(sum(vals) / len(vals))


def probe(work):
    src = os.path.join(work, "probe.c")
    make_source(src)
    rows = []
    for rnd in range(ROUNDS):
        for k in CORES:
            # single
            a = stat()
            h = loop(k, src, os.path.join(work, f"s{k}.o"), time.time() + WINDOW)
            time.sleep(WINDOW / 2)
            m = mhz()
            n, c = collect(h)
            b = stat()
            rows.append({"round": rnd, "core": k, "kind": "single", "compiles": n, "cpu_s": round(c, 3),
                         "cpu_s_per_compile": round(c / n, 4) if n else None,
                         "sibling_busy": round(busy_share(a, b, SIB[k]), 3),
                         "own_thread_busy": round(busy_share(a, b, k), 3), "mean_mhz": m})
            # pair
            a = stat()
            d = time.time() + WINDOW
            h1 = loop(k, src, os.path.join(work, f"p{k}.o"), d)
            h2 = loop(SIB[k], src, os.path.join(work, f"q{k}.o"), d)
            time.sleep(WINDOW / 2)
            m = mhz()
            n1, c1 = collect(h1)
            n2, c2 = collect(h2)
            b = stat()
            rows.append({"round": rnd, "core": k, "kind": "pair", "compiles": n1 + n2, "cpu_s": round(c1 + c2, 3),
                         "cpu_s_per_compile": round((c1 + c2) / (n1 + n2), 4) if n1 + n2 else None,
                         "mean_mhz": m})
            print(json.dumps(rows[-2]), flush=True)
            print(json.dumps(rows[-1]), flush=True)
    return rows


def fit(rows):
    s = [(r["sibling_busy"], r["cpu_s_per_compile"]) for r in rows if r["kind"] == "single" and r["cpu_s_per_compile"]]
    p = sorted(r["cpu_s_per_compile"] for r in rows if r["kind"] == "pair" and r["cpu_s_per_compile"])
    n = len(s)
    mx = sum(x for x, _ in s) / n
    my = sum(y for _, y in s) / n
    sxx = sum((x - mx) ** 2 for x, _ in s)
    b = sum((x - mx) * (y - my) for x, y in s) / sxx if sxx else 0.0
    a = my - b * mx
    pair_med = p[len(p) // 2]
    singles = sorted(y for _, y in s)
    return {
        "single_samples": n,
        "sibling_busy_range": [round(min(x for x, _ in s), 3), round(max(x for x, _ in s), 3)],
        "single_cost_median": singles[n // 2],
        "fit_cost_at_idle_sibling": round(a, 4),
        "fit_cost_at_busy_sibling": round(a + b, 4),
        "pair_cost_median": pair_med,
        # A core running two copies finishes 2 compiles per 2*pair_cost core-thread-seconds of wall time, i.e.
        # 1/pair_cost per thread; alone it finishes 1/a. Throughput of the core, two threads vs one:
        "smt_yield_vs_idle_sibling_fit": round(2 * a / pair_med - 1, 3),
        "per_thread_slowdown_pair_vs_idle_fit": round(pair_med / a, 3),
    }


def main():
    print(json.dumps({"host": os.uname().nodename, "kernel": os.uname().release, "start_utc": time.strftime(
        "%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "census_s": CENSUS, "rounds": ROUNDS, "window_s": WINDOW}), flush=True)
    boot = stat()
    print(json.dumps({"since_boot_busy_threads": round(sum((t - i) / t for t, i in boot.values()), 2)}), flush=True)
    print(json.dumps({"census": census()}), flush=True)
    work = tempfile.mkdtemp(prefix="smt-probe-", dir="/dev/shm")
    try:
        rows = probe(work)
        print(json.dumps({"fit": fit(rows)}), flush=True)
        print(json.dumps({"census_after": census()}), flush=True)
    finally:
        shutil.rmtree(work)
    print(json.dumps({"end_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}), flush=True)


if __name__ == "__main__":
    sys.exit(main())
