#!/usr/bin/env bash
# On HPC (the Ceph admin host), as root: remove everything ceph-setup.sh made: the scratch images, the RBD namespace,
# the key, and the key file on .3. Prints what is left (nothing).
set -uo pipefail
NS=kubernetes/microvm-spike
CLIENT=client.orbit-microvm-spike
ssh -o BatchMode=yes -p 1522 root@10.66.0.3 'rm -f /etc/orbit-microvm-spike/ceph-key; rmdir /etc/orbit-microvm-spike 2>/dev/null; ls -la /etc/orbit-microvm-spike 2>&1 | head -2'
cephadm shell -- bash -uo pipefail -c "
  for img in \$(rbd ls $NS 2>/dev/null); do rbd rm --no-progress $NS/\$img; done
  rbd namespace rm $NS
  ceph auth del $CLIENT
  echo '== namespaces in pool kubernetes:'; rbd namespace ls kubernetes
  echo '== key:'; ceph auth ls -f json | python3 -c 'import json,sys; print([e[\"entity\"] for e in json.load(sys.stdin)[\"auth_dump\"] if \"microvm\" in e[\"entity\"]] or \"none left\")'
" 2>&1 | grep -v -E '^(Inferring|Using ceph image|Not using image)'
