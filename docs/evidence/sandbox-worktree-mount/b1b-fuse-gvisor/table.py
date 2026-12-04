#!/usr/bin/env python3
"""Spike B1b: results.tsv -> the workload table in Markdown, each run against the sandbox volume's median and the
project's thresholds (Cloud: within 5x at B1a's Cloud p95; registered Mac: within 20x at B1a's Mac p95)."""
import statistics
import sys
from collections import defaultdict

rows = [line.rstrip("\n").split("\t") for line in open(sys.argv[1] if len(sys.argv) > 1 else "results.tsv") if line.strip()]
native = defaultdict(list)
runs = defaultdict(dict)
levels = []
for level, w, secs, status, *note in rows:
    if level == "native":
        if status == "OK":
            native[w].append(float(secs))
        continue
    if level not in levels:
        levels.append(level)
    runs[level][w] = (secs, status, note[0] if note else "")

names = {"grep": "grep -r over one package", "build": "go build writing outputs",
         "buildnoidx": "go build writing outputs, GODEBUG=goindex=0", "files": "create 5,000 small files",
         "write": "one 500 MB sequential write"}
print("| Workload | Sandbox volume (median of %s) | " % "/".join(str(len(native[w])) for w in names) +
      " | ".join(f"{lv} injected" for lv in levels) + " |")
print("|---|---|" + "---|" * len(levels))
for w, name in names.items():
    base = statistics.median(native[w]) if native[w] else None
    cells = []
    for lv in levels:
        if w not in runs[lv]:
            cells.append("not run")
            continue
        secs, status, note = runs[lv][w]
        if status == "OK" and base:
            ratio = float(secs) / base
            verdict = ("within 5x and 20x" if ratio <= 5 else "within 20x only" if ratio <= 20 else "over 20x")
            cells.append(f"{float(secs):.1f} s = **{ratio:.1f}x** ({verdict})")
        elif status == "CAPPED" and base:
            got = "" if note.startswith("bash:") else "; " + note.strip()
            cells.append(f"> {float(secs):.0f} s = **> {float(secs) / base:.0f}x** (capped; over 20x{got})")
        else:
            cells.append(f"**{status}** after {float(secs):.0f} s: `{note.strip()}`")
    print(f"| {name} | {base:.2f} s |" if base else f"| {name} | ? |", " | ".join(cells), "|")
