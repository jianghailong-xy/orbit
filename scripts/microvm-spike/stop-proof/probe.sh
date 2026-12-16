#!/usr/bin/env bash
# On HPC (the Ceph admin host), as root: the stop-proof probe for the replacement gate of direct-attached volumes
# (docs/managed-runner-design.md, "Direct-attached volumes: proof that the old storage daemon is gone"). It runs on .3
# with a scratch image and a scratch key. The owner approved it on 2026-12-16 (Orbit request 35Fc0tDA96ysF62bH7z1t).
#
#   probe.sh setup      create the RBD namespace kubernetes/blk-proof, the key client.orbit-blk-proof (that namespace
#                       only) and one empty 1 GiB image runner-1, and install blk-node.sh on .3. The key goes straight
#                       to .3 and is never printed
#   probe.sh run        run the cases below, each with what it must show; exits 1 if any did not show it
#   probe.sh teardown   remove everything setup and run made, on .3 and in Ceph
#   probe.sh check      print one line per item, "gone" or what is left; exits 1 if anything is left
#
# The cases of `run`. blk-node.sh is the node plugin's prototype, and its `gate` is the manager's side.
#   1  Generation 1's daemon starts. Before any judgement, the gate says "not stopped".
#   2  With that daemon alive, the plugin's judgement is NOT_STOPPED and the gate says "not stopped".
#   3  A second daemon for the image, while the first runs, is refused. systemd also refuses a second unit of its name.
#   4  The daemon is frozen until Ceph drops its watch. Ceph then lists no watcher, but the judgement is still
#      NOT_STOPPED and the gate says "not stopped". Thawed, the daemon is back on the image.
#   5  Generation 1's daemon is stopped: STOPPED, and the gate says "stopped".
#   6  A client on HPC holds the image, which to .3 is another node's daemon. Generation 2's start is refused on Ceph's
#      word alone. Once that client has closed the image, generation 2 starts.
#   7  Generation 2's daemon is killed. The judgement is NOT_STOPPED while Ceph still lists the dead daemon's watch,
#      then STOPPED once Ceph drops it, and the gate says "stopped".
#
# This reuses the spike's rig: host/qsd-start.sh's daemon, host/ceph-setup.sh's key, and host/teardown.sh's check.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
NS=kubernetes/blk-proof
CLIENT=client.orbit-blk-proof
IMAGE=runner-1
SPEC=$NS/$IMAGE
UNIT=orbit-blk-proof-$IMAGE.service
R=/root/orbit-blk-proof
s3() { ssh -p 1522 -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 root@10.66.0.3 "$@"; }
node() { s3 "$R/blk-node.sh" "$@"; }
cshell() { cephadm shell -- "$@" 2>&1 | { grep -v -E '^(Inferring|Using ceph image|Not using image)' || true; }; }
on3() { # refuse unless the host behind s3 is .3
  local where
  where=$(s3 'echo "$(hostname) $(ip -4 -o addr show wg1 | awk "{ print \$4 }")"') || { echo "cannot reach .3" >&2; exit 1; }
  [ "$where" = "gateway 10.66.0.3/24" ] || { echo "that is not .3: $where" >&2; exit 1; }
  echo "on .3 ($where) at $(date -u +%FT%T.%3NZ)"
}

case ${1:?setup, run, teardown or check} in
setup)
  on3
  cshell bash -euo pipefail -c "
    rbd namespace ls kubernetes | grep -qx blk-proof || rbd namespace create $NS
    ceph auth get-or-create $CLIENT mon 'profile rbd' \
      osd 'profile rbd pool=kubernetes namespace=blk-proof' \
      mgr 'profile rbd pool=kubernetes namespace=blk-proof' > /dev/null
    rbd info $SPEC > /dev/null 2>&1 || rbd create $SPEC --size 1G
    echo '== caps'
    ceph auth ls -f json | python3 -c 'import json, sys; [print(e[\"entity\"], json.dumps(e[\"caps\"])) for e in json.load(sys.stdin)[\"auth_dump\"] if e[\"entity\"] == \"$CLIENT\"]'
    echo '== images'; rbd ls -l $NS
    echo '== features'; rbd info $SPEC | grep -E 'features|size'"
  cephadm shell -- ceph auth get-key "$CLIENT" 2> /dev/null \
    | s3 'umask 077; install -d -m 0700 /etc/orbit-blk-proof; tr -d "\n" > /etc/orbit-blk-proof/ceph-key; stat -c "%a %U:%G %s bytes %n" /etc/orbit-blk-proof/ceph-key'
  s3 "install -d -m 0700 $R && cat > $R/blk-node.sh && chmod 0700 $R/blk-node.sh && sha256sum $R/blk-node.sh" < "$HERE/blk-node.sh"
  echo "here: $(sha256sum "$HERE/blk-node.sh")"
  echo "== Ceph's watchers on $SPEC, asked from .3 with the scratch key: $(node watchers "$IMAGE")"
  ;;

run)
  on3
  fails=0 results=()
  step() { echo; echo "=== $* ($(date -u +%T.%3N)Z)"; }
  expect() { # WHAT COMMAND...: one expectation, PASS or FAIL
    local what=$1; shift
    if "$@"; then results+=("PASS  $what"); echo "  => PASS: $what"
    else results+=("FAIL  $what"); echo "  => FAIL: $what"; fails=$((fails + 1)); fi
  }
  nwatchers() { node watchers "$IMAGE" | jq length; }
  gate() { node gate "$1" "$2" gateway "$SPEC"; }
  since() { echo "$(( $(date +%s%N) / 1000000 - $1 ))"; }   # MS: milliseconds since MS
  ms() { echo $(( $(date +%s%N) / 1000000 )); }

  # A clean start: nothing holds the image, and no record is left from an earlier run.
  h=$(node holders "$IMAGE") || { echo "cannot ask what holds the image: $h"; exit 1; }
  [ "$(jq '.holders | length' <<< "$h")" = 0 ] || { echo "the image is held before the run: $h"; exit 1; }
  s3 'rm -rf /run/orbit-blk-proof/records'

  step "1. Generation 1's daemon starts"
  out=$(node start r1 1 "$IMAGE"); rc=$?; echo "$out"
  expect "generation 1's daemon starts" test "$rc" = 0
  expect "Ceph lists exactly one watcher on the image, that daemon" test "$(nwatchers)" = 1
  out=$(gate r1 1); rc=$?; echo "$out"
  expect "before any judgement, the gate says \"not stopped\"" test "$rc" = 1

  step "2. The old daemon is alive"
  out=$(node judge r1 1); rc=$?; echo "$out"
  expect "the plugin's judgement is NOT_STOPPED" test "$rc" = 2
  expect "it names the running unit, the daemon's process and Ceph's watcher" \
    bash -c 'grep -q "node: the unit" <<< "$1" && grep -q "node: the daemon.s process" <<< "$1" && grep -q "Ceph: it lists a watcher" <<< "$1"' _ "$out"
  out=$(gate r1 1); rc=$?; echo "$out"
  expect "the gate says \"not stopped\"" test "$rc" = 1

  step "3. A second daemon for the same image while the first runs"
  out=$(node start r1 2 "$IMAGE"); rc=$?; echo "$out"
  expect "the node component refuses it (exit 3)" test "$rc" = 3
  expect "the refusal names the running unit and Ceph's watcher" \
    bash -c 'grep -q "node: the unit" <<< "$1" && grep -q "Ceph: it lists a watcher" <<< "$1"' _ "$out"
  out=$(s3 "systemd-run --unit=$UNIT --quiet /bin/true" 2>&1); rc=$?
  echo "  systemd-run of a second unit named $UNIT: exit $rc: $out"
  expect "systemd itself refuses a second unit of that name" test "$rc" != 0
  expect "Ceph still lists one watcher, the first daemon's" test "$(nwatchers)" = 1
  expect "the refused generation 2 has no record" s3 '! test -e /run/orbit-blk-proof/records/r1-g2.json'

  step "4. The old daemon frozen until Ceph drops its watch"
  s3 "systemctl freeze $UNIT && systemctl show -p ActiveState -p FreezerState -p MainPID $UNIT | paste -sd ' '"
  t0=$(ms) lapsed=
  for _ in $(seq 1 60); do
    [ "$(nwatchers)" = 0 ] && { lapsed=$(since "$t0"); break; }
    sleep 2
  done
  if [ -n "$lapsed" ]; then echo "  Ceph dropped the frozen daemon's watch $lapsed ms after the freeze"
  else echo "  Ceph did not drop the frozen daemon's watch within 120 s"; fi
  expect "Ceph lists no watcher while the daemon lives, frozen" test -n "$lapsed"
  out=$(node judge r1 1); rc=$?; echo "$out"
  expect "the judgement is still NOT_STOPPED" test "$rc" = 2
  expect "on the node's word alone: Ceph lists 0 watchers, the node names the frozen unit and its process" \
    bash -c 'grep -q "Ceph lists 0 watcher" <<< "$1" && grep -q "freezer frozen" <<< "$1" && grep -q "node: the daemon.s process" <<< "$1"' _ "$out"
  out=$(gate r1 1); rc=$?; echo "$out"
  expect "the gate says \"not stopped\"" test "$rc" = 1
  s3 "systemctl thaw $UNIT"
  t0=$(ms) back=
  for _ in $(seq 1 60); do
    [ "$(nwatchers)" = 1 ] && { back=$(since "$t0"); break; }
    sleep 2
  done
  if [ -n "$back" ]; then echo "  thawed: Ceph lists the daemon again $back ms after the thaw: $(node watchers "$IMAGE")"
  else echo "  thawed: Ceph did not list the daemon again within 120 s"; fi
  expect "thawed, the daemon is back on the image: a proof on Ceph's word alone would have let it write again" test -n "$back"

  step "5. Generation 1's daemon stopped (NodeUnpublish)"
  out=$(node stop r1 1); rc=$?; echo "$out"
  expect "the stop's judgement is STOPPED" test "$rc" = 0
  out=$(gate r1 1); rc=$?; echo "$out"
  expect "the gate says \"stopped\"" test "$rc" = 0

  step "6. A client on HPC holds the image: to .3, another node's daemon"
  holder=$(mktemp)
  cshell python3 -c '
import rados, rbd, sys, time
def say(*words): print(time.strftime("%H:%M:%S", time.gmtime()) + "Z", *words, flush=True)
c = rados.Rados(conffile="/etc/ceph/ceph.conf"); c.connect()
io = c.open_ioctx("kubernetes"); io.set_namespace("blk-proof")
img = rbd.Image(io, "runner-1")
say("HPC: opened kubernetes/blk-proof/runner-1 read-write; holding it for", sys.argv[1], "s")
time.sleep(float(sys.argv[1]))
img.close(); io.close(); c.shutdown()
say("HPC: closed the image")' 45 > "$holder" 2>&1 &
  hpid=$!
  seen=
  for _ in $(seq 1 30); do
    [ "$(nwatchers)" -ge 1 ] && { seen=1; break; }
    sleep 1
  done
  echo "  Ceph's watchers now: $(node watchers "$IMAGE")"
  expect "Ceph lists the HPC client on the image" test -n "$seen"
  out=$(node start r1 2 "$IMAGE"); rc=$?; echo "$out"
  expect "generation 2's start is refused (exit 3)" test "$rc" = 3
  expect "on Ceph's word alone: nothing on .3 holds the image" \
    bash -c '! grep -q "  - node:" <<< "$1" && grep -q "  - Ceph: it lists a watcher" <<< "$1"' _ "$out"
  wait "$hpid"
  sed 's/^/  /' "$holder"
  for _ in $(seq 1 30); do [ "$(nwatchers)" = 0 ] && break; sleep 1; done
  out=$(node start r1 2 "$IMAGE"); rc=$?; echo "$out"
  expect "once the HPC client has closed the image, generation 2 starts" test "$rc" = 0

  step "7. Generation 2's daemon killed"
  s3 "systemctl kill -s KILL $UNIT"
  killed=$(ms)
  for _ in $(seq 1 50); do
    s3 "systemctl is-active --quiet $UNIT" || break
    sleep 0.2
  done
  out=$(node judge r1 2); rc=$?; echo "$out"
  expect "right after the kill, the judgement is NOT_STOPPED" test "$rc" = 2
  expect "on Ceph's word alone: it still lists the dead daemon's watch" \
    bash -c '! grep -q "  - node:" <<< "$1" && grep -q "  - Ceph: it lists a watcher" <<< "$1"' _ "$out"
  out=$(node stop r1 2); rc=$?; echo "$out"
  echo "  STOPPED $(since "$killed") ms after the kill"
  expect "STOPPED once Ceph has dropped the dead daemon's watch" test "$rc" = 0
  out=$(gate r1 2); rc=$?; echo "$out"
  expect "the gate says \"stopped\"" test "$rc" = 0

  step "End state"
  h=$(node holders "$IMAGE"); echo "$h" | jq .
  expect "nothing holds the image: no unit, no daemon process, no Ceph watcher" test "$(jq '.holders | length' <<< "$h")" = 0
  addrs=$(s3 'jq -r ".start.client.address // empty" /run/orbit-blk-proof/records/*.json')
  echo "  the daemons' client addresses: $(echo $addrs)"
  bl=$(cshell ceph osd blocklist ls)
  expect "Ceph's blocklist holds none of them" bash -c 'for a in $1; do grep -qF -- "$a" <<< "$2" && exit 1; done; exit 0' _ "$addrs" "$bl"
  echo "  the records, as the manager would read them:"
  s3 'for f in /run/orbit-blk-proof/records/*.json; do echo "== $f"; jq . "$f"; done'

  echo
  echo "=== Summary"
  printf '%s\n' "${results[@]}"
  [ "$fails" = 0 ] && echo "all ${#results[@]} expectations hold" || echo "$fails of ${#results[@]} expectations FAILED"
  [ "$fails" = 0 ]
  ;;

teardown)
  on3
  s3 'bash -uo pipefail -s' << 'EOF'
for u in $(systemctl list-units --all --no-legend --plain 'orbit-blk-proof-*' | awk '{ print $1 }'); do
  systemctl thaw "$u" 2> /dev/null; systemctl stop "$u"; echo "stopped $u"
done
systemctl reset-failed 'orbit-blk-proof-*' 2> /dev/null
rm -rf /root/orbit-blk-proof /run/orbit-blk-proof /run/orbit-blk-proof-qsd /etc/orbit-blk-proof
echo "removed the probe's files on .3"
EOF
  cshell bash -uo pipefail -c "
    for img in \$(rbd ls $NS 2> /dev/null); do rbd rm --no-progress $NS/\$img && echo removed image $NS/\$img; done
    rbd namespace rm $NS && echo removed the RBD namespace $NS
    ceph auth del $CLIENT && echo removed the key $CLIENT"
  ;;

check)
  # Each side ends with "asked": a question that failed leaves no "asked", never a false "gone" (as host/teardown.sh).
  host=$(s3 'bash -euo pipefail -s' << 'EOF' || true
echo "on .3 ($(hostname), $(ip -4 -o addr show wg1 | awk '{ print $4 }')), $(date -u +%FT%TZ)"
units=$(systemctl list-units --all --no-legend --plain 'orbit-blk-proof*' | awk '{ print $1 }'); echo "units "$units
procs=$(ps -eo pid,args); echo "procs "$(grep -E '[q]emu-storage-daemon .*namespace=blk-proof' <<< "$procs" | cut -c1-80 || true)
files=
for p in /etc/orbit-blk-proof /root/orbit-blk-proof /run/orbit-blk-proof /run/orbit-blk-proof-qsd \
  /run/systemd/transient/orbit-blk-proof-* /run/systemd/system.control/orbit-blk-proof-* /run/credentials/orbit-blk-proof-*; do
  if [ -e "$p" ]; then files+=" $p"; fi
done
echo "files$files "
echo asked
EOF
)
  ceph=$(cephadm shell -- bash -euo pipefail -c "
    n=\$(rbd namespace ls kubernetes); echo \"rbdns \$(grep -x blk-proof <<< \"\$n\" || true)\"
    k=\$(ceph auth ls -f json); echo \"key \"\$(grep -o 'client[.]orbit-blk-proof' <<< \"\$k\" || true)
    echo asked" 2> /dev/null || true)
  grep -qx asked <<< "$host" || { echo ".3 did not answer every question: $host" >&2; exit 1; }
  grep -qx asked <<< "$ceph" || { echo "Ceph did not answer every question: $ceph" >&2; exit 1; }
  left=0
  say() { # WHAT KEY: the rest of the line KEY starts in the answers
    local rest
    rest=$(sed -n "s/^$2 *//p" <<< "$host"$'\n'"$ceph")
    if [ -z "$rest" ]; then echo "gone: $1"; else echo "LEFT: $1: $rest"; left=1; fi
  }
  head -1 <<< "$host"
  say "the probe's storage daemon units" units
  say "qemu-storage-daemon processes of the namespace blk-proof" procs
  say "the probe's files on .3 (key, script, records, sockets, unit drop-ins, credentials)" files
  say "the RBD namespace $NS and its image" rbdns
  say "the CephX key $CLIENT" key
  exit $left
  ;;

*) echo "unknown command $1" >&2; exit 2 ;;
esac
