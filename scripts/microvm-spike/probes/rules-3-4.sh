#!/usr/bin/env bash
# Owner rules 3 and 4, on .3 (ssh -p 1522 root@10.66.0.3 'bash -s' < rules-3-4.sh): has k3s restarted, or has its or
# containerd's configuration, a RuntimeClass or a NetworkPolicy been written since the spike's task started? For each it
# prints the newest write, and every write since then with who made it. Reads only.
set -euo pipefail
SINCE=${SINCE:-2026-12-15T01:44:47Z}
show() { # WHAT: "TIME NAME" lines on stdin
  local rows
  rows=$(sort -r)
  echo "$1: $(wc -l <<<"$rows") checked, newest write $(head -1 <<<"$rows")"
  awk -v since="$SINCE" '$1 > since { print "  written since the spike began: " $0; n++ } END { if (!n) print "  none written since the spike began" }' <<<"$rows"
}
echo "on $(hostname), wg1 $(ip -4 -o addr show wg1 | awk '{ print $4 }'), $(date -u +%FT%TZ); the spike began $SINCE"
started=$(systemctl show k3s -p ActiveEnterTimestamp --value --timestamp=unix)
echo "$(date -u -d "$started" +%FT%TZ) k3s.service" | show "k3s starts"
find /etc/rancher /var/lib/rancher/k3s/agent/etc /var/lib/rancher/k3s/server/manifests /etc/systemd/system/k3s.service* \
  -type f -printf '%T@ %p\n' | while read -r t f; do echo "$(date -u -d "@$t" +%FT%TZ) $f"; done |
  show "k3s's and containerd's configuration files"
for kind in runtimeclass networkpolicy; do
  kubectl get $kind -A -o json --show-managed-fields |
    jq -r '.items[] | . as $o | (.metadata.managedFields | max_by(.time)) | "\(.time) \($o.metadata.namespace // "-")/\($o.metadata.name), by \(.manager)"' |
    show "$kind"
done
