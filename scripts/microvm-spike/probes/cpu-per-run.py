#!/usr/bin/env python3
"""Each timed run's CPU time on the host, for window.sh build:

    cpu-per-run.py CPU_LOG AB_OUTPUT

CPU_LOG is probes/cpu-log.sh's samples; AB_OUTPUT holds bench.sh's RESULT lines, whose details end in the step's
start= and end=. Prints one CPU line per run: its wall time; the runner's CPU time (its Pod plus its storage process);
how long any of its threads waited for a CPU; how many CPUs everything else on the node used meanwhile; and for what
share of the run some task on the node was waiting for storage, the two runners' own included. For the VM, also KVM's
counts: exits, guest memory the host faulted in (4 KiB a fault), halts, halt polling and interrupts. Then
the two runners' wall and CPU times side by side: the first run, which both make right after a wake with nothing
cached, the median and the least of the repeats, and each pair's ratio. A run that failed is left out.
"""
import bisect
import re
import statistics
import sys

rows = [[float(x) for x in line.split()] for line in open(sys.argv[1]) if len(line.split()) == 14]
times = [r[0] for r in rows]


def at(t):
    """Every counter at t, interpolated between the two samples around it."""
    i = min(max(bisect.bisect_right(times, t), 1), len(rows) - 1)
    a, b = rows[i - 1], rows[i]
    f = min(max((t - a[0]) / (b[0] - a[0]), 0), 1)
    return [x + (y - x) * f for x, y in zip(a, b)]


runs = {}  # step -> runner -> {rep: {"wall": s, "cpu": s}}
for line in open(sys.argv[2], errors="replace"):
    m = re.search(r"start=([\d.]+) end=([\d.]+)", line)
    if not line.startswith("RESULT\t") or not m:
        continue
    _, env, name, rep, _, status = line.split("\t")[:6]
    t0, t1 = float(m.group(1)), float(m.group(2))
    run = {"wall": t1 - t0}
    if status == "0":
        runs.setdefault(name, {"clh": {}, "runc": {}})[env][int(re.sub(r"\D", "", rep))] = run
    if t0 < times[0] or t1 > times[-1]:
        print(f"CPU\t{env}\t{name}\t{rep}\tno samples for the whole run")
        continue
    delta = [y - x for x, y in zip(at(t0), at(t1))]
    _, clh, clh_wait, qsd, runc, runc_wait, nbd, node = [d / 1e6 for d in delta[:8]]
    exits, faults, halts, poll_ns, irqs, io = delta[8:]
    wall = t1 - t0
    pod, wait, storage = (clh, clh_wait, qsd) if env == "clh" else (runc, runc_wait, nbd)
    others = (node - clh - qsd - runc - nbd) / wall
    run["cpu"] = pod + storage
    print(f"CPU\t{env}\t{name}\t{rep}\twall={wall:.1f}s cpu={pod + storage:.1f}s (pod {pod:.1f} + storage {storage:.1f})"
          f" waited={wait:.1f}s others={others:.1f} CPUs node_io_wait={io / 1e6 / wall:.0%} status={status}"
          + (f" kvm: exits={exits / 1e3:.0f}k faulted={faults * 4 / 1024:.0f}MiB halts={halts / 1e3:.0f}k"
             f" polling={poll_ns / 1e9:.1f}s irqs={irqs / 1e3:.0f}k" if env == "clh" else ""))
for name, by in runs.items():
    for what in ("wall", "cpu"):
        clh, runc = ({rep: run[what] for rep, run in by[env].items() if what in run} for env in ("clh", "runc"))
        for how, pick, c, r in (
            ("first", min, [v for rep, v in clh.items() if rep == 1], [v for rep, v in runc.items() if rep == 1]),
            ("repeats' median", statistics.median, *([v for rep, v in x.items() if rep > 1] for x in (clh, runc))),
            ("repeats' least", min, *([v for rep, v in x.items() if rep > 1] for x in (clh, runc))),
        ):
            if c and r:
                print(f"RATIO\t{name}\t{what}\t{how}\tclh={pick(c):.1f}s runc={pick(r):.1f}s clh/runc={pick(c) / pick(r):.3f}")
        pairs = [clh[rep] / runc[rep] for rep in sorted(clh) if rep in runc]
        if pairs:  # in window.sh pair, the runs of a pair shared the same minutes
            print(f"RATIO\t{name}\t{what}\tpair by pair\t{' '.join(f'{x:.3f}' for x in pairs)} median {statistics.median(pairs):.3f}")
