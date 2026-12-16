#!/usr/bin/env bash
# On HPC (the Ceph admin host), as root: create the spike's RBD namespace, its namespace-scoped CephX key and the
# scratch images (owner-approved 2026-12-15). The key goes straight to .3 as /etc/orbit-microvm-spike/ceph-key (0600
# root) and is never printed.
set -euo pipefail
NS=kubernetes/microvm-spike
CLIENT=client.orbit-microvm-spike
T3="ssh -o BatchMode=yes -p 1522 root@10.66.0.3"
cephadm shell -- bash -euo pipefail -c "
  rbd namespace ls kubernetes | grep -qx microvm-spike || rbd namespace create $NS
  ceph auth get-or-create $CLIENT mon 'profile rbd' \
    osd 'profile rbd pool=kubernetes namespace=microvm-spike' \
    mgr 'profile rbd pool=kubernetes namespace=microvm-spike' >/dev/null
  rbd info $NS/runner-1 >/dev/null 2>&1 || rbd create $NS/runner-1 --size 100G
  for i in 1 2 3 4 5 6 7 8; do rbd info $NS/idle-\$i >/dev/null 2>&1 || rbd create $NS/idle-\$i --size 10G; done
  echo '== caps'; ceph auth ls -f json | python3 -c 'import json,sys; [print(e[\"entity\"], json.dumps(e[\"caps\"])) for e in json.load(sys.stdin)[\"auth_dump\"] if e[\"entity\"] == \"$CLIENT\"]'
  echo '== images'; rbd ls -l $NS
" 2>&1 | grep -v -E '^(Inferring|Using ceph image|Not using image)'
cephadm shell -- ceph auth get-key "$CLIENT" 2>/dev/null \
  | $T3 'umask 077; install -d -m 0700 /etc/orbit-microvm-spike; tr -d "\n" > /etc/orbit-microvm-spike/ceph-key; stat -c "%a %U:%G %s bytes %n" /etc/orbit-microvm-spike/ceph-key'
