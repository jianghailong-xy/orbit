#!/usr/bin/env bash
# Lab spec, gVisor only: a command's seccomp filter (seccomp.go) refuses namespaces and mounts, ordinary work still
# runs, and a pods/exec process (ctl's path, where the v1.1 mount daemon starts) can still unshare and mount.
#
# It reuses spike B1b's lab kit (docs/evidence/sandbox-worktree-mount/b1b-fuse-gvisor at commit 83c0c20c893d, on
# branch orbit/task-spike-b1b-fuse-under-gvisor-in-the-b47a2d): the managed-runner lab VM
# (scripts/managed-runner/lab/start.sh), RuntimeClass gvisor, Pod sbx of v1's run shape in namespace b1b-spike, and
# the finding's own helper, `b1bprobe unshare DIR`.
#
#   KIT=<the kit, extracted> seccomp-spec.sh setup   build init and the probes, load the image and a golang rootfs,
#                                                    start Pod sbx
#   KIT=<the kit, extracted> seccomp-spec.sh run     the spec; exits 1 if any expectation fails
#   KIT=<the kit, extracted> seccomp-spec.sh down    delete Pod sbx and its volume
set -uo pipefail
: "${KIT:?KIT must name the extracted B1b kit}"
here=$(cd "$(dirname "$0")" && pwd)
src=$(dirname "$here")
. "$KIT/env.sh"
V=/.orbit/vol/b1b
IMAGE=docker.io/library/b1b-base:seccomp
PATHS=/usr/local/go/bin:/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
# A command: ctl run through the supervisor (the helper's privileges given up, the filter, chrooted to the rootfs).
cmd() { K exec -i sbx -- /.orbit/init ctl run --cwd /root --env PATH=$PATHS --env GOTOOLCHAIN=local -- "$@"; }
# The same helper, the same filter, chrooted to the Pod's own / instead: the lab finding's "without the chroot".
unchrooted() { K exec -i sbx -- /.orbit/init __exec / / -- "$@"; }

setup() {
  set -e
  mkdir -p "$KIT/bin"
  (cd "$src" && CGO_ENABLED=0 go build -buildvcs=false -trimpath -ldflags="-s -w" -o "$KIT/bin/init" . &&
    CGO_ENABLED=0 go test -c -o "$KIT/bin/sandbox-init.test" .)
  (cd "$KIT" && CGO_ENABLED=0 go build -o bin/b1bprobe ./b1bprobe && CGO_ENABLED=0 go build -o bin/b1bfs ./b1bfs)
  printf 'FROM docker.io/library/b1b-base:1\nCOPY init /.orbit/init\nCOPY b1bfs b1bprobe sandbox-init.test /.orbit/b1b/\n' |
    docker build -q -t "$IMAGE" -f - "$KIT/bin"
  docker save "$IMAGE" | vm "sudo k3s ctr -n k8s.io images import -"
  K delete pod sbx loader --ignore-not-found --wait=true # an earlier, interrupted setup's
  K apply -f "$KIT/k8s/base.yaml"
  K apply -f "$KIT/k8s/loader.yaml"
  K wait --for=condition=Ready pod/loader --timeout=300s
  # The rootfs: the golang image B1b used, from the lab's containerd.
  vm "sudo mkdir -p /tmp/seccomp-rootfs && sudo k3s ctr -n k8s.io images mount docker.io/library/golang:b1b-1.26.11 /tmp/seccomp-rootfs >/dev/null && sudo tar -C /tmp/seccomp-rootfs -cf - . ; sudo k3s ctr -n k8s.io images unmount /tmp/seccomp-rootfs >/dev/null" |
    K exec -i loader -- sh -c 'rm -rf /.orbit/vol/rootfs && mkdir -p /.orbit/vol/rootfs && tar -xf - -C /.orbit/vol/rootfs && mkdir -p /.orbit/vol/rootfs/opt/b1b /.orbit/vol/rootfs/root /.orbit/vol/rootfs/mnt/worktree'
  K delete pod loader --wait=true
  sed -e 's/MEMORY/2Gi/g' -e "s|docker.io/library/b1b-base:1|$IMAGE|" "$KIT/k8s/run.yaml" | K apply -f -
  K wait --for=condition=Ready pod/sbx --timeout=300s
  for i in $(seq 60); do K exec sbx -- /.orbit/init ctl status 2>/dev/null | grep -q '"confined"' && break; sleep 2; done
  for b in b1bfs b1bprobe sandbox-init.test; do
    K exec -i sbx -- sh -c "mkdir -p $V/bin && cat > $V/bin/$b && chmod 755 $V/bin/$b && cp $V/bin/$b /.orbit/vol/rootfs/opt/b1b/$b" < "$KIT/bin/$b"
  done
  K exec sbx -- /.orbit/init ctl status
}

# Results go to a file: a check at the end of a pipeline runs in a subshell, which cannot set a variable here.
results=$(mktemp)
trap 'rm -f "$results"' EXIT
say() { printf '\n## %s\n' "$*"; }
# check NAME PATTERN: the output read from stdin must have a line matching PATTERN. expect also echoes it.
check() {
  if grep -qE -- "$2"; then echo "PASS $1" | tee -a "$results"; else echo "FAIL $1 (no line matching: $2)" | tee -a "$results"; fi
}
expect() { local out; out=$(cat); printf '%s\n' "$out"; check "$1" "$2" <<<"$out"; }
# doors_refused NAME: the 26 doors of seccomp_test.go's seccompDoors, each refused (EPERM; clone3 ENOSYS).
doors_refused() {
  local out; out=$(cat); printf '%s\n' "$out"
  local n bad
  n=$(printf '%s\n' "$out" | grep -cE '^[a-z_0-9 ()|A-Z]+: (EPERM|ENOSYS)$')
  bad=$(printf '%s\n' "$out" | grep -E ': ' | grep -vE ': EPERM$' | grep -vE '^clone3: ENOSYS$')
  if [ "$n" = 26 ] && [ -z "$bad" ] && printf '%s\n' "$out" | grep -qx 'clone3: ENOSYS'; then
    echo "PASS $1: 26 of 26 doors refused" | tee -a "$results"
  else echo "FAIL $1: $n refused; not refused: ${bad:-none}" | tee -a "$results"; fi
}

run() {
  say "versions"
  vm "runsc --version | head -1"
  echo "init on the Pod: $(K exec sbx -- sha256sum /.orbit/init | cut -c1-16), built: $(sha256sum "$KIT/bin/init" | cut -c1-16)"
  echo "source: $(git -C "$src" rev-parse --short HEAD) $(git -C "$src" status --porcelain -- . | wc -l) uncommitted"
  K get pod sbx -o jsonpath='{.spec.runtimeClassName} {.spec.containers[0].image}{"\n"}'
  K exec sbx -- /.orbit/init ctl status | grep -E '"state"'

  say "seccomp mode: a pods/exec process, then a command"
  K exec sbx -- grep -E '^(Seccomp|NoNewPrivs)' /proc/self/status | expect "pods/exec has no filter" '^Seccomp:[[:space:]]+0$'
  cmd grep -E '^(Seccomp|NoNewPrivs)' /proc/self/status | expect "a command is filtered" '^Seccomp:[[:space:]]+2$'

  say "(b) the lab finding's helper through v1's command helper, chrooted to the Pod's own / (no rootfs chroot)"
  K exec sbx -- mkdir -p $V/tmp
  out=$(unchrooted $V/bin/b1bprobe unshare $V/tmp 2>&1); printf '%s\n' "$out"
  check "(b) mount tmpfs refused" "^RESULT mount tmpfs in the command's own namespace: err=operation not permitted$" <<<"$out"
  check "(b) clone(CLONE_NEWNS) refused" '^RESULT clone\(CLONE_NEWNS\): fork/exec /proc/self/exe: operation not permitted$' <<<"$out"
  check "(b) clone(CLONE_NEWUSER|CLONE_NEWNS) refused" '^RESULT clone\(CLONE_NEWUSER\|CLONE_NEWNS\): fork/exec /proc/self/exe: operation not permitted$' <<<"$out"
  unchrooted $V/bin/sandbox-init.test __seccomp-doors $V/tmp 2>&1 | doors_refused "(b) every door"
  unchrooted /bin/busybox unshare -U true 2>&1; echo "rc $?" | expect "(b) busybox unshare -U refused" '^rc [1-9]'
  unchrooted /bin/busybox unshare -m true 2>&1; echo "rc $?" | expect "(b) busybox unshare -m refused" '^rc [1-9]'
  unchrooted /bin/busybox mount -t tmpfs t $V/tmp 2>&1; echo "rc $?" | expect "(b) busybox mount -t tmpfs refused" '^rc [1-9]'

  say "(c) a v1 command (ctl run, chrooted to the rootfs): the same helper and util-linux"
  out=$(cmd sh -c 'mkdir -p /tmp/b1b; /opt/b1b/b1bprobe unshare /tmp/b1b' 2>&1); printf '%s\n' "$out"
  check "(c) mount tmpfs refused" "^RESULT mount tmpfs in the command's own namespace: err=operation not permitted$" <<<"$out"
  check "(c) clone(CLONE_NEWNS) refused" '^RESULT clone\(CLONE_NEWNS\): fork/exec /proc/self/exe: operation not permitted$' <<<"$out"
  check "(c) clone(CLONE_NEWUSER|CLONE_NEWNS) refused" '^RESULT clone\(CLONE_NEWUSER\|CLONE_NEWNS\): fork/exec /proc/self/exe: operation not permitted$' <<<"$out"
  cmd sh -c 'mkdir -p /tmp/d; /opt/b1b/sandbox-init.test __seccomp-doors /tmp/d' 2>&1 | doors_refused "(c) every door"
  for c in "unshare -U true" "unshare -m true" "unshare -Urm true" "mount -t tmpfs t /tmp/d"; do
    cmd sh -c "$c; echo rc \$?" 2>&1 | expect "(c) $c refused" 'Operation not permitted|permission denied|^rc [1-9]'
  done

  say "ordinary work as a command: a shell pipeline, git, a Go build and test"
  cmd sh -c 'seq 1 100000 | sort -rn | head -n 1 | tr -d "\n"; echo " rc $?"' 2>&1 | expect "shell pipeline" '^100000 rc 0$'
  cmd sh -c 'rm -rf /tmp/g && mkdir /tmp/g && cd /tmp/g && git init -q && git config user.email lab@example.invalid && git config user.name lab &&
    for i in $(seq 50); do echo $i > f$i; done && git add -A && git commit -qm one && git gc -q --aggressive && git log --oneline | wc -l &&
    git -c pack.threads=4 repack -adq && git fsck --no-progress && echo "git rc $?"' 2>&1 | expect "git (commit, gc, threaded repack, fsck)" '^git rc 0$'
  cmd sh -c 'rm -rf /tmp/w && mkdir -p /tmp/w && cd /tmp/w && printf "module w\n\ngo 1.26\n" > go.mod &&
    printf "package w\n\nfunc Add(a, b int) int { return a + b }\n" > w.go &&
    printf "package w\n\nimport (\"os/exec\"; \"testing\")\n\nfunc TestAdd(t *testing.T) {\n\tif Add(2, 3) != 5 { t.Fatal() }\n\tif out, err := exec.Command(\"sh\", \"-c\", \"echo child\").Output(); err != nil || string(out) != \"child\\\\n\" { t.Fatal(err) }\n}\n" > w_test.go &&
    go build ./... && go vet ./... && go test -count=1 ./... && echo "go rc $?"' 2>&1 | expect "go build, vet and test" '^go rc 0$'

  say "(a) the ctl path: a pods/exec process unshares and mounts, as the v1.1 daemon will"
  out=$(K exec sbx -- $V/bin/b1bprobe unshare $V/tmp 2>&1); printf '%s\n' "$out"
  check "(a) clone(CLONE_NEWUSER|CLONE_NEWNS) works" '^RESULT clone\(CLONE_NEWUSER\|CLONE_NEWNS\): <nil>$' <<<"$out"
  check "(a) mount tmpfs in the new namespaces works" '^RESULT   child mount tmpfs: err=<nil>$' <<<"$out"
  check "(a) mount fuse in the new namespaces works" '^RESULT   child mount fuse: err=<nil>$' <<<"$out"
  K exec sbx -- $V/bin/sandbox-init.test __seccomp-doors $V/tmp 2>&1 | expect "(a) unshare(CLONE_NEWNS) and mount tmpfs work" '^mount tmpfs: ok$'
  K exec sbx -- busybox unshare -U -m sh -c 'id -u; echo unshare rc $?' 2>&1 | expect "(a) busybox unshare -U -m works" '^unshare rc 0$'
  K exec sbx -- sh -c "mkdir -p $V/tmp/m && mount -t tmpfs t $V/tmp/m && grep -c $V/tmp/m /proc/mounts && umount $V/tmp/m && echo mount rc 0" 2>&1 | expect "(a) mount -t tmpfs works" '^mount rc 0$'
  echo "-- the v1.1 route: a FUSE daemon started through pods/exec, which a command then writes through"
  fs_stop >/dev/null 2>&1
  K exec sbx -- sh -c "rm -rf /.orbit/vol/b1b/backend; mkdir -p /.orbit/vol/b1b/backend"
  fs_start >/dev/null
  K exec sbx -- grep worktree /proc/mounts | expect "(a) FUSE daemon mounted" 'fuse.*worktree|worktree.*fuse'
  cmd sh -c 'echo from-a-command > /mnt/worktree/hello && cat /mnt/worktree/hello' 2>&1 | expect "a command writes through the daemon's mount" '^from-a-command$'
  K exec sbx -- cat /.orbit/vol/b1b/backend/hello | expect "the daemon's backend has it" '^from-a-command$'
  fs_stop >/dev/null 2>&1

  say "result"
  local pass fail
  pass=$(grep -c '^PASS' "$results"); fail=$(grep -c '^FAIL' "$results")
  echo "$pass passed, $fail failed"
  grep '^FAIL' "$results"
  if [ "$fail" = 0 ] && [ "$pass" -gt 0 ]; then echo "ALL PASS"; return 0; fi
  echo "SOME FAILED"; return 1
}

down() { K delete pod sbx loader --ignore-not-found --wait=true; K delete pvc sbx-data --ignore-not-found; }

case "${1:-}" in
  setup) setup ;;
  run) run ;;
  down) down ;;
  *) echo "usage: KIT=DIR seccomp-spec.sh setup|run|down" >&2; exit 2 ;;
esac
