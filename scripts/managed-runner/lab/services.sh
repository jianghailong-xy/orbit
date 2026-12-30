#!/usr/bin/env bash
# Hosted services on the lab, as deploy/managed-runner/services sets them up in production, and the drills of safe deploys,
# off-cluster backups, components, databases, disks and public access (docs/cloud-services-design.md §9.7 to §9.12) on them. Run create.sh first.
#   services.sh up                gVisor in the guest, the supervisor image of this checkout, the namespace with its quota,
#                                 RBAC, egress policy and webhooks, and a kubeconfig of the service manager
#   services.sh edge              the preview edge of this checkout in orbit-cloud-ingress, with keys of its own; after up
#   services.sh drill [PARTS]     src/apiserver/src/managed-runners/service-deploy.it.ts, compiled, against the lab.
#                                 COORDINATOR_PG_URL names a migrated, disposable PostgreSQL. PARTS: deploy,return,chain,delete;
#                                 or backup,delete, with the ORBIT_SERVICE_BACKUP_S3_* settings of a bucket on a public address
#                                 or components,delete, with ORBIT_SERVICES_LAB_CLI naming an orbit built from src/runner-go
#                                 or database,delete, with the settings of the bucket; power, before delete, kills the VM
#                                 or disk,delete, with ORBIT_SERVICES_LAB_CLI, and the settings of the bucket to restore too
#                                 or public,delete, after services.sh edge: an App on the internet's side of the gateway
# The webhooks call the drill itself, on 127.0.0.1:LAB_SERVICES_WEBHOOK_PORT of the host: while no drill runs, they
# refuse every Pod in the namespace, as in production with no apiserver.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
require_root
umask 077
REPO=$(cd "$LAB_SCRIPTS/../../.." && pwd)
KIT=$REPO/deploy/managed-runner
S=$LAB_DIR/services
PORT=${LAB_SERVICES_WEBHOOK_PORT:-13714}
IMAGE=lab.invalid/orbit-sandbox-base
MANAGER=system:serviceaccount:orbit-cloud-services:orbit-service-manager

up() {
  install -d -m 0700 "$S"
  say "gVisor: this host's release, into the guest"
  tar -C /usr/local/bin -cf - runsc containerd-shim-runsc-v1 gvisor-bin | lab_ssh 'sudo tar -C /usr/local/bin -xf -'
  lab_ssh sudo sh -es <<'GUEST'
for module in xfs nbd; do modprobe $module; echo $module > /etc/modules-load.d/orbit-lab-$module.conf; done
install -d /etc/containerd /var/lib/rancher/k3s/agent/etc/containerd
printf '[runsc_config]\n' > /etc/containerd/runsc.toml
cat > /var/lib/rancher/k3s/agent/etc/containerd/config-v3.toml.tmpl <<'TOML'
{{ template "base" . }}

[plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.runsc]
  runtime_type = "io.containerd.runsc.v1"
[plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.runsc.options]
  TypeUrl = "io.containerd.runsc.v1.options"
  ConfigPath = "/etc/containerd/runsc.toml"
TOML
grep -q "runtimes.runsc\]" /var/lib/rancher/k3s/agent/etc/containerd/config.toml || systemctl restart k3s
GUEST
  until lab_kubectl wait --for=condition=Ready "node/$LAB_NAME" --timeout=60s >/dev/null 2>&1; do sleep 3; done

  say "the supervisor image of $(git -C "$REPO" rev-parse --short HEAD)"
  docker build -q -f "$KIT/sandbox-base/Dockerfile" -t orbit-sandbox-base:lab "$REPO" >/dev/null
  docker save orbit-sandbox-base:lab | lab_ssh 'cat > /tmp/base.tar'
  local digest
  digest=$(lab_ssh 'sudo k3s ctr -n k8s.io images import /tmp/base.tar >/dev/null && rm /tmp/base.tar
    sudo k3s ctr -n k8s.io images ls' | awk '$1 == "docker.io/library/orbit-sandbox-base:lab" {print $3}')
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || die "the supervisor image was not imported"
  lab_ssh sudo k3s ctr -n k8s.io images tag --force docker.io/library/orbit-sandbox-base:lab "$IMAGE@$digest" >/dev/null
  echo "$IMAGE@$digest" > "$S/base-image"

  say "the namespace, as in production"
  local fsid
  fsid=$(jq -r '.. | .fsid? // empty' "$LAB_DIR/state/facts.json" | head -1)
  sed -e "s|\${csi.driver}|$LAB_CSI_DRIVER|; s|\${csi.clusterID}|$fsid|; s|\${ceph.pool}|$LAB_POOL|" \
      -e "s|\${csi.secretRefs.[a-zA-Z]*.namespace}|$LAB_CSI_NAMESPACE|; s|\${csi.secretRefs.[a-zA-Z]*.name}|$LAB_CSI_SECRET|" \
      "$KIT/sandbox/storageclass.template.json" | lab_kubectl apply -f -
  lab_kubectl apply -f "$KIT/sandbox/runtimeclass.json" -f "$KIT/services/namespace.json"
  jq '.spec.egress[0].to[0].ipBlock.except |= map(select(. != "__SANDBOX_BLOCKED_CIDRS__"))' \
    "$KIT/services/network-policy.template.json" | lab_kubectl apply -f -
  sed -e 's/__QUOTA_CPU__/2/; s/__QUOTA_MEMORY__/12Gi/; s/__QUOTA_MEMORY_LIMIT__/12Gi/; s/__QUOTA_EPHEMERAL_STORAGE__/16Gi/' \
      -e 's/__QUOTA_STORAGE__/128Gi/; s/__QUOTA_PODS__/16/; s/__QUOTA_PVCS__/32/' \
    "$KIT/services/resource-quota.template.json" | lab_kubectl apply -f -
  lab_kubectl apply -f "$KIT/services/manager-rbac.json" -f - <<'JSON'
{"apiVersion":"v1","kind":"Secret","type":"kubernetes.io/service-account-token","metadata":{"name":"orbit-service-manager-token","namespace":"orbit-cloud-services","annotations":{"kubernetes.io/service-account.name":"orbit-service-manager"}}}
JSON
  until lab_kubectl -n orbit-cloud-services get secret orbit-service-manager-token -o jsonpath='{.data.token}' | grep -q .; do sleep 1; done
  lab_kubectl -n orbit-cloud-services get secret orbit-service-manager-token -o json \
    | jq --arg server "https://127.0.0.1:$LAB_API_PORT" '{apiVersion: "v1", kind: "Config",
        clusters: [{name: "lab", cluster: {server: $server, "certificate-authority-data": .data["ca.crt"]}}],
        users: [{name: "manager", user: {token: (.data.token | @base64d)}}],
        contexts: [{name: "manager", context: {cluster: "lab", user: "manager"}}]}' > "$S/kubeconfig.json"

  [ -f "$S/tls.crt" ] || openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj /CN=orbit-mr-lab-services \
    -addext 'subjectAltName=IP:10.0.2.2' -keyout "$S/tls.key" -out "$S/tls.crt" 2>/dev/null
  local webhook
  for webhook in pod exec policy; do
    sed -e "s|__ORBIT_HOST__|10.0.2.2:$PORT|; s|__SERVICE_MANAGER_USERNAME__|$MANAGER|" \
        -e "s|__BASE64_PEM_CA_BUNDLE_OF_THAT_HOST__|$(base64 -w0 "$S/tls.crt")|" \
      "$KIT/services/$webhook-admission-webhook.template.json" | lab_kubectl apply -f -
  done
  say "ready: services.sh drill"
}

edge() {
  local keys=$S/edge
  [ -s "$S/base-image" ] || die "run services.sh up first"
  say "the preview edge of $(git -C "$REPO" rev-parse --short HEAD)"
  docker build -q -t orbit-preview-edge:lab "$REPO/src/preview-edge" >/dev/null
  docker save orbit-preview-edge:lab | lab_ssh 'cat > /tmp/edge.tar && sudo k3s ctr -n k8s.io images import /tmp/edge.tar >/dev/null && rm /tmp/edge.tar'
  if [ ! -s "$keys/public" ]; then
    install -d -m 0700 "$keys"
    openssl rand -hex 32 > "$keys/hmac.key"
    openssl genpkey -algorithm ED25519 -out "$keys/ed25519.key"
    openssl pkey -in "$keys/ed25519.key" -pubout -outform DER | tail -c 32 | od -An -v -tx1 | tr -d ' \n' > "$keys/public"
  fi
  lab_kubectl apply -f "$KIT/preview/namespace.json"
  jq -n --rawfile hmac "$keys/hmac.key" --rawfile key "$keys/ed25519.key" '{apiVersion: "v1", kind: "Secret",
      metadata: {name: "orbit-preview-edge-keys", namespace: "orbit-cloud-ingress"}, stringData: {"hmac.key": $hmac, "ed25519.key": $key}}' \
    | lab_kubectl apply -f -
  sed -e "s|__GATEWAY_HOST_CIDR__|$LAB_LINK_IP/32|" "$KIT/preview/network-policy.template.json" | lab_kubectl apply -f -
  sed -e "s|__EDGE_NODE_HOSTNAME__|$LAB_NAME|; s|__PREVIEW_EDGE_IMAGE__|docker.io/library/orbit-preview-edge:lab|" \
      -e "s|__POD_CIDRS__|10.42.0.0/16|; s|__ALLOWED_NAMESPACES__|orbit-cloud-services|" \
    "$KIT/preview/deployment.template.json" | lab_kubectl apply -f -
  lab_kubectl apply -f "$KIT/preview/service.template.json"
  lab_kubectl -n orbit-cloud-ingress rollout restart deployment/orbit-preview-edge
  lab_kubectl -n orbit-cloud-ingress rollout status deployment/orbit-preview-edge --timeout=180s
}

drill() {
  [ -s "$S/base-image" ] || die "run services.sh up first"
  export ORBIT_SERVICES_LAB="$S" ORBIT_SERVICES_LAB_PORT="$PORT" ORBIT_SERVICES_LAB_SSH="$LAB_SCRIPTS/services.sh" ORBIT_SERVICES_LAB_PARTS="${1:-}"
  cd "$REPO/src/apiserver"
  npx tsc -p tsconfig.test.json
  exec node --test --test-reporter=spec build/managed-runners/service-deploy.it.js
}

case "${1:-}" in
  up) up ;;
  edge) edge ;;
  drill) drill "${2:-}" ;;
  guest) shift; lab_ssh sudo "$@" ;;  # for the drill: reads volumes and Ceph from outside the app
  tunnel) lab_ssh -N -o ExitOnForwardFailure=yes -L "$2:$LAB_LINK_IP:30742" ;;  # for the drill: ADDRESS:PORT to the edge
  *) die "usage: services.sh up | edge | drill [PARTS]" ;;
esac
