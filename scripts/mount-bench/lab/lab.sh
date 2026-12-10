#!/usr/bin/env bash
# A one-host lab for the sandbox worktree mount: the sandbox's real init (PID 1 `serve`, `ctl mount`, the FUSE
# daemon) in a local gVisor container, served by the runner's real file server (src/runner-go/mountfs) through
# rig/, which stands in for the runner, the apiserver relay and the Pod's exec stream with a fixed one-way delay
# and byte rate. It measures one build of each side against another on the same host, with no release.
#
#   LAB=/mnt/tmp/fp1 lab.sh setup RUNSC_TARBALL_DIR   build the rootfs image, write the OCI bundle
#   LAB=... lab.sh init SRC                           build SRC/src/sandbox-init into the container's /.orbit/init
#   LAB=... lab.sh rig SRC OUT                        build the rig against SRC/src/runner-go into OUT
#   LAB=... lab.sh up                                 start the container (PID 1 init serve), wait for "confined"
#   LAB=... lab.sh down                               stop and delete the container
#   LAB=... lab.sh run CMD...                         a command in the sandbox, as a session's command runs
#
# The container is v1's run Pod shape as far as one host can give it (managed-sandbox-pods.ts): read-only root,
# the volume at /.orbit/vol, a container's default capabilities plus SYS_ADMIN, 1 CPU, 2 GiB, no network. `up` pins
# it to SANDBOX_CPUS (default 20-23), its own "node", away from the runner host's CPUs (bench-run.sh RUNNER_CPUS).
set -euo pipefail
: "${LAB:?LAB must name the lab directory}"
here=$(cd "$(dirname "$0")" && pwd)
RUNSC=${RUNSC:-$LAB/g/runsc}
ID=${LAB_ID:-fp1sbx}
rs() { "$RUNSC" --root "$LAB/runsc-root" "$@"; }

case "${1:-}" in
setup)
  mkdir -p "$LAB/img" "$LAB/g"
  [ -x "$RUNSC" ] || tar -xjf "$2/gvisor.tar.bz2" -C "$LAB/g"
  printf 'FROM node:24-trixie-slim\nRUN apt-get update && apt-get install -y --no-install-recommends python3 rsync git ca-certificates procps attr && rm -rf /var/lib/apt/lists/*\n' >"$LAB/img/Dockerfile"
  docker build -q -t fp1-sbx:1 "$LAB/img"
  rm -rf "$LAB/rootfs" "$LAB/vol" && mkdir -p "$LAB/rootfs" "$LAB/vol"
  cid=$(docker create fp1-sbx:1) && docker export "$cid" | tar -C "$LAB/rootfs" -xf - && docker rm "$cid" >/dev/null
  mkdir -p "$LAB/rootfs/.orbit/vol" && cp -a "$LAB/rootfs" "$LAB/vol/rootfs"
  mkdir -p "$LAB/vol/rootfs/mnt/worktree" "$LAB/vol/rootfs/work" "$LAB/bundle"
  (cd "$LAB/bundle" && rm -f config.json && "$RUNSC" spec -- /.orbit/init serve)
  python3 - "$LAB" <<'EOF'
import json, sys
lab = sys.argv[1]
p = f"{lab}/bundle/config.json"
c = json.load(open(p))
c["root"] = {"path": f"{lab}/rootfs", "readonly": True}
c["process"]["terminal"] = False
c["process"]["env"] += ["ORBIT_SANDBOX_PROBE_TARGETS=10.77.0.1:6443"]
caps = ["CAP_CHOWN", "CAP_DAC_OVERRIDE", "CAP_FSETID", "CAP_FOWNER", "CAP_MKNOD", "CAP_NET_RAW", "CAP_SETGID",
        "CAP_SETUID", "CAP_SETFCAP", "CAP_SETPCAP", "CAP_NET_BIND_SERVICE", "CAP_SYS_CHROOT", "CAP_KILL",
        "CAP_AUDIT_WRITE", "CAP_SYS_ADMIN"]
c["process"]["capabilities"] = {k: caps for k in ("bounding", "effective", "permitted")}
c["process"]["noNewPrivileges"] = False
c["mounts"].append({"destination": "/.orbit/vol", "type": "bind", "source": f"{lab}/vol", "options": ["rbind", "rw"]})
c["linux"].setdefault("resources", {})
c["linux"]["resources"]["memory"] = {"limit": 2 * 1024 ** 3}
c["linux"]["resources"]["cpu"] = {"quota": 100000, "period": 100000}
c["linux"]["cgroupsPath"] = "/fp1-sbx"
json.dump(c, open(p, "w"), indent=1)
EOF
  ;;
init)
  (cd "$2/src/sandbox-init" && CGO_ENABLED=0 go build -buildvcs=false -trimpath -o "$LAB/rootfs/.orbit/init" .)
  ;;
rig)
  tmp=$(mktemp -d) && cp "$here/rig/main.go" "$here/rig/go.mod" "$here/rig/go.sum" "$tmp/"
  sed -i "s|=> .*|=> $2/src/runner-go|" "$tmp/go.mod"
  (cd "$tmp" && GOFLAGS=-mod=mod go build -buildvcs=false -o "$3" .) && rm -rf "$tmp"
  ;;
up)
  # The container outlives this script: start it with only stdio, or it keeps whatever the caller holds open,
  # such as a flock(1) lock's descriptor, for as long as it runs.
  (cd "$LAB/bundle" && for fd in $(ls /proc/self/fd); do [ "$fd" -gt 2 ] && eval "exec $fd>&-"; done; setsid taskset -c "${SANDBOX_CPUS:-20-23}" "$RUNSC" --root "$LAB/runsc-root" --network=none run "$ID" >"$LAB/serve.log" 2>&1 </dev/null &)
  for _ in $(seq 60); do
    rs exec "$ID" /.orbit/init ctl status 2>/dev/null | grep -q '"confined"' && exit 0
    sleep 1
  done
  cat "$LAB/serve.log" >&2
  exit 1
  ;;
down)
  rs kill "$ID" KILL 2>/dev/null || true
  sleep 1
  rs delete -force "$ID" 2>/dev/null || true
  ;;
run)
  shift
  rs exec "$ID" /.orbit/init ctl run --cwd /root -- "$@"
  ;;
*)
  sed -n '2,14p' "$0"
  exit 2
  ;;
esac
