#!/usr/bin/env python3
"""Gate 4: every pair of wakes in the window's logs, on stdin as `grep -aH ^WAKE runs/*.log` prints them.

Each wake phase alternates the two runners, and every other phase begins by waking both, runc first. Prints each pair
(runc from Pod create; the VM from Pod create and from its storage daemon's start), then the medians and how many pairs
put the VM more than 2 s behind runc.
"""
import re
import statistics
import sys

pairs = {}  # (log, rep) -> {"runc": s, "create": s, "daemon": s, "at": time}
for line in sys.stdin:
    m = re.match(r"(?:.*/)?([\w-]+)\.log:WAKE\t(\w+)\t(\w+)\t([\d.]+)\t([\d.]+|-)\t(\S+)", line)
    if not m:
        continue
    log, env, rep, create, daemon, at = m.groups()
    pair = pairs.setdefault((log, rep if rep.isdigit() else "1"), {})
    if env == "runc":
        pair["runc"] = float(create)
    else:
        pair.update(create=float(create), daemon=float(daemon))
    pair["at"] = at
pairs = {k: v for k, v in pairs.items() if "runc" in v and "daemon" in v}
print("phase         wake  ended (.3's clock)   runc   VM from Pod create  VM from the daemon's start")
for (log, rep), p in sorted(pairs.items(), key=lambda kv: kv[1]["at"]):
    print(f"{log:13} {rep:4}  {p['at'][:19]}  {p['runc']:6.2f}  {p['create']:6.2f} ({p['create'] - p['runc']:+6.2f})"
          f"     {p['daemon']:6.2f} ({p['daemon'] - p['runc']:+6.2f})")
for what, rows in [("all", list(pairs.values())),
                   ("runc's quickest third", sorted(pairs.values(), key=lambda p: p["runc"])[: len(pairs) // 3])]:
    med = lambda k: statistics.median(p[k] for p in rows)
    late = lambda k: sum(p[k] - p["runc"] > 2 for p in rows)
    print(f"{what}: {len(rows)} pairs; medians: runc {med('runc'):.2f}, VM {med('create'):.2f} from Pod create and "
          f"{med('daemon'):.2f} from the daemon's start; more than 2 s behind runc: {late('create')} and {late('daemon')}")
