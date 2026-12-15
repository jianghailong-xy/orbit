#!/usr/bin/env bash
# node-profiles.sh install|remove: the two Localhost profiles every Windows sandbox Pod and bake Pod names (§4, §9),
# on the node itself, as root:
#   seccomp   /var/lib/kubelet/seccomp/profiles/orbit-win-passt.json
#   AppArmor  orbit-win-passt, from /etc/apparmor.d/orbit-win-passt, so that it loads again at boot
# A Pod naming a profile its node lacks stays in CreateContainerError.
set -euo pipefail
here=$(cd -- "$(dirname -- "$0")" && pwd)
seccomp=/var/lib/kubelet/seccomp/profiles/orbit-win-passt.json
apparmor=/etc/apparmor.d/orbit-win-passt
[[ $(id -u) == 0 ]] || { echo "Run as root on the node." >&2; exit 2; }
case "${1:-}" in
  install)
    # On 6.7+ kernels with unprivileged user namespaces restricted, passt would also need a "userns," rule, which
    # W1b did not qualify.
    if [[ $(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0) != 0 ]]; then
      echo "kernel.apparmor_restrict_unprivileged_userns is set on $(uname -r): the profile needs a qualified userns rule." >&2
      exit 1
    fi
    install -d -m 0755 /var/lib/kubelet/seccomp /var/lib/kubelet/seccomp/profiles
    install -m 0644 "$here/orbit-win-passt.json" "$seccomp"
    install -m 0644 "$here/orbit-win-passt" "$apparmor"
    apparmor_parser --replace "$apparmor"
    ;;
  remove)
    if grep -q '^orbit-win-passt ' /sys/kernel/security/apparmor/profiles; then apparmor_parser --remove "$apparmor"; fi
    rm -f "$seccomp" "$apparmor"
    ;;
  *) echo "Expected install or remove." >&2; exit 2 ;;
esac
sha256sum "$here/orbit-win-passt.json" "$here/orbit-win-passt"
echo "seccomp: $(ls "$seccomp" 2>/dev/null || echo absent)"
echo "AppArmor: $(grep '^orbit-win-passt ' /sys/kernel/security/apparmor/profiles || echo not loaded)"
