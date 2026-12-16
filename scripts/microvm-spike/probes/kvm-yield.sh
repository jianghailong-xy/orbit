#!/bin/bash
# Runs on .3 for as long as the spike may hold a KVM slot. The agreement with the Windows sandbox coordinator
# (2026-12-15): give the slot back within about a minute when a user's sandbox waits for one, and hold no Cloud
# Hypervisor Pod at all while a W9 sandbox exists or is queued.
#
# Start it detached, its output in a file on .3, and follow the file from HPC:
#   ssh ... 'cat > /root/orbit-microvm-spike/kvm-yield.sh' < kvm-yield.sh
#   ssh ... 'setsid -f bash /root/orbit-microvm-spike/kvm-yield.sh >> /root/orbit-microvm-spike/kvm-yield.log 2>&1 </dev/null'
#   ssh ... 'tail -F /root/orbit-microvm-spike/kvm-yield.log'
# Not as ssh ... 'bash -s' < kvm-yield.sh: on 2026-12-15 an OOM on HPC killed that ssh. Its loop on .3 kept running
# with no reader on its output, so its first yield would have died of SIGPIPE at the echo, before deleting anything.
#
# Every 10 s it looks for what the slot is owed to:
# - a Pod outside the spike's namespace that asks for a KVM slot and that the scheduler could not place
#   (PodScheduled False). A Pod already placed has its slot, even while it is still starting: on 2026-12-15 an
#   Android canary still pulling its image made an earlier version of this rule yield for nothing;
# - the scheduler refusing one for want of a slot in the last 90 s (the manager deletes such a Pod and queues the
#   sandbox again, §16.11), unless that Pod has been placed since;
# - a W9 sandbox: a Pod in orbit-cloud-sandboxes labelled orbit.dev/sandbox-kind=windows and not named
#   sandbox-windows-canary-*.
# For a W9 sandbox every spike Pod holding a slot is deleted at once. For a waiting Pod it is when a third look in a row
# still finds one, 20 to 30 s after the first: at 00:51:02Z on 2026-12-16 an Android canary waited a few seconds for the
# canary before it to end, and a watcher that acted on the first look ended a timed run for it.
# /root/orbit-microvm-spike/YIELDED records when it yielded and for whom. The measurement driver (spike.sh) starts no
# KVM Pod while that file is younger than 10 minutes, nor while this check finds anything:
#   ssh ... 'bash -s -- --check' < kvm-yield.sh      prints what the slot is owed to; exit 1 if anything
#
# It also guards .3's memory, which has no swap: when MemAvailable falls below 6 GiB, every spike Pod is deleted,
# KVM or not, and YIELDED records it the same way.
#
# The watcher prints only when it yields or cannot read the cluster.
NS=orbit-microvm-spike
KVM=devices.kubevirt.io/kvm
FLAG=/root/orbit-microvm-spike/YIELDED
FLOOR_KIB=$((6 * 1024 * 1024))

owed() { # what a KVM slot is owed to, one line each; fails if the cluster cannot be read
  local pods placed pending refused w9
  pods=$(kubectl get pods -A -o json) || return 1
  pending=$(jq -r --arg ns "$NS" --arg kvm "$KVM" '
      .items[] | select(.metadata.namespace != $ns and .status.phase == "Pending")
      | select([.spec.containers[].resources.requests[$kvm] // empty] | length > 0)
      | select(any(.status.conditions[]?; .type == "PodScheduled" and .status == "False"))
      | "unschedulable \(.metadata.namespace)/\(.metadata.name)"' <<<"$pods") || return 1
  placed=$(jq -c '[.items[] | select(.spec.nodeName) | "\(.metadata.namespace)/\(.metadata.name)"]' <<<"$pods") || return 1
  refused=$(kubectl get events -A --field-selector reason=FailedScheduling -o json | jq -r --arg ns "$NS" --argjson placed "$placed" '
      .items[] | select(.metadata.namespace != $ns and (.message | test("kubevirt.io/kvm")))
      | select((now - ((.lastTimestamp // .eventTime // .metadata.creationTimestamp) | sub("\\.[0-9]+"; "") | fromdateiso8601)) < 90)
      | "\(.metadata.namespace)/\(.involvedObject.name)" as $pod | select($placed | index($pod) | not)
      | "refused \($pod): \(.message)"') || return 1
  w9=$(kubectl -n orbit-cloud-sandboxes get pods -l orbit.dev/sandbox-kind=windows -o json | jq -r '
      .items[] | select(.metadata.name | startswith("sandbox-windows-canary-") | not)
      | "W9 sandbox orbit-cloud-sandboxes/\(.metadata.name) (\(.status.phase))"') || return 1
  printf '%s\n' "$pending" "$refused" "$w9" | grep -v '^$' || true
}

if [ "${1:-}" = --check ]; then
  now=$(owed) || { echo "cannot read the cluster"; exit 1; }
  [ -z "$now" ] || { echo "$now"; exit 1; }
  exit 0
fi

# One watcher at a time: a new one ends the one before it (a killed ssh leaves its remote loop running).
PIDFILE=/root/orbit-microvm-spike/kvm-yield.pid
old=$(cat "$PIDFILE" 2>/dev/null)
[ -n "$old" ] && [ "$old" != $$ ] && kill "$old" 2>/dev/null && echo "$(date -u +%FT%TZ) ended the previous watcher ($old)"
echo $$ > "$PIDFILE"
fails=0 looks=0
while :; do
  avail=$(awk '$1 == "MemAvailable:" { print $2 }' /proc/meminfo)
  if [ "$avail" -lt "$FLOOR_KIB" ]; then
    all=$(kubectl -n "$NS" get pods -o name 2>/dev/null)
    if [ -n "$all" ]; then
      why="memory: MemAvailable $((avail / 1024)) MiB, under the 6 GiB floor"
      echo "$(date -u +%FT%TZ) YIELD for $why"
      printf '%s %s\n' "$(date -u +%FT%TZ)" "$why" >> "$FLAG"
      # shellcheck disable=SC2086 # one name a word
      kubectl -n "$NS" delete $all --grace-period=5 --wait=false
    fi
  fi
  if need=$(owed); then
    fails=0
    case $need in "") looks=0 ;; *"W9 sandbox"*) looks=3 ;; *) looks=$((looks + 1)) ;; esac
    if [ "$looks" -ge 3 ]; then
      mine=$(kubectl -n "$NS" get pods -o json | jq -r --arg kvm "$KVM" '
        .items[] | select(.status.phase == "Running" or .status.phase == "Pending")
        | select([.spec.containers[].resources.requests[$kvm] // empty] | length > 0) | .metadata.name')
      if [ -n "$mine" ]; then
        echo "$(date -u +%FT%TZ) YIELD for: $(echo "$need" | tr '\n' ';')"
        printf '%s %s\n' "$(date -u +%FT%TZ)" "$(echo "$need" | tr '\n' ';')" >> "$FLAG"
        # shellcheck disable=SC2086 # one name a word
        kubectl -n "$NS" delete pod $mine --grace-period=5 --wait=false
      fi
    fi
  else
    fails=$((fails + 1))
    [ "$fails" -eq 3 ] && echo "$(date -u +%FT%TZ) cannot read the cluster (3 tries in a row)"
  fi
  sleep 10
done
