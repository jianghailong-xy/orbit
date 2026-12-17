#!/bin/bash
# Gate 2's fsync p99 over every run of `window.sh pair fsync REPS`, on HPC with both runners up: fsync-pool.sh POD
# One 60 s run gets a few hundred fsyncs when Ceph is slow, so its p99 is its second or third worst. bench.sh keeps each
# run's latencies on the runner's volume; this pools them per runner, and compares the two runners' percentiles.
set -euo pipefail
S=$(cd "$(dirname "$0")/.." && pwd)/spike.sh POD=${1:?POD}
"$S" check-host
read='cd /home/orbit/spike/logs && for f in fsync-p*.json; do echo "$f $(date -u -r "$f" +%H:%M:%SZ) $(cat "$f")"; done'
python3 - <(echo "$read" | "$S" runc) <(echo "$read" | "$S" guest "$POD") <<'PY'
import json, sys
def runs(path):
    out = {}
    for line in open(path):
        name, at, data = line.split(" ", 2)
        out[name[6:-5]] = (at, [x / 1e6 for x in json.loads(data)["fsync_ns"]])
    return out
runc, vm = runs(sys.argv[1]), runs(sys.argv[2])
pct = lambda v, q: sorted(v)[min(len(v) - 1, int(q * len(v)))]
for rep in sorted(vm):
    (at, r), (_, v) = runc[rep], vm[rep]
    print(f"{rep}, ended {at}: p50 runc {pct(r, .5):.0f} ms, VM {pct(v, .5):.0f} ms; p99 runc {pct(r, .99):.0f} ms, VM {pct(v, .99):.0f} ms ({pct(v, .99) / pct(r, .99):.2f}); fsyncs {len(r)}, {len(v)}")
r, v = [sum((x[1] for x in d.values()), []) for d in (runc, vm)]
for name, q in (("p50", .5), ("p90", .9), ("p99", .99)):
    print(f"all runs together, {name}: runc {pct(r, q):.0f} ms, VM {pct(v, q):.0f} ms, VM/runc {pct(v, q) / pct(r, q):.2f}")
print(f"fsyncs: runc {len(r)}, VM {len(v)}")
PY
