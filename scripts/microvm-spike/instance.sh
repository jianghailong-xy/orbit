#!/usr/bin/env bash
# Copy this rig with every "microvm-spike" name replaced, so that two tasks can use .3 and Ceph at the same time
# without touching each other's things: the RBD namespace and CephX key, the k8s namespace, the daemons' units, the
# files on .3, the image tag, the KVM-yield watcher's namespace and the build directories under /mnt/tmp.
#
#   scripts/microvm-spike/instance.sh NAME DIR        e.g. instance.sh microvm-flush /mnt/tmp/microvm-flush/rig
#
# Then run everything from DIR (DIR/host/ceph-setup.sh, DIR/spike.sh, DIR/host/teardown.sh check, ...). The copy is
# made fresh each time: DIR must not exist.
set -euo pipefail
NAME=${1:?usage: instance.sh NAME DIR}
DIR=${2:?usage: instance.sh NAME DIR}
[[ $NAME =~ ^microvm-[a-z0-9]+(-[a-z0-9]+)*$ ]] || { echo "NAME: microvm-<lowercase words>, e.g. microvm-flush" >&2; exit 2; }
[ "$NAME" != microvm-spike ] || { echo "that is the rig's own name" >&2; exit 2; }
[ ! -e "$DIR" ] || { echo "$DIR exists" >&2; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$DIR"
tar -C "$HERE" -cf - . | tar -C "$DIR" -xf -
grep -rlZ microvm-spike "$DIR" | xargs -0 sed -i "s/microvm-spike/$NAME/g"
echo "rig copied to $DIR as $NAME:"
grep -rho "[a-z/.-]*$NAME[a-z0-9/._-]*" "$DIR" | sort -u | head -40
