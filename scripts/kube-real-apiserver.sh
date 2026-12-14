#!/usr/bin/env bash
# Runs src/apiserver/src/managed-runners/kube-http-client.real-apiserver.spec.ts against a REAL Kubernetes API server:
# a throwaway one-node k3s in Docker, as production runs, reached with the module's own transport and kept connections,
# once with the k3s admin's client certificate and once with a ServiceAccount token, RUNS times each.
#
#   bash scripts/kube-real-apiserver.sh                  # RUNS=1, the mix without idle gaps
#   RUNS=20 bash scripts/kube-real-apiserver.sh
#   IDLE_GAPS='[35, 95]' WORKERS=4 ROUNDS=5 bash scripts/kube-real-apiserver.sh
#
# Needs Docker (a privileged container) and the apiserver's node_modules (npm ci, or scripts/worktree-overlay.sh in a
# worktree). It compiles only the spec and what it imports, into a directory of its own: never src/apiserver/build,
# which `npm test` and scripts/run-pg-spec.sh remove and rebuild. KEEP=1 leaves the k3s running.
# To see a transport fail it, put that transport in place first, e.g.
#   git show 016e8060c0:src/apiserver/src/managed-runners/kube-http-client.ts > src/apiserver/src/managed-runners/kube-http-client.ts
set -euo pipefail

IMAGE=${K3S_IMAGE:-rancher/k3s:v1.37.2-k3s1}
PORT=${PORT:-46443}
RUNS=${RUNS:-1}
NAME=kube-real-apiserver-$$
ROOT=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
WORK=$(mktemp -d)
cd "$ROOT/src/apiserver"
[ -x node_modules/.bin/tsc ] || { echo "no node_modules/.bin/tsc in src/apiserver: npm ci (or scripts/worktree-overlay.sh) first" >&2; exit 2; }

cleanup() {
  [ "${KEEP:-}" = 1 ] && echo "k3s left running: docker rm -f $NAME" || docker rm -f "$NAME" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

# The datastore on tmpfs: on a loaded host, k3s's SQLite on the container's disk timed out and k3s exited (kine: "Transaction
# commit failed").
docker run -d --name "$NAME" --privileged --tmpfs /run --tmpfs /var/run --tmpfs /var/lib/rancher/k3s/server/db \
  -v /lib/modules:/lib/modules:ro -p "127.0.0.1:$PORT:6443" \
  --entrypoint /bin/sh "$IMAGE" -c 'mount --make-rshared / && exec /bin/k3s server --disable=traefik,servicelb,metrics-server,local-storage' >/dev/null
for _ in $(seq 1 60); do docker exec "$NAME" kubectl get --raw /readyz >/dev/null 2>&1 && break; sleep 2; done
docker exec "$NAME" kubectl version | grep Server

# Two namespaces, as production's runners and sandboxes have, and a ServiceAccount that may write in both.
docker exec -i "$NAME" kubectl apply -f - >/dev/null <<'EOF'
apiVersion: v1
kind: List
items:
- {apiVersion: v1, kind: Namespace, metadata: {name: kube400-runners}}
- {apiVersion: v1, kind: Namespace, metadata: {name: kube400-sandboxes}}
- {apiVersion: v1, kind: ServiceAccount, metadata: {name: kube400-manager, namespace: kube400-runners}}
- apiVersion: v1
  kind: Secret
  type: kubernetes.io/service-account-token
  metadata: {name: kube400-manager-token, namespace: kube400-runners, annotations: {kubernetes.io/service-account.name: kube400-manager}}
- apiVersion: rbac.authorization.k8s.io/v1
  kind: ClusterRole
  metadata: {name: kube400-manager}
  rules: [{apiGroups: [""], resources: [pods, persistentvolumeclaims, secrets], verbs: [get, list, watch, create, delete, patch]}]
- apiVersion: rbac.authorization.k8s.io/v1
  kind: RoleBinding
  metadata: {name: kube400-manager, namespace: kube400-runners}
  roleRef: {apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: kube400-manager}
  subjects: [{kind: ServiceAccount, name: kube400-manager, namespace: kube400-runners}]
- apiVersion: rbac.authorization.k8s.io/v1
  kind: RoleBinding
  metadata: {name: kube400-manager, namespace: kube400-sandboxes}
  roleRef: {apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: kube400-manager}
  subjects: [{kind: ServiceAccount, name: kube400-manager, namespace: kube400-runners}]
EOF
for _ in $(seq 1 30); do TOKEN=$(docker exec "$NAME" kubectl -n kube400-runners get secret kube400-manager-token -o jsonpath='{.data.token}' | base64 -d) && [ -n "$TOKEN" ] && break; sleep 1; done

# The kubeconfigs, as JSON (`kubectl config view --raw --flatten -o json`): the admin's certificate, and the token.
docker exec "$NAME" kubectl config view --raw --flatten -o json | sed "s#https://127.0.0.1:6443#https://127.0.0.1:$PORT#" > "$WORK/cert.json"
node -e '
  const [cert, token, out] = process.argv.slice(1);
  const config = JSON.parse(require("fs").readFileSync(cert, "utf8"));
  config.users = [{ name: "default", user: { token } }];
  require("fs").writeFileSync(out, JSON.stringify(config));
' "$WORK/cert.json" "$TOKEN" "$WORK/token.json"
for auth in cert token; do
  cat > "$WORK/$auth-api.json" <<EOF
{ "kubeconfig": "$WORK/$auth.json", "context": "default", "apiServer": "https://127.0.0.1:$PORT",
  "runnerNamespace": "kube400-runners", "sandboxNamespace": "kube400-sandboxes",
  "workers": ${WORKERS:-4}, "rounds": ${ROUNDS:-5}, "idleGapsSeconds": ${IDLE_GAPS:-[]} }
EOF
done

API=$PWD
cat > "$WORK/tsconfig.json" <<EOF
{ "extends": "$API/tsconfig.test.json",
  "compilerOptions": { "rootDir": "$API/src", "outDir": "$WORK/build", "typeRoots": ["$API/node_modules/@types"] },
  "include": [], "files": ["$API/src/managed-runners/kube-http-client.real-apiserver.spec.ts"] }
EOF
node_modules/.bin/tsc -p "$WORK/tsconfig.json"
# The compiled spec is outside src/apiserver: its packages (ws) are found through NODE_PATH, in the node_modules a
# file under src/apiserver would find them in.
export NODE_PATH="$API/node_modules:$ROOT/src/node_modules:$ROOT/node_modules"

failed=0
for run in $(seq 1 "$RUNS"); do
  for auth in cert token; do
    if ORBIT_KUBE_REAL_APISERVER="$WORK/$auth-api.json" node --test --test-reporter=spec "$WORK/build/managed-runners/kube-http-client.real-apiserver.spec.js" > "$WORK/out" 2>&1; then
      echo "run $run ($auth): pass — $(grep -o 'real API server mix: .*' "$WORK/out")"
    else
      failed=$((failed + 1))
      echo "run $run ($auth): FAIL"
      cat "$WORK/out"
    fi
  done
done
echo "$((RUNS * 2 - failed)) of $((RUNS * 2)) runs passed"
[ "$failed" = 0 ]
