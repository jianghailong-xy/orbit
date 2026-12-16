#!/bin/bash
# What the guest's network path costs (the design's "passt with CLH" risk; not a gate). On .3, through on3.sh:
#
#   passt-throughput.sh POD [MIB]      (default 2048 MiB each way)
#
# A TCP server in the Pod's vmm container, on the Pod's own address, and a client in the guest: every byte crosses
# virtio-net, vhost-user and passt, and none leaves the Pod, so neither .3's network card nor the NetworkPolicy is in
# the way. For each direction: the rate, and the CPU time of passt (the net container) and of the vmm container (the
# VMM, the guest's vCPUs, and this test's own server).
set -euo pipefail
S=$(cd "$(dirname "$0")/.." && pwd)/spike.sh
POD=${1:?POD} MIB=${2:-2048} PORT=5201
[ "$(hostname)" = gateway ] || { echo "run it on .3, through on3.sh" >&2; exit 2; }
json=$("$S" k get pod "$POD" -o json)
ip=$(jq -r .status.podIP <<<"$json")
cg() { # CONTAINER -> its cgroup
  find /sys/fs/cgroup/kubepods.slice -type d \
    -name "cri-containerd-$(jq -r --arg c "$1" '.status.containerStatuses[] | select(.name == $c) | .containerID | sub("^containerd://"; "")' <<<"$json").scope" | head -1
}
net=$(cg net) vmm=$(cg vmm)
usage() { awk '$1 == "usage_usec" { print $2 }' "$1/cpu.stat"; }
server='
import socket, sys
s = socket.create_server((sys.argv[1], int(sys.argv[2]))); s.settimeout(120)
buf = bytes(1 << 20)
for _ in range(2):
    c, _ = s.accept()
    if c.recv(1) == b"D":                     # the guest downloads
        for _ in range(int(sys.argv[3])): c.sendall(buf)
        c.close()
    else:                                     # the guest uploads, then waits for the count
        n = 0
        while True:
            d = c.recv(1 << 20)
            if not d: break
            n += len(d)
        c.sendall(str(n).encode()); c.close()'
# On stdin: spike.sh joins its arguments with spaces, which a script would not survive.
"$S" k exec -i "$POD" -c vmm -- python3 - "$ip" "$PORT" "$MIB" <<<"$server" &
srv=$!
sleep 3
for dir in D U; do
  n0=$(usage "$net") v0=$(usage "$vmm")
  rate=$("$S" guest "$POD" <<EOF
python3 - <<'PY'
import socket, time
mib, d = $MIB, b"$dir"
c = socket.create_connection(("$ip", $PORT), timeout=60)
t = time.monotonic(); c.sendall(d); n = 0
if d == b"D":
    while True:
        b = c.recv(1 << 20)
        if not b: break
        n += len(b)
else:
    buf = bytes(1 << 20)
    for _ in range(mib): c.sendall(buf)
    c.shutdown(socket.SHUT_WR); n = int(c.recv(64))
t = time.monotonic() - t
assert n == mib << 20, n
print(f"{mib} MiB in {t:.2f} s = {n * 8 / t / 1e9:.2f} Gbit/s")
PY
EOF
)
  n1=$(usage "$net") v1=$(usage "$vmm")
  awk -v d="$([ $dir = D ] && echo download || echo upload)" -v r="$rate" -v n="$((n1 - n0))" -v v="$((v1 - v0))" \
    'BEGIN { printf "guest %s: %s; CPU: passt %.1f s, vmm container %.1f s\n", d, r, n / 1e6, v / 1e6 }'
done
wait "$srv"
