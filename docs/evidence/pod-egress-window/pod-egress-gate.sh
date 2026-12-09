#!/bin/sh
# orbit-pod-egress-gate: drop every new connection from a Pod until kube-router has programmed that
# Pod's firewall chain.
#
# Why: kube-router (k3s's embedded network policy controller) gives each local Pod a KUBE-POD-FW-*
# chain, keyed by the Pod's IP, only after it sees the Pod's IP in the API - about 0.1-1.3 s after
# the Pod's containers are already running. Until then the Pod's packets match no kube-router rule
# and are accepted whatever NetworkPolicy its namespace has: the LAN, the node, other Pods. A
# connection opened then stays open afterwards (kube-router accepts ESTABLISHED traffic).
#
# How: kube-router writes a "-A KUBE-ROUTER-FORWARD -s <pod ip>/32 ... -j KUBE-POD-FW-..." rule for
# each local Pod in the same atomic iptables-restore that installs the Pod's policy rules. This
# script mirrors that list of IPs into ORBIT-POD-GATE (mangle table) as RETURN rules, ending in DROP,
# and hooks it at the top of mangle PREROUTING for traffic entering from the Pod bridge. A NEW packet
# from a Pod whose IP kube-router has not programmed yet is dropped before any filter chain sees it,
# whatever its destination. DROP rather than REJECT: a TCP SYN is resent after ~1 s, by when the Pod
# is programmed and its policy decides. The mangle table is one kube-router never rewrites.
#
# Usage: orbit-pod-egress-gate.sh           sync once (install the chain and jump; before k3s starts
#                                           there is nothing programmed, so every Pod is held)
#        orbit-pod-egress-gate.sh --loop    sync once, then every $INTERVAL seconds
# Fails closed: while this is not running new Pods keep the access they were last given (none, for
# a Pod started since). To remove it see the report's rollback.
set -eu
POD_CIDR=${POD_CIDR:-10.42.0.0/16}
BRIDGE=${BRIDGE:-cni0}
INTERVAL=${INTERVAL:-0.25}
IPT=${IPT:-iptables}
CHAIN=ORBIT-POD-GATE

programmed() {
  $IPT -w 5 -S KUBE-ROUTER-FORWARD 2>/dev/null |
    sed -n 's|^-A KUBE-ROUTER-FORWARD -s \([0-9.]*\)/32 .*-j KUBE-POD-FW-.*|\1|p' | sort -u
}

# Replace the chain in one transaction when its stamp (a digest of the IP list) differs.
sync_chain() {
  ips=$1
  stamp="orbit-pod-egress-gate $(printf '%s\n' "$ips" | md5sum | cut -c1-12)"
  $IPT -w 5 -t mangle -S $CHAIN 2>/dev/null | grep -qF "$stamp" && return 0
  { echo '*mangle'
    echo ":$CHAIN - [0:0]"
    echo "-A $CHAIN -m comment --comment \"$stamp\""
    echo "-A $CHAIN -m conntrack ! --ctstate NEW -j RETURN"
    for ip in $ips; do echo "-A $CHAIN -s $ip/32 -j RETURN"; done
    echo "-A $CHAIN -m comment --comment \"Pod not yet programmed by kube-router\" -j DROP"
    echo COMMIT
  } | $IPT-restore -w 5 --noflush
  echo "orbit-pod-egress-gate: $(printf '%s\n' $ips | grep -c .) programmed Pod IPs ($stamp)"
}

ensure_jump() {
  $IPT -w 5 -t mangle -C PREROUTING -i "$BRIDGE" -s "$POD_CIDR" -j $CHAIN 2>/dev/null && return 0
  $IPT -w 5 -t mangle -I PREROUTING 1 -i "$BRIDGE" -s "$POD_CIDR" -j $CHAIN
  echo "orbit-pod-egress-gate: jump installed in mangle PREROUTING for $BRIDGE $POD_CIDR"
}

last=x; n=0
sync_once() {
  ips=$(programmed)
  # Every 20th pass re-reads the chain and jump even when the list is unchanged.
  if [ "$ips" != "$last" ] || [ $n -eq 0 ]; then sync_chain "$ips"; ensure_jump; last=$ips; fi
  n=$(( (n + 1) % 20 ))
}

sync_once
if [ "${1:-}" = --loop ]; then
  while sleep "$INTERVAL"; do sync_once || echo "orbit-pod-egress-gate: sync failed" >&2; done
fi
