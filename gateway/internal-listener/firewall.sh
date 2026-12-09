#!/bin/sh
# Who may reach the internal TLS listener (README.md, "Who may reach it"): connections that arrive on INTERFACE for
# ADDRESS:443 from any source but the ones named are refused with a TCP reset.
#
#   firewall.sh INTERFACE ADDRESS SOURCE [SOURCE...]
#   firewall.sh --remove
#
# Docker publishes the listener's port by a DNAT that the host's INPUT rules never see, so the rules are in a chain of
# their own, ORBIT-GATEWAY-INTERNAL, jumped to from DOCKER-USER, which Docker keeps first in FORWARD and never flushes.
# The jump matches what the client asked for (--ctorigdst, --ctorigdstport), not the gateway container's address, which
# changes when the container is recreated. The chain is replaced in one transaction, so there is no moment without it.
# Nothing here survives a restart of the host: orbit-gateway-internal-firewall.service runs it again as the host
# starts. To change the interface or the address, --remove first.
set -eu
CHAIN=ORBIT-GATEWAY-INTERNAL
PORT=443
remove() {
  iptables -S DOCKER-USER 2>/dev/null | grep -- "-j $CHAIN\$" | sed 's/^-A /-D /' | while read -r rule; do
    # shellcheck disable=SC2086  # a saved rule, split into its words again
    iptables $rule
  done
  iptables -F "$CHAIN" 2>/dev/null || true
  iptables -X "$CHAIN" 2>/dev/null || true
}
if [ "${1:-}" = "--remove" ]; then
  remove
  echo "gateway-internal-firewall: removed"
  exit 0
fi
[ $# -ge 3 ] || { sed -n '2,6p' "$0" >&2; exit 2; }
interface="$1"
address="$2"
shift 2
{
  echo '*filter'
  echo ":$CHAIN - [0:0]"
  for source in "$@"; do echo "-A $CHAIN -s $source/32 -j RETURN"; done
  echo "-A $CHAIN -p tcp -j REJECT --reject-with tcp-reset"
  echo 'COMMIT'
} | iptables-restore --noflush
set -- -i "$interface" -p tcp -m conntrack --ctorigdst "$address" --ctorigdstport "$PORT" --ctdir ORIGINAL -j "$CHAIN"
iptables -C DOCKER-USER "$@" 2>/dev/null || iptables -I DOCKER-USER 1 "$@"
