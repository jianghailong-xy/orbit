#!/usr/bin/env python3
"""Compare two bench.py runs row by row (for example before and after a change, on the rig).

    python3 scripts/mount-bench/compare.py BEFORE/results.json AFTER/results.json [--labels before,after]

For each mount row: the median and range of each run, after/before, and a verdict. A row is
"faster" or "slower" only when the two ranges do not overlap; otherwise "within noise". A row run
once has a range of one sample, so a single-run row needs a clear margin (25 %) to count.
"""
import argparse
import json
import statistics


def rows(results):
    out = {}
    for s in results["samples"]:
        if s.get("rc", 0) != 0 and not s.get("expectedFailure"):
            out.setdefault((s["row"], s["side"]), {"t": [], "failed": True})
            continue
        out.setdefault((s["row"], s["side"]), {"t": [], "failed": False})["t"].append(s["seconds"])
    return out


def counters(results):
    a, b = results.get("daemonFirst") or {}, results.get("daemonLast") or {}
    keys = ["pongCount", "pongLapses", "cacheHits", "cacheMisses", "readsNotKept", "readsDropped", "handleHits",
            "writesKept", "bytesUp", "bytesDown"]
    out = {k: b.get(k, 0) - a.get(k, 0) for k in keys if k in b}
    fresh = sum(t.get("freshNs", 0) for t in b.get("fuse", {}).values()) - sum(
        t.get("freshNs", 0) for t in a.get("fuse", {}).values())
    out["freshWaitS"] = round(fresh / 1e9, 3)
    if "downRateBps" in b:
        out["downRateBps(end)"] = b["downRateBps"]
    return out


def fmt(ts):
    if not ts:
        return "failed"
    m = statistics.median(ts)
    if len(ts) == 1:
        return f"{m:.3f}"
    return f"{m:.3f} [{min(ts):.3f}–{max(ts):.3f}]"


def verdict(a, b):
    if not a or not b:
        return "n/a"
    if len(a) == 1 or len(b) == 1:
        ma, mb = statistics.median(a), statistics.median(b)
        if mb < ma * 0.75:
            return "faster"
        if mb > ma * 1.25:
            return "slower"
        return "within noise"
    if max(b) < min(a):
        return "faster"
    if min(b) > max(a):
        return "slower"
    return "within noise"


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("before")
    ap.add_argument("after")
    ap.add_argument("--labels", default="before,after")
    ap.add_argument("--title", default="")
    a = ap.parse_args()
    la, lb = a.labels.split(",")
    with open(a.before) as f:
        ra = json.load(f)
    with open(a.after) as f:
        rb = json.load(f)
    A, B = rows(ra), rows(rb)
    keys = [k for k in dict.fromkeys(list(A) + list(B)) if k[1] == "mount"]
    if a.title:
        print(f"## {a.title}\n")
    print(f"Seconds, median [min–max] over the repeats. {la}: {ra['meta'].get('started')}; "
          f"{lb}: {rb['meta'].get('started')}.\n")
    print(f"| Row | Local ({la}) | {la} | {lb} | {lb}/{la} | Verdict |")
    print("| --- | ---: | ---: | ---: | ---: | --- |")
    tally = {}
    for k in keys:
        ta, tb = A.get(k, {}).get("t", []), B.get(k, {}).get("t", [])
        local = A.get((k[0], "local"), {}).get("t", [])
        ratio = f"{statistics.median(tb) / statistics.median(ta):.2f}" if ta and tb and statistics.median(ta) > 0 else "—"
        v = verdict(ta, tb)
        tally[v] = tally.get(v, 0) + 1
        print(f"| {k[0]} | {fmt(local) if local else '—'} | {fmt(ta)} | {fmt(tb)} | {ratio} | {v} |")
    print()
    print("Rows: " + ", ".join(f"{n} {v}" for v, n in sorted(tally.items())))
    print()
    print(f"| Daemon counter over the run | {la} | {lb} |")
    print("| --- | ---: | ---: |")
    ca, cb = counters(ra), counters(rb)
    for k in dict.fromkeys(list(ca) + list(cb)):
        print(f"| {k} | {ca.get(k, '—')} | {cb.get(k, '—')} |")


if __name__ == "__main__":
    main()
