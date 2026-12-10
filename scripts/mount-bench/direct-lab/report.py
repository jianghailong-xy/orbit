#!/usr/bin/env python3
"""The direct-path lab's runs side by side (lab.sh report): the round trip and the Phase 0 kit's rows with the direct
path against the relay, and what each cut run did.

    report.py --relay RUN [--relay RUN...] --direct RUN [--direct RUN...] [--extra RUN...] [--cut RUN...] > report.md

A RUN is a directory lab.sh bench or lab.sh cut wrote (LAB/results/LABEL). Each row's cell is its median over the
run's repeats; the ratio pools every relay run's samples against every direct run's. An extra run (another direct
path, such as one with a delay for a hop between nodes) gets its own column and stays out of the ratio.
"""
import argparse
import json
import os
import statistics
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from bench import fmt_s, hist_pct, stats_delta  # noqa: E402  (scripts/mount-bench/bench.py)

HEADLINE = ["1. create 500 x 4 KiB (one process)", "1. create 500 x 4 KiB (a process per file)",
            "5. write 100 MiB random (dd bs=1M, fsync)", "5. write 500 MiB random (dd bs=1M, fsync)",
            "5. write 100 MiB text (dd bs=1M, fsync)"]


def load(d):
    run = {"dir": d, "label": os.path.basename(os.path.normpath(d)), "meta": {}, "lines": []}
    with open(os.path.join(d, "meta.txt")) as f:
        for line in f:
            run["lines"].append(line.rstrip("\n"))
            for word in line.split():
                if "=" in word:
                    k, v = word.split("=", 1)
                    run["meta"][k] = v
    p = os.path.join(d, "results.json")
    run["results"] = json.load(open(p)) if os.path.exists(p) else None
    for name in ("cuts.txt", "verdict.txt", "stranger.log", "events.log"):
        p = os.path.join(d, name)
        run[name] = open(p).read() if os.path.exists(p) else ""
    return run


def seconds(runs, row, side="mount"):
    return [s["seconds"] for r in runs if r["results"] for s in r["results"]["samples"]
            if s["row"] == row and s["side"] == side and s["rc"] == 0]


def cell(vals):
    if not vals:
        return "-"
    vals = sorted(vals)
    med = statistics.median(vals)
    return fmt_s(med) + (f" [{fmt_s(vals[0])}-{fmt_s(vals[-1])}]" if len(vals) > 1 else "")


def ratio(a, b):
    return f"{statistics.median(b) / statistics.median(a):.2f}" if a and b else "-"


def pong(run):
    """The run's PING-to-PONG round trips at the daemon: count, mean ms, p50 and p95 bucket bounds in ms."""
    r = run["results"]
    if not r or not r.get("daemonLast"):
        return None
    first, last = r.get("daemonFirst") or {}, r["daemonLast"]
    n = last["pongCount"] - first.get("pongCount", 0)
    ns = last["pongNs"] - first.get("pongNs", 0)
    hist = [a - b for a, b in zip(last["pongHist"], first.get("pongHist", [0] * len(last["pongHist"])))]
    return n, (ns / n / 1e6 if n else 0.0), hist_pct(hist, .5), hist_pct(hist, .95)


def request_rtt(run):
    """Every request of the run to the runner, pooled: count, mean ms, and the p50 and p95 bucket bounds in ms."""
    r = run["results"]
    if not r or not r.get("daemonLast"):
        return None
    first, last = r.get("daemonFirst") or {}, r["daemonLast"]
    n = ns = 0
    hist = None
    for op, t in last.get("runner", {}).items():
        prev = first.get("runner", {}).get(op, {})
        n += t["count"] - prev.get("count", 0)
        ns += t["rttNs"] - prev.get("rttNs", 0)
        h = [x - y for x, y in zip(t["hist"], prev.get("hist", [0] * len(t["hist"])))]
        hist = h if hist is None else [x + y for x, y in zip(hist, h)]
    if not n:
        return None
    return n, ns / n / 1e6, hist_pct(hist, .5), hist_pct(hist, .95)


def runner_ops(runs):
    """Per op, over the runs: requests and the daemon's mean round trip to the runner, in ms."""
    out = {}
    for run in runs:
        r = run["results"]
        if not r or not r.get("daemonLast"):
            continue
        d = stats_delta(r.get("daemonFirst") or {}, r["daemonLast"])
        for op, t in d["runner"].items():
            o = out.setdefault(op, [0, 0])
            o[0] += t["count"]
            o[1] += t["rttNs"]
    return {op: (c, ns / c / 1e6) for op, (c, ns) in out.items() if c}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--relay", action="append", default=[])
    ap.add_argument("--direct", action="append", default=[])
    ap.add_argument("--extra", action="append", default=[])
    ap.add_argument("--cut", action="append", default=[])
    a = ap.parse_args()
    relay, direct, cuts = [load(d) for d in a.relay], [load(d) for d in a.direct], [load(d) for d in a.cut]
    extra = [load(d) for d in a.extra]
    runs = relay + direct + extra
    w = print
    w("# The mount's direct path against its relay (direct-path lab)")
    w("")
    w("scripts/mount-bench/direct-lab: the sandbox's real init, FUSE daemon and direct listener in a local gVisor "
      "container on a veth pair; the runner's real mount client and file server; an apiserver double that runs `ctl` "
      "through `runsc exec` and holds the relay to a fixed delay and rate. The direct path is real: TLS over TCP "
      "through gVisor's network stack. The kit is scripts/mount-bench/bench.py (Phase 0), create and write groups.")
    w("")
    w("## Runs")
    w("")
    for run in runs + cuts:
        kind = "relay" if run in relay else "direct" if run in direct else "extra" if run in extra else "cut"
        ev = run["events.log"]
        w(f"- **{run['label']}** ({kind}): " + "; ".join(run["lines"])
          + f"; direct streams held {ev.count(' direct-held ')}, falls back to the relay {ev.count('mount-attach answered')}")
    w("")
    w("## Round trip, create and write: direct against relay")
    w("")
    head = "| Row | " + " | ".join(f"{r['label']} ({'relay' if r in relay else 'direct' if r in direct else 'extra'})" for r in runs) + " | direct / relay |"
    w(head)
    w("|" + " --- |" + " ---: |" * (len(runs) + 1))
    cells = []
    for run in runs:
        q = request_rtt(run)
        cells.append(f"{q[1]:.3f} ms ({q[2]}, {q[3]}; {q[0]} requests)" if q else "-")
    rq, dq = [request_rtt(r) for r in relay], [request_rtt(r) for r in direct]
    rr = sum(q[1] * q[0] for q in rq if q) / max(sum(q[0] for q in rq if q), 1)
    dr = sum(q[1] * q[0] for q in dq if q) / max(sum(q[0] for q in dq if q), 1)
    rt = f"{dr / rr:.3f}" if rr and dr else "-"
    w("| Round trip: a request to the runner and its reply at the daemon, mean (p50, p95 bucket bounds) | "
      + " | ".join(cells) + f" | {rt} |")
    cells = []
    for run in runs:
        p = pong(run)
        cells.append(f"{p[1]:.2f} ms ({p[2]}, {p[3]}; {p[0]} PONGs)" if p else "-")
    rp = [pong(r) for r in relay]
    dp = [pong(r) for r in direct]
    rmean = sum(p[1] * p[0] for p in rp if p) / max(sum(p[0] for p in rp if p), 1)
    dmean = sum(p[1] * p[0] for p in dp if p) / max(sum(p[0] for p in dp if p), 1)
    rt = f"{dmean / rmean:.3f}" if rmean and dmean else "-"
    w("| Round trip: PING to PONG at the daemon, mean (p50, p95 bucket bounds) | " + " | ".join(cells) + f" | {rt} |")
    for row in HEADLINE:
        w(f"| {row} | " + " | ".join(cell(seconds([r], row)) for r in runs)
          + f" | {ratio(seconds(relay, row), seconds(direct, row))} |")
    w("")
    w("Each cell: the median over the run's repeats, [min-max]. The sandbox's own disk, for scale: "
      + "; ".join(f"{row.split(' (')[0]} {cell(seconds(runs, row, 'local'))}" for row in HEADLINE) + ".")
    w("")
    w("### Every row of the runs")
    w("")
    rows = []
    for run in runs:
        for s in (run["results"] or {}).get("samples", []):
            if s["side"] == "mount" and s["row"] not in rows:
                rows.append(s["row"])
    w("| Row | relay | direct | direct / relay | " + "".join(f"{r['label']} | " for r in extra) + "local |")
    w("| --- | ---: | ---: | ---: | " + "---: | " * len(extra) + "---: |")
    for row in rows:
        w(f"| {row} | {cell(seconds(relay, row))} | {cell(seconds(direct, row))} | "
          f"{ratio(seconds(relay, row), seconds(direct, row))} | " + "".join(f"{cell(seconds([r], row))} | " for r in extra)
          + f"{cell(seconds(runs, row, 'local'))} |")
    w("")
    w("### Requests to the runner: the daemon's round trip per request")
    w("")
    ro, do, xo = runner_ops(relay), runner_ops(direct), [runner_ops([r]) for r in extra]
    w("| Op | relay: count | relay: mean ms | direct: count | direct: mean ms |" + "".join(f" {r['label']}: mean ms |" for r in extra))
    w("| --- | ---: | ---: | ---: | ---: |" + " ---: |" * len(extra))
    for op in sorted(set(ro) | set(do), key=lambda o: -(ro.get(o, (0, 0))[0] + do.get(o, (0, 0))[0]))[:12]:
        rc, rm = ro.get(op, (0, 0))
        dc, dm = do.get(op, (0, 0))
        w(f"| {op} | {rc} | {rm:.3f} | {dc} | {dm:.3f} |" + "".join(f" {x.get(op, (0, 0))[1]:.3f} |" for x in xo))
    w("")
    if cuts:
        w("## The direct connection cut in the middle of a command")
        w("")
        w("`reset`: the runner's socket aborted (`ss -K`), so the kernel resets the connection. `drop`: every packet "
          "of the path dropped both ways (iptables on the host's veth), so only the runner's keepalive and "
          "TCP_USER_TIMEOUT can tell. Each cut waits for the relay to carry the mount (op=mount-attach answered), "
          "then heals the path; the runner goes direct again after its backoff (10 s, doubling).")
        w("")
        w("| Run | Cut | When | Back on the relay after | Direct again after |")
        w("| --- | --- | --- | ---: | ---: |")
        for run in cuts:
            for line in run["cuts.txt"].splitlines():
                method, cond, back, again = line.split("\t")
                w(f"| {run['label']} | {method} | {cond} | {back} s | {again} s |")
        w("")
        for run in cuts:
            m = run["meta"]
            r = run["results"] or {"samples": []}
            failed = [s for s in r["samples"] if s["rc"] != 0]
            w(f"- **{run['label']}**: bench.py exit {m.get('bench_exit')}, {len(r['samples'])} rows, {len(failed)} "
              f"failed; check.py small exit {m.get('check_small_exit')}, big exit {m.get('check_big_exit')}; "
              + ("every file the sandbox reads and the runner's disk holds matches what was written."
                 if not run["verdict.txt"].strip() else "verdict: " + run["verdict.txt"].strip().replace("\n", "; ")))
        w("")
    strangers = [r for r in direct if r["stranger.log"]]
    if strangers:
        w("## Strangers at the real listener")
        w("")
        for run in strangers:
            said = [line.strip() for line in run["stranger.log"].splitlines() if "refused (" in line or "Error" in line]
            w(f"- {run['label']} (exit {run['meta'].get('stranger_exit')}): " + "; ".join(said))
        w("")


if __name__ == "__main__":
    main()
