#!/usr/bin/env python3
"""SUP-LAB, lab only: the k3s-lab rows of plan §6.11's SUP row, against SUP's daemon (src/sandbox-init, built from
deploy/managed-runner/sandbox-base/Dockerfile) in a gVisor Pod of v1's shape, and RUN's file server
(src/runner-go/mountfs) on the lab VM, driven by mountlab over `kubectl exec ... /.orbit/init ctl mount`.

  python3 sup_lab.py setup                 images (ACCESS answered from the mode, and ENOSYS), namespace, volume, rootfs
  python3 sup_lab.py pod false|true        (re)create Pod sbx on the image with MOUNT_ACCESS_ENOSYS false or true
  python3 sup_lab.py bins                  push mountlab (lab VM) and probe (the sandbox's rootfs)
  python3 sup_lab.py ROW...                mount stale access local reattach stop (stop deletes the Pod: run it last)

Every check prints PASS or FAIL; every row appends one JSON line to results.jsonl. The exit code is 1 if any check
failed. Timings that are compared with each other are all read on the lab VM's clock: the writer runs on the VM and
the watchers in the sandbox, whose gVisor kernel reads the VM's clock.
"""
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "../../../.."))
L = "/mnt/data/managed-runner-lab"
NS = "sup-lab"
SSH = ["ssh", "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR",
       "-i", f"{L}/ssh/id_ed25519", "-p", "16222", "ubuntu@127.0.0.1"]
KUBECTL = [f"{L}/bin/kubectl", "--kubeconfig", f"{L}/kubeconfig.json", "-n", NS]
KIT = os.path.join(HERE, "../b1b-fuse-gvisor/k8s")
RUN = "/srv/sup-lab"        # on the lab VM: mountlab, the served tree, its log and control socket
TREE = f"{RUN}/tree"
S = "/mnt/worktree"         # the mount, as a command in the sandbox sees it
PROBE = "/opt/lab/probe"    # in the sandbox's rootfs
STOP_GRACE = 20.0
RESULTS = os.environ.get("SUP_LAB_RESULTS") or os.path.join(HERE, "results.jsonl")
JOB = os.environ.get("ORBIT_BG_JOB_ID", "")
ENV = ["--env", "PATH=/usr/local/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "--env", "HOME=/root"]
FAILED = []


def say(*a):
    print(time.strftime("%H:%M:%SZ", time.gmtime()), *a, flush=True)


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  ({detail})" if detail else ""), flush=True)
    if not ok:
        FAILED.append(name)
    return {"check": name, "pass": bool(ok), "detail": detail}


def sh(argv, input=None, timeout=None):
    p = subprocess.run(argv, input=input, capture_output=True, timeout=timeout)
    return p.returncode, (p.stdout + p.stderr).decode(errors="replace")


def vm(script, timeout=180):
    return sh(SSH + [script], timeout=timeout)[1]


def K(*args, timeout=300, input=None):
    return sh(KUBECTL + list(args), input=input, timeout=timeout)


def cmd_argv(script):
    """A v1 command: through the supervisor, CAP_SYS_ADMIN dropped, no_new_privs, chrooted to the rootfs."""
    return KUBECTL + ["exec", "-i", "sbx", "--", "/.orbit/init", "ctl", "run", "--cwd", "/root"] + ENV + ["--", "bash", "-c", script]


def cmd(script, timeout=600):
    """Its output, with the ctl framing's control characters taken out (stdout records are framed)."""
    out = sh(cmd_argv(script), timeout=timeout)[1]
    return "".join(c for c in out if c in "\n\t" or ord(c) >= 32)


def status():
    rc, out = K("exec", "sbx", "--", "/.orbit/init", "ctl", "status", timeout=60)
    try:
        return json.loads(out)
    except Exception:
        return {"error": out[:300]}


def record(row, checks, **kw):
    sha = sh(["git", "-C", REPO, "rev-parse", "HEAD"])[1].strip()
    line = {"row": row, "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "sha": sha, "job": JOB,
            "checks": checks, **kw}
    with open(RESULTS, "a") as f:
        f.write(json.dumps(line) + "\n")


def lab_facts():
    return {"runsc": vm("sudo /usr/local/bin/runsc --version 2>&1 | head -1").strip(),
            "image": K("get", "pod", "sbx", "-o", "jsonpath={.spec.containers[0].image} {.spec.runtimeClassName}")[1].strip()}


# ---------------------------------------------------------------- setup


def do_setup(_):
    for enosys in ("false", "true"):
        p = subprocess.run(["docker", "build", "-q", "-f", "deploy/managed-runner/sandbox-base/Dockerfile",
                            "--build-arg", f"MOUNT_ACCESS_ENOSYS={enosys}", "-t", f"sup-lab-base:access-{enosys}", "."],
                           cwd=REPO, capture_output=True, text=True, timeout=1800)
        say(f"image access-{enosys}:", p.stdout.strip(), p.stderr.strip()[-300:])
        if p.returncode:
            raise SystemExit("docker build failed")
        save = subprocess.Popen(["docker", "save", f"sup-lab-base:access-{enosys}"], stdout=subprocess.PIPE)
        imp = subprocess.run(SSH + ["sudo k3s ctr -n k8s.io images import --all-platforms -"], stdin=save.stdout,
                             capture_output=True, text=True, timeout=600)
        save.wait()
        say("imported:", imp.stdout.strip()[-200:], imp.stderr.strip()[-200:])
    base = open(os.path.join(KIT, "base.yaml")).read().replace("b1b-spike", NS)
    say(K("apply", "-f", "-", input=base.encode())[1].strip())
    K("delete", "pod", "sbx", "loader", "--ignore-not-found", "--wait=true")
    loader = open(os.path.join(KIT, "loader.yaml")).read().replace("b1b-spike", NS)
    say(K("apply", "-f", "-", input=loader.encode())[1].strip())
    say(K("wait", "--for=condition=Ready", "pod/loader", "--timeout=300s")[1].strip())
    # The rootfs: B1b's golang image from the lab's containerd, as B1b and B1c used it.
    # A fresh mount point each time: ctr frees a removed mount's name lazily, so remounting the same path fails.
    mnt = f"/tmp/sup-lab-rootfs-{int(time.time())}"
    tar = subprocess.Popen(SSH + [f"sudo mkdir -p {mnt} && sudo k3s ctr -n k8s.io images mount "
                                  f"docker.io/library/golang:b1b-1.26.11 {mnt} >/dev/null && "
                                  f"sudo tar -C {mnt} -cf - . ; sudo k3s ctr -n k8s.io images unmount --rm {mnt} >/dev/null; sudo rmdir {mnt}"],
                           stdout=subprocess.PIPE)
    x = subprocess.run(KUBECTL + ["exec", "-i", "loader", "--", "sh", "-c",
                                  "rm -rf /.orbit/vol/rootfs && mkdir -p /.orbit/vol/rootfs && tar -xf - -C /.orbit/vol/rootfs && "
                                  "mkdir -p /.orbit/vol/rootfs/opt/lab /.orbit/vol/rootfs/mnt/worktree && rm -f /.orbit/vol/*.json"],
                       stdin=tar.stdout, capture_output=True, text=True, timeout=900)
    tar.wait()
    say("rootfs:", x.returncode, x.stderr[-300:])
    if x.returncode:
        raise SystemExit("the rootfs did not load")
    K("delete", "pod", "loader", "--wait=true")


def do_pod(args):
    enosys = args[0] if args else "false"
    vm(f"sudo sh -c 'test -S {RUN}/ctl.sock && {RUN}/bin/mountlab ctl {RUN}/ctl.sock unmount; pkill -x mountlab; true'")
    K("delete", "pod", "sbx", "--ignore-not-found", "--wait=true", timeout=180)
    run = open(os.path.join(KIT, "run.yaml")).read().replace("b1b-spike", NS).replace("MEMORY", "2Gi") \
        .replace("docker.io/library/b1b-base:1", f"docker.io/library/sup-lab-base:access-{enosys}")
    say(K("apply", "-f", "-", input=run.encode())[1].strip())
    say(K("wait", "--for=condition=Ready", "pod/sbx", "--timeout=300s")[1].strip())
    for _ in range(90):
        if status().get("state") == "confined":
            break
        time.sleep(2)
    st = status()
    say("pod sbx:", st.get("state"), "mounts:", st.get("mounts"), lab_facts())
    if st.get("state") != "confined":
        raise SystemExit("the sandbox did not reach confined")


def do_bins(_):
    """Pushes prebuilt static binaries from SUP_LAB_BIN (default ./bin). mountlab links RUN's orbit/mountfs, which
    is not on this branch yet: build both in a tree that has it (README.md)."""
    b = os.environ.get("SUP_LAB_BIN") or os.path.join(HERE, "bin")
    for name in ("mountlab", "probe"):
        with open(os.path.join(b, name), "rb") as f:
            sh(SSH + [f"sudo mkdir -p {RUN}/bin && sudo sh -c 'cat > {RUN}/bin/{name}.new && chmod 755 {RUN}/bin/{name}.new "
                      f"&& mv {RUN}/bin/{name}.new {RUN}/bin/{name}'"], input=f.read())
    with open(os.path.join(b, "probe"), "rb") as f:
        # The Pod's own root is scratch (only /.orbit/init): write through a command, chrooted to the rootfs.
        sh(cmd_argv(f"mkdir -p /opt/lab && cat > {PROBE}.new && chmod 755 {PROBE}.new && mv {PROBE}.new {PROBE}"), input=f.read())
    say("bins:", sh(["sha256sum", os.path.join(b, "mountlab"), os.path.join(b, "probe")])[1].strip(),
        "| in the sandbox:", cmd(f"sha256sum {PROBE}").strip())


# ---------------------------------------------------------------- the mount


def mount_stop():
    out = vm(f"sudo sh -c 'test -S {RUN}/ctl.sock && {RUN}/bin/mountlab ctl {RUN}/ctl.sock unmount; sleep 0.5; pkill -x mountlab; true'")
    for _ in range(40):
        if not status().get("mounts"):
            return out
        time.sleep(0.5)
    raise SystemExit("a mount is still recorded after unmount: " + json.dumps(status().get("mounts")))


def mount_start(extra=""):
    mount_stop()
    vm(f"sudo sh -c 'rm -f {RUN}/serve.log; cd {RUN} && nohup bin/mountlab serve -root {TREE} -ctl {RUN}/ctl.sock {extra} "
       f"> {RUN}/serve.log 2>&1 &'")
    t0 = time.time()
    while time.time() - t0 < 120:
        log = vm(f"sudo cat {RUN}/serve.log")
        if '"mounted"' in log:
            return log
        if "fatal" in log or "mount ended" in log:
            break
        time.sleep(1)
    raise SystemExit("the mount did not come up:\n" + vm(f"sudo tail -20 {RUN}/serve.log"))


def runner_ctl(c, timeout=120):
    out = vm(f"sudo {RUN}/bin/mountlab ctl {RUN}/ctl.sock {c}", timeout=timeout)
    try:
        return json.loads(out)
    except Exception:
        return {"raw": out[:300]}


def fresh_tree():
    vm(f"sudo sh -c 'rm -rf {TREE} && mkdir -p {TREE} && cd {TREE} && git init -q . && echo hello > a.txt && mkdir -p sub && echo b > sub/b'")


# ---------------------------------------------------------------- rows


def do_mount(_):
    """A mount: read and write through it from a v1 command, both ways, and status.mounts."""
    fresh_tree()
    log = mount_start()
    checks = []
    st = status()
    m = (st.get("mounts") or [{}])[0]
    checks.append(check("mount: status.mounts shows one live read-write mount", len(st.get("mounts") or []) == 1 and m.get("state") == "live" and m.get("mode") == "read-write", json.dumps(m)))
    checks.append(check("mount: a live mount leaves commandsRunning at 0", st.get("commandsRunning") == 0))
    out = cmd(f"cat {S}/a.txt; echo created > {S}/new.txt; echo more >> {S}/a.txt; mv {S}/sub/b {S}/sub/b2; "
              f"echo gone > {S}/del.txt; rm {S}/del.txt; ls {S}/.git 2>&1; grep -c . {S}/a.txt")
    checks.append(check("mount: the sandbox reads the runner's file", out.startswith("hello"), out.strip()[:200]))
    checks.append(check("mount: .git is not shown", "No such file or directory" in out))
    files = vm(f"sudo sh -c 'cd {TREE} && cat new.txt; cat a.txt; ls sub; ls del.txt 2>&1'")
    checks.append(check("mount: created, changed, renamed and deleted files appear on the runner",
                        "created" in files and "hello\nmore" in files and "b2" in files and "No such file" in files, files.strip()))
    vm(f"sudo sh -c 'echo from-runner > {TREE}/r.txt; echo changed > {TREE}/a.txt; rm {TREE}/sub/b2'")
    time.sleep(2.0)
    out = cmd(f"cat {S}/r.txt {S}/a.txt; ls {S}/sub")
    checks.append(check("mount: changes on the runner are seen in the sandbox after 2 s", "from-runner\nchanged" in out and "b2" not in out, out.strip()))
    mount_stop()
    st = status()
    checks.append(check("mount: unmount leaves no record and no mount", not st.get("mounts") and f" {S}" not in cmd("cat /proc/self/mounts")))
    record("mount", checks, serveLog=log[-500:], facts=lab_facts())


def _lags(mut_log, watch_log, views):
    """B1c's matching (b1c.py _lags): for each change the runner-side writer finished, seen = change to the first
    answer showing it; stale = change to the last call MADE after it that still got the old answer (the staleness)."""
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
            o = out.setdefault(f"{kind}, seen by {view}", {"seen": [], "stale": [], "missed": 0})
            if ts:
                first, prev, prev_asked = min(ts)
                o["seen"].append(max(0.0, (first - t) / 1e6))
                o["stale"].append(max(0.0, (prev_asked - t) / 1e6))
            else:
                o["missed"] += 1
    q = lambda v, p: round(sorted(v)[int((len(v) - 1) * p)], 1)
    return {k: {"n": len(v["seen"]), "missed": v["missed"],
                **({"seenP50Ms": q(v["seen"], .5), "seenMaxMs": q(v["seen"], 1), "staleP95Ms": q(v["stale"], .95),
                    "staleMaxMs": q(v["stale"], 1)} if v["seen"] else {})} for k, v in out.items()}


def _mutate(args, timeout=600):
    return vm(f"sudo {RUN}/bin/probe mutate {args}", timeout=timeout)


def _watchers(directory, specs, dur, interval="1ms"):
    return [subprocess.Popen(cmd_argv(f"{PROBE} watch -dir {directory} -prefix {p} -n {n} -{view} -dur {dur} -interval {interval} 2>&1"),
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT) for view, p, n in specs]


def _collect(procs):
    logs = ["".join(c for c in p.communicate(timeout=600)[0].decode(errors="replace") if c in "\n\t" or ord(c) >= 32) for p in procs]
    ends = [l.strip().splitlines()[-1] for l in logs if l.strip()]
    longest = 0.0
    for e in ends:
        if "longest call" in e:
            longest = max(longest, float(e.split("longest call")[1].split()[0]))
    return "\n".join(logs), ends, longest


def _bound_checks(name, lags, limit_ms=2000.0):
    out = []
    worst = max((v.get("staleMaxMs", 0) for v in lags.values()), default=None)
    missed = sum(v["missed"] for v in lags.values())
    out.append(check(f"{name}: every change was seen by every way of looking", missed == 0 and all(v["n"] for v in lags.values()), f"missed {missed}"))
    out.append(check(f"{name}: staleness at most 2 s", worst is not None and worst <= limit_ms, f"worst {worst} ms over {sum(v['n'] for v in lags.values())} observations"))
    return out


def do_stale(_):
    """TestMountStalenessBound: staleness at most 2 s by stat, listing, read and open, for single changes and a
    burst of 10,000; an answer waits at most 2 s under the burst; no stale answer across a stalled link; the compound
    worst case."""
    fresh_tree()
    T = f"{TREE}/stale"
    vm(f"sudo sh -c 'mkdir -p {T}/burst && cd {T} && for p in st rd op cs1 burst/m burst/mr; do for i in $(seq 0 99); do "
       f"echo v000000 > $p$i; done; done; rm -f {T}/cs1*'")
    mount_start()
    D = f"{S}/stale"
    checks, rows = [], {}
    clock = cmd(f"{PROBE} clock -dir {S} -n 20")
    rows["clock"] = clock.strip()

    # Single changes: 300 modifies one every 67 ms, watched by stat, read and open on separate files.
    w = _watchers(D, [("stat", "st", 20), ("read", "rd", 20), ("open", "op", 20)], "28s")
    time.sleep(4)
    m = _mutate(f"-dir {T} -op modify -prefix st,rd,op -n 20 -rounds 5 -every 67ms")
    wl, ends, longest = _collect(w)
    lags = _lags(m, wl, {"stat": ("st", 20), "read": ("rd", 20), "open": ("op", 20)})
    rows["once-modify"] = {"lags": lags, "ends": ends}
    checks += _bound_checks("stale, 300 single modifies", lags)
    # Single creates and deletes, watched by stat, open and listing.
    w = _watchers(D, [("stat", "cs", 50), ("open", "co", 50), ("list", "cl", 50)], "32s")
    time.sleep(4)
    m = _mutate(f"-dir {T} -op create -prefix cs,co,cl -n 50 -every 67ms")
    time.sleep(1.5)
    m += _mutate(f"-dir {T} -op delete -prefix cs,co,cl -n 50 -every 67ms")
    wl, ends, longest = _collect(w)
    lags = _lags(m, wl, {"stat": ("cs", 50), "open": ("co", 50), "list": ("cl", 50)})
    rows["once-create-delete"] = {"lags": lags, "ends": ends}
    checks += _bound_checks("stale, 150 creates then 150 deletes", lags)

    # The burst: 10,000 creates, 10,000 modifies of 200 files (the last of 50 versions each), 10,000 deletes.
    B = f"{D}/burst"
    w = _watchers(B, [("list", "b", 5000)], "60s", "2ms") + _watchers(
        B, [("stat", "b", 200), ("open", "bo", 200), ("stat", "m", 100), ("read", "mr", 100)], "60s")
    time.sleep(5)
    mc = _mutate(f"-dir {T}/burst -op create -prefix b,bo -n 5000")
    time.sleep(5)
    mm = _mutate(f"-dir {T}/burst -op modify -prefix m,mr -n 100 -rounds 50")
    time.sleep(5)
    md = _mutate(f"-dir {T}/burst -op delete -prefix b,bo -n 5000")
    wl, ends, longest = _collect(w)
    lastmod = {}
    for line in mm.splitlines():
        f = line.split("\t")
        if len(f) == 4:
            lastmod[f[1]] = line
    lags = _lags(mc + md, wl, {"list": ("b", 5000), "stat": ("b", 200), "open": ("bo", 200)})
    lags.update({"last of 50 " + k: v for k, v in _lags("\n".join(lastmod.values()), wl, {"stat": ("m", 100), "read": ("mr", 100)}).items()})
    counts = {k: sum(1 for l in s.splitlines() if l.count("\t") == 3) for k, s in (("creates", mc), ("modifies", mm), ("deletes", md))}
    rows["burst"] = {"lags": lags, "ends": ends, "writer": counts, "longestCallMs": longest}
    checks.append(check("stale, burst: the writer made 10,000 creates, 10,000 modifies and 10,000 deletes",
                        counts == {"creates": 10000, "modifies": 10000, "deletes": 10000}, json.dumps(counts)))
    checks += _bound_checks("stale, burst of 10,000", lags)
    checks.append(check("stale, burst: no answer waited more than 2 s", 0 < longest <= 2000.0, f"longest single call {longest} ms"))

    # A stalled link: the runner's link holds both ways for 5 s while files change; no answer may be stale past the
    # bound (answers wait instead), and the changes arrive once the link is back.
    w = _watchers(D, [("stat", "st", 20), ("open", "op", 20)], "20s")
    time.sleep(4)
    runner_ctl("stall")
    m = _mutate(f"-dir {T} -op modify -prefix st,op -n 20 -every 50ms")
    time.sleep(max(0.0, 5 - 2.0))
    runner_ctl("unstall")
    wl, ends, longest = _collect(w)
    lags = _lags(m, wl, {"stat": ("st", 20), "open": ("op", 20)})
    rows["stall"] = {"lags": lags, "ends": ends, "longestCallMs": longest}
    checks += _bound_checks("stale, across a 5 s stalled link", lags, limit_ms=2000.0)

    # The compound worst case, built on purpose: the sandbox's kernel has just cached the file's attributes (a stat
    # returned through the daemon a moment before), and the runner changes it right after; 40 rounds, each at a
    # different phase of the 250 ms freshness PING. The next stats must show the change within the bound.
    comp, stale = [], []
    for i in range(40):
        size = 30 + i
        p = subprocess.Popen(cmd_argv(f"stat -c %s {D}/st1 >/dev/null; {PROBE} watch -dir {D} -prefix st -n 2 -stat -dur 3s -interval 1ms"),
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        time.sleep(0.6 + (i % 8) * 0.031)
        t = vm(f"sudo sh -c 'head -c {size} /dev/zero > {T}/st1; date +%s%N'").strip().splitlines()[-1]
        out = p.communicate(timeout=60)[0].decode(errors="replace")
        # The line of the transition: when the new size came back, and when the last old answer was asked for.
        hit = [l.split("\t") for l in out.splitlines() if l.startswith("stat\tst1\tsize=%d\t" % size)]
        if hit and t.isdigit():
            comp.append(max(0.0, (int(hit[0][3]) - int(t)) / 1e6))
            stale.append(max(0.0, (int(hit[0][6]) - int(t)) / 1e6))
    seen_ms = comp
    rows["compound"] = {"rounds": len(comp), "seenMs": comp, "staleMs": stale}
    checks.append(check("stale, compound worst case: 40 changes made right after the kernel cached the attributes, each seen",
                        len(seen_ms) == 40, f"{len(seen_ms)} of 40; seen max {max(seen_ms) if seen_ms else None} ms"))
    checks.append(check("stale, compound worst case: staleness at most 2 s",
                        len(stale) == 40 and max(stale) <= 2000.0, f"max {max(stale) if stale else None} ms, p50 {sorted(stale)[len(stale) // 2] if stale else None} ms"))
    mount_stop()
    record("TestMountStalenessBound", checks, results=rows, facts=lab_facts())


def do_access(args):
    """TestMountAccessWithoutDaemon (§6.3.4): the daemon answers the first ACCESS with ENOSYS (image access-true);
    then access(2) must still give EACCES for X_OK on a file without an exec bit, EROFS for W_OK on a read-only
    mount, and 0 where the daemon's own answer would be 0. Run on the Pod built with MOUNT_ACCESS_ENOSYS=true."""
    image = lab_facts()["image"]
    checks = [check("access: the Pod runs the image built with MOUNT_ACCESS_ENOSYS=true", "access-true" in image, image)]
    fresh_tree()
    vm(f"sudo sh -c 'cd {TREE} && echo x > noexec && chmod 644 noexec && printf \"#!/bin/sh\\necho ran\\n\" > exec.sh && chmod 755 exec.sh'")
    got = {}
    for mode in ("rw", "ro"):
        mount_start("-ro" if mode == "ro" else "")
        # The very first ACCESS of the mount is X_OK on the file without an exec bit: the one the daemon answers ENOSYS.
        out = cmd(f"{PROBE} access {S}/noexec x; {PROBE} access {S}/exec.sh x; {PROBE} access {S}/noexec x; "
                  f"{PROBE} access {S}/noexec w; {PROBE} access {S}/a.txt r; {PROBE} access {S} w; test -x {S}/noexec; echo test-x=$?")
        got[mode] = out.strip()
        say(mode, out.strip())
        mount_stop()
    rw, ro = got["rw"].splitlines(), got["ro"].splitlines()
    exp = lambda lines, i, want: len(lines) > i and lines[i].split(": ", 1)[-1].startswith(want)
    for mode, lines in (("rw", rw), ("ro", ro)):
        checks.append(check(f"access ({mode}): X_OK on a file without an exec bit is EACCES, first call and again",
                            exp(lines, 0, "EACCES") and exp(lines, 2, "EACCES"), f"{lines[0] if lines else ''} / {lines[2] if len(lines) > 2 else ''}"))
        checks.append(check(f"access ({mode}): X_OK on an executable file is 0", exp(lines, 1, "ok"), lines[1] if len(lines) > 1 else ""))
        checks.append(check(f"access ({mode}): R_OK is 0", exp(lines, 4, "ok"), lines[4] if len(lines) > 4 else ""))
        checks.append(check(f"access ({mode}): test -x agrees", any(l == "test-x=1" for l in lines)))
    checks.append(check("access (rw): W_OK is 0 on a read-write mount", exp(rw, 3, "ok") and exp(rw, 5, "ok"), f"{rw[3] if len(rw) > 3 else ''} / {rw[5] if len(rw) > 5 else ''}"))
    checks.append(check("access (ro): W_OK is EROFS on a read-only mount", exp(ro, 3, "EROFS") and exp(ro, 5, "EROFS"), f"{ro[3] if len(ro) > 3 else ''} / {ro[5] if len(ro) > 5 else ''}"))
    ok = all(c["pass"] for c in checks)
    decision = "ENOSYS: every case holds when the daemon answers ACCESS with ENOSYS" if ok else "the cached mode: a case failed with ENOSYS"
    say("ACCESS decision:", decision)
    record("TestMountAccessWithoutDaemon", checks, outputs=got, decision=decision, facts=lab_facts())


def do_access_cached(_):
    """The same cases on the image with MOUNT_ACCESS_ENOSYS=false (the daemon answers ACCESS from the cached mode)."""
    image = lab_facts()["image"]
    checks = [check("access-cached: the Pod runs the image built with MOUNT_ACCESS_ENOSYS=false", "access-false" in image, image)]
    fresh_tree()
    vm(f"sudo sh -c 'cd {TREE} && echo x > noexec && chmod 644 noexec && printf \"#!/bin/sh\\necho ran\\n\" > exec.sh && chmod 755 exec.sh'")
    got = {}
    for mode in ("rw", "ro"):
        mount_start("-ro" if mode == "ro" else "")
        got[mode] = cmd(f"{PROBE} access {S}/noexec x; {PROBE} access {S}/exec.sh x; {PROBE} access {S}/noexec w").strip()
        mount_stop()
    rw, ro = got["rw"].splitlines(), got["ro"].splitlines()
    checks.append(check("access-cached: EACCES, 0, 0 on rw", len(rw) == 3 and "EACCES" in rw[0] and rw[1].endswith("ok") and rw[2].endswith("ok"), " / ".join(rw)))
    checks.append(check("access-cached: EACCES, 0, EROFS on ro", len(ro) == 3 and "EACCES" in ro[0] and ro[1].endswith("ok") and "EROFS" in ro[2], " / ".join(ro)))
    record("access-cached", checks, outputs=got, facts=lab_facts())


def do_local(_):
    """A binary run from a local directory: bound under the worktree's key, run from there; the same binary on the
    mount fails (gVisor answers mmap of a FUSE file with ENOSYS); the local directory never reaches the runner."""
    fresh_tree()
    mount_start("-local localbin")
    out = cmd(f"ls -la {S}/localbin; cp /usr/local/go/bin/gofmt {S}/localbin/gofmt && echo 'package p' | {S}/localbin/gofmt; echo local-rc=$?; "
              f"cp /usr/local/go/bin/gofmt {S}/gofmt-on-mount; echo 'package p' | {S}/gofmt-on-mount; echo mount-rc=$?; "
              f"echo '#!/bin/sh' > {S}/s.sh; echo 'echo script-ran' >> {S}/s.sh; chmod +x {S}/s.sh; {S}/s.sh")
    runner = vm(f"sudo sh -c 'ls -la {TREE}; ls {TREE}/localbin 2>&1'")
    checks = [check("local: a binary copied into the local directory runs", "local-rc=0" in out, out.strip()[-400:]),
              check("local: the same binary on the mount does not run", "mount-rc=0" not in out and "mount-rc=" in out),
              check("local: a #!/bin/sh script on the mount runs", "script-ran" in out),
              check("local: the local directory's contents never reach the runner", "gofmt-on-mount" in runner and "localbin/gofmt" not in runner and "gofmt\n" not in runner.split("localbin")[-1], runner.strip()[-300:])]
    mount_stop()
    record("local", checks, output=out[-1500:], runner=runner[-800:], facts=lab_facts())


def do_reattach(_):
    """A reattach after the exec stream ends: a writer appends numbered lines across two cuts of the exec stream;
    every line is applied exactly once, no write fails, and the mount keeps serving."""
    fresh_tree()
    mount_start()
    n = 300
    w = subprocess.Popen(cmd_argv(f"for i in $(seq 1 {n}); do echo line$i >> {S}/app.log || echo FAIL$i; sleep 0.02; done; echo writer-done"),
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    time.sleep(2)
    runner_ctl("cut")
    time.sleep(3)
    runner_ctl("cut")
    out = w.communicate(timeout=300)[0].decode(errors="replace")
    log = vm(f"sudo cat {RUN}/serve.log")
    lines = vm(f"sudo cat {TREE}/app.log").split()
    re_ms = [float(l.split("reattached in ")[1].split()[0]) for l in log.splitlines() if "reattached in" in l]
    checks = [check("reattach: the exec stream was cut twice and the runner attached again each time", len(re_ms) == 2, f"reattached in {re_ms} ms"),
              check("reattach: no write failed", "FAIL" not in out and "writer-done" in out, out.strip()[-300:]),
              check(f"reattach: all {n} lines on the runner, each exactly once, in order", lines == [f"line{i}" for i in range(1, n + 1)], f"{len(lines)} lines, {len(set(lines))} distinct"),
              check("reattach: the mount serves after the reattach", cmd(f"cat {S}/a.txt").strip() == "hello")]
    st = status()
    checks.append(check("reattach: status still shows the mount live", (st.get("mounts") or [{}])[0].get("state") == "live"))
    mount_stop()
    record("reattach", checks, serveLog=log[-1500:], facts=lab_facts())


def do_stop(_):
    """A stop with a stalled backend: the link stalled, a writer blocked on the mount writing twice the Pod's
    memory, then the Pod stopped (SIGTERM to PID 1, as a sandbox stop does); it must finish within stopGrace (20 s),
    with no OOM kill. This deletes the Pod."""
    fresh_tree()
    mount_start()
    runner_ctl("stall")
    w = subprocess.Popen(cmd_argv(f"dd if=/dev/zero of={S}/big bs=1M count=4096 2>&1; echo dd-rc=$?"), stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    time.sleep(5)
    blocked = w.poll() is None
    # A new process in the sandbox (ctl status is one) may itself wait on the stalled mount: record whether it answers.
    t1 = time.time()
    try:
        st = status()
    except subprocess.TimeoutExpired:
        st = {"timedOut": True}
    statusSecs = time.time() - t1
    say("ctl status during the stall:", json.dumps(st)[:300], f"after {statusSecs:.1f} s")
    stacks = vm("sudo sh -c 'C=$(k3s crictl ps --name sbx -q | head -1); P=$(k3s crictl inspect $C | grep -m1 sandboxID | cut -d\\\" -f4); "
                "runsc --root=/run/containerd/runsc/k8s.io debug --stacks $P 2>&1 | head -c 2000000 > /srv/sup-lab/stall-stacks.txt; wc -l /srv/sup-lab/stall-stacks.txt'")
    say("sentry stacks during the stall:", stacks.strip())
    uid = K("get", "pod", "sbx", "-o", "jsonpath={.metadata.uid}")[1].strip()
    t0 = time.time()
    rc, out = K("delete", "pod", "sbx", "--wait=true", "--timeout=120s", timeout=180)
    secs = time.time() - t0
    try:
        w.communicate(timeout=30)
    except Exception:
        w.kill()
    events = K("get", "events", "--field-selector", f"involvedObject.uid={uid}", "-o", "custom-columns=T:.lastTimestamp,R:.reason,M:.message")[1]
    oom = "OOM" in events
    vm(f"sudo sh -c 'test -S {RUN}/ctl.sock && {RUN}/bin/mountlab ctl {RUN}/ctl.sock unstall; pkill -x mountlab; true'")
    checks = [check("stop: a writer was blocked on the stalled mount when the stop began", blocked, f"ctl status {json.dumps(st)[:120]} after {statusSecs:.1f} s"),
              check("stop: the Pod was gone within stopGrace (20 s) of the stop", rc == 0 and secs <= STOP_GRACE, f"{secs:.1f} s; {out.strip()[:200]}"),
              check("stop: no OOM kill", not oom, events.strip()[-500:])]
    record("stop", checks, stopSeconds=round(secs, 2), statusDuringStall=st, statusSeconds=round(statusSecs, 1), events=events[-1500:])


ROWS = {"setup": do_setup, "pod": do_pod, "bins": do_bins, "mount": do_mount, "stale": do_stale, "access": do_access,
        "access-cached": do_access_cached, "local": do_local, "reattach": do_reattach, "stop": do_stop}

if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] not in ROWS:
        raise SystemExit(__doc__)
    if sys.argv[1] in ("setup", "pod", "bins"):
        ROWS[sys.argv[1]](sys.argv[2:])
    else:
        for row in sys.argv[1:]:
            say(f"== {row}")
            ROWS[row]([])
    say("FAILED:", FAILED) if FAILED else say("all checks passed")
    sys.exit(1 if FAILED else 0)
