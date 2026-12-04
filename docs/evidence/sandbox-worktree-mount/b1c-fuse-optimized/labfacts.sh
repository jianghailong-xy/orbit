#!/usr/bin/env bash
# Spike B1c: what the lab runs (read only). The runsc release and flags, the sandbox Pod's shape, the NetworkPolicy,
# and the host conditions the lab VM runs under.
. "$(dirname "$0")/env.sh"
echo "== runsc"
vm 'runsc --version; echo; echo "-- /etc/containerd/runsc.toml"; sudo cat /etc/containerd/runsc.toml; echo "-- containerd runtime entry"; sudo grep -n -A6 "runsc" /var/lib/rancher/k3s/agent/etc/containerd/config.toml | head -20'
echo "== the running sandbox (runsc argv of namespace b1c-spike, Pod sbx)"
vm 'ps -eo args | grep -E "runsc(-sandbox| ).*(boot|--root)" | grep -v grep | head -3 | cut -c1-1500'
echo "== Pod"
K get pod sbx -o jsonpath='{.spec.runtimeClassName}{"\n"}{.spec.containers[0].securityContext}{"\n"}{.spec.containers[0].resources}{"\n"}{.status.phase}{" on "}{.spec.nodeName}{"\n"}'
K get runtimeclass gvisor -o jsonpath='{.metadata.name}{" handler "}{.handler}{"\n"}'
echo "== NetworkPolicy in b1c-spike"
K get networkpolicy -o wide
echo "== node"
"$L/bin/kubectl" --kubeconfig "$L/kubeconfig.json" get nodes -o jsonpath='{range .items[*]}{.metadata.name}{" "}{.status.nodeInfo.kubeletVersion}{" kernel "}{.status.nodeInfo.kernelVersion}{" allocatable "}{.status.allocatable.cpu}{" cpu "}{.status.allocatable.memory}{"\n"}{end}'
echo "== FUSE INIT as the daemon saw it (the runner stand-in's log)"
vm "sudo grep -h 'kernel INIT' $RUN/runner.log | tail -1"
echo "== kit binaries"
(cd "$B1C" && sha256sum bin/b1c*)
echo "== the lab VM's service on its host (shared with other work)"
systemctl show orbit-mr-lab.service -p MemoryLow -p CPUWeight -p MemoryMax -p CPUQuotaPerSecUSec | cat
uptime
free -m | head -3
