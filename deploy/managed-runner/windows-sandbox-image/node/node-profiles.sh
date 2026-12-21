#!/usr/bin/env bash
# node-profiles.sh install|print|remove: the two Localhost profiles every Windows sandbox Pod and bake Pod names (§4, §9),
# and every VM runner Pod (docs/cloud-runner-microvm-contract.md §1), on the node itself, as root:
#   seccomp   /var/lib/kubelet/seccomp/profiles/orbit-win-passt.json
#   AppArmor  orbit-win-passt, from /etc/apparmor.d/orbit-win-passt, so that it loads again at boot
# A Pod naming a profile its node lacks stays in CreateContainerError.
# passt makes a user namespace. Where the kernel's AppArmor mediates that (Debian 13's 6.12 does, Debian 12's 6.1 does
# not), the profile gets one rule more, "userns,": without it passt is denied and never starts. It is added here because
# Debian 12's apparmor_parser does not know the rule. print shows the AppArmor profile as install writes it on this node.
set -euo pipefail
here=$(cd -- "$(dirname -- "$0")" && pwd)
seccomp=/var/lib/kubelet/seccomp/profiles/orbit-win-passt.json
apparmor=/etc/apparmor.d/orbit-win-passt
[[ $(id -u) == 0 ]] || { echo "Run as root on the node." >&2; exit 2; }
print_apparmor() {
  if grep -qw userns_create /sys/kernel/security/apparmor/features/namespaces/mask 2>/dev/null; then
    sed 's/^  network,$/&\n  userns,/' "$here/orbit-win-passt"
  else
    cat "$here/orbit-win-passt"
  fi
}
case "${1:-}" in
  print) print_apparmor; exit ;;
  install)
    # Not qualified: a kernel that also restricts the user namespaces of unconfined processes.
    if [[ $(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0) != 0 ]]; then
      echo "kernel.apparmor_restrict_unprivileged_userns is set on $(uname -r): no passt was tested there." >&2
      exit 1
    fi
    install -d -m 0755 /var/lib/kubelet/seccomp /var/lib/kubelet/seccomp/profiles
    install -m 0644 "$here/orbit-win-passt.json" "$seccomp"
    print_apparmor >"$apparmor.new"
    chmod 0644 "$apparmor.new"
    mv "$apparmor.new" "$apparmor"
    apparmor_parser --replace "$apparmor"
    ;;
  remove)
    if grep -q '^orbit-win-passt ' /sys/kernel/security/apparmor/profiles; then apparmor_parser --remove "$apparmor"; fi
    rm -f "$seccomp" "$apparmor"
    ;;
  *) echo "Expected install, print or remove." >&2; exit 2 ;;
esac
sha256sum "$here/orbit-win-passt.json" "$here/orbit-win-passt"
echo "seccomp: $(ls "$seccomp" 2>/dev/null || echo absent)"
echo "AppArmor: $(grep '^orbit-win-passt ' /sys/kernel/security/apparmor/profiles || echo not loaded)"
