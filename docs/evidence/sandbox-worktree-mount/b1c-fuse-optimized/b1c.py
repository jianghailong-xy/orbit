#!/usr/bin/env python3
"""Spike B1c, lab only: drives the prototype mount (b1cfs in the sandbox, b1crunner on the lab VM) and times B1b's
workloads through it. Every run appends one JSON line to results.jsonl with the time, the status, and what the daemon
and the runner stand-in counted during it.

  python3 b1c.py baseline                    3 runs of each workload on the sandbox's own volume
  python3 b1c.py d PROFILE...                the design (F6) at each profile: 0 1ms 10ms 50ms 150ms cloud mac
  python3 b1c.py wb PROFILE...               the write-behind variants W1 and W2 (they relax F6: the owner's decision)
  python3 b1c.py SECTION ...                 the plan's other items (see each function)
"""
import json
import os
import statistics
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
L = "/mnt/data/managed-runner-lab"
SSH = ["ssh", "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR",
       "-i", f"{L}/ssh/id_ed25519", "-p", "16222", "ubuntu@127.0.0.1"]
KUBECTL = [f"{L}/bin/kubectl", "--kubeconfig", f"{L}/kubeconfig.json", "-n", "b1c-spike"]
FSM = "/.orbit/vol/rootfs/mnt/worktree"
FSV = "/.orbit/vol/b1c"
RUN = "/srv/b1c"
RESULTS = os.environ.get("B1C_RESULTS") or os.path.join(HERE, "results.jsonl")
if os.environ.get("B1C_LOCAL"):
    RESULTS = os.path.join(os.environ["B1C_LOCAL"], "results.jsonl")
JOB = os.environ.get("ORBIT_BG_JOB_ID", "")
ENV = ["--env", "PATH=/usr/local/go/bin:/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
       "--env", "GOPATH=/go", "--env", "GOTOOLCHAIN=local", "--env", "GOFLAGS=-mod=vendor", "--env", "HOME=/root"]

# Round trip; runner to sandbox MB/s; sandbox to runner MB/s (0: unlimited). Cloud and Mac are B1a's p95 and rates.
PROFILES = {"0": ("0", 0, 0), "1ms": ("1ms", 0, 0), "10ms": ("10ms", 0, 0), "50ms": ("50ms", 0, 0),
            "150ms": ("150ms", 0, 0), "cloud": ("22.08ms", 33.8, 47.7), "mac": ("36.06ms", 46.9, 28.9)}


def say(*a):
    print(time.strftime("%H:%M:%SZ", time.gmtime()), *a, flush=True)


# B1C_LOCAL=DIR: a dry run of the harness on this machine (native Linux FUSE, no sandbox), to test its plumbing
# before it takes lab time. Its rows go to DIR/results.jsonl and are evidence of nothing.
LOCAL = os.environ.get("B1C_LOCAL", "")


def loc(script):
    for a, b in (("/.orbit/vol/rootfs/var/lib/orbit-mount", f"{LOCAL}/localdirs"), (FSM, f"{LOCAL}/mnt"), ("/mnt/worktree", f"{LOCAL}/mnt"),
                 ("/opt/b1c", f"{LOCAL}/bin"), (FSV + "/bin", f"{LOCAL}/bin"), (FSV, f"{LOCAL}/v"), (RUN + "/bin", f"{LOCAL}/bin"),
                 (RUN, f"{LOCAL}/run"), ("/root/native", f"{LOCAL}/native"), ("/root/src/pkg", f"{LOCAL}/run/tree/pkg"),
                 ("k3s kubectl -n b1c-spike exec -i sbx -- ", ""), ("sudo ", "")):
        script = script.replace(a, b)
    return script


def sh(argv, input=None, timeout=None):
    p = subprocess.run(argv, input=input, capture_output=True, text=True, timeout=timeout)
    return p.returncode, p.stdout + p.stderr


def vm(script, timeout=120):
    if LOCAL:
        return sh(["bash", "-c", loc(script)], timeout=timeout)[1]
    return sh(SSH + [script], timeout=timeout)[1]


def px(script, timeout=120):
    """A process started by pods/exec: CAP_SYS_ADMIN, outside the chroot (where v1's ctl and the daemon run)."""
    if LOCAL:
        return sh(["bash", "-c", loc(script)], timeout=timeout)[1]
    return sh(KUBECTL + ["exec", "-i", "sbx", "--", "sh", "-c", script], timeout=timeout)[1]


def cmd_argv(script):
    """A v1 command: through the supervisor, CAP_SYS_ADMIN dropped, no_new_privs, chrooted to the rootfs."""
    if LOCAL:
        return ["bash", "-c", loc(script)]
    return KUBECTL + ["exec", "-i", "sbx", "--", "/.orbit/init", "ctl", "run", "--cwd", "/root"] + ENV + ["--", "bash", "-c", script]


def cmd(script, timeout=1200):
    return sh(cmd_argv(script), timeout=timeout)[1]


def mount_stop():
    vm(f"sudo {RUN}/bin/b1crunner ctl {RUN}/ctl.sock quit >/dev/null 2>&1; sleep 0.3; sudo pkill -KILL -x b1crunner; true")
    out = px(f"for p in $(pidof b1cfs); do kill -KILL $p; done; sleep 0.3; n=0; "
             f"while grep -q ' {FSM} ' /proc/mounts && [ $n -lt 20 ]; do umount -l {FSM}; n=$((n+1)); done; "
             f"rm -f {FSV}/fs.pid; pidof b1cfs && echo 'b1cfs still running' || true")
    if "still running" in out:
        raise SystemExit("a daemon survived mount_stop: " + out)


def mount_start(profile, daemon="", runner=""):
    rtt, down, up = PROFILES[profile]
    vm(f"sudo sh -c 'cd {RUN} && nohup bin/b1crunner serve -root {RUN}/tree -rtt {rtt} -down-mbps {down} -up-mbps {up} "
       f"{runner} -ctl {RUN}/ctl.sock -- k3s kubectl -n b1c-spike exec -i sbx -- {FSV}/bin/b1cfs -mount {FSM} "
       f"-stats {FSV}/stats.json -pidfile {FSV}/fs.pid {daemon} > {RUN}/runner.log 2>&1 &'")
    t0 = time.time()
    while time.time() - t0 < 180:
        log = vm(f"sudo cat {RUN}/runner.log")
        if "mounted on" in log:
            # Which binaries this mount runs, read where they run.
            BINS["b1cfs"] = px(f"sha256sum {FSV}/bin/b1cfs").split()[0][:12]
            BINS["b1crunner"] = vm(f"sha256sum {RUN}/bin/b1crunner").split()[0][:12]
            return log
        if "stream ended" in log or "Fatal" in log or "fatal" in log:
            break
        time.sleep(1)
    raise SystemExit("the mount did not come up:\n" + vm(f"sudo tail -20 {RUN}/runner.log"))


def daemon_stats():
    out = px(f"rm -f {FSV}/stats.json; kill -USR1 $(cat {FSV}/fs.pid); for i in $(seq 50); do [ -s {FSV}/stats.json ] && break; sleep 0.1; done; cat {FSV}/stats.json")
    try:
        return json.loads(out)
    except Exception:
        return {"error": out[:300]}


def runner_ctl(c, timeout=960):
    return vm(f"sudo {RUN}/bin/b1crunner ctl {RUN}/ctl.sock {c}", timeout=timeout)


def runner_stats():
    try:
        return json.loads(runner_ctl("stats"))
    except Exception as e:
        return {"error": str(e)}


def reset_stats():
    px(f"kill -USR2 $(cat {FSV}/fs.pid)")
    runner_ctl("reset")
    time.sleep(0.2)


def clean_tree():
    vm(f"sudo rm -rf {RUN}/tree/many {RUN}/tree/big {RUN}/tree/out {RUN}/tree/stale {RUN}/tree/probe")


def pod_memory():
    """The Pod cgroup's memory.current and memory.peak, read on the lab VM (MiB)."""
    uid = sh(KUBECTL + ["get", "pod", "sbx", "-o", "jsonpath={.metadata.uid}"])[1].strip().replace("-", "_")
    out = vm(f"d=$(sudo find /sys/fs/cgroup/kubepods.slice -maxdepth 3 -type d -name '*pod{uid}*' | head -1); "
             f"sudo cat $d/memory.current $d/memory.peak 2>/dev/null")
    try:
        cur, peak = [int(x) for x in out.split()[:2]]
        return {"currentMiB": round(cur / 2**20, 1), "peakMiB": round(peak / 2**20, 1)}
    except Exception:
        return {"error": out[:200]}


LAB_CG = "/sys/fs/cgroup/system.slice/orbit-mr-lab.service"


def host_state():
    """How busy the lab's host is: it is shared, and the lab VM's memory can be in the host's swap."""
    def psi(kind):
        try:
            return float(open(f"/proc/pressure/{kind}").readline().split("avg10=")[1].split()[0])
        except Exception:
            return None
    def mib(name):
        try:
            return int(open(f"{LAB_CG}/{name}").read()) >> 20
        except Exception:
            return None
    return {"load1": float(open("/proc/loadavg").read().split()[0]), "memPsi10": psi("memory"), "cpuPsi10": psi("cpu"),
            "ioPsi10": psi("io"), "labResidentMiB": mib("memory.current"), "labSwappedMiB": mib("memory.swap.current")}


def gate():
    """Wait (at most GATE_WAIT seconds, default 240) for the host's memory pressure to fall below GATE_PSI (default
    25: the share of the last 10 s in which some task stalled on memory). Returns the state the run starts in."""
    limit, wait = float(os.environ.get("GATE_PSI", "25")), float(os.environ.get("GATE_WAIT", "240"))
    t0 = time.time()
    while True:
        h = host_state()
        if h["memPsi10"] is None or h["memPsi10"] < limit or time.time() - t0 > wait:
            h["gateWaitS"] = round(time.time() - t0)
            return h
        time.sleep(5)


def volume_run(w):
    """The same workload on the sandbox's own volume, run just before its run through the mount."""
    clean = "mkdir -p /root/native && cd /root/native && { [ -d pkg ] || cp -a /root/src/pkg /root/native/pkg; } && rm -rf many big out"
    cmd(clean)
    timed("/root/native", w, 3600)  # untimed: brings the workload's pages back if the host swapped the lab VM out
    cmd(clean)
    return timed("/root/native", w, 3600)


def _sha(name):
    import hashlib
    try:
        return hashlib.sha256(open(os.path.join(HERE, "bin", name), "rb").read()).hexdigest()[:12]
    except Exception:
        return None


BINS = {b: _sha(b) for b in ("b1cfs", "b1crunner", "b1cprobe")}  # as last built and pushed by setup.sh bins


def record(row):
    row = {"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "job": JOB, "bins": BINS, "argv": " ".join(
        [f"{k}='{os.environ[k]}'" for k in ("REPEAT", "WORKLOADS", "PARTS", "SKIP_W1_FILES", "GATE_PSI", "GATE_WAIT") if os.environ.get(k)] + sys.argv[1:]), **row}
    with open(RESULTS, "a") as f:
        f.write(json.dumps(row, sort_keys=True) + "\n")
    brief = {k: row.get(k) for k in ("section", "profile", "variant", "workload", "phase", "secs", "volSecs", "status", "note")}
    if row.get("host"):
        brief["host"] = "load %s memPsi %s swapped %s waited %s" % tuple(row["host"].get(k) for k in ("load1", "memPsi10", "labSwappedMiB", "gateWaitS"))
    d = row.get("daemon") or {}
    if d:
        brief["fuse"] = d.get("fuseRequestsTotal")
        brief["roundTrips"] = {k: v["count"] for k, v in (d.get("runnerRoundTrips") or {}).items()}
        brief["pingP50"] = (d.get("ping") or {}).get("p50Ms")
    say(json.dumps(brief))
    return row


def rows(**match):
    out = []
    if os.path.exists(RESULTS):
        for line in open(RESULTS):
            r = json.loads(line)
            if all(r.get(k) == v for k, v in match.items()):
                out.append(r)
    return out


def baseline(w):
    v = [r["secs"] for r in rows(section="baseline", workload=w) if r["status"] == "OK"]
    return statistics.median(v) if v else None


def cap_for(w, uncapped=False):
    b = baseline(w)
    if b is None:
        raise SystemExit(f"no baseline for {w}: run `b1c.py baseline` first")
    if uncapped:
        return 900
    return max(60, min(900, int(25 * b) + 1))


def timed(directory, w, cap, drain=False):
    """One timed run as a v1 command, timed inside the sandbox, killed at its cap (B1b's method)."""
    tail = "stat /mnt/worktree/.b1c-drain >/dev/null 2>&1; " if drain else ""
    out = cmd(f"s=$(date +%s.%N); timeout -s KILL {cap} bash /opt/b1c/w/{w}.sh {directory}; rc=$?; {tail}"
              f"e=$(date +%s.%N); echo RC $rc SECS $(awk \"BEGIN{{printf \\\"%.3f\\\", $e - $s}}\")", timeout=cap + 300)
    rc = secs = None
    note = []
    for line in out.splitlines():
        if line.startswith("RC "):
            parts = line.split()
            rc, secs = int(parts[1]), float(parts[3])
        else:
            note.append(line)
    status = "OK" if rc == 0 else "CAPPED" if rc == 137 else f"FAILED rc={rc}"
    return {"secs": secs, "status": status, "note": " ".join(note)[:160], "cap": cap}


def runner_side(w):
    if w == "files":
        return vm(f"sudo ls {RUN}/tree/many 2>/dev/null | wc -l").strip() + " of 5000 files on the runner"
    if w == "write":
        return vm(f"sudo stat -c %s {RUN}/tree/big 2>/dev/null || echo 0").strip() + " bytes on the runner"
    return ""


def mounted_run(section, profile, variant, w, phases=("cold",), daemon="", runner="", uncapped=False, extra=None):
    """A fresh mount, then one timed run per phase (cold: the first run after the mount is ready)."""
    clean_tree()
    mount_stop()
    log = mount_start(profile, f"-variant {variant} {daemon}", runner)
    mounted = daemon_stats()
    out = []
    host = gate()
    vol = volume_run(w)
    for phase in phases:
        reset_stats()
        cap = cap_for(w, uncapped)
        r = timed("/mnt/worktree", w, cap, drain=(variant == "W2"))
        row = {"section": section, "profile": profile, "variant": variant, "workload": w, "phase": phase, **r,
               "volSecs": vol["secs"] if vol["status"] == "OK" else None, "host": host, "hostAfter": host_state(),
               "runnerSide": runner_side(w), "daemon": daemon_stats(), "runner": runner_stats(), "pod": pod_memory(),
               "daemonFlags": daemon, "runnerFlags": runner, "treeLoadMs": (mounted.get("tree") or {}).get("loadMs"),
               "treeEntries": (mounted.get("tree") or {}).get("entries"), "memAtMount": mounted.get("memory")}
        if extra:
            row.update(extra)
        out.append(record(row))
    return out


WORKLOADS = [("grep", ("cold", "warm")), ("buildvol", ("cold", "warm")), ("buildmnt", ("cold",)), ("files", ("cold",)),
             ("write", ("cold",))]


def do_baseline(args):
    cmd("mkdir -p /root/native && cd /root/native && [ -d pkg ] || cp -a /root/src/pkg /root/native/pkg")
    for i in range(3):
        for w, _ in WORKLOADS:
            cmd("cd /root/native && rm -rf many big out")
            r = timed("/root/native", w, 3600)
            record({"section": "baseline", "profile": "volume", "variant": "-", "workload": w, "phase": f"run{i + 1}", **r})


def do_d(args):
    """The design at each profile; REPEAT (default 1) fresh mounts per workload, each beside a run on the volume."""
    only = os.environ.get("WORKLOADS", "").split()
    for profile in args:
        for i in range(int(os.environ.get("REPEAT", "1"))):
            for w, phases in WORKLOADS:
                if only and w not in only:
                    continue
                mounted_run("d", profile, "D", w, phases)
    mount_stop()


def do_uncapped(args):
    """The design at a profile with the cap lifted to 900 s, to give misses a figure rather than a bound."""
    for profile in args:
        for w in os.environ.get("WORKLOADS", "files write").split():
            mounted_run("uncapped", profile, "D", w, uncapped=True)
    mount_stop()


def do_elide(args):
    """Coalescing that keeps F6: the SETATTR size=0 gVisor sends after CREATE with O_TRUNC, answered from that CREATE's
    reply. 5,000 files, to completion."""
    for profile in args:
        mounted_run("elide", profile, "D", "files", daemon="-elide-create-trunc", uncapped=True)
    mount_stop()


def do_wb(args):
    """B1c.10: W1 and W2 on the two workloads they touch. They relax F6: the owner's decision, not the design."""
    for profile in args:
        for variant, runner in (("W1", ""), ("W2", ""), ("W2", "-ops-per-s 10000")):
            for w in ("files", "write"):
                if variant == "W1" and w == "files" and os.environ.get("SKIP_W1_FILES"):
                    continue
                mounted_run("wb", profile, variant, w, runner=runner, uncapped=True)
    mount_stop()


def do_cut(args):
    """B1c.10: the link is cut once mid-run; how many requests were answered but not applied."""
    for profile in args:
        for variant in ("D", "W1", "W2"):
            for w, after in (("files", 1.5), ("write", 3.0)):
                clean_tree()
                mount_stop()
                mount_start(profile, f"-variant {variant}", "-ops-per-s 10000" if variant == "W2" else "")
                reset_stats()
                p = subprocess.Popen(cmd_argv(f"timeout -s KILL 40 bash /opt/b1c/w/{w}.sh /mnt/worktree"),
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                time.sleep(after)
                cut = runner_ctl("cut")
                time.sleep(1.0)
                d = daemon_stats()
                try:
                    rs = json.loads(cut[cut.index("{"):])
                except Exception:
                    rs = {"error": cut[:200]}
                wbs = d.get("writeBehind", {})
                answered, applied = wbs.get("answeredMutating"), rs.get("appliedMutating")
                record({"section": "cut", "profile": profile, "variant": variant, "workload": w, "phase": f"cut after {after} s",
                        "secs": after, "status": "CUT",
                        "note": f"answered to the sandbox {answered}; applied on the runner {applied}; "
                                f"answered but not applied {max(0, (answered or 0) - (applied or 0))}; "
                                f"applied but not yet answered {max(0, (applied or 0) - (answered or 0))}",
                        "runnerSide": runner_side(w), "daemon": d, "runner": rs})
                p.kill()
                mount_stop()


def do_tk(args):
    """B1c.1: the requests per opcode in each workload with t_k at 5 s (t_k at 1 s is section d), at profile 0."""
    for profile in args or ["0"]:
        for w, phases in WORKLOADS:
            if w == "buildmnt":
                continue
            mounted_run("tk5", profile, "D", w, phases, daemon="-tk 5s")
    mount_stop()


def do_c(args):
    """B1c.1: what one request the daemon answers from memory costs: lstat and open+read+close per file, through the
    mount (each pass starts past t_k, so each lstat is at least one request) and on the volume; and the clock check
    the staleness figures rest on."""
    clean_tree()
    mount_stop()
    mount_start("0", "-variant D")
    cmd("/opt/b1c/b1cprobe statloop -dir /mnt/worktree/src/apiserver/src -n 2000 -passes 1")  # fetches the contents
    for i in range(3):
        reset_stats()
        out = cmd("/opt/b1c/b1cprobe statloop -dir /mnt/worktree/src/apiserver/src -n 2000 -passes 1")
        record({"section": "c", "profile": "0", "variant": "D", "workload": "2,000 files on the mount, contents already held", "phase": f"pass {i + 1}",
                "secs": None, "status": "OK", "note": out.strip()[:300], "daemon": daemon_stats()})
    out = cmd("/opt/b1c/b1cprobe statloop -dir /usr/local/go/src -n 2000 -passes 3")
    record({"section": "c", "profile": "0", "variant": "-", "workload": "2,000 files on the volume", "phase": "-", "secs": None,
            "status": "OK", "note": out.strip().replace("\n", " | ")[:600]})
    out = cmd("/opt/b1c/b1cprobe clock -dir /mnt/worktree -n 30")
    record({"section": "c", "profile": "0", "variant": "D", "workload": "runner clock against the sandbox's", "phase": "-", "secs": None,
            "status": "OK", "note": out.strip()[:300], "daemon": daemon_stats()})
    mount_stop()


def do_bulk(args):
    """B1c.5: grep and go build, cold and warm, without BULKREAD (one READ per file on a miss)."""
    for profile in args:
        for w in ("grep", "buildvol"):
            mounted_run("nobulk", profile, "D", w, ("cold", "warm"), daemon="-bulk=false")
    mount_stop()


def do_maxwrite(args):
    """B1c.6: the 500 MB write at max_write 128 KiB and 512 KiB (1 MiB is section d)."""
    for profile in args:
        for mw in (131072, 524288):
            mounted_run("maxwrite", profile, "D", "write", daemon=f"-max-write {mw}", uncapped=True, extra={"maxWrite": mw})
    mount_stop()


def do_budget(args):
    """B1c.8: the contents cache's hit rate at the default budget, at half, and at one small enough to evict:
    a grep over the repository's apiserver sources, cold and again."""
    for budget in (128 << 20, 64 << 20, 8 << 20):
        clean_tree()
        mount_stop()
        mount_start("cloud", f"-variant D -contents-budget {budget}")
        for phase in ("cold", "warm"):
            reset_stats()
            out = cmd("s=$(date +%s.%N); grep -rc import /mnt/worktree/src/apiserver/src | wc -l; e=$(date +%s.%N); "
                      "echo SECS $(awk \"BEGIN{printf \\\"%.3f\\\", $e - $s}\")")
            secs = float(out.split("SECS")[1].split()[0]) if "SECS" in out else None
            record({"section": "budget", "profile": "cloud", "variant": "D", "workload": "grep -rc over src/apiserver/src",
                    "phase": phase, "secs": secs, "status": "OK", "note": out.split("SECS")[0].strip()[:80],
                    "budget": budget, "daemon": daemon_stats(), "runner": runner_stats(), "pod": pod_memory()})
    mount_stop()


def _popen_cmd(script):
    return subprocess.Popen(cmd_argv(script), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)


def _lags(mut_log, watch_log, views):
    """Match each change the runner-side writer finished to the sandbox's views of it. `views` maps a way of looking
    (stat, list, read, open) to the name prefix and the number of files its watcher watched. Three lags per change:
    seen: from the change to the first time the view showed it (includes the watcher's polling gap and any wait);
    stale: from the change to the last call that was MADE after it and still answered with the state before it (0 if
      none). This is the staleness: a call made that long after the change had finished on the runner got the old
      answer;
    staleRet: from the change to the last time an old answer CAME BACK, whenever its call was made. A call made before
      the change and held by the daemon can return the old state long after it, and that is not a stale answer."""
    seen = {}
    for line in watch_log.splitlines():
        f = line.split("\t")
        if len(f) == 7:
            seen.setdefault((f[0], f[1], f[2]), []).append((int(f[3]), int(f[4]), int(f[6])))
    out = {}
    for line in mut_log.splitlines():
        f = line.split("\t")
        if len(f) != 4:
            continue
        kind, name, state, t = f[0], f[1], f[2], int(f[3])
        for view, (prefix, n) in views.items():
            if name.rstrip("0123456789") != prefix or int(name[len(prefix):]) >= n:
                continue
            if kind == "modify":
                want = state if view in ("read", "open") else "size=%d" % (7 + int(state[1:]) % 211 + 1) if view == "stat" else None
            elif kind == "create":
                want = "size=4" if view == "stat" else "present" if view in ("list", "open") else None
            else:
                want = "absent" if view in ("stat", "list", "open") else None
            if want is None:
                continue
            ts = [x for x in seen.get((view, name, want), []) if x[0] >= t - 2_000_000]
            o = out.setdefault(f"{kind}, seen by {view}", {"seen": [], "stale": [], "ret": [], "missed": 0})
            if ts:
                first, prev, prev_asked = min(ts)
                o["seen"].append(max(0.0, (first - t) / 1e6))
                o["stale"].append(max(0.0, (prev_asked - t) / 1e6))
                o["ret"].append(max(0.0, (prev - t) / 1e6))
            else:
                o["missed"] += 1
    q = lambda v, p: round(sorted(v)[int((len(v) - 1) * p)], 1)
    res = {}
    for key, v in out.items():
        res[key] = {"n": len(v["seen"]), "missed": v["missed"]}
        if v["seen"]:
            res[key].update({"p50Ms": q(v["seen"], 0.5), "p95Ms": q(v["seen"], 0.95), "maxMs": q(v["seen"], 1),
                             "staleP50Ms": q(v["stale"], 0.5), "staleP95Ms": q(v["stale"], 0.95), "staleMaxMs": q(v["stale"], 1),
                             "staleRetP95Ms": q(v["ret"], 0.95), "staleRetMaxMs": q(v["ret"], 1)})
    return res


def _mutate(args, timeout=300):
    out = vm(f"sudo {RUN}/bin/b1cprobe mutate {args}", timeout=timeout)
    if os.environ.get("B1C_KEEP"):
        open(os.path.join(os.environ["B1C_KEEP"], "mutate.log"), "a").write(out)
    return out


def _watchers(directory, specs, dur, interval="1ms"):
    """One watcher process per way of looking, each on its own files: specs is [(view, prefix, n)]."""
    return [_popen_cmd(f"/opt/b1c/b1cprobe watch -dir {directory} -prefix {prefix} -n {n} -{view} -dur {dur} -interval {interval} 2>&1")
            for view, prefix, n in specs]


def _collect(procs):
    logs = [p.communicate(timeout=300)[0] for p in procs]
    if os.environ.get("B1C_KEEP"):
        for i, l in enumerate(logs):
            open(os.path.join(os.environ["B1C_KEEP"], f"watch{i}.log"), "w").write(l)
    return "\n".join(logs), "; ".join(l.strip().splitlines()[-1][:60] for l in logs if l.strip())


def _span(log):
    ts = [int(x.split("\t")[3]) for x in log.splitlines() if x.count("\t") == 3]
    return round((max(ts) - min(ts)) / 1e6, 1) if ts else None


def do_stale(args):
    """B1c.7: the staleness bound. A writer on the runner's side changes, creates and deletes files, once each and in
    a burst of 10,000, while processes in the sandbox watch: one by stat, one by listing, one by read on descriptors
    it holds, one by open-read-close, each on its own files (an open refreshes what a later stat sees, so a shared
    file would hide stat's worst case). Then the barrier, a forced inotify overflow, and a link stalled for 5 s."""
    only = os.environ.get("PARTS", "once burst barrier overflow stall").split()
    for profile in args:
        clean_tree()
        mount_stop()
        T = f"{RUN}/tree/stale"
        vm(f"sudo mkdir -p {T}/burst {T}/over && cd {T} && for p in st rd op burst/m burst/mr; do for i in $(seq 0 99); do "
           f"echo v000000 | sudo tee $p$i >/dev/null; done; done")
        mount_start(profile, "-variant D")
        S = "/mnt/worktree/stale"
        row = lambda phase, workload, **kw: record({"section": "stale", "profile": profile, "variant": "D", "workload": workload,
                                                    "phase": phase, "secs": None, "status": "OK", "host": host_state(), **kw})

        if "once" in only:
            reset_stats()
            w = _watchers(S, [("stat", "st", 20), ("read", "rd", 20), ("open", "op", 20)], "26s")
            time.sleep(3)
            m = _mutate(f"-dir {T} -op modify -prefix st,rd,op -n 20 -rounds 5 -every 67ms")
            wl, ends = _collect(w)
            row("once", "300 modifies, one every 67 ms", note=ends, daemon=daemon_stats(),
                lags=_lags(m, wl, {"stat": ("st", 20), "read": ("rd", 20), "open": ("op", 20)}))
            reset_stats()
            w = _watchers(S, [("stat", "cs", 50), ("open", "co", 50), ("list", "cl", 50)], "30s")
            time.sleep(3)
            m = _mutate(f"-dir {T} -op create -prefix cs,co,cl -n 50 -every 67ms")
            time.sleep(1.5)
            m += _mutate(f"-dir {T} -op delete -prefix cs,co,cl -n 50 -every 67ms")
            wl, ends = _collect(w)
            row("once", "150 creates, then 150 deletes, one every 67 ms", note=ends, daemon=daemon_stats(),
                lags=_lags(m, wl, {"stat": ("cs", 50), "open": ("co", 50), "list": ("cl", 50)}))

        if "burst" in only:
            reset_stats()
            B = f"{S}/burst"
            w = _watchers(B, [("list", "b", 5000)], "45s", "2ms") + _watchers(
                B, [("stat", "b", 200), ("open", "bo", 200), ("stat", "m", 100), ("read", "mr", 100)], "45s")
            time.sleep(4)
            m = _mutate(f"-dir {T}/burst -op create -prefix b,bo -n 5000")
            time.sleep(5)
            mm = _mutate(f"-dir {T}/burst -op modify -prefix m,mr -n 100 -rounds 50")
            time.sleep(5)
            md = _mutate(f"-dir {T}/burst -op delete -prefix b,bo -n 5000")
            wl, ends = _collect(w)
            # A burst rewrites each file 50 times: only the last version of each is expected to be seen.
            lastmod = {}
            for line in mm.splitlines():
                f = line.split("\t")
                if len(f) == 4:
                    lastmod[f[1]] = line
            # The list watcher and the stat watcher share prefix b; their lines differ by view.
            lags = _lags(m + md, wl, {"list": ("b", 5000), "stat": ("b", 200), "open": ("bo", 200)})
            lags.update({"last of 50 " + k: v for k, v in _lags("\n".join(lastmod.values()), wl, {"stat": ("m", 100), "read": ("mr", 100)}).items()})
            row("burst", "bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes",
                note=f"the writer took {_span(m)} ms to create, {_span(mm)} ms to modify, {_span(md)} ms to delete; {ends}",
                lags=lags, daemon=daemon_stats(), runner=runner_stats())

        if "barrier" in only:
            reset_stats()
            waits, stale = [], 0
            for i in range(12):
                # The sandbox looks at the file (gVisor now holds its attributes for t_k), the runner changes it at once,
                # the barrier runs as it would before a command, and the next command must see the change.
                cmd(f"stat -c %s {S}/st1 >/dev/null")
                size = 20 + i
                vm(f"sudo sh -c 'head -c {size} /dev/zero > {T}/st1'")
                out = runner_ctl("barrier")
                got = cmd(f"stat -c %s {S}/st1").strip()
                try:
                    waits.append(float(out.split()[1]))
                except Exception:
                    pass
                if got != str(size):
                    stale += 1
            waits.sort()
            d = daemon_stats()
            row("barrier", "barrier before a command, 12 rounds: stat in the sandbox, change on the runner, barrier, stat",
                status="OK" if stale == 0 else f"{stale} STALE", daemon=d,
                note=f"the barrier took p50 {waits[len(waits) // 2] if waits else None} ms, max {waits[-1] if waits else None} ms, "
                     f"of which the daemon waited {(d.get('change') or {}).get('barrierWaitMs')} ms in all for gVisor's t_k; "
                     f"{stale} of 12 commands saw the old size after it")

        if "overflow" in only:
            reset_stats()
            w = _watchers(f"{S}/over", [("list", "o", 20000)], "50s", "5ms") + _watchers(S, [("stat", "st", 20), ("open", "op", 20)], "50s")
            time.sleep(4)
            runner_ctl("pause-watch 3000")
            m = _mutate(f"-dir {T}/over -op create -prefix o -n 20000")
            m2 = _mutate(f"-dir {T} -op modify -prefix st,op -n 20")
            wl, ends = _collect(w)
            rs = runner_stats()
            d = daemon_stats()
            row("overflow", "forced inotify overflow: the watcher paused 3 s, 20,000 creates and 40 modifies meanwhile",
                status="OK" if rs.get("inotifyOverflows") else "NO OVERFLOW",
                note=f"overflows {rs.get('inotifyOverflows')}; rescan {rs.get('rescanMs')} ms; the daemon answered by round trips for "
                     f"{(d.get('change') or {}).get('untrustedMs')} ms; {ends}",
                lags={**_lags(m, wl, {"list": ("o", 20000)}), **_lags(m2, wl, {"stat": ("st", 20), "open": ("op", 20)})}, daemon=d, runner=rs)

        if "stall" in only:
            reset_stats()
            w = _watchers(S, [("stat", "st", 20), ("read", "rd", 20), ("open", "op", 20)], "20s")
            time.sleep(4)
            st = runner_ctl("stall 5000")
            time.sleep(1.0)
            m = _mutate(f"-dir {T} -op modify -prefix st,rd,op -n 20")
            wl, ends = _collect(w)
            d = daemon_stats()
            fr = d.get("freshness") or {}
            row("stall", "the link stalled 5 s both ways; 60 files changed on the runner 1 s into it",
                note=f"{st.strip()}; the daemon held {fr.get('waits')} requests, the longest {fr.get('waitMaxMs')} ms; the oldest view it "
                     f"answered from was {fr.get('maxViewAgeMs')} ms old; {ends}",
                lags=_lags(m, wl, {"stat": ("st", 20), "read": ("rd", 20), "open": ("op", 20)}), daemon=d)
    mount_stop()


def do_interfere(args):
    """B1c.9: one stream for bulk and small requests. A cold grep beside a running 500 MB write, and a loop of touch
    beside a cold grep, with prefetch's cap at 8 MiB and at 4 MiB."""
    for profile in args:
        for capmb in (8, 4):
            dflags = f"-variant D -prefetch-cap {capmb << 20}"
            # (a) grep beside the write
            clean_tree()
            mount_stop()
            mount_start(profile, dflags)
            reset_stats()
            bg = _popen_cmd("bash /opt/b1c/w/write.sh /mnt/worktree")
            time.sleep(3)
            r = timed("/mnt/worktree", "grep", 120)
            d = daemon_stats()
            bg.communicate(timeout=300)
            record({"section": "interfere", "profile": profile, "variant": "D", "workload": "grep cold beside a running 500 MB write",
                    "phase": f"prefetch cap {capmb} MiB", **r, "daemon": d})
            # (b) touch loop beside a cold grep over the repository's web sources
            clean_tree()
            mount_stop()
            mount_start(profile, dflags)
            cmd("mkdir -p /mnt/worktree/probe")
            reset_stats()
            alone = cmd("s=$(date +%s.%N); for i in $(seq 40); do touch /mnt/worktree/probe/a$i; done; e=$(date +%s.%N); awk \"BEGIN{printf \\\"%.1f\\\", ($e-$s)*1000/40}\"").strip()
            d0 = daemon_stats()
            reset_stats()
            bg = _popen_cmd("s=$(date +%s.%N); grep -rc import /mnt/worktree/src/web/src | wc -l; e=$(date +%s.%N); awk \"BEGIN{printf \\\"grep %.2f s\\\", $e-$s}\"")
            time.sleep(0.4)
            beside = cmd("s=$(date +%s.%N); for i in $(seq 40); do touch /mnt/worktree/probe/b$i; done; e=$(date +%s.%N); awk \"BEGIN{printf \\\"%.1f\\\", ($e-$s)*1000/40}\"").strip()
            gout = bg.communicate(timeout=600)[0]
            d = daemon_stats()
            record({"section": "interfere", "profile": profile, "variant": "D", "workload": "40 touches beside a cold grep over src/web/src",
                    "phase": f"prefetch cap {capmb} MiB", "secs": None, "status": "OK",
                    "note": f"ms per touch alone {alone}, beside the grep {beside}; {gout.strip()[-60:]}", "daemon": d, "daemonAlone": d0})
    mount_stop()


def do_lean(args):
    """grep at a profile with the request-saving answers B1c.11 probes (ACCESS answered ENOSYS; with t_k 5 s as well):
    what the cold and warm runs cost when gVisor sends fewer requests."""
    for profile in args:
        for flags in ("-access-enosys", "-access-enosys -tk 5s"):
            mounted_run("lean", profile, "D", "grep", ("cold", "warm"), daemon=flags)
    mount_stop()


def do_probes(args):
    """B1c.11: what gVisor does that the plan assumes."""
    only = os.environ.get("PARTS", "overlap bind script keepcache access open all").split()
    if "overlap" in only:
        clean_tree()
        mount_stop()
        mount_start("150ms", "-variant D")
        # Each create is in its own directory: two creates in one directory would wait for each other in any kernel.
        cmd("mkdir -p /mnt/worktree/probe/d1 /mnt/worktree/probe/d2 /mnt/worktree/probe/d3 /mnt/worktree/probe/d4 "
            "/mnt/worktree/probe/d5 /mnt/worktree/probe/d6 /mnt/worktree/probe/d7 /mnt/worktree/probe/d8")
        ms = "e=$(date +%s.%N); awk \"BEGIN{printf \\\"%.0f\\\", ($e-$s)*1000}\""
        reset_stats()
        one = cmd(f"s=$(date +%s.%N); : > /mnt/worktree/probe/d1/one; {ms}").strip()
        two = cmd(f"s=$(date +%s.%N); (: > /mnt/worktree/probe/d1/p) & (: > /mnt/worktree/probe/d2/p) & wait; {ms}").strip()
        eight = cmd(f"s=$(date +%s.%N); for i in 1 2 3 4 5 6 7 8; do (: > /mnt/worktree/probe/d$i/q) & done; wait; {ms}").strip()
        d = daemon_stats()
        record({"section": "probes", "profile": "150ms", "variant": "D", "workload": "do requests from two processes overlap at the daemon",
                "phase": "overlap", "secs": None, "status": "OK",
                "note": f"one create {one} ms; two processes at once {two} ms; eight at once {eight} ms; most requests in the daemon's hands at once: {d.get('maxRequestsAtOnce')}",
                "daemon": d})
    if "bind" in only:
        clean_tree()
        mount_stop()
        mount_start("0", "-variant D")
        cmd("mkdir -p /mnt/worktree/probe/local && echo through-the-mount > /mnt/worktree/probe/local/marker")
        out = px(f"mkdir -p /.orbit/vol/rootfs/var/lib/orbit-mount/local/probe && mount -o bind /.orbit/vol/rootfs/var/lib/orbit-mount/local/probe {FSM}/probe/local 2>&1; echo bind rc $?; grep -c 'probe/local' /proc/mounts")
        out += cmd("cd /mnt/worktree/probe/local && ls -la; cp /opt/b1c/b1cprobe ./p && ./p mmap ./p; echo run rc $?; echo data > f && /opt/b1c/b1cprobe mmap f; "
                   "cp /opt/b1c/b1cprobe /mnt/worktree/probe/onmount && /mnt/worktree/probe/onmount mmap /mnt/worktree/probe/onmount; echo run-on-mount rc $?; /opt/b1c/b1cprobe mmap /mnt/worktree/package.json")
        out += "runner side of probe/local: " + vm(f"sudo ls {RUN}/tree/probe/local")
        out += px(f"umount {FSM}/probe/local 2>&1; echo unbind rc $?; mount -o bind /.orbit/vol/rootfs/var/lib/orbit-mount/local/probe {FSM}/probe/local; "
                  f"umount -l {FSM} 2>&1; echo lazy-unmount-with-bind-attached rc $?; grep -c worktree /proc/mounts")
        record({"section": "probes", "profile": "0", "variant": "D", "workload": "a bind mount over a directory inside the FUSE mount",
                "phase": "bind", "secs": None, "status": "OK", "note": out.replace("\n", " | ")[:1500]})
    if "script" in only:
        clean_tree()
        mount_stop()
        mount_start("0", "-variant D")
        out = cmd("mkdir -p /mnt/worktree/probe && printf '#!/bin/sh\\necho script-ran $0\\n' > /mnt/worktree/probe/s.sh && chmod +x /mnt/worktree/probe/s.sh && /mnt/worktree/probe/s.sh; echo rc $?; "
                  "cd /mnt/worktree/probe && ./s.sh; echo rc $?")
        record({"section": "probes", "profile": "0", "variant": "D", "workload": "a #!/bin/sh script on the mount",
                "phase": "script", "secs": None, "status": "OK", "note": out.replace("\n", " | ")[:400]})
    for part, flag, what in (("keepcache", "-keep-cache", "FOPEN_KEEP_CACHE on every open"), ("access", "-access-enosys", "ACCESS answered ENOSYS"),
                             ("open", "-open-enosys", "OPEN answered ENOSYS"),
                             ("all", "-keep-cache -access-enosys -open-enosys -tk 5s", "all three and t_k 5 s")):
        if part not in only:
            continue
        clean_tree()
        mount_stop()
        mount_start("0", f"-variant D {flag}")
        for phase in ("cold", "warm", "warm again"):
            reset_stats()
            r = timed("/mnt/worktree", "grep", 120)
            record({"section": "probes", "profile": "0", "variant": "D", "workload": f"grep with {what}", "phase": phase, **r,
                    "daemon": daemon_stats(), "daemonFlags": flag})
    mount_stop()


def main():
    if len(sys.argv) < 2 or ("do_" + sys.argv[1]) not in globals():
        raise SystemExit(__doc__)
    # One mount at a time: a second job waits here for the first to finish.
    import fcntl
    lock = open(os.path.join(LOCAL or os.path.join(HERE, "bin"), ".lock"), "w")
    fcntl.flock(lock, fcntl.LOCK_EX)
    say(f"b1c.py {' '.join(sys.argv[1:])} (job {JOB or 'none'})")
    globals()["do_" + sys.argv[1]](sys.argv[2:])


if __name__ == "__main__":
    main()
