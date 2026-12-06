#!/bin/bash
# Runs ON .3 as the transient unit orbit-gate-watch (started by 08-watch-runner-pods.sh); see there.
since=$1; end=$(( $(date +%s) + $2 * 3600 )); s0=$(date -d "$since" +%s)
rm -f /tmp/orbit-gate-watch-done; declare -A done; jcur=$(journalctl -u orbit-pod-egress-gate --show-cursor -n 0 -q 2>/dev/null | sed -n 's/^-- cursor: //p')
echo "watching from $since until $(date -u -d @$end +%FT%TZ)"
secs() { echo $(( $(date -d "$2" +%s) - $(date -d "$1" +%s) )); }
while [ "$(date +%s)" -lt $end ]; do
  for ns in orbit-cloud orbit-cloud-sandboxes; do
    kubectl get pods -n $ns -o json 2>/dev/null | jq -r '.items[] | select(.metadata.labels["orbit.dev/netpol-window-probe"] == null) | [.metadata.name, .metadata.creationTimestamp, ((.status.conditions // [])[] | select(.type=="Ready" and .status=="True") | .lastTransitionTime) // "-"] | @tsv' |
    while IFS=$'\t' read -r p c r; do
      [ "$(date -d "$c" +%s)" -lt $s0 ] && continue
      key=$ns/$p; [ -n "${done[$key]:-}" ] && continue
      [ "$r" = - ] && continue
      l=-
      if [ $ns = orbit-cloud ]; then
        lt=$(kubectl logs -n $ns $p 2>/dev/null | grep -m1 'runner link: connection' | sed -n 's/^\[orbit-runner \([^]]*\)\].*/\1/p')
        [ -z "$lt" ] && continue
        l=$(secs "$c" "$lt")
      fi
      echo "$(date -u +%FT%TZ) NEW $key created $c ready_s $(secs "$c" "$r") link_connected_s $l"
      echo "$key" >> /tmp/orbit-gate-watch-done
    done
  done
  while read -r k; do done[$k]=1; done < <(sort -u /tmp/orbit-gate-watch-done 2>/dev/null)
  j=$(journalctl -u orbit-pod-egress-gate --after-cursor="$jcur" --show-cursor -o cat -q 2>/dev/null)
  nc=$(echo "$j" | sed -n 's/^-- cursor: //p'); [ -n "$nc" ] && jcur=$nc
  echo "$j" | grep -v '^-- cursor' | grep -v 'programmed Pod IPs' | grep . | sed "s/^/$(date -u +%FT%TZ) GATE-JOURNAL /"
  systemctl is-active -q orbit-pod-egress-gate || echo "$(date -u +%FT%TZ) GATE UNIT $(systemctl is-active orbit-pod-egress-gate)"
  sleep 10
done
rm -f /tmp/orbit-gate-watch-done
echo "watch ended; gate NRestarts=$(systemctl show -p NRestarts --value orbit-pod-egress-gate); journal error lines total: $(journalctl -u orbit-pod-egress-gate -o cat --no-pager | grep -ciE 'sync failed|error|fail')"
