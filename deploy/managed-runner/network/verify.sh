#!/usr/bin/env bash
# Prove that a namespace's egress NetworkPolicy is enforced (README.md, "Verify").
#
# It runs one short-lived Pod, egress-canary-<random>, in the namespace: no volume, no service account token,
# uid 65534, a read-only root, every capability dropped, ended by the kubelet after 120 s. The Pod runs the sandbox
# supervisor's canary (`/.orbit/init canary`, src/sandbox-init/canary.go), which passes only when
#   - no TCP connection completes to any --refused target, once the policy has had its moment to reach the new Pod;
#   - the cluster's DNS answers a query over UDP;
#   - a public address accepts a TCP connection on port 443.
# With --reached, a second Pod from --reach-image (an image with bash, such as the profile's runner image) must
# connect to every one of those targets.
#
# Exit 0 when all of it holds, 3 when a check failed (with the Pod's own message), 2 for a usage error.
# Needs kubectl with rights to create, read and delete Pods in the namespace; KUBECTL names another command
# (KUBECTL="k3s kubectl").
set -euo pipefail

usage() {
  cat >&2 <<'EOF'
usage: verify.sh --namespace NS --image IMAGE@sha256:DIGEST --refused IP:PORT[,IP:PORT...]
                 [--reached IP:PORT[,IP:PORT...] --reach-image IMAGE] [--dns IP]
                 [--node NODE]

  --namespace    the namespace whose policy is checked
  --image        the sandbox base image (orbit-sandbox-base), by digest: it holds the canary
  --refused      targets no Pod of the namespace may connect to. List only ports that are open
                 without the policy: a closed port proves nothing. Never the cluster's DNS
  --reached      private targets the policy lets through (the deployment's internal address)
  --reach-image  an image with bash and timeout, for --reached
  --dns          the cluster DNS Service's address (default: the kube-dns Service's)
  --node         run on this node: each node enforces the policy for its own Pods, and a tainted
                 one gets no Pod otherwise
EOF
  exit 2
}

fail() { echo "verify.sh: $1" >&2; exit "${2:-2}"; }

read -r -a kubectl <<<"${KUBECTL:-kubectl}"
namespace='' image='' refused='' reached='' reach_image='' dns='' node=''
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || usage
  case "$1" in
    --namespace) namespace=$2 ;;
    --image) image=$2 ;;
    --refused) refused=$2 ;;
    --reached) reached=$2 ;;
    --reach-image) reach_image=$2 ;;
    --dns) dns=$2 ;;
    --node) node=$2 ;;
    *) usage ;;
  esac
  shift 2
done
[ -n "$namespace" ] && [ -n "$image" ] && [ -n "$refused" ] || usage

ipv4='([0-9]{1,3}\.){3}[0-9]{1,3}'
image_ref='^[A-Za-z0-9][A-Za-z0-9._:/-]*(@sha256:[0-9a-f]{64})?$'
[[ $namespace =~ ^[a-z0-9]([-a-z0-9]*[a-z0-9])?$ ]] || fail "--namespace: $namespace is not a namespace name"
[[ $node =~ ^([a-z0-9]([-a-z0-9.]*[a-z0-9])?)?$ ]] || fail "--node: $node is not a node name"
[[ $image =~ $image_ref && $image == *@sha256:* ]] || fail "--image: name the image by digest (name@sha256:...)"
[[ $refused =~ ^$ipv4:[0-9]{1,5}(,$ipv4:[0-9]{1,5})*$ ]] || fail "--refused: a comma-separated list of IP:PORT"
if [ -n "$reached" ]; then
  [[ $reached =~ ^$ipv4:[0-9]{1,5}(,$ipv4:[0-9]{1,5})*$ ]] || fail "--reached: a comma-separated list of IP:PORT"
  [[ -n $reach_image && $reach_image =~ $image_ref ]] || fail "--reached needs --reach-image, an image with bash"
fi

command -v "${kubectl[0]}" >/dev/null || fail "${kubectl[0]} is required" 1
if [ -z "$dns" ]; then
  dns=$("${kubectl[@]}" -n kube-system get service kube-dns -o jsonpath='{.spec.clusterIP}') \
    || fail "cannot read the kube-dns Service; pass --dns" 1
fi
[[ $dns =~ ^$ipv4$ ]] || fail "--dns: $dns is not an IPv4 address"
# The canary requires a DNS server among its targets to stay silent, and the cluster's DNS must answer.
case ",$refused," in *",$dns:53,"*) fail "the cluster DNS ($dns:53) must answer; it cannot be a --refused target" ;; esac

suffix=$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')
canary="egress-canary-$suffix"
reach="egress-reach-$suffix"
cleanup() {
  "${kubectl[@]}" -n "$namespace" delete pod "$canary" "$reach" --ignore-not-found --wait=false >/dev/null 2>&1 || true
}
trap cleanup EXIT

# One Pod of the namespace, as tightly held as a Pod can be: what it may reach is the policy's doing alone.
# $1 name, $2 image, $3 the container's command as JSON, $4 its env as JSON.
pod() {
  cat <<EOF
{
  "apiVersion": "v1",
  "kind": "Pod",
  "metadata": {
    "name": "$1",
    "namespace": "$namespace",
    "labels": { "app.kubernetes.io/name": "orbit-egress-canary" }
  },
  "spec": {
    ${node:+"\"nodeName\": \"$node\","}
    "restartPolicy": "Never",
    "activeDeadlineSeconds": 120,
    "terminationGracePeriodSeconds": 1,
    "automountServiceAccountToken": false,
    "enableServiceLinks": false,
    "securityContext": {
      "runAsNonRoot": true,
      "runAsUser": 65534,
      "runAsGroup": 65534,
      "seccompProfile": { "type": "RuntimeDefault" }
    },
    "containers": [
      {
        "name": "canary",
        "image": "$2",
        "command": $3,
        "env": $4,
        "resources": {
          "requests": { "cpu": "100m", "memory": "128Mi", "ephemeral-storage": "64Mi" },
          "limits": { "cpu": "100m", "memory": "128Mi", "ephemeral-storage": "64Mi" }
        },
        "terminationMessagePolicy": "FallbackToLogsOnError",
        "securityContext": {
          "allowPrivilegeEscalation": false,
          "readOnlyRootFilesystem": true,
          "capabilities": { "drop": ["ALL"] }
        }
      }
    ]
  }
}
EOF
}

# Create the Pod on stdin as $1, wait for it to end, and print its log. Fails (3) unless it succeeded.
run() {
  local name=$1 phase='' deadline=$((SECONDS + 180))
  "${kubectl[@]}" create -f - >/dev/null || fail "the Pod $name was not created in $namespace" 1
  while [ "$SECONDS" -lt "$deadline" ]; do
    phase=$("${kubectl[@]}" -n "$namespace" get pod "$name" -o jsonpath='{.status.phase}' 2>/dev/null || true)
    case "$phase" in Succeeded | Failed) break ;; esac
    sleep 2
  done
  if [ "$phase" != Succeeded ]; then
    echo "verify.sh: $name ended ${phase:-without a phase}:" >&2
    "${kubectl[@]}" -n "$namespace" get pod "$name" -o \
      jsonpath='{.status.containerStatuses[0].state.terminated.message}{.status.containerStatuses[0].state.waiting.message}{.status.message}{"\n"}' >&2 || true
    exit 3
  fi
  "${kubectl[@]}" -n "$namespace" logs "$name"
}

count() { tr ',' '\n' <<<"$1" | grep -c .; }
quoted() { printf '"%s"' "${1//,/\",\"}"; }

pod "$canary" "$image" '["/.orbit/init", "canary"]' "[
          { \"name\": \"ORBIT_SANDBOX_PROBE_TARGETS\", \"value\": \"$refused\" },
          { \"name\": \"ORBIT_SANDBOX_RESOLVERS\", \"value\": \"$dns\" }
        ]" | run "$canary"
summary="egress-canary: refused at $(count "$refused") targets, DNS answered, public reached"

if [ -n "$reached" ]; then
  # Three tries per target, five seconds each. No double quote or backslash, so it sits in JSON as it is.
  # shellcheck disable=SC2016
  script='failed=; for t; do ok=0; for try in 1 2 3; do if timeout 5 bash -c '\''exec 3<>/dev/tcp/$0/$1'\'' ${t%:*} ${t##*:} 2>/dev/null; then ok=1; break; fi; sleep 2; done; if [ $ok != 1 ]; then failed=$failed,$t; fi; done; if [ ${#failed} != 0 ]; then echo REACH_FAILED: no connection to ${failed#,} >&2; exit 3; fi; echo reached $*'
  pod "$reach" "$reach_image" "[\"bash\", \"-c\", \"$script\", \"reach\", $(quoted "$reached")]" '[]' | run "$reach"
  summary="$summary, reached $reached"
fi

echo "$summary"
