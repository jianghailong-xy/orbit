#!/bin/bash
# Step 1 in Ceph for the k3s backup (docs/k3s-backup-restore.md): two pools and two users. New objects only, no gateway restart.
# The writer's key goes straight to s3.curlrc and is never shown. The owner gets no key; bucket-setup.sh makes one for its own run.
set -euo pipefail
umask 077
CONF=${K3SBK_CONF:-/etc/k3s-backup}
DATA=k3s-backup.rgw.buckets.data
INDEX=k3s-backup.rgw.buckets.index

[ ! -e "$CONF/s3.curlrc" ] || { echo "$CONF/s3.curlrc exists: this step was done before" >&2; exit 1; }
if ceph osd pool ls | grep '^k3s-backup\.' || radosgw-admin user list 2>/dev/null | grep '"k3s-backup-'; then
  echo "these exist already" >&2
  exit 1
fi

for pool in "$DATA" "$INDEX"; do
  ceph osd pool create "$pool" 8 8 replicated replicated_ssd
  ceph osd pool set "$pool" size 2
  ceph osd pool set "$pool" min_size 2
  ceph osd pool application enable "$pool" rgw
done
ceph osd pool set-quota "$DATA" max_bytes 2147483648

# Owns the one bucket: at most 2 GiB and 1,000 objects.
radosgw-admin user create --uid k3s-backup-owner --display-name 'k3s backup, bucket owner' --max-buckets 1 --generate-key=false >/dev/null 2>&1
radosgw-admin quota set --quota-scope=user --uid k3s-backup-owner --max-size 2G --max-objects 1000 >/dev/null 2>&1
radosgw-admin quota enable --quota-scope=user --uid k3s-backup-owner >/dev/null 2>&1
# Owns nothing: -1 means it cannot create a bucket. The bucket's policy will let it add and read backups.
radosgw-admin user create --uid k3s-backup-writer --display-name 'k3s backup, HPC upload key' --max-buckets -1 2>/dev/null | python3 -c '
import json, sys
key = json.load(sys.stdin)["keys"][0]
print("user = \"%s:%s\"\naws-sigv4 = \"aws:amz:default:s3\"" % (key["access_key"], key["secret_key"]))' >"$CONF/s3.curlrc"
echo "two pools and two users created; the writer's key is in $CONF/s3.curlrc"
