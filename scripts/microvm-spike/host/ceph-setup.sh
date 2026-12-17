#!/usr/bin/env bash
# On HPC (the Ceph admin host), as root: create the spike's RBD namespace, its namespace-scoped CephX key and the
# scratch images (owner-approved 2026-12-15). The key goes straight to .3 as /etc/orbit-microvm-spike/ceph-key (0600
# root) and is never printed.
#
#   ceph-setup.sh                     the spike's images: runner-1 (100G) and idle-1 to idle-8 (10G)
#   CEPH_IMAGES="idle-1:10G" ceph-setup.sh    only these (NAME:SIZE, space-separated)
set -euo pipefail
IMAGES=${CEPH_IMAGES:-runner-1:100G idle-1:10G idle-2:10G idle-3:10G idle-4:10G idle-5:10G idle-6:10G idle-7:10G idle-8:10G}
[[ $IMAGES =~ ^[a-z0-9-]+:[0-9]+[MGT]( [a-z0-9-]+:[0-9]+[MGT])*$ ]] || { echo "CEPH_IMAGES: NAME:SIZE ..." >&2; exit 2; }
NS=kubernetes/microvm-spike
CLIENT=client.orbit-microvm-spike
T3="ssh -o BatchMode=yes -p 1522 root@10.66.0.3"
cephadm shell -- bash -euo pipefail -c "
  rbd namespace ls kubernetes | grep -qx microvm-spike || rbd namespace create $NS
  ceph auth get-or-create $CLIENT mon 'profile rbd' \
    osd 'profile rbd pool=kubernetes namespace=microvm-spike' \
    mgr 'profile rbd pool=kubernetes namespace=microvm-spike' >/dev/null
  for spec in $IMAGES; do
    img=\${spec%%:*}; rbd info $NS/\$img >/dev/null 2>&1 || rbd create $NS/\$img --size \${spec#*:}
  done
  echo '== caps'; ceph auth ls -f json | python3 -c 'import json,sys; [print(e[\"entity\"], json.dumps(e[\"caps\"])) for e in json.load(sys.stdin)[\"auth_dump\"] if e[\"entity\"] == \"$CLIENT\"]'
  echo '== images'; rbd ls -l $NS
" 2>&1 | grep -v -E '^(Inferring|Using ceph image|Not using image)'
cephadm shell -- ceph auth get-key "$CLIENT" 2>/dev/null \
  | $T3 'umask 077; install -d -m 0700 /etc/orbit-microvm-spike; tr -d "\n" > /etc/orbit-microvm-spike/ceph-key; stat -c "%a %U:%G %s bytes %n" /etc/orbit-microvm-spike/ceph-key'
