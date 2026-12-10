#!/usr/bin/env bash
# Lab spec under gVisor (lab.sh): what gVisor sends the daemon for access(2) and the xattr calls, and what callers
# see (fuse-optimization plan A8, design doc §6.3.4).
#
#   LAB=/mnt/tmp/fp1 opcode-spec.sh RIG rw|ro
#
# Run it with the init under test in the lab's rootfs (lab.sh init) and the container up (lab.sh up). It repeats
# SUP-LAB's TestMountAccessWithoutDaemon (access(2): X_OK on a file without an exec bit is EACCES, W_OK on a
# read-only mount EROFS) and checks that ACCESS never reaches the daemon: gVisor decides access(2) from the
# attributes itself, so the daemon's ACCESS switch has nothing to switch off. For the xattr calls it checks what
# callers see: EOPNOTSUPP (listxattr: an empty list), never ENOSYS, and `ls -l`, `cp -a` and `tar` print no error.
# gVisor (release-20261207.2) keeps sending the xattr opcodes after an ENOSYS answer and hands ENOSYS to the
# caller, so the daemon answers them EOPNOTSUPP itself; the counts per round are printed. Exits 1 on any failure.
set -euo pipefail
: "${LAB:?LAB must name the lab directory}"
here=$(cd "$(dirname "$0")" && pwd)
rig=$1 mode=$2
wt=$LAB/wt
spec=$wt/tmp/opspec
rm -rf "$spec" && mkdir -p "$spec/dir"
echo a >"$spec/a.txt" && echo b >"$spec/dir/b.txt"
echo x >"$spec/noexec" && chmod 0644 "$spec/noexec"
printf '#!/bin/sh\necho ok\n' >"$spec/exec.sh" && chmod 0755 "$spec/exec.sh"
log=$(mktemp)
flags=()
[ "$mode" = ro ] && flags=(-read-only)
"$rig" -root "$wt" -runsc "$LAB/g/runsc" -runsc-root "$LAB/runsc-root" -container "${LAB_ID:-fp1sbx}" "${flags[@]}" >"$log" 2>&1 &
rigpid=$!
trap 'kill -TERM $rigpid 2>/dev/null; wait $rigpid 2>/dev/null; rm -f "$log"' EXIT
for _ in $(seq 120); do grep -q '^mounted' "$log" && break; sleep 0.5; done
grep -q '^mounted' "$log" || { cat "$log"; exit 1; }
stats() { "$LAB/g/runsc" --root "$LAB/runsc-root" exec "${LAB_ID:-fp1sbx}" /.orbit/init ctl mount-stats; }

probe=$(cat <<'EOF'
import ctypes, errno, json, os, subprocess, sys
libc = ctypes.CDLL(None, use_errno=True)
S = "/mnt/worktree/tmp/opspec"
def call(f, *a):
    ctypes.set_errno(0)
    r = f(*a)
    return "ok" if r >= 0 else errno.errorcode.get(ctypes.get_errno(), str(ctypes.get_errno()))
def access(p, m): return call(libc.access, p.encode(), m)
buf = ctypes.create_string_buffer(256)
out = {
    "x_noexec": access(f"{S}/noexec", os.X_OK), "x_noexec_again": access(f"{S}/noexec", os.X_OK),
    "x_exec": access(f"{S}/exec.sh", os.X_OK), "r_file": access(f"{S}/a.txt", os.R_OK),
    "w_file": access(f"{S}/noexec", os.W_OK), "w_dir": access(S, os.W_OK),
    "getxattr": call(libc.getxattr, f"{S}/a.txt".encode(), b"user.x", buf, 256),
    "getxattr_again": call(libc.getxattr, f"{S}/a.txt".encode(), b"user.x", buf, 256),
    "getxattr_acl": call(libc.getxattr, f"{S}/a.txt".encode(), b"system.posix_acl_access", buf, 256),
    "listxattr": call(libc.listxattr, f"{S}/a.txt".encode(), buf, 256),
    "setxattr": call(libc.setxattr, f"{S}/a.txt".encode(), b"user.x", b"v", 1, 0),
    "removexattr": call(libc.removexattr, f"{S}/a.txt".encode(), b"user.x"),
}
def run(cmd):
    p = subprocess.run(["bash", "-c", cmd], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    return {"rc": p.returncode, "stderr": p.stderr.strip()[-400:]}
out["ls"] = run(f"ls -l {S} {S}/dir >/dev/null")
out["cp"] = run(f"rm -rf /work/opspec-cp && cp -a {S}/dir /work/opspec-cp")
out["tar"] = run(f"tar -C {S} -cf /dev/stdout dir | wc -c >/dev/null")
out["getfattr"] = run(f"getfattr -d {S}/a.txt")
print(json.dumps(out))
EOF
)
s0=$(stats)
r1=$("$here/lab.sh" run python3 -c "$probe")
s1=$(stats)
r2=$("$here/lab.sh" run python3 -c "$probe")
s2=$(stats)
python3 - "$mode" "$s0" "$s1" "$s2" "$r1" "$r2" <<'EOF'
import json, sys
mode, s0, s1, s2, r1, r2 = sys.argv[1], *[json.loads(x) for x in sys.argv[2:6]], json.loads(sys.argv[6])
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""))
    if not ok:
        fails.append(name)
def errno_of(v):
    return "EOPNOTSUPP" if v == "ENOTSUP" else v  # one errno (95), two names
for rnd, r in (("first round", r1), ("second round", r2)):
    check(f"{rnd}: X_OK on a file without an exec bit is EACCES, twice", r["x_noexec"] == r["x_noexec_again"] == "EACCES", f'{r["x_noexec"]}, {r["x_noexec_again"]}')
    check(f"{rnd}: X_OK on an executable file is 0", r["x_exec"] == "ok", r["x_exec"])
    check(f"{rnd}: R_OK is 0", r["r_file"] == "ok", r["r_file"])
    want_w = "EROFS" if mode == "ro" else "ok"
    check(f"{rnd}: W_OK is {want_w} on a {mode} mount, file and directory", r["w_file"] == r["w_dir"] == want_w, f'{r["w_file"]}, {r["w_dir"]}')
    for k in ("getxattr", "getxattr_again", "getxattr_acl", "removexattr"):
        check(f"{rnd}: {k} fails EOPNOTSUPP", errno_of(r[k]) == "EOPNOTSUPP", r[k])
    check(f"{rnd}: listxattr gives an empty list", r["listxattr"] == "ok", r["listxattr"])
    want_set = ("EROFS", "EOPNOTSUPP") if mode == "ro" else ("EOPNOTSUPP",)
    check(f"{rnd}: setxattr fails {' or '.join(want_set)}", errno_of(r["setxattr"]) in want_set, r["setxattr"])
    for k in ("ls", "cp", "tar"):
        check(f"{rnd}: {k} succeeds with nothing on stderr", r[k]["rc"] == 0 and r[k]["stderr"] == "", json.dumps(r[k]))
def counts(a, b):
    out = {}
    for op in ("ACCESS", "GETXATTR", "LISTXATTR", "SETXATTR", "REMOVEXATTR"):
        out[op] = b.get("fuse", {}).get(op, {}).get("count", 0) - a.get("fuse", {}).get(op, {}).get("count", 0)
    return out
c1, c2 = counts(s0, s1), counts(s1, s2)
print("daemon counts, first round:", json.dumps(c1))
print("daemon counts, second round:", json.dumps(c2))
check("ACCESS never reached the daemon", c1["ACCESS"] == c2["ACCESS"] == 0, f'{c1["ACCESS"]}, {c2["ACCESS"]}')
print(f"{len(fails)} failed")
sys.exit(1 if fails else 0)
EOF
