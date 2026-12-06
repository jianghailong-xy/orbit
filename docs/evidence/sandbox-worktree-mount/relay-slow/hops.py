#!/usr/bin/env python3
"""RELAY-SLOW: split relay-measure.sh's samples per hop.

usage: hops.py <dir> <label>   (dir holds sample-<label>.txt and sandbox-<label>-<k>.txt)

For each burst of bytes (a TREE at mount, a 64 MiB read), it prints when and how fast each
point on the path moved them: the runner process's writes (wchar, all sockets and files),
`ctl mount`'s reads of its pods/exec stdin (rchar) inside the sandbox, the daemon's reads from
`ctl` (rchar) and its writes to /dev/fuse (wchar).
"""
import glob, os, sys

d, label = sys.argv[1], sys.argv[2]

def kv(parts):
    return dict(p.split('=', 1) for p in parts if '=' in p)

runner = []
for line in open(os.path.join(d, f'sample-{label}.txt')):
    p = line.split()
    try:
        runner.append((float(p[0]), kv(p[1:])))
    except ValueError:
        pass

def bursts(series, min_bytes, gap=0.6):
    """series: [(t, cumulative bytes)]. Returns runs of growth with idle gaps <= gap seconds."""
    out, cur = [], None
    for (t0, b0), (t1, b1) in zip(series, series[1:]):
        if b1 > b0:
            if cur and t0 - cur[1] <= gap:
                cur[1], cur[3] = t1, cur[3] + (b1 - b0)
            else:
                if cur and cur[3] >= min_bytes:
                    out.append(cur)
                cur = [t0, t1, b0, b1 - b0]
    if cur and cur[3] >= min_bytes:
        out.append(cur)
    return out

def show(name, series, min_bytes):
    for t0, t1, _, n in bursts(series, min_bytes):
        dt = max(t1 - t0, 1e-3)
        print(f'  {name:<16} {t0:.2f} -> {t1:.2f}  {n/1e6:8.2f} MB in {dt:6.2f} s = {n/1e6/dt:6.1f} MB/s (sample bounds)')

def series_of(rows, key):
    return [(t, int(r[key])) for t, r in rows if r.get(key, '').isdigit()]

print(f'== runner process ({label})')
show('runner wchar', series_of(runner, 'wchar'), 1_000_000)
show('runner rchar', series_of(runner, 'rchar'), 1_000_000)
cpu = [(t1, 100 * (int(b['ticks']) - int(a['ticks'])) / 100 / (t1 - t0))
       for (t0, a), (t1, b) in zip(runner, runner[1:]) if a.get('ticks', '').isdigit() and b.get('ticks', '').isdigit()]
busy = [(t, c) for t, c in cpu if c >= 10]
print('  runner CPU% >= 10:', ' '.join(f'{t:.1f}:{c:.0f}' for t, c in busy[:40]))
thr = series_of(runner, 'throttled_usec')
for (t0, a), (t1, b) in zip(thr, thr[1:]):
    if b - a > 50_000:
        print(f'  cgroup throttled {(b - a)/1000:.0f} ms in {t0:.1f}..{t1:.1f}')

for f in sorted(glob.glob(os.path.join(d, f'sandbox-{label}-*.txt'))):
    procs = {}
    for line in open(f):
        p = line.split()
        if len(p) < 3:
            continue
        try:
            t = float(p[0])
        except ValueError:
            continue
        procs.setdefault((p[1], p[2]), []).append((t, kv(p[3:])))
    print(f'== {os.path.basename(f)}')
    for (pid, name), rows in sorted(procs.items(), key=lambda x: x[1][0][0]):
        print(f' {name} pid {pid}: seen {rows[0][0]:.2f} .. {rows[-1][0]:.2f}')
        show(name[:9] + ' rchar', series_of(rows, 'rchar'), 500_000)
        show(name[:9] + ' wchar', series_of(rows, 'wchar'), 500_000)
