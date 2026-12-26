#!/usr/bin/env bash
# Migrate Orbit managed-runner PVCs from an HDD StorageClass/pool (runner-data-xfs / kubernetes)
# to an SSD StorageClass/pool (runner-data-xfs-ssd / kubernetes-ssd) with zero data loss and
# full rollback retention.
#
# Run as root on .3 (gateway / orbit-ws03, a k3s agent node), whose kubectl reaches the API on hpc, with
# local /usr/bin/rbd + /etc/ceph/ceph.conf, and SSH access to orbit-prod (10.66.0.4).
#
# Usage:
#   scripts/managed-runner/migrate-pvc-to-ssd.sh plan
#   ADMIN_ACCESS_TOKEN=... scripts/managed-runner/migrate-pvc-to-ssd.sh migrate <runner-uuid>
#   ADMIN_ACCESS_TOKEN=... scripts/managed-runner/migrate-pvc-to-ssd.sh migrate-sleeping
#   ADMIN_ACCESS_TOKEN=... scripts/managed-runner/migrate-pvc-to-ssd.sh switch <runner-uuid>
#   scripts/managed-runner/migrate-pvc-to-ssd.sh cleanup <old-pv-name> [--purge-snaps]
#
# Environment overrides (defaults match production orbit-ws03 -> orbit-prod):
#   NAMESPACE=orbit-cloud
#   SOURCE_SC=runner-data-xfs
#   TARGET_SC=runner-data-xfs-ssd
#   SOURCE_POOL=kubernetes
#   TARGET_POOL=kubernetes-ssd
#   CSI_NAMESPACE=ceph-csi-rbd
#   CSI_SECRET=csi-rbd-secret
#   PROD_SSH=root@10.66.0.4
#   ORBIT_URL=https://orbitd.io
#   STATE_DIR=/var/lib/orbit-pvc-migration
#   ADMIN_ACCESS_TOKEN   (required for migrate / migrate-sleeping / switch; never logged)
set -euo pipefail
umask 077

NAMESPACE="${NAMESPACE:-orbit-cloud}"
SOURCE_SC="${SOURCE_SC:-runner-data-xfs}"
TARGET_SC="${TARGET_SC:-runner-data-xfs-ssd}"
SOURCE_POOL="${SOURCE_POOL:-kubernetes}"
TARGET_POOL="${TARGET_POOL:-kubernetes-ssd}"
CSI_NAMESPACE="${CSI_NAMESPACE:-ceph-csi-rbd}"
CSI_SECRET="${CSI_SECRET:-csi-rbd-secret}"
PROD_SSH="${PROD_SSH:-root@10.66.0.4}"
ORBIT_URL="${ORBIT_URL:-https://orbitd.io}"
STATE_DIR="${STATE_DIR:-/var/lib/orbit-pvc-migration}"

UUID_RE='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'

KEYFILE=""
RBD_USER=""
cleanup_tmp() {
  if [ -n "$KEYFILE" ] && [ -f "$KEYFILE" ]; then
    rm -f "$KEYFILE"
  fi
}
trap cleanup_tmp EXIT

die() { echo "migrate-pvc-to-ssd.sh: $*" >&2; exit 1; }
log() { printf '[%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

need_bin() {
  local b
  for b in "$@"; do
    command -v "$b" >/dev/null 2>&1 || die "required binary not found: $b"
  done
}

init_rbd_auth() {
  if [ -n "$KEYFILE" ] && [ -n "$RBD_USER" ]; then return 0; fi
  need_bin kubectl rbd base64 jq
  local secret_json
  secret_json="$(kubectl -n "$CSI_NAMESPACE" get secret "$CSI_SECRET" -o json)" \
    || die "cannot read secret $CSI_NAMESPACE/$CSI_SECRET"
  RBD_USER="$(printf '%s' "$secret_json" | jq -er '.data.userID | @base64d')" \
    || die "secret $CSI_NAMESPACE/$CSI_SECRET missing userID"
  KEYFILE="$(mktemp /tmp/orbit-rbd-key.XXXXXX)"
  chmod 600 "$KEYFILE"
  printf '%s' "$secret_json" | jq -er '.data.userKey | @base64d' > "$KEYFILE" \
    || die "secret $CSI_NAMESPACE/$CSI_SECRET missing userKey"
}

rbd_cmd() {
  init_rbd_auth
  rbd --id "$RBD_USER" --keyfile "$KEYFILE" "$@"
}

assert_no_rbd_watchers() {
  local spec="$1"
  local st
  st="$(rbd_cmd status "$spec")" || die "rbd status failed for $spec"
  if ! grep -qx 'Watchers: none' <<<"$st"; then
    die "RBD image $spec still has active watchers:\n$st"
  fi
}

check_admin_token() {
  [ -n "${ADMIN_ACCESS_TOKEN:-}" ] || die "ADMIN_ACCESS_TOKEN must be set in the environment (signed-in ADMIN JWT, not a PAT)"
  local code
  code="$(curl -sS -o /dev/null -w '%{http_code}' \
    -H "Authorization: Bearer ${ADMIN_ACCESS_TOKEN}" \
    "${ORBIT_URL%/}/api/admin/sandboxes")" || die "failed to reach ${ORBIT_URL%/}/api/admin/sandboxes"
  [ "$code" = "200" ] || die "ADMIN_ACCESS_TOKEN check against GET /api/admin/sandboxes returned HTTP $code (expected 200; must be an active ADMIN session JWT, not a PAT)"
}

check_target_sc() {
  local sc_json pool reclaim
  sc_json="$(kubectl get sc "$TARGET_SC" -o json 2>/dev/null)" || die "StorageClass $TARGET_SC does not exist"
  pool="$(printf '%s' "$sc_json" | jq -r '.parameters.pool // ""')"
  reclaim="$(printf '%s' "$sc_json" | jq -r '.reclaimPolicy // ""')"
  [ "$pool" = "$TARGET_POOL" ] || die "StorageClass $TARGET_SC pool is '$pool', expected '$TARGET_POOL'"
  [ "$reclaim" = "Retain" ] || die "StorageClass $TARGET_SC reclaimPolicy is '$reclaim', expected 'Retain'"
}

# Fetch managed_runner rows from orbit-prod as pipe-delimited lines:
# runner_id|owner_id|management_state|desired_state|revision|pvc_uid|resource_operation_state|last_error_code
run_prod_sql() {
  ssh -o BatchMode=yes -o ConnectTimeout=10 "$PROD_SSH" \
    'docker exec -i orbit-postgres sh -c '\''psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-orbit}" -d "${POSTGRES_DB:-orbit}" -At -F "|"'\'''
}

fetch_db_rows() {
  run_prod_sql <<'SQL'
select runner_id,
       owner_id,
       management_state,
       desired_state,
       revision,
       coalesce(pvc_uid::text, ''),
       coalesce(resource_operation_state::text, ''),
       coalesce(last_error->>'code', '')
  from managed_runner
 order by runner_id;
SQL
}

fetch_db_row() {
  local r="$1"
  [[ "$r" =~ $UUID_RE ]] || die "invalid runner UUID: $r"
  run_prod_sql <<SQL
select runner_id,
       owner_id,
       management_state,
       desired_state,
       revision,
       coalesce(pvc_uid::text, ''),
       coalesce(resource_operation_state::text, ''),
       coalesce(last_error->>'code', '')
  from managed_runner
 where runner_id = '$r';
SQL
}

cmd_plan() {
  need_bin kubectl jq ssh
  local pvcs_json pods_json vas_json db_rows
  pvcs_json="$(kubectl -n "$NAMESPACE" get pvc -o json)"
  pods_json="$(kubectl -n "$NAMESPACE" get pods -o json)"
  vas_json="$(kubectl get volumeattachments -o json)"
  db_rows="$(fetch_db_rows)"

  printf '%-36s  %-18s  %-6s  %-8s  %-4s  %-10s  %-4s  %s\n' \
    "RUNNER_ID" "STORAGE_CLASS" "SIZE" "POD" "VAs" "DB_STATE" "REV" "STATUS"

  local ready_count=0 running_count=0 already_count=0 other_count=0
  local pvc_name runner_id sc size pv_name pod_phase va_count db_line
  local _rid _oid mstate dstate rev db_pvc_uid rop_state err_code status

  while IFS=$'\t' read -r pvc_name sc size pv_name; do
    [[ "$pvc_name" == mr-data-* ]] || continue
    runner_id="${pvc_name#mr-data-}"
    pod_phase="$(printf '%s' "$pods_json" | jq -r --arg name "mr-$runner_id" '(.items[] | select(.metadata.name == $name) | .status.phase) // "-"')"
    va_count="$(printf '%s' "$vas_json" | jq -r --arg pv "$pv_name" '[.items[] | select(.spec.source.persistentVolumeName == $pv)] | length')"
    db_line="$(awk -F'|' -v r="$runner_id" '$1 == r { print; exit }' <<<"$db_rows")"
    if [ -n "$db_line" ]; then
      IFS='|' read -r _rid _oid mstate dstate rev db_pvc_uid rop_state err_code <<<"$db_line"
    else
      mstate="MISSING" dstate="-" rev="-" db_pvc_uid="" rop_state="" err_code=""
    fi

    if [ "$sc" = "$TARGET_SC" ]; then
      status="ALREADY_SSD"
      already_count=$((already_count + 1))
    elif [ "$sc" != "$SOURCE_SC" ]; then
      status="OTHER_SC($sc)"
      other_count=$((other_count + 1))
    elif [ "$pod_phase" != "-" ] || [ "$va_count" != "0" ]; then
      status="SKIP_RUNNING(disable_first)"
      running_count=$((running_count + 1))
    elif { [ "$mstate" = "SLEEPING" ] || [ "$mstate" = "FAILED" ]; } && [ "$dstate" != "DELETED" ] && [ "$rop_state" != "PENDING" ]; then
      status="READY_SLEEPING"
      ready_count=$((ready_count + 1))
    else
      status="NOT_READY($mstate/$dstate/$rop_state)"
      other_count=$((other_count + 1))
    fi

    printf '%-36s  %-18s  %-6s  %-8s  %-4s  %-10s  %-4s  %s\n' \
      "$runner_id" "$sc" "$size" "$pod_phase" "$va_count" "$mstate" "$rev" "$status"
  done < <(printf '%s' "$pvcs_json" | jq -r '.items[] | [.metadata.name, (.spec.storageClassName // ""), (.spec.resources.requests.storage // ""), (.spec.volumeName // "")] | @tsv' | sort)

  echo
  echo "Summary: ready_sleeping=$ready_count, skip_running=$running_count, already_ssd=$already_count, other=$other_count"
}

call_volume_switch() {
  local runner_id="$1" rev="$2" new_pvc_uid="$3"
  local idem payload resp_file http_code
  idem="$(uuidgen)"
  payload="$(jq -nc \
    --arg idem "$idem" \
    --argjson rev "$rev" \
    --arg uid "$new_pvc_uid" \
    --arg reason "Migrate managed runner volume from $SOURCE_SC ($SOURCE_POOL) to $TARGET_SC ($TARGET_POOL)" \
    '{idempotencyKey: $idem, revision: $rev, volumeUid: $uid, confirmReplacement: true, reason: $reason}')"

  resp_file="$(mktemp /tmp/orbit-vswitch.XXXXXX)"
  http_code="$(curl -sS -o "$resp_file" -w '%{http_code}' \
    -X POST "${ORBIT_URL%/}/api/admin/managed-runners/$runner_id/volume-switch" \
    -H "Authorization: Bearer ${ADMIN_ACCESS_TOKEN}" \
    -H 'Content-Type: application/json' \
    -d "$payload")" || {
      rm -f "$resp_file"
      die "volume-switch request failed for $runner_id (PVC data is already copied on $TARGET_SC; re-run: $0 switch $runner_id)"
    }

  if [ "$http_code" != "200" ]; then
    echo "volume-switch failed for $runner_id with HTTP $http_code:" >&2
    cat "$resp_file" >&2
    echo >&2
    rm -f "$resp_file"
    die "volume-switch refused for $runner_id (old PV/image untouched; once resolved, re-run: $0 switch $runner_id)"
  fi

  install -d -m 700 "$STATE_DIR"
  mv "$resp_file" "$STATE_DIR/$runner_id.switched.json"
  chmod 600 "$STATE_DIR/$runner_id.switched.json"
  log "volume-switch succeeded for $runner_id (response saved in $STATE_DIR/$runner_id.switched.json)"
}

cmd_switch() {
  local runner_id="${1:-}"
  [[ "$runner_id" =~ $UUID_RE ]] || die "usage: $0 switch <runner-uuid>"
  need_bin kubectl jq ssh curl uuidgen
  check_admin_token

  local pvc_json sc phase new_pvc_uid db_line _rid _oid mstate dstate rev db_pvc_uid rop_state err_code
  pvc_json="$(kubectl -n "$NAMESPACE" get pvc "mr-data-$runner_id" -o json)" || die "PVC mr-data-$runner_id not found"
  sc="$(printf '%s' "$pvc_json" | jq -r '.spec.storageClassName // ""')"
  phase="$(printf '%s' "$pvc_json" | jq -r '.status.phase // ""')"
  new_pvc_uid="$(printf '%s' "$pvc_json" | jq -er '.metadata.uid')"
  [ "$sc" = "$TARGET_SC" ] || die "PVC mr-data-$runner_id is on '$sc', not '$TARGET_SC'"
  [ "$phase" = "Bound" ] || die "PVC mr-data-$runner_id phase is '$phase', not Bound"

  db_line="$(fetch_db_row "$runner_id")"
  [ -n "$db_line" ] || die "no managed_runner row found for $runner_id"
  IFS='|' read -r _rid _oid mstate dstate rev db_pvc_uid rop_state err_code <<<"$db_line"
  [ "$db_pvc_uid" != "$new_pvc_uid" ] || { log "$runner_id already switched to $new_pvc_uid"; return 0; }

  call_volume_switch "$runner_id" "$rev" "$new_pvc_uid"
}

cmd_migrate_one() {
  local runner_id="${1:-}"
  [[ "$runner_id" =~ $UUID_RE ]] || die "usage: $0 migrate <runner-uuid>"
  need_bin kubectl jq ssh curl uuidgen rbd base64
  check_admin_token
  check_target_sc
  init_rbd_auth

  local pvc_name="mr-data-$runner_id"
  log "=== Starting migration for $runner_id ($pvc_name) ==="

  # 1. Read PVC & old PV
  local pvc_json sc phase old_pvc_uid size old_pv owner_ann runner_ann
  pvc_json="$(kubectl -n "$NAMESPACE" get pvc "$pvc_name" -o json)" || die "PVC $pvc_name not found"
  sc="$(printf '%s' "$pvc_json" | jq -r '.spec.storageClassName // ""')"
  phase="$(printf '%s' "$pvc_json" | jq -r '.status.phase // ""')"
  old_pvc_uid="$(printf '%s' "$pvc_json" | jq -er '.metadata.uid')"
  size="$(printf '%s' "$pvc_json" | jq -er '.spec.resources.requests.storage')"
  old_pv="$(printf '%s' "$pvc_json" | jq -er '.spec.volumeName')"
  owner_ann="$(printf '%s' "$pvc_json" | jq -er '.metadata.annotations["orbit.dev/owner-id"]')"
  runner_ann="$(printf '%s' "$pvc_json" | jq -er '.metadata.annotations["orbit.dev/runner-id"]')"

  [ "$sc" != "$TARGET_SC" ] || { log "$runner_id is already on $TARGET_SC; skipping"; return 0; }
  [ "$sc" = "$SOURCE_SC" ] || die "$pvc_name is on storageClass '$sc', expected '$SOURCE_SC'"
  [ "$phase" = "Bound" ] || die "$pvc_name phase is '$phase', expected Bound"
  [ "$runner_ann" = "$runner_id" ] || die "$pvc_name annotation orbit.dev/runner-id=$runner_ann != $runner_id"

  local pv_json old_reclaim old_pool old_img old_pv_uid old_handle
  pv_json="$(kubectl get pv "$old_pv" -o json)" || die "PV $old_pv not found"
  old_reclaim="$(printf '%s' "$pv_json" | jq -r '.spec.persistentVolumeReclaimPolicy // ""')"
  old_pool="$(printf '%s' "$pv_json" | jq -er '.spec.csi.volumeAttributes.pool')"
  old_img="$(printf '%s' "$pv_json" | jq -er '.spec.csi.volumeAttributes.imageName')"
  old_pv_uid="$(printf '%s' "$pv_json" | jq -er '.metadata.uid')"
  old_handle="$(printf '%s' "$pv_json" | jq -er '.spec.csi.volumeHandle')"

  [ "$old_reclaim" = "Retain" ] || die "PV $old_pv reclaimPolicy is '$old_reclaim', not Retain — refusing to delete PVC"
  [ "$old_pool" = "$SOURCE_POOL" ] || die "PV $old_pv pool is '$old_pool', expected '$SOURCE_POOL'"

  # 2. Verify no Pod and no VolumeAttachment
  if kubectl -n "$NAMESPACE" get pod "mr-$runner_id" >/dev/null 2>&1; then
    die "Pod mr-$runner_id still exists in $NAMESPACE — stop/disable the account until SLEEPING first"
  fi
  local va_holders
  va_holders="$(kubectl get volumeattachments -o json | jq -r --arg pv "$old_pv" '.items[] | select(.spec.source.persistentVolumeName == $pv) | .metadata.name')"
  [ -z "$va_holders" ] || die "VolumeAttachment(s) still hold $old_pv: $va_holders"

  # 3. Verify DB mapping state and recorded UID
  local db_line _rid db_owner mstate dstate rev db_pvc_uid rop_state err_code
  db_line="$(fetch_db_row "$runner_id")"
  [ -n "$db_line" ] || die "no managed_runner row in DB for $runner_id"
  IFS='|' read -r _rid db_owner mstate dstate rev db_pvc_uid rop_state err_code <<<"$db_line"

  [ "$db_owner" = "$owner_ann" ] || die "DB owner_id ($db_owner) != PVC annotation ($owner_ann)"
  [ "$db_pvc_uid" = "$old_pvc_uid" ] || die "DB pvc_uid ($db_pvc_uid) != live PVC UID ($old_pvc_uid)"
  [ "$dstate" != "DELETED" ] || die "$runner_id has desired_state=DELETED"
  [ "$rop_state" != "PENDING" ] || die "$runner_id has a PENDING resource operation"
  if [ "$mstate" != "SLEEPING" ] && [ "$mstate" != "FAILED" ]; then
    die "$runner_id is in management_state=$mstate (last_error=$err_code); must be SLEEPING or FAILED"
  fi

  # 4. Verify zero Ceph RBD watchers on source image & read exact size
  assert_no_rbd_watchers "$SOURCE_POOL/$old_img"
  local old_bytes
  old_bytes="$(rbd_cmd info --format json "$SOURCE_POOL/$old_img" | jq -er '.size')"

  # 5. Persist durable rollback record BEFORE deleting PVC
  install -d -m 700 "$STATE_DIR"
  jq -n \
    --arg runnerId "$runner_id" \
    --arg ownerId "$owner_ann" \
    --argjson revision "$rev" \
    --arg size "$size" \
    --arg oldPvcUid "$old_pvc_uid" \
    --arg oldPvName "$old_pv" \
    --arg oldPvUid "$old_pv_uid" \
    --arg oldVolumeHandle "$old_handle" \
    --arg oldPool "$old_pool" \
    --arg oldImage "$old_img" \
    --arg startedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    '{runnerId:$runnerId, ownerId:$ownerId, revision:$revision, size:$size, oldPvcUid:$oldPvcUid, oldPvName:$oldPvName, oldPvUid:$oldPvUid, oldVolumeHandle:$oldVolumeHandle, oldPool:$oldPool, oldImage:$oldImage, startedAt:$startedAt}' \
    > "$STATE_DIR/$runner_id.rollback.json"
  log "Saved rollback metadata to $STATE_DIR/$runner_id.rollback.json (old PV $old_pv and $SOURCE_POOL/$old_img are Retained)"

  # 6. Delete old PVC (PV & RBD image are Retained) and create SSD PVC under the same name
  log "Deleting old PVC $NAMESPACE/$pvc_name (Retain keeps $old_pv + $SOURCE_POOL/$old_img)..."
  kubectl -n "$NAMESPACE" delete pvc "$pvc_name" --wait=true

  log "Creating new PVC $NAMESPACE/$pvc_name ($size, storageClassName=$TARGET_SC)..."
  jq -nc \
    --arg name "$pvc_name" \
    --arg ns "$NAMESPACE" \
    --arg owner "$owner_ann" \
    --arg runner "$runner_id" \
    --arg sc "$TARGET_SC" \
    --arg size "$size" \
    '{
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: {
        name: $name,
        namespace: $ns,
        annotations: {
          "orbit.dev/owner-id": $owner,
          "orbit.dev/runner-id": $runner
        }
      },
      spec: {
        storageClassName: $sc,
        accessModes: ["ReadWriteOnce"],
        volumeMode: "Filesystem",
        resources: { requests: { storage: $size } }
      }
    }' | kubectl create -f -

  # 7. Wait for Bound and read new CSI image
  log "Waiting for $pvc_name to bind..."
  local waited=0 new_pvc_json new_phase new_pvc_uid new_pv
  while :; do
    new_pvc_json="$(kubectl -n "$NAMESPACE" get pvc "$pvc_name" -o json)"
    new_phase="$(printf '%s' "$new_pvc_json" | jq -r '.status.phase // ""')"
    new_pv="$(printf '%s' "$new_pvc_json" | jq -r '.spec.volumeName // ""')"
    if [ "$new_phase" = "Bound" ] && [ -n "$new_pv" ]; then
      new_pvc_uid="$(printf '%s' "$new_pvc_json" | jq -er '.metadata.uid')"
      break
    fi
    waited=$((waited + 2))
    [ "$waited" -le 120 ] || die "timed out waiting for $pvc_name to bind (phase=$new_phase)"
    sleep 2
  done

  local new_pv_json new_pool new_img new_bytes
  new_pv_json="$(kubectl get pv "$new_pv" -o json)"
  new_pool="$(printf '%s' "$new_pv_json" | jq -er '.spec.csi.volumeAttributes.pool')"
  new_img="$(printf '%s' "$new_pv_json" | jq -er '.spec.csi.volumeAttributes.imageName')"
  [ "$new_pool" = "$TARGET_POOL" ] || die "new PV $new_pv landed in pool '$new_pool', expected '$TARGET_POOL'"
  assert_no_rbd_watchers "$TARGET_POOL/$new_img"
  new_bytes="$(rbd_cmd info --format json "$TARGET_POOL/$new_img" | jq -er '.size')"
  [ "$old_bytes" = "$new_bytes" ] || die "size mismatch: $SOURCE_POOL/$old_img=$old_bytes bytes vs $TARGET_POOL/$new_img=$new_bytes bytes"

  # 8. Stream allocated extents directly inside Ceph (librbd-only)
  log "Copying $SOURCE_POOL/$old_img -> $TARGET_POOL/$new_img ($size, allocated extents only)..."
  local t0 t1
  t0="$(date +%s)"
  rbd_cmd export-diff --no-progress "$SOURCE_POOL/$old_img" - \
    | rbd_cmd import-diff --no-progress - "$TARGET_POOL/$new_img"
  t1="$(date +%s)"
  log "Ceph copy completed in $((t1 - t0))s."

  # 9. Commit volume-switch in Orbit
  log "Calling Orbit admin volume-switch (runner=$runner_id, revision=$rev, volumeUid=$new_pvc_uid)..."
  call_volume_switch "$runner_id" "$rev" "$new_pvc_uid"
  log "=== Done: $runner_id is now on $TARGET_SC ($new_pv / $TARGET_POOL/$new_img). Old PV $old_pv retained for rollback. ==="
}

cmd_migrate_sleeping() {
  need_bin kubectl jq ssh curl uuidgen rbd base64
  check_admin_token
  check_target_sc
  init_rbd_auth

  local pvcs_json pods_json vas_json db_rows
  pvcs_json="$(kubectl -n "$NAMESPACE" get pvc -o json)"
  pods_json="$(kubectl -n "$NAMESPACE" get pods -o json)"
  vas_json="$(kubectl get volumeattachments -o json)"
  db_rows="$(fetch_db_rows)"

  local targets=()
  local pvc_name sc size pv_name runner_id pod_phase va_count db_line _rid _oid mstate dstate rev db_pvc_uid rop_state err_code
  while IFS=$'\t' read -r pvc_name sc size pv_name; do
    [[ "$pvc_name" == mr-data-* ]] || continue
    [ "$sc" = "$SOURCE_SC" ] || continue
    runner_id="${pvc_name#mr-data-}"
    pod_phase="$(printf '%s' "$pods_json" | jq -r --arg name "mr-$runner_id" '(.items[] | select(.metadata.name == $name) | .status.phase) // "-"')"
    va_count="$(printf '%s' "$vas_json" | jq -r --arg pv "$pv_name" '[.items[] | select(.spec.source.persistentVolumeName == $pv)] | length')"
    [ "$pod_phase" = "-" ] && [ "$va_count" = "0" ] || continue
    db_line="$(awk -F'|' -v r="$runner_id" '$1 == r { print; exit }' <<<"$db_rows")"
    [ -n "$db_line" ] || continue
    IFS='|' read -r _rid _oid mstate dstate rev db_pvc_uid rop_state err_code <<<"$db_line"
    if { [ "$mstate" = "SLEEPING" ] || [ "$mstate" = "FAILED" ]; } && [ "$dstate" != "DELETED" ] && [ "$rop_state" != "PENDING" ]; then
      targets+=("$runner_id")
    fi
  done < <(printf '%s' "$pvcs_json" | jq -r '.items[] | [.metadata.name, (.spec.storageClassName // ""), (.spec.resources.requests.storage // ""), (.spec.volumeName // "")] | @tsv' | sort)

  if [ "${#targets[@]}" -eq 0 ]; then
    log "No READY_SLEEPING runners remaining on $SOURCE_SC."
    return 0
  fi

  log "Migrating ${#targets[@]} sleeping runner(s) from $SOURCE_SC -> $TARGET_SC (stops on first error):"
  local i=0 r
  for r in "${targets[@]}"; do
    i=$((i + 1))
    log "--- [$i/${#targets[@]}] $r ---"
    cmd_migrate_one "$r"
  done
  log "All ${#targets[@]} sleeping runner(s) migrated."
}

cmd_cleanup() {
  local old_pv="${1:-}" purge_snaps="${2:-}"
  [ -n "$old_pv" ] || die "usage: $0 cleanup <old-pv-name> [--purge-snaps]"
  need_bin kubectl jq rbd base64
  init_rbd_auth

  local pv_json phase pool img va_holders snaps
  pv_json="$(kubectl get pv "$old_pv" -o json)" || die "PV $old_pv not found"
  phase="$(printf '%s' "$pv_json" | jq -r '.status.phase // ""')"
  pool="$(printf '%s' "$pv_json" | jq -er '.spec.csi.volumeAttributes.pool')"
  img="$(printf '%s' "$pv_json" | jq -er '.spec.csi.volumeAttributes.imageName')"

  [ "$phase" = "Released" ] || die "PV $old_pv phase is '$phase', not Released — refusing cleanup"
  [ "$pool" = "$SOURCE_POOL" ] || die "PV $old_pv pool is '$pool', expected '$SOURCE_POOL'"
  va_holders="$(kubectl get volumeattachments -o json | jq -r --arg pv "$old_pv" '.items[] | select(.spec.source.persistentVolumeName == $pv) | .metadata.name')"
  [ -z "$va_holders" ] || die "VolumeAttachment(s) still reference $old_pv: $va_holders"

  assert_no_rbd_watchers "$SOURCE_POOL/$img"
  snaps="$(rbd_cmd snap ls --format json "$SOURCE_POOL/$img" | jq 'length')"
  if [ "$snaps" -gt 0 ]; then
    if [ "$purge_snaps" = "--purge-snaps" ]; then
      log "Purging $snaps snapshot(s) on $SOURCE_POOL/$img..."
      rbd_cmd snap purge "$SOURCE_POOL/$img"
    else
      die "$SOURCE_POOL/$img has $snaps snapshot(s); inspect with 'rbd snap ls' and re-run with --purge-snaps if safe"
    fi
  fi

  log "Deleting Released PV $old_pv and removing $SOURCE_POOL/$img..."
  kubectl delete pv "$old_pv"
  rbd_cmd rm --no-progress "$SOURCE_POOL/$img"
  log "Cleaned up $old_pv and $SOURCE_POOL/$img."
}

ACTION="${1:-}"
shift || true
case "$ACTION" in
  plan)             cmd_plan "$@" ;;
  migrate)          cmd_migrate_one "$@" ;;
  migrate-sleeping) cmd_migrate_sleeping "$@" ;;
  switch)           cmd_switch "$@" ;;
  cleanup)          cmd_cleanup "$@" ;;
  *)
    cat >&2 <<EOF
Usage:
  $0 plan
  ADMIN_ACCESS_TOKEN=<admin-jwt> $0 migrate <runner-uuid>
  ADMIN_ACCESS_TOKEN=<admin-jwt> $0 migrate-sleeping
  ADMIN_ACCESS_TOKEN=<admin-jwt> $0 switch <runner-uuid>
  $0 cleanup <old-pv-name> [--purge-snaps]
EOF
    exit 2
    ;;
esac
