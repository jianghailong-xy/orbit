#!/usr/bin/env python3
"""Sandbox worktree mount benchmark (fuse-optimization plan §5).

One command, in an Orbit Cloud sandbox that has the session's worktree mounted read-write:

    python3 /mnt/worktree/scripts/mount-bench/bench.py [--sizes 500,5000] [--repeat 3] [--skip GROUP,...]

Every workload runs on the mount (scratch in /mnt/worktree/tmp/mount-bench, which git ignores) and
on the sandbox's own disk (/work/mount-bench), and the report puts the two side by side. Around
each mount workload it reads the mount daemon's latency totals (`@orbit-mount-stats`, see
src/sandbox-init/mount_stats.go) and attributes the workload's time to local handling, freshness
wait, room wait and waiting for the runner.

The runner's half of the breakdown (queueing, disk, and so transit) is in the runner's log when the
mount ends ("mount stats: {...}", src/runner-go/mountfs/stats.go). Merge it in on the runner host:

    python3 scripts/mount-bench/bench.py report tmp/mount-bench/out/results.json --runner runner-stats.json

A run whose sandbox could not reach the stats socket can take the daemon's totals from outside, as
`/.orbit/init ctl mount-stats` prints them, taken before and after the run:

    python3 scripts/mount-bench/bench.py report results.json --daemon-before before.json --daemon after.json \
        --runner runner-stats.json

Row 15 (freshness) needs scripts/mount-bench/runner-probe.py running on the runner host. Rows the
sandbox cannot run (18, the tc degradation curve; the loaded condition) are listed as not run.
"""
import argparse
import hashlib
import json
import os
import platform
import shutil
import signal
import socket
import statistics
import subprocess
import sys
import tarfile
import threading
import time

STATS_SOCKET = "\0orbit-mount-stats"
MIB = 1 << 20
GROUPS = ["files", "data", "tree", "dirs", "archive", "rename", "parallel", "ryow", "mixed", "builds",
          "fresh", "git"]
# Cold trees: each is read for the first time by exactly one cold row, so no row warms another's.
COLD = {"tar": "src/web/src", "grep": "src/apiserver/src", "cp": "src/runner-go",
        "mixed-grep": "src/android", "mixed-read": "src/macos"}


# ---------------------------------------------------------------- the daemon's totals

def daemon_stats():
    """The mount daemon's totals, or None when this sandbox's daemon has no stats socket."""
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(5)
            s.connect(STATS_SOCKET)
            data = b""
            while True:
                chunk = s.recv(1 << 16)
                if not chunk:
                    break
                data += chunk
        return json.loads(data)
    except (OSError, ValueError):
        return None


def fsyncs_answered(stats):
    return ((stats or {}).get("fuse") or {}).get("FSYNC", {}).get("count", 0)


def await_fsync(before, limit=600):
    """gVisor sends a FUSE fsync without waiting for its answer, so fsync(2) returns before the daemon has
    answered it. Wait until the daemon has answered one more FSYNC than in before; False when it did not."""
    end = time.monotonic() + limit
    while time.monotonic() < end:
        s = daemon_stats()
        if s is None:
            return False
        if fsyncs_answered(s) > fsyncs_answered(before):
            return True
        time.sleep(0.01)
    return False


def await_journal(limit=600):
    """Wait until the daemon's write-behind journal is empty, as a command's end does before its exit is
    reported. False when it already was, or when this daemon keeps no journal."""
    end = time.monotonic() + limit
    waited = False
    while time.monotonic() < end:
        s = daemon_stats()
        if not s or not s.get("journalOps"):
            return waited
        waited = True
        time.sleep(0.005)
    return waited


FUSE_FIELDS = ["count", "totalNs", "localNs", "freshNs", "roomNs", "runnerNs"]
RPC_FIELDS = ["count", "prefetch", "rttNs"]
COUNTERS = ["pongCount", "pongLapses", "pongNs", "cacheHits", "cacheMisses", "readsNotKept", "readsDropped",
            "bulkRequests", "bulkNames", "bytesUp", "bytesDown"]


def stats_delta(a, b):
    """b minus a, without histograms. None when either side is missing."""
    if a is None or b is None:
        return None
    out = {"fuse": {}, "runner": {}}
    for key, fields in (("fuse", FUSE_FIELDS), ("runner", RPC_FIELDS)):
        for op, t in b.get(key, {}).items():
            prev = a.get(key, {}).get(op, {})
            d = {f: t.get(f, 0) - prev.get(f, 0) for f in fields}
            if d["count"]:
                out[key][op] = d
    for c in COUNTERS:
        out[c] = b.get(c, 0) - a.get(c, 0)
    return out


# ---------------------------------------------------------------- running things

def sh(cmd, cwd=None, env=None, check=False, timeout=None):
    """Run a bash command; returns (exit code, the end of its output)."""
    e = dict(os.environ)
    if env:
        e.update(env)
    try:
        p = subprocess.run(["bash", "-c", cmd], cwd=cwd, env=e, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                           timeout=timeout)
        out = p.stdout.decode("utf-8", "replace")
        rc = p.returncode
    except subprocess.TimeoutExpired as ex:
        out = (ex.stdout or b"").decode("utf-8", "replace") + f"\n(timed out after {timeout} s)"
        rc = 124
    if check and rc != 0:
        raise RuntimeError(f"{cmd!r} exited {rc}: {out[-2000:]}")
    return rc, out[-4000:]


def q(path):
    return "'" + path.replace("'", "'\\''") + "'"


def tree_size(path):
    files = size = 0
    for d, _, names in os.walk(path):
        for n in names:
            try:
                size += os.lstat(os.path.join(d, n)).st_size
                files += 1
            except OSError:
                pass
    return files, size


class Bench:
    def __init__(self, args):
        self.args = args
        self.mount = args.mount
        self.repo_local = os.path.join(args.local, "repo")  # local copies of the trees rows need
        self.scratch = {"mount": os.path.join(args.mount, "tmp", "mount-bench", f"run-{os.getpid()}"),
                        "local": os.path.join(args.local, f"run-{os.getpid()}")}
        self.samples = []
        self.order = []
        self.notes = {}
        self.not_run = {}
        self.stats_ok = None
        self.t0 = time.monotonic()

    # A row: fn(base) runs the workload against the side's directory; setup and cleanup are not timed.
    def row(self, name, side, fn, rep=0, note=None):
        base = self.scratch[side]
        before = daemon_stats() if side == "mount" else None
        wall = time.time()  # to line the row up with traces taken beside it (rig.sh)
        start = time.monotonic()
        rc, extra = 0, None
        try:
            r = fn(base)
            if isinstance(r, tuple):
                rc, extra = r
            elif isinstance(r, int):
                rc = r
        except Exception as ex:  # a failed workload is a result, not the end of the run
            rc, extra = -1, f"{type(ex).__name__}: {ex}"
        seconds = time.monotonic() - start
        exited = None
        if side == "mount" and await_journal():
            exited, seconds = seconds, time.monotonic() - start
            self.notes["write-behind"] = ("A mount row ends when the daemon's write-behind journal is empty, as a "
                                          "command's end waits for before its exit is reported; a sample's exited "
                                          "is when its workload returned.")
        after = daemon_stats() if side == "mount" else None
        sample = {"row": name, "side": side, "rep": rep, "seconds": round(seconds, 4), "rc": rc,
                  "stats": stats_delta(before, after), "t0": round(wall, 3), "t1": round(wall + seconds, 3)}
        if exited is not None:
            sample["exited"] = round(exited, 4)
        if extra:
            sample["note"] = str(extra)[-600:]
        if note:
            sample["note"] = note
        self.samples.append(sample)
        self.order.append(f"{name} [{side}]")
        status = "" if rc == 0 else f"  (exit {rc})"
        drained = "" if exited is None else f"  (exited {exited:.3f}s)"
        print(f"{name:<44} {side:<5} {seconds:10.3f}s{status}{drained}", flush=True)
        return sample

    def both(self, name, fn, rep=0, sides=("mount", "local")):
        for side in sides:
            self.row(name, side, fn, rep)

    # ------------------------------------------------------------ setup

    def setup(self):
        for side in ("mount", "local"):
            shutil.rmtree(self.scratch[side], ignore_errors=True)
            os.makedirs(self.scratch[side])
        os.makedirs(self.repo_local, exist_ok=True)
        payloads = os.path.join(self.args.local, "payloads")
        os.makedirs(payloads, exist_ok=True)
        self.payloads = payloads
        # Incompressible and compressible payloads, made once on the local disk.
        rand = os.path.join(payloads, "random-500M")
        if not os.path.exists(rand) or os.path.getsize(rand) != 500 * MIB:
            sh(f"head -c {500 * MIB} /dev/urandom > {q(rand)}", check=True)
        text = os.path.join(payloads, "text-100M")
        if not os.path.exists(text) or os.path.getsize(text) != 100 * MIB:
            with open(text, "wb") as out:
                chunk = b""
                # Go source from a tree no cold row reads, so making the payload warms none of them.
                for d, _, names in os.walk(os.path.join(self.mount, "src", "sandbox-init")):
                    for n in sorted(names):
                        if n.endswith(".go"):
                            with open(os.path.join(d, n), "rb") as f:
                                chunk += f.read()
                    if len(chunk) > 2 * MIB:
                        break
                written = 0
                while written < 100 * MIB:
                    part = chunk[: 100 * MIB - written]
                    out.write(part)
                    written += len(part)
        with open(os.path.join(payloads, "4k"), "wb") as f:
            f.write(os.urandom(4096))
        self.tools = {}
        for tool in ("rsync", "git", "go", "npm", "node", "tar", "grep"):
            self.tools[tool] = shutil.which(tool) is not None
        if not self.tools["rsync"] and not self.args.no_install:
            sh("(apt-get update -qq && apt-get install -y -qq rsync) >/dev/null 2>&1")
            self.tools["rsync"] = shutil.which("rsync") is not None

    def local_copy(self, rel):
        """A local copy of a worktree tree, made after the tree's cold row (reading it warms the mount)."""
        dst = os.path.join(self.repo_local, rel)
        if not os.path.exists(dst):
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            sh(f"cp -a {q(os.path.join(self.mount, rel))} {q(dst)}", check=True)
        return dst

    def tree(self, side, rel):
        return os.path.join(self.mount, rel) if side == "mount" else self.local_copy(rel)

    # ------------------------------------------------------------ rows 1 to 4: small files

    def files(self):
        four_k = os.path.join(self.payloads, "4k")
        for n in self.args.sizes:
            for rep in range(self.args.repeat):
                for side in ("mount", "local"):
                    d = lambda base: os.path.join(base, f"files-{n}")
                    for kind in ("loop", "one"):
                        target = os.path.join(self.scratch[side], f"files-{n}-{kind}")
                        shutil.rmtree(target, ignore_errors=True)
                        os.makedirs(target)
                        if kind == "loop":
                            fn = lambda base, t=target: sh(f"cd {q(t)} && for i in $(seq {n}); do head -c 4096 {q(four_k)} > f$i; done")[0]
                            self.row(f"1. create {n} x 4 KiB (a process per file)", side, fn, rep)
                        else:
                            fn = lambda base, t=target: self.create_one(t, n, four_k)
                            self.row(f"1. create {n} x 4 KiB (one process)", side, fn, rep)
                    target = os.path.join(self.scratch[side], f"files-{n}-one")
                    self.row(f"2. ls -l {n} files", side, lambda base, t=target: sh(f"ls -l {q(t)} > /dev/null")[0], rep)
                    self.row(f"3. read {n} files right after create", side, lambda base, t=target: sh(f"cat {q(t)}/* > /dev/null")[0], rep)
                    time.sleep(1)
                    self.row(f"3. read {n} files again after 1 s", side, lambda base, t=target: sh(f"cat {q(t)}/* > /dev/null")[0], rep)
                    for kind in ("one", "loop"):
                        t = os.path.join(self.scratch[side], f"files-{n}-{kind}")
                        label = "4. rm -r" if kind == "one" else None
                        if label:
                            self.row(f"4. rm -r {n} files", side, lambda base, t=t: sh(f"rm -r {q(t)}")[0], rep)
                        else:
                            shutil.rmtree(t, ignore_errors=True)

    @staticmethod
    def create_one(target, n, four_k):
        with open(four_k, "rb") as f:
            data = f.read()
        for i in range(1, n + 1):
            with open(os.path.join(target, f"f{i}"), "wb") as f:
                f.write(data)
        return 0

    # ------------------------------------------------------------ rows 5 and 6: large data

    def write_synced(self, src, big, mib, side):
        """dd with conv=fsync. On the mount, the row ends only when the daemon has answered the fsync: under
        write-behind that is when the writes are on the runner, while dd itself returns before."""
        before = daemon_stats() if side == "mount" else None
        start = time.monotonic()
        rc = sh(f"dd if={q(src)} of={q(big)} bs=1M count={mib} conv=fsync status=none")[0]
        if before is None:
            return rc
        returned = time.monotonic() - start
        if not await_fsync(before):
            return rc, f"dd returned after {returned:.3f} s; the daemon's answer to its fsync was not seen"
        return rc, f"dd returned after {returned:.3f} s; the daemon answered its fsync {time.monotonic() - start - returned:.3f} s later"

    def data(self):
        rand = os.path.join(self.payloads, "random-500M")
        text = os.path.join(self.payloads, "text-100M")
        self.notes["5. fsync"] = ("gVisor does not wait for the answer to a FUSE fsync, so dd returns before the daemon "
                                  "has answered it. A mount row ends when the daemon has answered the fsync; each "
                                  "sample's note says when dd itself returned.")
        for rep in range(self.args.repeat):
            for side in ("mount", "local"):
                base = self.scratch[side]
                big = os.path.join(base, "big")
                for label, src, mib in (("100 MiB random", rand, 100), ("500 MiB random", rand, 500), ("100 MiB text", text, 100)):
                    fn = lambda b, src=src, mib=mib, side=side: self.write_synced(src, big, mib, side)
                    self.row(f"5. write {label} (dd bs=1M, fsync)", side, fn, rep)
                    if label != "100 MiB random":
                        os.unlink(big)
                        continue
                    for bs in ("1M", "128k", "4k"):
                        self.row(f"6. re-read 100 MiB (dd bs={bs})", side,
                                 lambda b, bs=bs: sh(f"dd if={q(big)} of=/dev/null bs={bs} status=none")[0], rep)
                    os.unlink(big)

    # ------------------------------------------------------------ row 7: an existing tree

    def tree_rows(self):
        tar_tree, grep_tree, cp_tree = COLD["tar"], COLD["grep"], COLD["cp"]
        for rel in (tar_tree, grep_tree, cp_tree):
            self.notes[f"tree {rel}"] = "%d files, %d bytes" % tree_size(os.path.join(self.mount, rel))
        m = self.mount
        # Cold rows first, each on its own tree; then the warm rows; then the local copies.
        self.row(f"7. find {tar_tree}", "mount", lambda b: sh(f"find {q(os.path.join(m, tar_tree))} > /dev/null")[0])
        self.row(f"7. tar cf - . piped to cat (cold) {tar_tree}", "mount", lambda b: sh(f"cd {q(os.path.join(m, tar_tree))} && tar cf - . | cat > /dev/null")[0])
        self.row(f"7. tar cf - . piped to cat (warm) {tar_tree}", "mount", lambda b: sh(f"cd {q(os.path.join(m, tar_tree))} && tar cf - . | cat > /dev/null")[0])
        self.row(f"7. grep -r (cold) {grep_tree}", "mount", lambda b: sh(f"grep -r zzqqxxnotthere {q(os.path.join(m, grep_tree))}; true")[0])
        self.row(f"7. grep -r (warm) {grep_tree}", "mount", lambda b: sh(f"grep -r zzqqxxnotthere {q(os.path.join(m, grep_tree))}; true")[0])
        cp_dst = os.path.join(self.args.local, "cp-cold")
        shutil.rmtree(cp_dst, ignore_errors=True)
        self.row(f"7. cp -a to local (cold) {cp_tree}", "mount", lambda b: sh(f"cp -a {q(os.path.join(m, cp_tree))} {q(cp_dst)}")[0])
        shutil.rmtree(cp_dst, ignore_errors=True)
        self.row(f"7. cp -a to local (warm) {cp_tree}", "mount", lambda b: sh(f"cp -a {q(os.path.join(m, cp_tree))} {q(cp_dst)}")[0])
        shutil.rmtree(cp_dst, ignore_errors=True)
        for rel in (tar_tree, grep_tree, cp_tree):
            self.local_copy(rel)
        lt, lg, lc = (os.path.join(self.repo_local, r) for r in (tar_tree, grep_tree, cp_tree))
        self.row(f"7. find {tar_tree}", "local", lambda b: sh(f"find {q(lt)} > /dev/null")[0])
        for temp in ("cold", "warm"):
            self.row(f"7. tar cf - . piped to cat ({temp}) {tar_tree}", "local", lambda b: sh(f"cd {q(lt)} && tar cf - . | cat > /dev/null")[0])
        for temp in ("cold", "warm"):
            self.row(f"7. grep -r ({temp}) {grep_tree}", "local", lambda b: sh(f"grep -r zzqqxxnotthere {q(lg)}; true")[0])
        for temp in ("cold", "warm"):
            self.row(f"7. cp -a to local ({temp}) {cp_tree}", "local", lambda b: sh(f"cp -a {q(lc)} {q(cp_dst)}")[0])
            shutil.rmtree(cp_dst, ignore_errors=True)
        self.notes["7. local cold"] = ("The sandbox cannot drop its page cache, and the local copies were just made: "
                                       "the local \"cold\" rows are warm.")

    # ------------------------------------------------------------ row 8: directories and links

    def dirs(self):
        for rep in range(self.args.repeat):
            for side in ("mount", "local"):
                base = self.scratch[side]
                nested = os.path.join(base, "nested")
                flat = os.path.join(base, "flat")
                links = os.path.join(base, "links")
                chains = " ".join(q(os.path.join(nested, f"c{c}", *[f"d{i}" for i in range(1, 10)])) for c in range(100))
                self.row("8. mkdir -p 1,000 nested (100 chains x 10)", side, lambda b: sh(f"for p in {chains}; do mkdir -p \"$p\"; done")[0], rep)
                os.makedirs(flat)
                self.row("8. mkdir 1,000 flat (one process)", side, lambda b: sh(f"cd {q(flat)} && mkdir $(seq -f d%g 1000)")[0], rep)
                os.makedirs(links)
                self.row("8. 500 symlinks (one process)", side, lambda b: [os.symlink(f"target{i}", os.path.join(links, f"l{i}")) for i in range(500)] and 0, rep)
                for d in (nested, flat, links):
                    shutil.rmtree(d, ignore_errors=True)

    # ------------------------------------------------------------ row 9: archives, rsync, rewrite

    def archive(self):
        src = self.local_copy(COLD["grep"])
        archive = os.path.join(self.args.local, "source-2000.tar")
        if not os.path.exists(archive):
            names = []
            for d, _, files in os.walk(src):
                for n in sorted(files):
                    names.append(os.path.relpath(os.path.join(d, n), src))
            with tarfile.open(archive, "w") as t:
                for n in sorted(names)[:2000]:
                    t.add(os.path.join(src, n), arcname=n)
        rsync_src = self.local_copy(COLD["tar"])
        for rep in range(self.args.repeat):
            for side in ("mount", "local"):
                base = self.scratch[side]
                x = os.path.join(base, "untar")
                os.makedirs(x)
                self.row("9. tar xf 2,000-file source archive", side, lambda b: sh(f"tar xf {q(archive)} --no-same-owner -C {q(x)}")[0], rep)
                files = sorted(os.path.join(d, n) for d, _, ns in os.walk(x) for n in ns)[:500]
                self.row("9. rewrite 500 files (O_TRUNC, write, close)", side, lambda b: self.rewrite(files), rep)
                shutil.rmtree(x, ignore_errors=True)
                r = os.path.join(base, "rsync")
                if self.tools.get("rsync"):
                    self.row("9. rsync -a local -> target (1,542 files)", side, lambda b: sh(f"rsync -a {q(rsync_src)}/ {q(r)}/")[0], rep)
                else:
                    self.not_run["9. rsync -a"] = "rsync is not installed in the sandbox image and could not be installed"
                shutil.rmtree(r, ignore_errors=True)
        self.notes["9. tar xf"] = ("--no-same-owner, as a user's tar does: tar running as root otherwise chowns "
                                   "every file, which the mount refuses (EPERM), so it exits 2.")

    @staticmethod
    def rewrite(files):
        data = b"// rewritten by the mount benchmark\n" * 100
        for p in files:
            fd = os.open(p, os.O_WRONLY | os.O_TRUNC)
            os.write(fd, data)
            os.close(fd)
        return 0

    # ------------------------------------------------------------ row 10: rename, sed -i

    def rename(self):
        four_k = os.path.join(self.payloads, "4k")
        for rep in range(self.args.repeat):
            for side in ("mount", "local"):
                d = os.path.join(self.scratch[side], "rename")
                os.makedirs(d)
                self.create_one(d, 500, four_k)
                self.row("10. rename 500 files (one process)", side,
                         lambda b: [os.rename(os.path.join(d, f"f{i}"), os.path.join(d, f"g{i}")) for i in range(1, 501)] and 0, rep)
                shutil.rmtree(d, ignore_errors=True)
                s = os.path.join(self.scratch[side], "sed")
                os.makedirs(s)
                for i in range(200):
                    with open(os.path.join(s, f"t{i}.txt"), "w") as f:
                        f.write("alpha beta gamma\n" * 50)
                self.row("10. sed -i on 200 files", side, lambda b: sh(f"cd {q(s)} && sed -i s/beta/BETA/ t*.txt")[0], rep)
                shutil.rmtree(s, ignore_errors=True)

    # ------------------------------------------------------------ row 11: parallel creates

    def parallel(self):
        four_k = os.path.join(self.payloads, "4k")
        code = ("import os,sys\nd,n,src=sys.argv[1],int(sys.argv[2]),sys.argv[3]\nb=open(src,'rb').read()\n"
                "for i in range(n):\n  f=open(os.path.join(d,'f%d'%i),'wb');f.write(b);f.close()\n")
        for rep in range(self.args.repeat):
            for side in ("mount", "local"):
                base = os.path.join(self.scratch[side], "parallel")
                dirs = [os.path.join(base, f"p{i}") for i in range(8)]
                for d in dirs:
                    os.makedirs(d)

                def run(b, dirs=dirs):
                    procs = [subprocess.Popen([sys.executable, "-c", code, d, "250", four_k]) for d in dirs]
                    return max(p.wait() for p in procs)
                self.row("11. parallel creates, 8 processes x 250", side, run, rep)
                shutil.rmtree(base, ignore_errors=True)

    # ------------------------------------------------------------ row 12: read-your-own-write

    def ryow(self):
        for rep in range(self.args.repeat):
            for side in ("mount", "local"):
                p = os.path.join(self.scratch[side], "ryow")

                def run(b):
                    data = os.urandom(MIB)
                    with open(p, "wb") as f:
                        f.write(data)
                    for _ in range(100):
                        with open(p, "rb") as f:
                            if f.read() != data:
                                return 1, "read back other bytes"
                    return 0
                self.row("12. write 1 MiB, read it back 100 times", side, run, rep)
                os.unlink(p)

    # ------------------------------------------------------------ row 13: mixed

    def mixed(self):
        rand = os.path.join(self.payloads, "random-500M")
        for side in ("mount", "local"):
            base = self.scratch[side]
            big = os.path.join(base, "mixed-big")
            grep_tree = self.tree(side, COLD["mixed-grep"])
            read_tree = self.tree(side, COLD["mixed-read"])

            def grep_beside_write(b):
                w = subprocess.Popen(["dd", f"if={rand}", f"of={big}", "bs=1M", "conv=fsync", "status=none"])
                t = time.monotonic()
                rc, _ = sh(f"grep -r zzqqxxnotthere {q(grep_tree)}; true")
                grep_s = time.monotonic() - t
                w.wait()
                return rc, f"grep took {grep_s:.3f} s; the 500 MiB write {time.monotonic() - t:.3f} s"
            self.row(f"13. cold grep -r {COLD['mixed-grep']} beside a 500 MiB write", side, grep_beside_write)
            os.unlink(big)
            touch_dir = os.path.join(base, "touch")
            os.makedirs(touch_dir)

            def read_beside_touch(b):
                stop = threading.Event()
                touched = [0]

                def toucher():
                    while not stop.is_set():
                        with open(os.path.join(touch_dir, "t"), "a"):
                            os.utime(os.path.join(touch_dir, "t"))
                        touched[0] += 1
                        time.sleep(0.01)
                th = threading.Thread(target=toucher)
                th.start()
                try:
                    rc, _ = sh(f"cd {q(read_tree)} && tar cf - . | cat > /dev/null")
                finally:
                    stop.set()
                    th.join()
                return rc, f"{touched[0]} touches during the read"
            self.row(f"13. cold tar read {COLD['mixed-read']} beside a touch loop", side, read_beside_touch)
            shutil.rmtree(touch_dir, ignore_errors=True)

    # ------------------------------------------------------------ row 14: builds

    def builds(self):
        m, local = self.mount, os.path.join(self.args.local, "build-repo")
        if not os.path.exists(local):
            os.makedirs(local)
            # What the web and Go builds read: the workspace manifests and tsconfig, shared, web, runner-go, and
            # what web imports from outside its tree (apiserver sources, contracts, docs; not docs' evidence or mocks).
            sh(f"cd {q(m)} && cp -a package.json package-lock.json tsconfig.base.json contracts {q(local)}/ && "
               f"mkdir -p {q(local)}/src/apiserver && cp -a src/apiserver/package.json src/apiserver/tsconfig.json "
               f"src/apiserver/src {q(local)}/src/apiserver/ && cp -a src/shared src/web src/runner-go {q(local)}/src/ && "
               f"tar cf - --exclude=docs/evidence --exclude=docs/mocks docs | tar xf - -C {q(local)}",
               check=True)
        for d in (local,):
            for nm in ("node_modules", "src/web/node_modules", "src/shared/node_modules", "src/web/dist", "src/shared/dist"):
                shutil.rmtree(os.path.join(d, nm), ignore_errors=True)
        created = [p for p in ("src/web/dist", "src/shared/dist") if not os.path.exists(os.path.join(m, p))]
        npm = "npm ci --no-audit --no-fund --workspace @orbit/shared --workspace @orbit/web --include-workspace-root"
        steps = [
            ("14. npm ci (web, shared; node_modules local)", npm, 1800),
            ("14. npm run build, shared then web (outputs in the tree)",
             "npm run build -w @orbit/shared && npm run build -w @orbit/web", 1800),
            ("14. vite build (outputs on the local disk)",
             "cd src/web && npx vite build --outDir /work/mount-bench/vite-out --emptyOutDir", 1800),
            ("14. tsc --noEmit (web)", "cd src/web && npx tsc --noEmit -p tsconfig.json", 1800),
            ("14. go build ./... (runner-go)", "cd src/runner-go && go build ./...", 1800),
            ("14. go test -run '^$' ./... (runner-go: compile every test)", "cd src/runner-go && go test -count=1 -run '^$' ./... > /dev/null", 3600),
        ]
        if not (self.tools.get("npm") and self.tools.get("go")):
            self.not_run["14. builds"] = "npm or go is missing in the sandbox image"
            return
        for name, cmd, timeout in steps:
            for side, root in (("mount", m), ("local", local)):
                self.row(name, side, lambda b, cmd=cmd, root=root, timeout=timeout: sh(cmd, cwd=root, timeout=timeout))
        shutil.rmtree("/work/mount-bench/vite-out", ignore_errors=True)
        for p in created:
            shutil.rmtree(os.path.join(m, p), ignore_errors=True)
        self.notes["14. go test"] = ("go test -run '^$' compiles and links every test binary from the tree; running "
                                     "the tests is CPU work that is the same on both sides.")
        self.notes["14. node_modules"] = ("node_modules is a mountLocal directory on the mount side, so npm ci reads "
                                          "the manifests through the mount and writes to the sandbox's disk.")

    # ------------------------------------------------------------ row 15: freshness

    def fresh(self):
        probe = os.path.join(self.mount, "tmp", "mount-bench", "probe")
        os.makedirs(probe, exist_ok=True)
        request, answer = os.path.join(probe, "request"), os.path.join(probe, "answer")

        def ask(nonce, wait):
            with open(request, "w") as f:
                f.write(nonce)
            written = time.monotonic()  # the write returned: the runner has the request (F6)
            deadline = written + wait
            while time.monotonic() < deadline:
                try:
                    with open(answer) as f:
                        if f.read().strip() == nonce:
                            return time.monotonic() - written
                except OSError:
                    pass
                time.sleep(0.002)
            return None

        run = f"{os.getpid()}-{int(time.time())}"
        if ask(f"{run}-hello", 20) is None:
            self.not_run["15. freshness"] = ("no answer from scripts/mount-bench/runner-probe.py: start it on the "
                                             "runner host, in the worktree, before the run")
            return
        big = os.path.join(self.scratch["mount"], "fresh-big")
        sh(f"head -c {64 * MIB} {q(os.path.join(self.payloads, 'random-500M'))} > {q(big)}", check=True)
        for label, busy in (("idle", False), ("beside a bulk read", True)):
            stop = threading.Event()
            reader = None
            if busy:
                def loop():
                    while not stop.is_set():
                        sh(f"cat {q(big)} > /dev/null")
                reader = threading.Thread(target=loop)
                reader.start()
                time.sleep(0.5)

            def probes(b, label=label):
                seen = []
                for i in range(self.args.fresh_probes):
                    s = ask(f"{run}-{label[:4]}-{i}", 30)
                    if s is None:
                        return 1, f"probe {i} not seen within 30 s; seen: {seen}"
                    seen.append(round(s * 1000, 1))
                    time.sleep(0.2)
                return 0, "ms: " + " ".join(map(str, seen)) + f"; median {statistics.median(seen):.1f} ms"
            try:
                self.row(f"15. runner change visible to cat ({label}, {self.args.fresh_probes} probes)", "mount", probes)
            finally:
                stop.set()
                if reader:
                    reader.join()
        with open(request, "w") as f:
            f.write("stop")
        os.unlink(big)

    # ------------------------------------------------------------ row 16: git

    def git(self):
        for env, label in (({}, "plain"), ({"GIT_DISCOVERY_ACROSS_FILESYSTEM": "1"}, "GIT_DISCOVERY_ACROSS_FILESYSTEM=1")):
            def run(b, env=env):
                rc, out = sh("git status --short | head -5", cwd=self.mount, env=env)
                rc2, _ = sh("git status --short > /dev/null 2>&1", cwd=self.mount, env=env)
                first = out.strip().splitlines()[0] if out.strip() else "no output"
                return rc2, f"exit {rc2} (a failure is expected: the mount hides .git): {first}"
            s = self.row(f"16. git status in /mnt/worktree ({label})", "mount", run)
            s["expectedFailure"] = True
        lt = os.path.join(self.args.local, "git-local")
        if not os.path.exists(os.path.join(lt, ".git")):
            shutil.rmtree(lt, ignore_errors=True)
            sh(f"cp -a {q(self.local_copy(COLD['tar']))} {q(lt)} && cd {q(lt)} && git init -q && git add -A && "
               "git -c user.name=bench -c user.email=bench@example.invalid commit -qm tree", check=True)
        self.row(f"16. git status, a local repository of {COLD['tar']}", "local", lambda b: sh("git status --short > /dev/null", cwd=lt)[0])

    # ------------------------------------------------------------ the run

    def run(self):
        print(f"mount benchmark: mount {self.mount}, local {self.args.local}", flush=True)
        first = daemon_stats()
        self.stats_ok = first is not None
        if not self.stats_ok:
            print("mount benchmark: the mount daemon serves no stats (it predates phase 0); times only", flush=True)
        self.setup()
        groups = [g for g in GROUPS if g not in self.args.skip]
        # The tree's cold rows go first, before anything reads those trees.
        for g in ["tree", "mixed"] + [g for g in groups if g not in ("tree", "mixed")]:
            if g not in groups:
                continue
            print(f"--- {g}", flush=True)
            try:
                getattr(self, {"tree": "tree_rows"}.get(g, g))()
            except Exception as ex:  # setup or cleanup failed: keep the rows so far, go on with the next group
                self.notes[f"group {g} stopped"] = f"{type(ex).__name__}: {ex}"[-600:]
                print(f"--- {g} stopped: {type(ex).__name__}: {ex}", flush=True)
        last = daemon_stats()
        for side in ("mount", "local"):
            shutil.rmtree(self.scratch[side], ignore_errors=True)
        return {
            "meta": self.meta(first),
            "order": self.order,
            "samples": self.samples,
            "notes": self.notes,
            "notRun": {**self.not_run, **{f"skipped: {g}": "--skip" for g in self.args.skip}, **NOT_RUN},
            "daemonFirst": first,
            "daemonLast": last,
            "seconds": round(time.monotonic() - self.t0, 1),
        }

    def meta(self, first):
        def read(p):
            try:
                with open(p) as f:
                    return f.read().strip()
            except OSError:
                return None
        with open(__file__, "rb") as f:
            kit = hashlib.sha256(f.read()).hexdigest()[:16]
        mounts = [ln for ln in (read("/proc/mounts") or "").splitlines() if " /mnt/worktree " in ln]
        return {"started": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - (time.monotonic() - self.t0))),
                "kernel": platform.release(), "cpus": os.cpu_count(), "memoryMax": read("/sys/fs/cgroup/memory.max"),
                "mount": mounts[0] if mounts else None, "sizes": self.args.sizes, "repeat": self.args.repeat,
                "skip": self.args.skip, "kitSha256": kit, "tools": self.tools,
                "daemonMemoryLimit": (first or {}).get("memoryLimitBytes"),
                "treeLoadMs": (first or {}).get("treeLoadMs"), "treeEntries": (first or {}).get("treeEntries")}


NOT_RUN = {
    "18. degradation curve (tc at 20, 10, 5, 2, 1 MB/s)": "needs tc on the runner host's link; not runnable from the sandbox",
    "loaded condition (stress-ng on the runner host, drop_caches)": "needs the runner host; this run is the idle condition",
    "17. mount start without node_modules excluded": "one mount per run; the mount's own start is in the header",
}


# ---------------------------------------------------------------- the report

def hist_pct(hist, p):
    """The upper bound, in ms, of the bucket that holds the p-th percentile."""
    total = sum(hist)
    if not total:
        return None
    need, seen = total * p, 0
    for i, n in enumerate(hist):
        seen += n
        if seen >= need:
            return (2 ** (i + 1)) / 1000.0
    return None


def fmt_s(v):
    if v is None:
        return "-"
    return f"{v:.3f}" if v < 100 else f"{v:.1f}"


def ms(ns):
    return ns / 1e6


def runner_means(runner):
    """Per runner op: mean queue, work and out-queue time (ns) from the runner's log line."""
    out = {}
    for op, t in (runner or {}).get("ops", {}).items():
        c = t.get("count", 0)
        if c:
            out[op] = {k: t.get(k, 0) / c for k in ("queueNs", "workNs", "outNs")}
    return out


def split_runner(delta, means):
    """A row's runner wait split into transit, runner queueing and runner disk, from its daemon round
    trips and the run's per-op runner means. Returns seconds, or None without the runner's numbers."""
    if not delta or not means:
        return None
    rtt = queue = work = 0.0
    for op, t in delta["runner"].items():
        m = means.get(op)
        rtt += t["rttNs"]
        if m:
            queue += t["count"] * (m["queueNs"] + m["outNs"])
            work += t["count"] * m["workNs"]
    waited = sum(t["runnerNs"] for t in delta["fuse"].values())
    if rtt <= 0:
        return {"transit": 0.0, "queue": 0.0, "disk": 0.0}
    scale = waited / rtt  # prefetch and overlap: the callers waited for a share of the round trips
    transit = max(rtt - queue - work, 0)
    return {"transit": transit * scale / 1e9, "queue": queue * scale / 1e9, "disk": work * scale / 1e9}


def load_json(path):
    """The one JSON object in a file: a stats line from a log, or `ctl mount-stats` output. None for no path."""
    if not path:
        return None
    with open(path) as f:
        text = f.read()
    return json.loads(text[text.index("{"):text.rindex("}") + 1])


def report(results, runner=None, daemon=None, daemon_before=None):
    if daemon is not None:  # totals taken outside the sandbox's run replace the run's own
        results = dict(results, daemonLast=daemon, daemonFirst=daemon_before)
        results["meta"] = dict(results["meta"])
        for key, field in (("daemonMemoryLimit", "memoryLimitBytes"), ("treeLoadMs", "treeLoadMs"), ("treeEntries", "treeEntries")):
            if results["meta"].get(key) is None:
                results["meta"][key] = daemon.get(field)
    lines = []
    w = lines.append
    meta = results["meta"]
    means = runner_means(runner)
    w("# Sandbox worktree mount benchmark")
    w("")
    w(f"- Started {meta['started']}, {results['seconds']} s in all. Kernel {meta['kernel']}, {meta['cpus']} CPU, "
      f"memory.max {meta['memoryMax']}, kit {meta['kitSha256']}.")
    w(f"- Mount: `{meta['mount']}`. Daemon memory limit {meta.get('daemonMemoryLimit')}; mount start (OPEN to tree "
      f"loaded, row 17): {meta.get('treeLoadMs')} ms for {meta.get('treeEntries')} entries.")
    w(f"- Sizes {meta['sizes']}, repeats {meta['repeat']}; skipped groups {meta['skip'] or 'none'}. Condition: idle.")
    w(f"- Runner's numbers: {'merged from the runner log of mount ' + runner.get('mountId', '?') if runner else 'not merged (transit, runner queueing and runner disk need the runner log; see bench.py report)'}.")
    w("")
    w("## Workloads")
    w("")
    w("Seconds, median [min-max] over the repeats. The mount columns split the median sample's time:")
    w("*outside* is time no FUSE request was in flight (process start, CPU, the local disk); *local*, *fresh*, *room* "
      "and *runner* add up the FUSE requests' own time (they can exceed the wall time when requests overlap). "
      "With the runner's log merged, *runner* is split into *transit*, *r.queue* and *r.disk* by the run's per-operation runner means.")
    w("")
    head = "| Row | Mount s | Local s | x | outside | local | fresh | room | runner |"
    sep = "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
    if means:
        head += " transit | r.queue | r.disk |"
        sep += " ---: | ---: | ---: |"
    w(head)
    w(sep)
    rows = []
    for s in results["samples"]:
        if s["row"] not in rows:
            rows.append(s["row"])
    for name in rows:
        cells = {}
        med_sample = None
        for side in ("mount", "local"):
            ss = [s for s in results["samples"] if s["row"] == name and s["side"] == side]
            if not ss:
                cells[side] = ("-", None)
                continue
            vals = sorted(x["seconds"] for x in ss)
            med = statistics.median(vals)
            txt = fmt_s(med) + (f" [{fmt_s(vals[0])}-{fmt_s(vals[-1])}]" if len(vals) > 1 else "")
            if any(x["rc"] != 0 and not x.get("expectedFailure") for x in ss):
                txt += " (failed)"
            cells[side] = (txt, med)
            if side == "mount":
                med_sample = min(ss, key=lambda x: abs(x["seconds"] - med))
        mv, lv = cells["mount"][1], cells["local"][1]
        ratio = f"{mv / lv:.1f}" if mv and lv else "-"
        parts = ["-"] * 5
        extra = []
        d = med_sample and med_sample.get("stats")
        if d:
            tot = {f: sum(t[f] for t in d["fuse"].values()) / 1e9 for f in ("totalNs", "localNs", "freshNs", "roomNs", "runnerNs")}
            parts = [fmt_s(max(med_sample["seconds"] - tot["totalNs"], 0)), fmt_s(tot["localNs"]), fmt_s(tot["freshNs"]),
                     fmt_s(tot["roomNs"]), fmt_s(tot["runnerNs"])]
            sp = split_runner(d, means)
            if sp:
                extra = [fmt_s(sp["transit"]), fmt_s(sp["queue"]), fmt_s(sp["disk"])]
        if means and not extra:
            extra = ["-"] * 3
        w(f"| {name.replace('|', '/')} | {cells['mount'][0]} | {cells['local'][0]} | {ratio} | " + " | ".join(parts + extra) + " |")
    w("")
    notes = [(s["row"], s["side"], s["note"]) for s in results["samples"] if s.get("note")]
    if notes or results["notes"]:
        w("## Notes")
        w("")
        for k, v in results["notes"].items():
            w(f"- {k}: {v}")
        seen = set()
        for row, side, note in notes:
            if (row, side, note) not in seen:
                seen.add((row, side, note))
                w(f"- {row} [{side}]: {note}")
        w("")
    w("## Not run")
    w("")
    for k, v in results["notRun"].items():
        w(f"- {k}: {v}")
    w("")
    w("## Run order")
    w("")
    w(", ".join(results["order"]))
    w("")
    first, last = results.get("daemonFirst"), results.get("daemonLast")
    if last:
        run = stats_delta(first, last)
        w("## Latency breakdown for the run")
        w("")
        w("### FUSE requests in the daemon (every request of the run)")
        w("")
        w("Percentiles are the upper bound of a power-of-two histogram bucket.")
        w("")
        w("| Op | Count | Mean ms | p50 ms | p95 ms | local % | fresh % | room % | runner % |")
        w("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |")
        for op, t in sorted(run["fuse"].items(), key=lambda kv: -kv[1]["totalNs"]):
            hist = [a - b for a, b in zip(last["fuse"][op]["hist"], (first or {}).get("fuse", {}).get(op, {}).get("hist", [0] * 24))]
            total = t["totalNs"] or 1
            w(f"| {op} | {t['count']} | {ms(t['totalNs']) / t['count']:.3f} | {hist_pct(hist, .5)} | {hist_pct(hist, .95)} | "
              + " | ".join(f"{100 * t[f] / total:.0f}" for f in ("localNs", "freshNs", "roomNs", "runnerNs")) + " |")
        w("")
        w("### Requests to the runner")
        w("")
        w("Daemon round trip from queueing the request to its last reply. With the runner's log merged: the runner's "
          "mean queue (slot, token buckets, locks), work (the file system), out (the reply in the stream's queue), and "
          "transit = round trip - queue - work - out.")
        w("")
        head = "| Op | Count | Prefetch | RTT mean ms | p50 ms | p95 ms |"
        sep = "| --- | ---: | ---: | ---: | ---: | ---: |"
        if means:
            head += " Runner count | queue ms | work ms | out ms | transit ms |"
            sep += " ---: | ---: | ---: | ---: | ---: |"
        w(head)
        w(sep)
        for op, t in sorted(run["runner"].items(), key=lambda kv: -kv[1]["rttNs"]):
            hist = [a - b for a, b in zip(last["runner"][op]["hist"], (first or {}).get("runner", {}).get(op, {}).get("hist", [0] * 24))]
            mean = ms(t["rttNs"]) / t["count"]
            line = f"| {op} | {t['count']} | {t['prefetch']} | {mean:.3f} | {hist_pct(hist, .5)} | {hist_pct(hist, .95)} |"
            if means:
                m = means.get(op)
                if m:
                    rc = runner["ops"][op]["count"]
                    line += (f" {rc} | {ms(m['queueNs']):.3f} | {ms(m['workNs']):.3f} | {ms(m['outNs']):.3f} | "
                             f"{mean - ms(m['queueNs'] + m['workNs'] + m['outNs']):.3f} |")
                else:
                    line += " - | - | - | - | - |"
            w(line)
        w("")
        w("### Freshness, cache and link")
        w("")
        pong_hist = [a - b for a, b in zip(last["pongHist"], (first or {}).get("pongHist", [0] * 24))]
        pc = run["pongCount"] or 1
        w(f"- PING to PONG at the daemon: {run['pongCount']} PONGs, mean {ms(run['pongNs']) / pc:.1f} ms, p50 "
          f"{hist_pct(pong_hist, .5)} ms, p95 {hist_pct(pong_hist, .95)} ms; {run['pongLapses']} came after the 750 ms "
          f"freshness limit. Largest over the mount's life: {ms(last['pongMaxNs']):.1f} ms.")
        if runner:
            rp = runner.get("pongCount") or 1
            w(f"- PING arrival to PONG queued at the runner (whole mount): {runner.get('pongCount')} PONGs, mean "
              f"{ms(runner.get('pongNs', 0)) / rp:.1f} ms, max {ms(runner.get('pongMaxNs', 0)):.1f} ms. Stream queue "
              f"peak {runner.get('outPeakBytes')} bytes; {ms(runner.get('aboveHighWaterNs', 0)) / 1000:.1f} s at or "
              f"above the 4 MiB high-water mark. Drains {runner.get('drains')} ({runner.get('drainEvents')} events, "
              f"{ms(runner.get('drainNs', 0)):.0f} ms).")
        w(f"- Contents cache: {run['cacheHits']} kernel READs from the cache, {run['cacheMisses']} not; READ replies "
          f"not kept (unsettled) {run['readsNotKept']}, dropped (revision) {run['readsDropped']}; "
          f"{run['bulkRequests']} BULKREADs naming {run['bulkNames']} files.")
        w(f"- Bytes: {run['bytesUp']} to the runner, {run['bytesDown']} from it.")
        w("")
    else:
        w("## Latency breakdown")
        w("")
        w("The mount daemon served no stats: this sandbox's daemon predates the phase 0 instrumentation.")
        w("")
    return "\n".join(lines)


# ---------------------------------------------------------------- the command

def main():
    if len(sys.argv) > 1 and sys.argv[1] == "report":
        ap = argparse.ArgumentParser(prog="bench.py report", description="Rebuild the report, optionally with the runner's numbers.")
        ap.add_argument("results")
        ap.add_argument("--runner", help="a file holding the runner's 'mount stats: {...}' log line, or its JSON")
        ap.add_argument("--daemon", help="the daemon's totals after the run (`ctl mount-stats` output)")
        ap.add_argument("--daemon-before", help="the daemon's totals before the run (default: the mount's whole life)")
        a = ap.parse_args(sys.argv[2:])
        with open(a.results) as f:
            results = json.load(f)
        print(report(results, load_json(a.runner), load_json(a.daemon), load_json(a.daemon_before)))
        return 0
    ap = argparse.ArgumentParser(description="Benchmark the sandbox worktree mount against the sandbox's own disk.")
    ap.add_argument("--mount", default="/mnt/worktree")
    ap.add_argument("--local", default="/work/mount-bench")
    ap.add_argument("--sizes", default="500,5000", help="comma-separated file counts for rows 1 to 4")
    ap.add_argument("--repeat", type=int, default=3, help="runs of each repeatable row (cold rows run once)")
    ap.add_argument("--skip", default="", help="comma-separated groups to leave out: " + ",".join(GROUPS))
    ap.add_argument("--fresh-probes", type=int, default=10)
    ap.add_argument("--out", default=None, help="where results.json and report.md go (default: the mount's tmp/mount-bench/out)")
    ap.add_argument("--no-install", action="store_true", help="do not apt-get install rsync when it is missing")
    args = ap.parse_args()
    args.sizes = [int(x) for x in args.sizes.split(",") if x]
    args.skip = [x for x in args.skip.split(",") if x]
    unknown = set(args.skip) - set(GROUPS)
    if unknown:
        ap.error(f"unknown groups {sorted(unknown)}")
    if not os.path.isdir(args.mount):
        ap.error(f"{args.mount} is not a directory: mount the worktree first")
    out = args.out or os.path.join(args.mount, "tmp", "mount-bench", "out")
    os.makedirs(out, exist_ok=True)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    results = Bench(args).run()
    text = report(results)
    # A copy on local disk too: the mount can end mid-run (a runner restart ends it).
    for d in dict.fromkeys([out, os.path.join(args.local, "out")]):
        try:
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, "results.json"), "w") as f:
                json.dump(results, f)
            with open(os.path.join(d, "report.md"), "w") as f:
                f.write(text + "\n")
            print(f"mount benchmark: results in {d}/results.json and {d}/report.md", flush=True)
        except OSError as ex:
            print(f"mount benchmark: could not write {d}: {ex}", flush=True)
    print()
    print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
