#!/bin/bash
# Step 3 in Ceph for the k3s backup (docs/k3s-backup-restore.md): the locked bucket, its policy and its expiry.
# Run it after the placement k3s-backup was added and the S3 gateway restarted. It uses a key of k3s-backup-owner that exists only while it runs. If it stops half-way, run it again.
set -euo pipefail
umask 077
. "${K3SBK_CONF:-/etc/k3s-backup}/env"
T=$(mktemp -d "${K3SBK_TMP:-/run}/k3s-bucket.XXXXXX")
finish() {
  # That user has no key between runs, so every key it has now is this run's.
  radosgw-admin user info --uid k3s-backup-owner 2>/dev/null | python3 -c '
import json, sys
for key in json.load(sys.stdin)["keys"]: print(key["access_key"])' >"$T/keys" || true
  while read -r access; do radosgw-admin key rm --uid k3s-backup-owner --key-type s3 --access-key "$access" >/dev/null 2>&1 </dev/null || true; done <"$T/keys"
  rm -rf "$T"
}
trap finish EXIT

radosgw-admin key create --uid k3s-backup-owner --key-type s3 --gen-access-key --gen-secret 2>/dev/null | python3 -c '
import json, sys
key = json.load(sys.stdin)["keys"][-1]
open(sys.argv[1] + "/curlrc", "w").write("user = \"%s:%s\"\naws-sigv4 = \"aws:amz:default:s3\"\n" % (key["access_key"], key["secret_key"]))' "$T"
owner() { curl -sS --fail-with-body --max-time 60 -K "$T/curlrc" "$@"; }
put() { owner -o /dev/null -X PUT -H "Content-MD5: $(openssl md5 -binary "$1" | base64)" --data-binary "@$1" "$2"; }

cat >"$T/create.xml" <<'X'
<CreateBucketConfiguration><LocationConstraint>default:k3s-backup</LocationConstraint></CreateBucketConfiguration>
X
owner -o /dev/null "$ENDPOINT/$BUCKET?location" 2>/dev/null ||
  owner -o /dev/null -X PUT -H 'x-amz-bucket-object-lock-enabled: true' --data-binary "@$T/create.xml" "$ENDPOINT/$BUCKET"
cat >"$T/policy.json" <<P
{"Version": "2012-10-17", "Statement": [
  {"Sid": "AddAndRead", "Effect": "Allow", "Principal": {"AWS": ["arn:aws:iam:::user/k3s-backup-writer"]},
   "Action": ["s3:PutObject", "s3:PutObjectRetention", "s3:GetObject"], "Resource": ["arn:aws:s3:::$BUCKET/daily/*"]},
  {"Sid": "List", "Effect": "Allow", "Principal": {"AWS": ["arn:aws:iam:::user/k3s-backup-writer"]},
   "Action": ["s3:ListBucket"], "Resource": ["arn:aws:s3:::$BUCKET"]}]}
P
put "$T/policy.json" "$ENDPOINT/$BUCKET?policy"
cat >"$T/expiry.xml" <<'X'
<LifecycleConfiguration><Rule><ID>expire</ID><Filter><Prefix></Prefix></Filter><Status>Enabled</Status><Expiration><Days>35</Days></Expiration><NoncurrentVersionExpiration><NoncurrentDays>1</NoncurrentDays></NoncurrentVersionExpiration></Rule></LifecycleConfiguration>
X
put "$T/expiry.xml" "$ENDPOINT/$BUCKET?lifecycle"

echo "versioning: $(owner "$ENDPOINT/$BUCKET?versioning" | grep -o '<Status>[A-Za-z]*' | cut -d'>' -f2)"
echo "object lock: $(owner "$ENDPOINT/$BUCKET?object-lock" | grep -o 'ObjectLockEnabled>[A-Za-z]*' | head -1 | cut -d'>' -f2)"
echo "expiry: $(owner "$ENDPOINT/$BUCKET?lifecycle" | grep -o '<Days>[0-9]*' | cut -d'>' -f2) days"
echo "placement: $(radosgw-admin bucket stats --bucket "$BUCKET" 2>/dev/null | python3 -c 'import json, sys; print(json.load(sys.stdin)["placement_rule"])')"
