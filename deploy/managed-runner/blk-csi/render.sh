#!/usr/bin/env bash
# Fill the manifests of this directory from a copy of config.example.env and print them, for kubectl:
#
#   render.sh CONFIG [FILE.yaml ...]      every manifest, in the order they are applied, without FILE
#
# Prints nothing and exits 1 when a value is missing or a placeholder is left. It talks to no cluster.
set -euo pipefail
here=$(cd -- "$(dirname -- "$0")" && pwd)
config=${1:?usage: render.sh CONFIG [FILE.yaml ...]}
shift
[ $# -gt 0 ] || set -- namespace.yaml csidriver.yaml rbac.yaml admission-policy.yaml network-policy.yaml \
  kvm-device-plugin.yaml image-pin.yaml daemonset.yaml

set -a
# shellcheck disable=SC1090
. "$config"
KVM_SLOTS=$((${VM_RUNNER_KVM_SLOTS:?} + ${SANDBOX_KVM_SLOTS:?}))
set +a

out=$(for file in "$@"; do
  echo '---'
  # A line naming one monitor or one OSD is repeated for each of them. Comments go: they name placeholders.
  awk '
    function each(mark, list,   n, i, part, line) {
      n = split(list, part, ",")
      for (i = 1; i <= n; i++) { line = $0; sub(mark, part[i], line); print line }
    }
    /^ *#/ { next }
    /__CEPH_MONITOR__/ { each("__CEPH_MONITOR__", ENVIRON["CEPH_MONITORS"]); next }
    /__CEPH_OSD__/ { each("__CEPH_OSD__", ENVIRON["CEPH_OSDS"]); next }
    {
      while (match($0, /__[A-Z_]+[A-Z]__/)) {
        name = substr($0, RSTART + 2, RLENGTH - 4)
        if (!(name in ENVIRON) || (ENVIRON[name] == "" && name != "RADOS_NAMESPACE") || ENVIRON[name] ~ /REPLACE_ME|__/) {
          print "render.sh: set " name > "/dev/stderr"
          exit 1
        }
        $0 = substr($0, 1, RSTART - 1) ENVIRON[name] substr($0, RSTART + RLENGTH)
      }
      print
    }' "$here/$file"
done)
printf '%s\n' "$out"
