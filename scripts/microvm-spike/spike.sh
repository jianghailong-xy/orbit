#!/usr/bin/env bash
# Drive the microVM spike on .3 from HPC: every kubectl runs on .3 over ssh (docs/cloud-runner-microvm-spike.md).
#
#   spike.sh check-host                      prove the ssh target is .3 (10.66.0.3, hostname gateway)
#   spike.sh ship-image TAG                  docker save | zstd | ssh .3 k3s ctr import
#   spike.sh setup                           namespace, a verbatim copy of orbit-cloud/runner-egress, the scripts
#   spike.sh scripts                         refresh the spike-scripts ConfigMap from pod/
#   spike.sh pin                             keep $SPIKE_IMAGE and the runner image in use (k8s/pin-pod.yaml), so the
#                                            kubelet's image GC leaves them alone
#   spike.sh qsd NAME IMAGE                  start a confined qemu-storage-daemon for kubernetes/microvm-spike/IMAGE
#   spike.sh qsd-stop NAME
#   spike.sh clh-up NAME QSD ROOT MEM [GUEST_ARGS]   create a Cloud Hypervisor Pod (ROOT blk|pmem, MEM e.g. 4G or
#                                                    4608M) from image $SPIKE_IMAGE
#   spike.sh idle-up COUNT ROOT MEM [GUEST_ARGS]     COUNT runners in one Pod (k8s/idle-pod.yaml), VM N on qsd iN
#   spike.sh pages-up NAME runc REPS                     probes/page-size.sh: guest/go-std.sh natively, or in a VM
#   spike.sh pages-up NAME vm SHARED INIT_ON_ALLOC REPS  whose memory is SHARED on (the design's) or off
#   spike.sh runc-init                       the baseline's PVC and its one-time root init Pod
#   spike.sh runc-up                         create the runc baseline Pod
#   spike.sh push NAME|runc PAYLOAD_TAR      unpack the payload (build-payload.sh) into the runner's /home/orbit/spike
#   spike.sh update NAME|runc FILE...        replace files of the unpacked payload (e.g. a changed bench.sh)
#   spike.sh bench NAME|runc STEP [REP]      one bench.sh step as uid 10001 in a guest or in the runc baseline
#   spike.sh ab NAME STEP REPS               STEP REPS times in each runner, alternating which goes first
#   spike.sh guest NAME < script             run a script as root in the Pod's guest
#   spike.sh put NAME PORT < file            stream a file to a listener the guest opened on PORT
#   spike.sh runc < script                   run a script as uid 10001 in the baseline's runner container
#   spike.sh down NAME                       delete a Pod and wait until it is gone
#   spike.sh k ARGS...                       kubectl ARGS on .3
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
NS=orbit-microvm-spike
RUNNER_IMAGE=10.66.0.3:30500/orbit-cloud-runner@sha256:e8cfc001999dec7e2db46e7a9ec698a576faf75ba7f9274ca7cc4b9a42e3c10b
REMOTE=/root/orbit-microvm-spike
# On .3 itself (on3.sh runs the window's phases there), commands run locally; anywhere else, over ssh.
if [ "$(hostname)" = gateway ] && ip -4 -o addr show wg1 2>/dev/null | grep -q ' 10\.66\.0\.3/'; then
  s3() { bash -c "$*"; }
else
  s3() { ssh -p 1522 -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 root@10.66.0.3 "$@"; }
fi
k() { s3 kubectl -n "$NS" "$@"; }
# Creates a Pod from stdin on .3 and prints .3's own clock (ms) just before and after: the wake time's start.
CREATE='echo "create-start $(date -u +%FT%T.%3NZ)"; kubectl create -f - -o name; echo "create-returned $(date -u +%FT%T.%3NZ)"'

# Checked before every KVM Pod (the agreement with the Windows sandbox coordinator): no other session's window open
# (HOLD on .3, created by hand on its "window start" and removed on its "window end"), no yield by the KVM-yield
# watcher in the last 10 minutes, and nothing the watcher's own check says the slot is owed to (probes/kvm-yield.sh).
kvm_ok() {
  s3 "if [ -e $REMOTE/HOLD ]; then echo \"on hold: \$(cat $REMOTE/HOLD)\"; exit 1; fi
      f=$REMOTE/YIELDED; if [ -e \$f ] && [ \$(( \$(date +%s) - \$(stat -c %Y \$f) )) -lt 600 ]; then
        echo 'the spike yielded in the last 10 minutes:'; tail -1 \$f; exit 1; fi" >&2 || return 1
  s3 "bash -s -- --check" < "$HERE/probes/kvm-yield.sh" >&2 || { echo "a KVM slot is owed elsewhere (above)" >&2; return 1; }
}
render() { # FILE KEY=VALUE...
  local file=$1; shift
  local text; text=$(cat "$HERE/k8s/$file")
  for kv in "$@"; do text=${text//@${kv%%=*}@/${kv#*=}}; done
  if grep -q '@[A-Z_]*@' <<<"$text"; then echo "unfilled placeholder in $file" >&2; exit 1; fi
  printf '%s\n' "$text"
}

cmd=${1:?usage: see the header of spike.sh}; shift
case "$cmd" in
check-host)
  s3 'echo "hostname=$(hostname) wg1=$(ip -4 -o addr show wg1 | awk "{print \$4}") node=$(kubectl get nodes -o name)"' ;;
ship-image)
  tag=${1:?TAG}
  docker save "$tag" | zstd -q -T4 -3 | s3 'zstd -q -d | k3s ctr -n k8s.io images import - && k3s ctr -n k8s.io images ls -q | grep -F '"docker.io/library/$tag"'' ;;
setup)
  render namespace.yaml | s3 kubectl apply -f -
  # runner-egress exactly as orbit-cloud has it, renamed into the spike namespace.
  s3 "kubectl -n orbit-cloud get networkpolicy runner-egress -o json \
      | jq '{apiVersion, kind, metadata: {name: .metadata.name, namespace: \"$NS\"}, spec}' > $REMOTE/runner-egress.json \
      && kubectl apply --dry-run=server -f $REMOTE/runner-egress.json && kubectl apply -f $REMOTE/runner-egress.json \
      && diff <(kubectl -n orbit-cloud get networkpolicy runner-egress -o json | jq -S .spec) \
              <(kubectl -n $NS get networkpolicy runner-egress -o json | jq -S .spec) && echo 'runner-egress spec identical'"
  "$0" scripts ;;
scripts)
  s3 "mkdir -p $REMOTE/pod"
  scp -q -P 1522 -o BatchMode=yes "$HERE/pod/launcher.sh" "$HERE/pod/guest-exec" "$HERE/host/qsd-start.sh" \
    "$HERE/host/qsd-librbd.conf" root@10.66.0.3:"$REMOTE/pod/"
  s3 "mv $REMOTE/pod/qsd-start.sh $REMOTE/pod/qsd-librbd.conf $REMOTE/ && kubectl -n $NS create configmap spike-scripts \
      --from-file=launcher.sh=$REMOTE/pod/launcher.sh --from-file=guest-exec=$REMOTE/pod/guest-exec \
      --dry-run=client -o yaml | kubectl apply -f -" ;;
pin)
  k delete pod spike-image-pin --ignore-not-found --wait=true
  render pin-pod.yaml IMAGE="${SPIKE_IMAGE:?SPIKE_IMAGE=orbit-microvm-spike:TAG}" RUNNER_IMAGE="$RUNNER_IMAGE" | s3 kubectl apply -f -
  s3 "kubectl -n $NS wait --for=condition=Ready pod/spike-image-pin --timeout=120s" ;;
qsd)
  s3 "echo \"qsd-start \$(date -u +%FT%T.%3NZ)\"; $REMOTE/qsd-start.sh ${1:?NAME} ${2:?IMAGE}" ;;
qsd-stop)
  s3 "systemctl stop orbit-microvm-spike-qsd-${1:?NAME}; systemctl is-active orbit-microvm-spike-qsd-$1 || true" ;;
clh-up)
  name=${1:?NAME} qsd=${2:?QSD} root=${3:?ROOT} mem=${4:?MEM} args=${5:-}
  image=${SPIKE_IMAGE:?SPIKE_IMAGE=orbit-microvm-spike:TAG, as imported}
  kvm_ok || exit 1
  # The guest's memory, plus 512 MiB for Cloud Hypervisor and the root file's page cache charged to the container.
  case $mem in
  *G) vmm_memory=$(( ${mem%G} * 1024 + 512 ))Mi ;;
  *M) vmm_memory=$(( ${mem%M} + 512 ))Mi ;;
  *) echo "MEM: whole GiB or MiB, e.g. 4G or 4608M" >&2; exit 2 ;;
  esac
  render clh-pod.yaml NAME="$name" IMAGE="$image" QSD="$qsd" ROOT="$root" MEM="$mem" VMM_MEMORY="$vmm_memory" \
    GUEST_ARGS="$args" | s3 "$CREATE" ;;
idle-up)
  count=${1:?COUNT} root=${2:?ROOT} mem=${3:?MEM} args=${4:-}
  kvm_ok || exit 1
  render idle-pod.yaml IMAGE="${SPIKE_IMAGE:?SPIKE_IMAGE=orbit-microvm-spike:TAG}" COUNT="$count" ROOT="$root" MEM="$mem" \
    GUEST_ARGS="$args" | s3 "$CREATE" ;;
pages-up)
  name=${1:?NAME} kind=${2:?runc or vm}; shift 2
  # The script doubles as the VM's read-only disk, so it is padded to whole sectors.
  (cat "$HERE/guest/go-std.sh"; head -c 512 /dev/zero | tr '\0' '\n') | head -c "$(( ($(stat -c %s "$HERE/guest/go-std.sh") + 511) / 512 * 512 ))" \
    | s3 "cat > /tmp/go-std.img && kubectl -n $NS create configmap spike-bench --from-file=go-std.img=/tmp/go-std.img --dry-run=client -o yaml | kubectl apply -f - >/dev/null && rm /tmp/go-std.img"
  if [ "$kind" = runc ]; then
    render pages-runc-pod.yaml NAME="$name" RUNNER_IMAGE="$RUNNER_IMAGE" REPS="${1:?REPS}" | s3 "$CREATE"
  else
    kvm_ok || exit 1
    render pages-vm-pod.yaml NAME="$name" IMAGE="${SPIKE_IMAGE:?SPIKE_IMAGE=orbit-microvm-spike:TAG}" SHARED="${1:?SHARED}" \
      INIT_ON_ALLOC="${2:?INIT_ON_ALLOC}" REPS="${3:?REPS}" | s3 "$CREATE"
  fi ;;
runc-init)
  render runc-pvc.yaml | s3 kubectl apply -f -
  render runc-init-pod.yaml RUNNER_IMAGE="$RUNNER_IMAGE" | s3 kubectl apply -f -
  s3 "kubectl -n $NS wait --for=jsonpath='{.status.phase}'=Succeeded pod/spike-runc-init --timeout=600s \
      && kubectl -n $NS logs spike-runc-init && kubectl -n $NS delete pod spike-runc-init --wait" ;;
runc-up)
  render runc-pod.yaml RUNNER_IMAGE="$RUNNER_IMAGE" | s3 "$CREATE" ;;
runc-load)
  tar=${1:?PAYLOAD_TAR}
  sum=$(sha256sum < "$tar" | cut -d' ' -f1)
  "$0" down spike-runc
  s3 'mkdir -p /var/lib/orbit-microvm-spike && chmod 0755 /var/lib/orbit-microvm-spike'
  start=$(date +%s.%N)
  s3 'cat > /var/lib/orbit-microvm-spike/payload.tar && chmod 0644 /var/lib/orbit-microvm-spike/payload.tar' < "$tar"
  echo "payload copied to .3 in $(awk -v a="$start" -v b="$(date +%s.%N)" 'BEGIN { printf "%.1f", b - a }') s"
  render runc-load-pod.yaml RUNNER_IMAGE="$RUNNER_IMAGE" SUM="$sum" | s3 kubectl create -f -
  s3 "kubectl -n $NS wait --for=jsonpath='{.status.phase}'=Succeeded pod/spike-runc-load --timeout=900s; \
      kubectl -n $NS logs spike-runc-load; kubectl -n $NS delete pod spike-runc-load --wait; \
      rm -f /var/lib/orbit-microvm-spike/payload.tar" ;;
push)
  target=${1:?NAME or runc} tar=${2:?PAYLOAD_TAR}
  sum=$(sha256sum < "$tar" | cut -d' ' -f1)
  start=$(date +%s.%N)
  if [ "$target" = runc ]; then
    # Every argument must survive ssh joining them with spaces: no quoting, no shell syntax.
    echo 'mkdir -p /home/orbit/spike' | "$0" runc
    k exec -i spike-runc -c runner -- dd of=/home/orbit/spike/payload.tar bs=1M status=none < "$tar"
  else
    echo 'mkdir -p /home/orbit/spike && chown 10001:10001 /home/orbit/spike && rm -f /home/orbit/spike/payload.tar
      (setsid socat -u VSOCK-LISTEN:1025 CREATE:/home/orbit/spike/payload.tar >/run/put.log 2>&1 &); sleep 1' | "$0" guest "$target"
    k exec -i "$target" -c vmm -- python3 /opt/spike-scripts/guest-exec --put 1025 < "$tar"
  fi
  echo "payload sent in $(awk -v a="$start" -v b="$(date +%s.%N)" 'BEGIN { printf "%.1f", b - a }') s"
  unpack="cd /home/orbit/spike && echo '$sum  payload.tar' | sha256sum -c && tar -xf payload.tar && rm payload.tar && sync && ls"
  if [ "$target" = runc ]; then echo "$unpack" | "$0" runc; else echo "$unpack && chown -R 10001:10001 ." | "$0" guest "$target"; fi ;;
update)
  # Sends each file whole, base64 in the script, and prints its sha256 there and here.
  target=${1:?NAME or runc}; shift
  for f in "${@:?FILE...}"; do
    dest=/home/orbit/spike/$(basename "$f")
    script="base64 -d > $dest.new <<'EOF'
$(base64 < "$f")
EOF
chmod 0755 $dest.new && mv $dest.new $dest && sync && sha256sum $dest"
    if [ "$target" = runc ]; then echo "$script" | "$0" runc
    else echo "$script && chown 10001:10001 $dest" | "$0" guest "$target"; fi
    echo "$(sha256sum < "$f" | cut -d' ' -f1)  (sent)"
  done ;;
bench)
  # The step runs detached inside the runner, and this side polls every 10 s for its exit status, then prints its
  # output: a kubectl exec (or the guest's vsock connection) dropped during a long, quiet step cannot end it.
  # bench.sh times the step itself, so the polling does not change the measured time.
  target=${1:?NAME or runc} step=${2:?STEP} rep=${3:-0}
  run=/home/orbit/spike/run/$step-$rep
  if [ "$target" = runc ]; then
    pod=spike-runc via=("$0" runc) cmd="bash /home/orbit/spike/bench.sh runc $step $rep"
  else
    pod=$target via=("$0" guest "$target")
    cmd="setpriv --reuid=10001 --regid=10001 --clear-groups --inh-caps=-all env -i HOME=/home/orbit"
    cmd+=" PATH=/usr/local/bin:/usr/bin:/bin bash /home/orbit/spike/bench.sh clh $step $rep"
  fi
  echo "mkdir -p /home/orbit/spike/run && rm -f $run.out $run.rc
    setsid -f sh -c '$cmd >$run.out 2>&1; echo \$? >$run.rc' </dev/null >/dev/null 2>&1" | "${via[@]}"
  for _ in $(seq 1 720); do   # at most two hours
    echo "test -e $run.rc" | "${via[@]}" 2>/dev/null && break
    k get pod "$pod" -o name >/dev/null 2>&1 || { echo "$pod is gone: $step $rep did not finish" >&2; exit 1; }
    sleep 10
  done
  echo "cat $run.out; exit \$(cat $run.rc)" | "${via[@]}" ;;
ab)
  name=${1:?NAME} step=${2:?STEP} reps=${3:?REPS}
  for rep in $(seq 1 "$reps"); do
    if [ $((rep % 2)) = 1 ]; then order="runc $name"; else order="$name runc"; fi
    for target in $order; do "$0" bench "$target" "$step" "$rep"; done
  done ;;
guest)
  k exec -i "${1:?NAME}" -c vmm -- python3 /opt/spike-scripts/guest-exec ;;
put)
  k exec -i "${1:?NAME}" -c vmm -- python3 /opt/spike-scripts/guest-exec --put "${2:?PORT}" ;;
runc)
  k exec -i spike-runc -c runner -- bash -s ;;
down)
  k delete pod "${1:?NAME}" --ignore-not-found --wait=true --timeout=300s ;;
k)
  k "$@" ;;
*)
  echo "unknown command $cmd" >&2; exit 2 ;;
esac
