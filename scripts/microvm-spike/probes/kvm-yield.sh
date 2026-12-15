#!/bin/bash
# Run on .3 (ssh ... 'bash -s' < kvm-yield.sh) for as long as the spike may hold a KVM slot: the agreement with the
# sandbox coordinator is to give the slot back within about a minute when a user's sandbox waits for one.
#
# Every 10 s: if a Pod outside the spike's namespace that asks for a KVM slot is Pending, or the scheduler refused
# one for want of a slot in the last 90 s (the manager deletes such a Pod and queues the sandbox again, §16.11),
# every spike Pod holding a slot is deleted at once and /root/orbit-microvm-spike/YIELDED records when and for
# whom. The measurement driver starts no KVM Pod while that file is younger than 10 minutes. It prints only when
# it yields or cannot read the cluster.
NS=orbit-microvm-spike
KVM=devices.kubevirt.io/kvm
FLAG=/root/orbit-microvm-spike/YIELDED
fails=0
while :; do
  if waiting=$(kubectl get pods -A -o json | jq -r --arg ns "$NS" --arg kvm "$KVM" '
        .items[] | select(.metadata.namespace != $ns and .status.phase == "Pending")
        | select([.spec.containers[].resources.requests[$kvm] // empty] | length > 0)
        | "pending \(.metadata.namespace)/\(.metadata.name)"') \
     && refused=$(kubectl get events -A --field-selector reason=FailedScheduling -o json | jq -r --arg ns "$NS" '
        .items[] | select(.metadata.namespace != $ns and (.message | test("kubevirt.io/kvm")))
        | select((now - ((.lastTimestamp // .eventTime // .metadata.creationTimestamp) | sub("\\.[0-9]+"; "") | fromdateiso8601)) < 90)
        | "refused \(.metadata.namespace)/\(.involvedObject.name): \(.message)"'); then
    fails=0
    need="$waiting$refused"
    if [ -n "$need" ]; then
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
