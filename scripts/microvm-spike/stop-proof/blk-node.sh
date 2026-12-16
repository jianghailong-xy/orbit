#!/usr/bin/env bash
# On .3, as root: a prototype of the blk.orbit.dev node plugin's part in the replacement gate for direct-attached volumes
# (docs/managed-runner-design.md, "Direct-attached volumes: proof that the old storage daemon is gone"). It runs at most
# one storage daemon per RBD image, and keeps one record per generation of that daemon's start and stop. The manager
# reads only the record.
#
#   blk-node.sh start RUNNER GEN IMAGE     NodePublish: refuse while anything holds IMAGE, else start its daemon
#   blk-node.sh judge RUNNER GEN           judge that generation's stop as things stand, stopping nothing, and record it
#   blk-node.sh stop RUNNER GEN            NodeUnpublish: stop the daemon, then judge and record its stop, judging again
#                                          every 2 s for up to 90 s while it is NOT_STOPPED (the kubelet's retries)
#   blk-node.sh gate RUNNER GEN NODE POOL/NS/IMAGE
#                                          the manager's side: as nobody, with no Ceph key, read the record alone and
#                                          say "stopped" (exit 0) or "not stopped" (exit 1)
#   blk-node.sh watchers IMAGE             Ceph's watchers on IMAGE, as JSON
#   blk-node.sh holders IMAGE              what holds IMAGE now, on this node and in Ceph, as JSON; records nothing
#
# start exits 3 when it refuses. judge and stop exit 2 for NOT_STOPPED.
#
# The record stands in for the plugin's ConfigMap blk-<runner-uuid>-<generation>. Here it is a JSON file in $RECORDS
# that only this script writes, as root, and that anyone may read. It binds the runner, generation, node and image. A
# real record also binds the Pod, the node's UID, the PVC UID and the volume handle, which this prototype has none of.
#
# The daemon is the spike's (host/qsd-start.sh): one qemu-storage-daemon as a transient unit, confined the same way,
# which exports the image as vhost-user-blk. Here nothing connects to that socket. The unit is named after the image,
# so systemd itself refuses a second one on this node. Its key reaches only the scratch RBD namespace (probe.sh setup).
set -euo pipefail
POOL=kubernetes NS=blk-proof CLIENT=orbit-blk-proof
KEY=/etc/orbit-blk-proof/ceph-key
CEPH_IPS="192.168.1.12 192.168.1.11 10.66.0.4"   # mons on .12 (HPC), .11 (.3) and 10.66.0.4; all OSDs on .12
STATE=/run/orbit-blk-proof
RECORDS=$STATE/records
SOCKETS=/run/orbit-blk-proof-qsd                 # the daemons' RuntimeDirectory parent
KIND=orbit.blk.daemon-record

die() { echo "$*" >&2; exit 1; }
now() { date -u +%FT%T.%3NZ; }
unit_of() { echo "orbit-blk-proof-$1.service"; }
record_of() { echo "$RECORDS/$1-g$2.json"; }
check_image() { [[ $1 =~ ^[a-z0-9][a-z0-9-]{0,62}$ ]] || die "bad image name: $1"; }
check_runner() { [[ $1 =~ ^[a-z0-9][a-z0-9-]{0,62}$ ]] || die "bad runner: $1"; [[ $2 =~ ^[1-9][0-9]{0,9}$ ]] || die "bad generation: $2"; }

write_json() { # FILE JSON: replace FILE in one rename, readable by anyone
  local tmp
  tmp=$(mktemp "$RECORDS/.tmp.XXXXXX")
  printf '%s\n' "$2" > "$tmp"
  chmod 0644 "$tmp"
  mv -f "$tmp" "$1"
}

lock_image() { # IMAGE: hold this node's lock on the image until the script exits
  install -d -m 0755 "$STATE" "$RECORDS"
  exec 9> "$STATE/$1.lock"
  flock -w 120 9 || die "timed out waiting for this node's lock on $1"
}

ceph_watchers() { # IMAGE: Ceph's watchers on the image, as a JSON array. Fails if Ceph cannot be asked.
  timeout 60 rbd -c /dev/null -m "${CEPH_IPS// /,}" --id "$CLIENT" --keyfile "$KEY" \
    status "$POOL/$NS/$1" --format json | jq -ce '.watchers'
}

pid_ticks() { # PID: when it started, in clock ticks since boot; nothing once it is gone
  [ -r "/proc/$1/stat" ] || return 0
  sed 's/^.*) //' "/proc/$1/stat" 2> /dev/null | awk '{ print $20 }' || true
}

image_procs() { # IMAGE: "PID UNIT" for every qemu-storage-daemon on this node that serves the image
  local pid
  for pid in $(pgrep -f -- "qemu-storage-daemon .*,pool=$POOL,namespace=$NS,image=$1," || true); do
    echo "$pid $(sed -n 's|^0::.*/||p' "/proc/$pid/cgroup" 2> /dev/null || true)"
  done
}

holders() { # IMAGE PID TICKS: what holds the image now, as JSON. The node is asked first, then Ceph.
            # PID and TICKS name the recorded daemon (0 and "" when there is none).
  local image=$1 pid=$2 ticks=$3 unit active sub frozen mpid inv watchers p u w reasons=()
  unit=$(unit_of "$image")
  active=$(systemctl show -p ActiveState --value "$unit")
  sub=$(systemctl show -p SubState --value "$unit")
  frozen=$(systemctl show -p FreezerState --value "$unit")
  mpid=$(systemctl show -p MainPID --value "$unit")
  inv=$(systemctl show -p InvocationID --value "$unit")
  case $active in
    inactive | failed) ;;
    *) reasons+=("node: the unit $unit is $active ($sub, freezer $frozen, main PID $mpid, invocation $inv)") ;;
  esac
  if [ "$pid" != 0 ] && [ -n "$ticks" ] && [ "$(pid_ticks "$pid")" = "$ticks" ]; then
    reasons+=("node: the daemon's process $pid, started at tick $ticks, still runs")
  fi
  while read -r p u; do
    [ -z "$p" ] || reasons+=("node: process $p (${u:-in no unit}) serves the image")
  done < <(image_procs "$image")
  if watchers=$(ceph_watchers "$image"); then
    while IFS= read -r w; do
      [ -z "$w" ] || reasons+=("Ceph: it lists a watcher on the image, $w")
    done < <(jq -r '.[] | "\(.address) (client.\(.client), cookie \(.cookie))"' <<< "$watchers")
  else
    watchers=null
    reasons+=("Ceph: it could not be asked for the image's watchers")
  fi
  jq -nc --arg unit "$unit" --arg active "$active" --arg sub "$sub" --arg frozen "$frozen" --arg mpid "$mpid" \
    --arg inv "$inv" --argjson watchers "$watchers" \
    '{holders: $ARGS.positional,
      node: {unit: $unit, activeState: $active, subState: $sub, freezerState: $frozen, mainPid: ($mpid | tonumber),
             invocationId: $inv},
      ceph: {watchers: $watchers}}' --args ${reasons[@]+"${reasons[@]}"}
}

cmd_start() { # RUNNER GEN IMAGE
  local runner=$1 gen=$2 image=$3 rec unit sock h n watchers pid inv ticks addr refusals=()
  check_runner "$runner" "$gen"
  check_image "$image"
  rec=$(record_of "$runner" "$gen")
  unit=$(unit_of "$image")
  sock=$SOCKETS/$image/blk.sock
  [ -s "$KEY" ] || die "no key at $KEY"
  lock_image "$image"
  [ ! -e "$rec" ] || refusals+=("generation $gen of $runner already has a record: a generation's daemon starts at most once")
  h=$(holders "$image" 0 "")
  mapfile -t -O "${#refusals[@]}" refusals < <(jq -r '.holders[]' <<< "$h")
  if [ "${#refusals[@]}" -gt 0 ]; then
    echo "REFUSED at $(now): no daemon for $POOL/$NS/$image (runner $runner, generation $gen) while anything holds it:"
    printf '  - %s\n' "${refusals[@]}"
    exit 3
  fi

  # The start part comes first: there is no daemon without a record.
  write_json "$rec" "$(jq -n --arg kind "$KIND" --arg runner "$runner" --argjson gen "$gen" --arg node "$(hostname)" \
    --arg wg1 "$(ip -4 -o addr show wg1 | awk '{ print $4 }')" --arg pool "$POOL" --arg ns "$NS" --arg image "$image" \
    --arg at "$(now)" \
    '{schemaVersion: 1, kind: $kind, runnerId: $runner, generation: $gen, node: {name: $node, wg1: $wg1},
      image: {pool: $pool, namespace: $ns, image: $image}, start: {recordedAt: $at}}')"

  # The spike's daemon (host/qsd-start.sh), with this probe's key, namespace, unit name and a smaller MemoryMax.
  systemd-run --unit="$unit" --collect --quiet \
    -p Description="Orbit stop-proof probe: storage daemon for $POOL/$NS/$image" \
    -p DynamicUser=yes -p NoNewPrivileges=yes -p UMask=0007 \
    -p RuntimeDirectory="orbit-blk-proof-qsd/$image" -p RuntimeDirectoryMode=0700 \
    -p LoadCredential="ceph-key:$KEY" \
    -p InaccessiblePaths="-/etc/orbit-blk-proof -/etc/ceph -/etc/rancher -/var/lib/rancher -/var/lib/kubelet -/var/log -/root -$STATE" \
    -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p PrivateDevices=yes \
    -p ProtectProc=invisible -p ProcSubset=pid \
    -p ProtectKernelTunables=yes -p ProtectKernelModules=yes -p ProtectKernelLogs=yes -p ProtectControlGroups=yes \
    -p ProtectClock=yes -p ProtectHostname=yes -p RestrictNamespaces=yes -p LockPersonality=yes \
    -p MemoryDenyWriteExecute=yes -p RestrictRealtime=yes -p RestrictSUIDSGID=yes \
    -p SystemCallArchitectures=native -p SystemCallFilter=@system-service \
    -p CapabilityBoundingSet= -p AmbientCapabilities= \
    -p RestrictAddressFamilies="AF_UNIX AF_INET AF_INET6" \
    -p IPAddressDeny=any -p IPAddressAllow="$CEPH_IPS" \
    -p MemoryMax=256M -p TasksMax=512 -p TimeoutStopSec=15 \
    /usr/bin/qemu-storage-daemon \
      --object "secret,id=key0,file=/run/credentials/$unit/ceph-key,format=base64" \
      --object iothread,id=iot0 \
      --blockdev "driver=rbd,node-name=vol0,pool=$POOL,namespace=$NS,image=$image,user=$CLIENT,key-secret=key0,auth-client-required.0=cephx,server.0.host=192.168.1.12,server.0.port=3300,server.1.host=192.168.1.11,server.1.port=3300,server.2.host=10.66.0.4,server.2.port=3300,discard=unmap,cache.direct=off" \
      --export "type=vhost-user-blk,id=exp0,node-name=vol0,addr.type=unix,addr.path=$sock,writable=on,num-queues=2,iothread=iot0"

  # The daemon opens the image before it makes the export's socket, so once the socket is there, its watch is too.
  for _ in $(seq 1 100); do
    [ -S "$sock" ] && break
    systemctl is-active --quiet "$unit" || break
    sleep 0.1
  done
  if ! [ -S "$sock" ]; then
    journalctl -u "$unit" --no-pager -n 20 >&2 || true
    systemctl stop "$unit" 2> /dev/null || true
    die "FAILED: the daemon made no socket in 10 s; it is stopped, and generation $gen keeps its record"
  fi
  n=-1
  for _ in $(seq 1 20); do
    watchers=$(ceph_watchers "$image") || watchers=null
    n=$(jq 'if . == null then -1 else length end' <<< "$watchers")
    [ "$n" -lt 1 ] || break
    sleep 0.5
  done
  if [ "$n" != 1 ]; then
    systemctl stop "$unit" || true
    die "FAILED: after the start Ceph lists $n watchers on the image, not exactly one; the daemon is stopped"
  fi
  pid=$(systemctl show -p MainPID --value "$unit")
  inv=$(systemctl show -p InvocationID --value "$unit")
  ticks=$(pid_ticks "$pid")
  addr=$(jq -r '.[0].address' <<< "$watchers")
  write_json "$rec" "$(jq --arg at "$(now)" --arg unit "$unit" --arg inv "$inv" --argjson pid "$pid" --arg ticks "$ticks" \
    --argjson w "$(jq -c '.[0]' <<< "$watchers")" \
    '.start += {startedAt: $at, unit: $unit, invocationId: $inv, pid: $pid, pidStartTicks: $ticks,
                client: {address: $w.address, nonce: ($w.address | split("/") | last), gid: $w.client, cookie: $w.cookie}}' \
    "$rec")"
  echo "STARTED at $(jq -r .start.startedAt "$rec"): $unit, invocation $inv, PID $pid (tick $ticks)."
  echo "  Ceph lists it as the image's one watcher: $addr (nonce ${addr##*/}, client.$(jq -r .start.client.gid "$rec"))"
}

judge_locked() { # RUNNER GEN RECORD, with the image's lock held: judge the stop, write the stop part, print it.
                 # Returns 0 for STOPPED and 2 for NOT_STOPPED.
  local gen=$2 rec=$3 image pid ticks h verdict
  if [ "$(jq -r '.stop.verdict // ""' "$rec")" = STOPPED ]; then
    echo "STOPPED, judged at $(jq -r .stop.judgedAt "$rec"). That verdict is final: the record is not written again."
    return 0
  fi
  image=$(jq -r .image.image "$rec")
  pid=$(jq -r '.start.pid // 0' "$rec")
  ticks=$(jq -r '.start.pidStartTicks // ""' "$rec")
  h=$(holders "$image" "$pid" "$ticks")
  verdict=$(jq -r 'if (.holders | length) == 0 then "STOPPED" else "NOT_STOPPED" end' <<< "$h")
  write_json "$rec" "$(jq --argjson h "$h" --arg v "$verdict" --arg at "$(now)" \
    '.stop = {judgedAt: $at, verdict: $v,
              daemon: {invocationId: .start.invocationId, clientAddress: .start.client.address}} + $h' "$rec")"
  echo "$verdict for generation $gen at $(jq -r .stop.judgedAt "$rec"); Ceph lists $(jq '.stop.ceph.watchers | length' "$rec") watcher(s) on the image"
  jq -r '.stop.holders[] | "  - " + .' "$rec"
  [ "$verdict" = STOPPED ] || return 2
}

cmd_judge() { # RUNNER GEN
  local rec
  check_runner "$1" "$2"
  rec=$(record_of "$1" "$2")
  [ -e "$rec" ] || die "no record for runner $1 generation $2"
  lock_image "$(jq -r .image.image "$rec")"
  judge_locked "$1" "$2" "$rec"
}

cmd_stop() { # RUNNER GEN
  local runner=$1 gen=$2 rec image unit inv rc deadline
  check_runner "$runner" "$gen"
  rec=$(record_of "$runner" "$gen")
  [ -e "$rec" ] || die "no record for runner $runner generation $gen"
  image=$(jq -r .image.image "$rec")
  unit=$(unit_of "$image")
  lock_image "$image"
  # Stop only this generation's daemon: the unit must be running the invocation the record names.
  inv=$(systemctl show -p InvocationID --value "$unit")
  if [ -n "$inv" ] && [ "$inv" = "$(jq -r '.start.invocationId // ""' "$rec")" ]; then
    echo "stopping $unit (invocation $inv) at $(now)"
    systemctl thaw "$unit" 2> /dev/null || true
    systemctl stop "$unit"
    echo "systemd has stopped it at $(now)"
  else
    echo "$unit runs no daemon of generation $gen (invocation ${inv:-none}): nothing to stop"
  fi
  deadline=$((SECONDS + 90))
  while :; do
    rc=0
    judge_locked "$runner" "$gen" "$rec" || rc=$?
    [ "$rc" != 0 ] || return 0
    [ "$SECONDS" -lt "$deadline" ] || return 2
    sleep 2
  done
}

# The manager's side. It runs as nobody, with no capabilities and no Ceph key, and reads nothing but the record.
read -r -d '' GATE << 'EOS' || true
set -u
runner=$1 gen=$2 node=$3 spec=$4 rec=$5 key=$6 kind=$7
if cat "$key" > /dev/null 2>&1; then echo "UNEXPECTED: $(id -un) can read the Ceph key"; exit 3; fi
echo "the manager's side, as $(id -un) (uid $(id -u)), which has no Ceph key: $(cat "$key" 2>&1 | head -1)"
if ! [ -r "$rec" ]; then echo "not stopped: there is no record for runner $runner generation $gen"; exit 1; fi
problems=$(jq -r --arg runner "$runner" --argjson gen "$gen" --arg node "$node" --arg spec "$spec" --arg kind "$kind" '
  [ (if .schemaVersion != 1 or .kind != $kind then "it is not a version 1 daemon record" else empty end),
    (if .runnerId != $runner then "it is for runner \(.runnerId), not \($runner)" else empty end),
    (if .generation != $gen then "it is for generation \(.generation), not \($gen)" else empty end),
    (if .node.name != $node then "it is from node \(.node.name), not \($node)" else empty end),
    (if "\(.image.pool)/\(.image.namespace)/\(.image.image)" != $spec then "it is for another image" else empty end),
    (if (.start.invocationId // "") == "" or (.start.client.address // "") == "" then "its start part names no daemon"
     else empty end),
    (if .stop == null then "it has no stop part: the daemon has not been judged stopped"
     elif .stop.verdict != "STOPPED" then "its verdict is \(.stop.verdict): \((.stop.holders // []) | join("; "))"
     elif (.stop.holders | length) != 0 then "its verdict is STOPPED, but it names holders"
     elif .stop.daemon.invocationId != .start.invocationId or .stop.daemon.clientAddress != .start.client.address
     then "its stop part judged another daemon"
     else empty end)
  ] | .[]' "$rec") || { echo "not stopped: the record is not readable JSON"; exit 1; }
if [ -n "$problems" ]; then
  echo "not stopped:"
  printf '%s\n' "$problems" | sed 's/^/  - /'
  exit 1
fi
jq -r '"stopped: generation \(.generation)'"'"'s daemon (invocation \(.start.invocationId), client \(.start.client.address)) was judged STOPPED at \(.stop.judgedAt)"' "$rec"
EOS

cmd_gate() { # RUNNER GEN NODE POOL/NS/IMAGE
  check_runner "$1" "$2"
  cd /
  setpriv --reuid=65534 --regid=65534 --clear-groups --no-new-privs -- \
    env -i PATH=/usr/bin:/bin bash -c "$GATE" gate "$1" "$2" "$3" "$4" "$(record_of "$1" "$2")" "$KEY" "$KIND"
}

case ${1:-} in
  start) [ $# -eq 4 ] || die "usage: blk-node.sh start RUNNER GEN IMAGE"; cmd_start "$2" "$3" "$4" ;;
  judge) [ $# -eq 3 ] || die "usage: blk-node.sh judge RUNNER GEN"; cmd_judge "$2" "$3" ;;
  stop) [ $# -eq 3 ] || die "usage: blk-node.sh stop RUNNER GEN"; cmd_stop "$2" "$3" ;;
  gate) [ $# -eq 5 ] || die "usage: blk-node.sh gate RUNNER GEN NODE POOL/NS/IMAGE"; cmd_gate "$2" "$3" "$4" "$5" ;;
  watchers) [ $# -eq 2 ] || die "usage: blk-node.sh watchers IMAGE"; check_image "$2"; ceph_watchers "$2" ;;
  holders) [ $# -eq 2 ] || die "usage: blk-node.sh holders IMAGE"; check_image "$2"; holders "$2" 0 "" ;;
  *) die "usage: blk-node.sh start|judge|stop|gate|watchers|holders ..." ;;
esac
