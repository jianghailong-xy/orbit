#!/usr/bin/env python3
"""Spike B1c: renders report.md from report.tmpl.md, filling each {{name}} with a table computed from results.jsonl.

  python3 tables.py            write report.md
  python3 tables.py NAME       print one table
"""
import json
import os
import re
import statistics
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROWS = [json.loads(l) for l in open(os.path.join(HERE, "results.jsonl"))]

# B1b's results.tsv (../b1b-fuse-gvisor): the naive per-operation prototype, one round trip per FUSE request.
B1B_BASE = {"grep": (0.076, 0.036, 0.212), "buildvol": (8.986, 8.664, 13.399), "files": (0.366, 0.305, 0.395),
            "write": (2.513, 1.497, 2.959)}
B1B = {
    "1ms": {"grep": "4.21 s (55×)", "buildvol": "failed; 37.5 s (4.5×) with goindex=0", "files": "> 60 s, capped at 4,021 of 5,000 (> 164×)",
            "write": "8.21 s (3.3×)"},
    "10ms": {"grep": "29.3 s (385×)", "buildvol": "failed; capped at 209 s with goindex=0", "files": "> 60 s, capped at 614 of 5,000",
             "write": "44.9 s (17.9×)"},
    "50ms": {"grep": "> 60 s, capped", "buildvol": "capped at 225 s", "files": "> 60 s, capped at 130 of 5,000",
             "write": "> 63 s, capped at 161 MB"},
    "150ms": {"grep": "> 60 s, capped", "buildvol": "capped at 225 s", "files": "> 60 s, capped at 41 of 5,000",
              "write": "> 63 s, capped at 53 MB"},
}
NAMES = {"grep": "`grep -r` over one package", "buildvol": "`go build`, sources on the mount, cache and binary on the volume",
         "buildmnt": "`go build`, binary written to the mount (cache on the volume)", "files": "5,000 small files",
         "write": "500 MB sequential write"}
PROFILE_NAMES = {"0": "0 ms", "1ms": "1 ms", "10ms": "10 ms", "50ms": "50 ms", "150ms": "150 ms",
                 "cloud": "Cloud p95 (22.08 ms)", "mac": "Mac p95 (36.06 ms)"}


def rows(**m):
    return [r for r in ROWS if all(r.get(k) == v for k, v in m.items())]


def last(**m):
    r = rows(**m)
    return r[-1] if r else None


def base(w):
    """The workload on the sandbox's own volume: every run made just before a run through the mount (median, least,
    most, count). Before any such run exists, the three runs of the baseline job."""
    v = sorted(r["volSecs"] for r in ROWS if r.get("workload") == w and r.get("volSecs") and r.get("phase") in ("cold", None))
    if not v:
        v = sorted(r["secs"] for r in rows(section="baseline", workload=w) if r["status"] == "OK")
    return (statistics.median(v), v[0], v[-1], len(v)) if v else None


def runs(**m):
    """Every run matching, as (rows, median of the finished ones, least, most, how many were capped or failed)."""
    rs = rows(**m)
    ok = sorted(r["secs"] for r in rs if r["status"] == "OK")
    return rs, (statistics.median(ok) if ok else None), (ok[0] if ok else None), (ok[-1] if ok else None), len(rs) - len(ok)


def multi(w, rs, med, lo, hi, bad, with_ratio=True):
    """Several runs as "median (least to most; ratio)"."""
    if not rs:
        return "not run"
    if len(rs) == 1:
        return cell(rs[0], with_ratio)
    if med is None:
        return cell(rs[-1], with_ratio) + f" in each of {len(rs)} runs"
    out = f"{fmt_s(med)} ({fmt_s(lo)} to {fmt_s(hi)}, {len(rs) - bad} runs)"
    if bad:
        out += f"; {bad} more capped or failed"
    return out


def fmt_s(x):
    return "-" if x is None else f"{x:.2f} s" if x < 100 else f"{x:.0f} s"


def ratio(secs, w):
    b = base(w)
    return secs / b[0] if b and secs is not None else None


def fmt_x(x):
    return "-" if x is None else f"{x:.1f}×" if x < 100 else f"{x:.0f}×"


def cell(r, with_ratio=True):
    """A run as "time (ratio)", saying where a cap stopped it."""
    if r is None:
        return "not run"
    w = r["workload"]
    if r["status"] == "OK":
        return fmt_s(r["secs"]) + (f" ({fmt_x(ratio(r['secs'], w))})" if with_ratio else "")
    if r["status"] == "CAPPED":
        got = (r.get("runnerSide") or "").replace(" on the runner", "")
        return f"> {r['cap']} s, capped" + (f" at {got}" if got else "") + (f" (> {fmt_x(ratio(r['cap'], w))})" if with_ratio else "")
    return f"{r['status']} after {fmt_s(r['secs'])}"


def table(head, body):
    out = ["| " + " | ".join(head) + " |", "| " + " | ".join("---" for _ in head) + " |"]
    out += ["| " + " | ".join(str(c) for c in row) + " |" for row in body]
    return "\n".join(out)


def rts(r):
    d = (r or {}).get("daemon") or {}
    return {k: v["count"] for k, v in (d.get("runnerRoundTrips") or {}).items()}


def rt_text(r, skip=("STATFS",)):
    c = {k: v for k, v in rts(r).items() if k not in skip}
    return ", ".join(f"{v:,} {k}" for k, v in sorted(c.items(), key=lambda kv: -kv[1])) or "none"


def rt_total(r, skip=("STATFS",)):
    return sum(v for k, v in rts(r).items() if k not in skip)


def t_baseline():
    body = []
    for w in ("grep", "buildvol", "buildmnt", "files", "write"):
        b = base(w)
        bb = B1B_BASE.get(w)
        first = sorted(r["secs"] for r in rows(section="baseline", workload=w) if r["status"] == "OK")
        body.append([NAMES[w].replace("on the mount", "in the same directory").replace("to the mount", "beside the sources") if w.startswith("build") else NAMES[w],
                     b[3], fmt_s(b[0]), f"{fmt_s(b[1])} to {fmt_s(b[2])}",
                     f"{fmt_s(statistics.median(first))} ({fmt_s(first[0])} to {fmt_s(first[-1])})" if first else "-",
                     f"{fmt_s(bb[0])} ({fmt_s(bb[1])} to {fmt_s(bb[2])})" if bb else "-"])
    return table(["Workload on the sandbox's own volume", "Runs beside a mount run", "Median (the baseline used)", "Range",
                  "The first 3 runs, before the lab VM was protected from the host's swap", "B1b's median (range)"], body)


def threshold_table(profile, limit):
    body = []
    for w, phase, judged in (("grep", "cold", True), ("buildvol", "cold", True), ("files", "cold", True), ("write", "cold", True),
                             ("grep", "warm", False), ("buildvol", "warm", False), ("buildmnt", "cold", False)):
        rs, med, lo, hi, bad = runs(section="d", profile=profile, workload=w, phase=phase)
        r = rs[-1] if rs else None
        u = last(section="uncapped", profile=profile, workload=w)
        b = base(w)
        name = NAMES[w] + (", cold" if w in ("grep", "buildvol") and phase == "cold" else ", warm" if phase == "warm" else "")
        if r is None:
            body.append([name, fmt_s(b[0]), "not run", "-", "-", "-", "-"])
            continue
        finished = med is not None and not bad
        x = ratio(med, w) if finished else None
        if not judged:
            verdict = "reported, not judged"
        elif finished:
            verdict = "**within**" if x <= limit else "**MISS**"
        else:
            verdict = "**MISS**"
        full = ""
        if u is not None and not finished:
            full = f"; to completion: {cell(u)}"
        body.append([name, f"{fmt_s(b[0])} ({fmt_s(b[1])} to {fmt_s(b[2])}, {b[3]} runs)", multi(w, rs, med, lo, hi, bad, False) + full,
                     fmt_x(x) if x is not None else (f"> {fmt_x(ratio(r['cap'], w))}" + (f"; {fmt_x(ratio(u['secs'], w))} to completion" if u and u["status"] == "OK" else "")),
                     f"{limit}× = {fmt_s(limit * b[0])}" if judged else "-", verdict, rt_text(r)])
    return table(["Workload", "Volume: median (range)", f"Through the mount at the {PROFILE_NAMES[profile]}", "Ratio",
                  "Threshold", "Result", "Round trips to the runner"], body)


def t_cloud():
    return threshold_table("cloud", 5)


def t_mac():
    return threshold_table("mac", 20)


def t_profiles():
    body = []
    for w, phase in (("grep", "cold"), ("grep", "warm"), ("buildvol", "cold"), ("buildvol", "warm"), ("buildmnt", "cold"),
                     ("files", "cold"), ("write", "cold")):
        for p in ("0", "1ms", "10ms", "50ms", "150ms"):
            r = last(section="d", profile=p, workload=w, phase=phase)
            b1b = B1B.get(p, {}).get(w, "-") if phase == "cold" and w != "buildmnt" else "-"
            if p == "0":
                b1b = "not run"
            body.append([NAMES[w] + (f", {phase}" if w in ("grep", "buildvol") else ""), PROFILE_NAMES[p], cell(r), rt_text(r), b1b])
    return table(["Workload", "Injected round trip", "B1c, the design (ratio to the volume)", "Round trips to the runner", "B1b, per-operation prototype"], body)


def t_roundtrips():
    """Per operation, from the Cloud-profile runs (the counts do not depend on the latency)."""
    def pick(w, phase="cold"):
        for sec, p in (("uncapped", "cloud"), ("d", "cloud"), ("d", "10ms"), ("d", "1ms"), ("d", "0")):
            r = last(section=sec, profile=p, workload=w, phase=phase)
            if r and r["status"] == "OK":
                return r
        return last(section="d", profile="cloud", workload=w, phase=phase)
    body = []
    g, gw = pick("grep"), pick("grep", "warm")
    body.append(["`grep -r` (322 files, 6.8 MB)", "about 2,800: one per FUSE request", "1 to 2 cold, 0 warm",
                 f"cold: {rt_total(g)} ({rt_text(g)}) for {(g or {}).get('daemon', {}).get('fuseRequestsTotal', '-'):,} FUSE requests; warm: {rt_total(gw)}"])
    b, bw = pick("buildvol"), pick("buildvol", "warm")
    body.append(["`go build` (cache and binary on the volume)", "one per FUSE request (failed at 1 ms; 37.5 s with goindex=0)", "a few per package directory",
                 f"cold: {rt_total(b)} ({rt_text(b)}) for {(b or {}).get('daemon', {}).get('fuseRequestsTotal', 0):,} FUSE requests; warm: {rt_total(bw)}"])
    f = pick("files")
    if f:
        n = 5000 if f["status"] == "OK" else int((f.get("runnerSide") or "0").split()[0] or 0)
        per = rt_total(f) / n if n else 0
        body.append(["5,000 small files, per file created", "9 to 10 (about 47,500 in all)", "2: CREATE, WRITE (10,000 in all)",
                     f"{per:.2f} per file ({rt_text(f)} for {n:,} files); {(f.get('daemon') or {}).get('fuseRequestsTotal', 0) / max(n, 1):.1f} FUSE requests per file"])
    wr = pick("write")
    if wr:
        body.append(["500 MB write, per MiB written", "8 (128 KiB WRITEs: 4,000 in all) and FSYNC", "1 (1 MiB WRITEs: 500 in all) and FSYNC",
                     f"{rts(wr).get('WRITE', 0) / 500:.2f} per MiB ({rt_text(wr)})"])
    return table(["Workload", "Before: B1b", "The plan's prediction (§6.8.2)", "After: B1c, measured"], body)


def t_opcodes():
    out = []
    for w, phase in (("grep", "cold"), ("grep", "warm"), ("buildvol", "cold"), ("buildvol", "warm"), ("files", "cold"), ("write", "cold")):
        a = last(section="d", profile="0", workload=w, phase=phase)
        b = last(section="tk5", profile="0", workload=w, phase=phase)
        fa = ((a or {}).get("daemon") or {}).get("fuseRequests") or {}
        fb = ((b or {}).get("daemon") or {}).get("fuseRequests") or {}
        ops = sorted(set(fa) | set(fb), key=lambda k: -(fa.get(k, 0) + fb.get(k, 0)))
        top = lambda f: ", ".join(f"{k} {f[k]:,}" for k in ops[:7] if k in f)
        out.append([NAMES[w].split(",")[0] + f", {phase}" if w in ("grep", "buildvol") else NAMES[w],
                    f"{sum(fa.values()):,}: {top(fa)}" if fa else "not run", cell(a, False),
                    f"{sum(fb.values()):,}: {top(fb)}" if fb else "not run", cell(b, False)])
    return table(["Workload at 0 ms", "FUSE requests with t_k = 1 s", "Time", "FUSE requests with t_k = 5 s", "Time"], out)


def stale_rows():
    """The latest staleness row of each profile and part, in profile order (an earlier job's rows of the same part
    were measured before the watcher recorded when each call was made)."""
    latest = {}
    for r in rows(section="stale"):
        latest[(r["profile"], r["phase"], r["workload"])] = r
    order = list(PROFILE_NAMES)
    return sorted(latest.values(), key=lambda r: order.index(r["profile"]))


def t_stale():
    body = []
    for r in stale_rows():
        lags = r.get("lags") or {}
        if not lags:
            body.append([PROFILE_NAMES[r["profile"]], r["workload"], "-", "-", "-", "-", "-", r["status"] + ": " + r.get("note", "")])
        for k, v in lags.items():
            three = lambda pre: " / ".join(str(v.get(pre + x, "-")) for x in (("p50Ms", "p95Ms", "maxMs") if not pre else ("P50Ms", "P95Ms", "MaxMs")))
            body.append([PROFILE_NAMES[r["profile"]], r["workload"], k, v.get("n", 0), three("stale"), v.get("staleRetMaxMs", "-"), three(""),
                         (f"{v['missed']} never seen" if v.get("missed") else "")])
    return table(["Profile", "What the runner's side did", "Change / how the sandbox looked", "Changes seen",
                  "Staleness: the last call made after the change that still got the old answer, p50 / p95 / max ms",
                  "Last old answer to come back, whenever its call was made: max ms",
                  "First new answer after the change: p50 / p95 / max ms", "Note"], body)


def stale_max(key="staleMaxMs", skip=("stall",), view=None):
    """The largest lag over the latest staleness rows, except the stalled link (where requests wait, by design)."""
    worst = (0, None)
    for r in stale_rows():
        if r["phase"] in skip:
            continue
        for k, v in (r.get("lags") or {}).items():
            if view and not k.endswith("seen by " + view):
                continue
            if v.get(key, 0) > worst[0]:
                worst = (v[key], f"{PROFILE_NAMES[r['profile']]}, {r['phase']}, {k}")
    return worst


def t_stalesum():
    """The worst case of each way of looking, over every profile and part but the stalled link."""
    body = []
    for view, bound in (("stat", "2 s: the view's 750 ms, t_k and the stream"), ("list", "2 s"), ("read", "2 s (no t_k: gVisor caches no data)"), ("open", "2 s")):
        a, b, c = stale_max(view=view), stale_max("staleRetMaxMs", view=view), stale_max("maxMs", skip=("stall", "overflow"), view=view)
        body.append([view, f"{a[0]:,.0f} ms ({a[1]})", f"{b[0]:,.0f} ms ({b[1]})", f"{c[0]:,.0f} ms ({c[1]})", bound])
    return table(["The sandbox looks by", "Largest staleness measured", "Latest an old answer came back", "Latest first new answer (bursts and single changes)", "The design's bound"], body)


def t_elide():
    body = []
    for p in ("1ms", "cloud", "mac"):
        d = last(section="uncapped", profile=p, workload="files") or last(section="d", profile=p, workload="files")
        e = last(section="elide", profile=p, workload="files")
        el = ((e or {}).get("daemon") or {}).get("setattrElided")
        body.append([PROFILE_NAMES[p], cell(d), rt_text(d), cell(e), rt_text(e) + (f"; {el:,} SETATTR answered from the CREATE's reply" if el else "")])
    return table(["Profile", "D as gVisor sends it: 3 round trips a file", "Round trips", "D with the repeated truncate answered from the CREATE's reply: 2 a file", "Round trips"], body)


def t_lean():
    body = []
    for p in ("cloud", "mac"):
        for phase in ("cold", "warm"):
            rs, med, lo, hi, bad = runs(section="d", profile=p, workload="grep", phase=phase)
            cells = [PROFILE_NAMES[p], phase, multi("grep", rs, med, lo, hi, bad, False) + (f" ({fmt_x(ratio(med, 'grep'))})" if med else ""),
                     f"{((rs[-1].get('daemon') or {}).get('fuseRequestsTotal') or 0):,}" if rs else "-"]
            for flags in ("-access-enosys", "-access-enosys -tk 5s"):
                r = last(section="lean", profile=p, workload="grep", phase=phase, daemonFlags=flags)
                cells += [cell(r), f"{(((r or {}).get('daemon') or {}).get('fuseRequestsTotal') or 0):,}" if r else "-"]
            body.append(cells)
    return table(["Profile", "grep", "The design as specified", "FUSE requests", "ACCESS answered ENOSYS", "FUSE requests",
                  "ACCESS answered ENOSYS and t_k 5 s", "FUSE requests"], body)


def t_wb():
    f6 = {"W1": "a write is answered before the runner applied it; close and fsync wait, so a file closed without error is applied. An error can surface at a later write or at close.",
          "W2": "create, write and close are answered before the runner applied them; only fsync and the end of the command wait. A failure surfaces after the program moved on, or to no one."}
    body = []
    for p in ("1ms", "cloud", "mac"):
        for w in ("files", "write"):
            d = last(section="uncapped", profile=p, workload=w) or last(section="d", profile=p, workload=w)
            body.append([PROFILE_NAMES[p], NAMES[w], "D, the design (F6 as designed)", cell(d), "-", "a reply only after the runner applied the change"])
            latest = {}  # one row per variant and runner setting: the last run of it
            for r in rows(section="wb", profile=p, workload=w):
                latest[(r["variant"], r.get("runnerFlags") or "")] = r
            for r in latest.values():
                lim = " with the runner's 1,000 operations/s bound raised to 10,000" if "ops-per-s" in (r.get("runnerFlags") or "") else ""
                body.append([PROFILE_NAMES[p], NAMES[w], f"**{r['variant']}{lim}: relaxes F6, needs the owner's decision**", cell(r),
                             f"{((r.get('runner') or {}).get('limiterWaitMs') or 0) / 1000:.1f} s", f6[r["variant"]]])
    return table(["Profile", "Workload", "Variant", "Time, drained (ratio to the volume)", "Of which the runner's rate bounds held requests", "What F6 still guarantees"], body)


def t_cut():
    body = []
    for r in rows(section="cut"):
        label = "D, the design" if r["variant"] == "D" else f"**{r['variant']}: relaxes F6, needs the owner's decision**"
        body.append([PROFILE_NAMES[r["profile"]], NAMES[r["workload"]], label, r["phase"], r["note"], r.get("runnerSide", "")])
    return table(["Profile", "Workload", "Variant", "Link", "Mutating requests at the cut", "On the runner afterwards"], body)


def t_nobulk():
    body = []
    for p in ("cloud", "mac"):
        for w in ("grep", "buildvol"):
            for phase in ("cold", "warm"):
                rs, med, lo, hi, bad = runs(section="d", profile=p, workload=w, phase=phase)
                a = rs[-1] if rs else None
                b = last(section="nobulk", profile=p, workload=w, phase=phase)
                body.append([PROFILE_NAMES[p], NAMES[w].split(",")[0] + ", " + phase,
                             multi(w, rs, med, lo, hi, bad, False) + (f" ({fmt_x(ratio(med, w))})" if med else ""), rt_text(a), cell(b), rt_text(b)])
    return table(["Profile", "Workload", "With BULKREAD", "Round trips", "Without (one READ per file)", "Round trips"], body)


def t_maxwrite():
    body = []
    for p in ("cloud", "mac"):
        runs = [(r.get("maxWrite"), r) for r in rows(section="maxwrite", profile=p)]
        d = last(section="d", profile=p, workload="write")
        if d:
            runs.append((1048576, d))
        for mw, r in sorted(runs, key=lambda x: x[0]):
            ws = ((r.get("daemon") or {}).get("writeSizes")) or {}
            rt = ((r.get("daemon") or {}).get("runnerRoundTrips") or {}).get("WRITE") or {}
            body.append([PROFILE_NAMES[p], f"{mw // 1024} KiB", cell(r), rts(r).get("WRITE", 0),
                         ", ".join(f"{int(k) // 1024} KiB × {v:,}" for k, v in sorted(ws.items(), key=lambda kv: -kv[1])[:2]),
                         f"{rt.get('p50Ms', 0):.1f} / {rt.get('p95Ms', 0):.1f} / {rt.get('maxMs', 0):,.0f}",
                         f"{1048576 / mw * rt.get('p50Ms', 0):.0f} ms"])
    return table(["Profile", "max_write", "500 MB write (ratio)", "WRITE round trips", "WRITE sizes gVisor sent",
                  "One WRITE: p50 / p95 / max ms", "So 1 MiB costs, at the p50"], body)


def t_budget():
    body = []
    for r in rows(section="budget"):
        c = (r.get("daemon") or {}).get("contents") or {}
        tot = c.get("hits", 0) + c.get("misses", 0)
        body.append([f"{r['budget'] >> 20} MiB", r["phase"], fmt_s(r["secs"]), rt_text(r), f"{c.get('hits', 0):,} of {tot:,}" + (f" ({100 * c.get('hits', 0) / tot:.0f}%)" if tot else ""),
                     f"{c.get('bytes', 0) / 2**20:.1f} MiB", c.get("evictions", 0), ((r.get("daemon") or {}).get("memory") or {}).get("rssMiB", "-")])
    return table(["Contents budget", "Run", "Time", "Round trips", "Reads answered from the cache", "Contents held", "Evictions", "Daemon RSS, MiB"], body)


def t_memory():
    body = []
    for p in ("0", "1ms", "10ms", "50ms", "150ms", "cloud", "mac"):
        loads = [r["treeLoadMs"] for r in rows(section="d", profile=p) if r.get("treeLoadMs")]
        if not loads:
            continue
        cells = [PROFILE_NAMES[p], f"{statistics.median(loads) / 1000:.1f} s ({min(loads) / 1000:.1f} to {max(loads) / 1000:.1f})"]
        for w, phase in (("grep", "warm"), ("buildvol", "warm"), ("files", "cold"), ("write", "cold")):
            r = last(section="d", profile=p, workload=w, phase=phase)
            m = ((r or {}).get("daemon") or {}).get("memory") or {}
            cells.append(f"{m.get('rssMiB', '-')} / {m.get('heapAllocMiB', '-')}")
        peaks = [(r.get("pod") or {}).get("peakMiB") for r in rows(section="d", profile=p) if (r.get("pod") or {}).get("peakMiB")]
        cells.append(f"{max(peaks):.0f}" if peaks else "-")
        body.append(cells)
    return table(["Profile", "Tree load: median (range) over the mounts", "After grep: RSS / heap, MiB", "After go build", "After 5,000 files", "After the 500 MB write", "Pod peak, MiB"], body)


def t_interfere():
    body = []
    for r in rows(section="interfere"):
        d = r.get("daemon") or {}
        fr = d.get("freshness") or {}
        rt = d.get("runnerRoundTrips") or {}
        three = lambda k: f"{k} {rt[k]['p50Ms']:.0f} / {rt[k]['p95Ms']:.0f} / {rt[k]['maxMs']:.0f}" if k in rt else ""
        body.append([PROFILE_NAMES[r["profile"]], r["workload"], r["phase"].replace("prefetch cap ", ""),
                     f"grep {cell(r, False)}" if r.get("secs") is not None else r.get("note", "").replace("; 1502\n", "; ").replace("\n", "; "),
                     "; ".join(x for x in (three("WRITE"), three("CREATE"), three("BULKREAD")) if x),
                     f"{(d.get('ping') or {}).get('p50Ms', 0):.0f} / {(d.get('ping') or {}).get('p95Ms', 0):.0f} / {(d.get('ping') or {}).get('maxMs', 0):.0f}",
                     f"{fr.get('waits', 0)} waits; oldest view answered from {fr.get('maxViewAgeMs', 0):.0f} ms"])
    return table(["Profile", "What ran", "Prefetch cap", "Result", "Round trips beside each other: p50 / p95 / max ms",
                  "PING: p50 / p95 / max ms", "Requests held by freshness"], body)


def t_probes():
    body = []
    for r in rows(section="probes"):
        d = r.get("daemon") or {}
        fq = d.get("fuseRequests") or {}
        extra = ""
        if r["workload"].startswith("grep with"):
            extra = f"{cell(r, False)}; FUSE requests {d.get('fuseRequestsTotal', 0):,} (ACCESS {fq.get('ACCESS', 0):,}, OPEN {fq.get('OPEN', 0):,}, READ {fq.get('READ', 0):,}); matches {r.get('note', '')}"
        body.append([r["workload"], r["phase"], extra or r.get("note", "").strip(" |").replace(" | ", "; ").replace("|", "/")])
    return table(["Probe", "Run", "What happened"], body)


def t_c():
    body = [[r["workload"], r.get("note", "")] for r in rows(section="c")]
    return table(["Probe at 0 ms", "Result"], body)


def t_jobs():
    seen = {}
    for r in ROWS:
        j = r.get("job") or "(by hand)"
        s = seen.setdefault(j, {"sections": [], "first": r["at"], "last": r["at"], "n": 0, "argv": []})
        if r["section"] not in s["sections"]:
            s["sections"].append(r["section"])
        if r.get("argv") and r["argv"] not in s["argv"]:
            s["argv"].append(r["argv"])
        s["last"] = r["at"]
        s["n"] += 1
    body = [[f"`{j}`", "; ".join(f"`python3 b1c.py {a}`" for a in s["argv"]) if s["argv"] else ", ".join(s["sections"]), s["n"], s["first"], s["last"]] for j, s in seen.items()]
    return table(["Job", "Run", "Result rows", "First row", "Last row"], body)


def main():
    if len(sys.argv) > 1:
        print(globals()["t_" + sys.argv[1]]())
        return
    tmpl = open(os.path.join(HERE, "report.tmpl.md")).read()
    out = re.sub(r"\{\{(\w+)\}\}", lambda m: globals()["t_" + m.group(1)](), tmpl)
    open(os.path.join(HERE, "report.md"), "w").write(out)
    print("report.md written:", len(out), "bytes; worst staleness lag:", stale_max())


if __name__ == "__main__":
    main()
