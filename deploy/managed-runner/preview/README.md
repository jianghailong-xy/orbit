# Orbit Cloud previews: `orbit-preview-edge` cluster kit

The Kubernetes objects of `orbit-cloud-ingress`, the namespace that runs `orbit-preview-edge`
([docs/cloud-services-design.md](../../../docs/cloud-services-design.md) §2.3, §3.3, §8.3). The cluster operator
applies these objects; the apiserver never creates or modifies them.

What the apiserver does write is one NetworkPolicy per sandbox with a preview, `expose-<sandbox id>` in
`orbit-cloud-sandboxes`: ingress to that sandbox's run Pod on TCP `7421` from the Pods of this namespace labelled
`app.kubernetes.io/name=orbit-preview-edge` and `orbit.dev/preview-edge=true`, and nothing else. It needs the sandbox
manager's NetworkPolicy rights and the webhook that bounds them, both of the mount-direct kit:
[`manager-rbac.json` and `policy-admission-webhook.template.json`](../mount-direct/README.md). The webhook admits the
create only while previews are on and that sandbox is running with a preview, and only exactly as the apiserver builds
it. `sandbox-egress` is refused to the manager as before.

| File | Object | What it is |
| --- | --- | --- |
| `namespace.json` | Namespace `orbit-cloud-ingress` | Isolated namespace with Pod Security `restricted` enforcement |
| `deployment.template.json` | Deployment `orbit-preview-edge` | Stateless Go relay (`uid 10001`, read-only root, `ALL` caps dropped, `automountServiceAccountToken: false`, keys mounted `0400`) |
| `service.template.json` | Service `orbit-preview-edge` | `NodePort` (`externalTrafficPolicy: Local`, default port `30742`) bound to the node's WireGuard address |
| `network-policy.template.json` | NetworkPolicy `orbit-preview-edge-lockdown` | Ingress on TCP `8080` from the gateway host only; egress on TCP `7421` to `orbit-cloud-sandboxes` and `orbit-cloud-services` run Pods only |

## Security boundaries

- **Zero Kubernetes credentials.** The Pod sets `automountServiceAccountToken: false` and the binary holds no
  Kubernetes client or kubeconfig.
- **Unprivileged container.** The scratch image contains only `/orbit-preview-edge` and runs as `uid/gid 10001` with
  `readOnlyRootFilesystem: true`, `allowPrivilegeEscalation: false`, `capabilities.drop: ["ALL"]`, and
  `seccompProfile: RuntimeDefault`.
- **Mandatory HMAC + Pod CIDR check.** Host-local processes on the NodePort host bypass `kube-router`'s
  `ipBlock` policy (`--src-type LOCAL -j ACCEPT`, design §8.2). Every request on port `8080` must carry a valid,
  unexpired `X-Orbit-Preview-Target` header signed with the shared HMAC-SHA256 key (`<base64url(json)>.<base64url(mac)>`)
  naming `{ namespace, podIP, port, peerPubKey, routeId, exp }` (and optional `auth`: `"owner"` or `"public"`). Any
  target outside `--pod-cidr` or `--allowed-namespaces` is refused with `403` before dialing.
- **Keys off `argv`.** Both `hmac.key` and `ed25519.key` are mounted read-only (`defaultMode: 256` / `0400`) from the
  Kubernetes Secret `orbit-preview-edge-keys`; neither secret is passed on command-line arguments or environment
  variables.
- **Per-Pod Ed25519 mTLS on TCP `7421`.** The relay dials `podIP:7421` with TLS 1.3 (`ALPN: orbit-ingress/1`),
  presents its own Ed25519 certificate, pins the Pod's `peerPubKey` from the signed target header, sends
  `PORT <port> [auth]\n`, and requires `OK\n` before relaying HTTP, SSE, or WebSocket traffic without buffering.
  Upstream connections are never pooled across requests.
- **Node pinning for `externalTrafficPolicy: Local`.** Because `externalTrafficPolicy: Local` preserves the gateway's
  real WireGuard IP (`10.66.0.4`) only when an endpoint Pod runs on the NodePort node (design §8.3 #1), the
  Deployment pins `kubernetes.io/hostname` to that node (for example `workstation`).
- **NetworkPolicy lockdown.** `orbit-preview-edge-lockdown` permits ingress on TCP `8080` exclusively from the
  gateway host CIDR (`__GATEWAY_HOST_CIDR__`, e.g. `10.66.0.4/32`) and egress exclusively on TCP `7421` to Pods
  labelled `orbit.dev/sandbox-pod=run` in `orbit-cloud-sandboxes` and `orbit-cloud-services` — zero internet, DNS, Ceph, runner, or k3s API
  egress. Health probes (`GET /healthz`) run on separate port `8081`, which is not exposed by the NodePort Service.

## Publish the image

On the build host (with WireGuard access to `ORBIT_REGISTRY`):

```sh
ORBIT_REGISTRY=10.66.0.3:30500 deploy/two-stage/publish-preview-edge.sh v<version>
```

Record the printed digest (`<registry>/orbit-preview-edge@sha256:...`) for `__PREVIEW_EDGE_IMAGE__`.

## Install

1. Create the namespace:

   ```sh
   kubectl apply -f namespace.json
   ```

2. Generate the shared HMAC secret (64 lowercase hex digits, decoded to 32 raw bytes by both the apiserver and
   `orbit-preview-edge`) and the edge's Ed25519 keypair in a temporary `0700` directory, create the
   `orbit-preview-edge-keys` Secret, and export the edge's public key (64 lowercase hex digits) for the apiserver's
   `sandbox.preview.edgePublicKey` profile field:

   ```sh
   umask 077
   keydir="$(mktemp -d)"
   openssl rand -hex 32 > "$keydir/hmac.key"
   openssl genpkey -algorithm ED25519 -out "$keydir/ed25519.key"
   # Raw 32-byte Ed25519 public key in 64 lowercase hex digits (matches the startup log's edgePubKeyHex=...):
   openssl pkey -in "$keydir/ed25519.key" -pubout -outform DER | tail -c 32 | xxd -p -c 32

   kubectl -n orbit-cloud-ingress create secret generic orbit-preview-edge-keys \
     --from-file=hmac.key="$keydir/hmac.key" \
     --from-file=ed25519.key="$keydir/ed25519.key"
   rm -rf "$keydir"
   ```

3. Render and apply the lockdown NetworkPolicy first, then the Deployment and NodePort Service:

   ```sh
   jq --arg gw 10.66.0.4/32 \
     '.spec.ingress[0].from[0].ipBlock.cidr = $gw' \
     network-policy.template.json > network-policy.json
   kubectl apply -f network-policy.json

   jq --arg node workstation \
      --arg image '10.66.0.3:30500/orbit-preview-edge@sha256:<digest>' \
      --arg cidrs '10.42.0.0/16' \
      --arg ns 'orbit-cloud-sandboxes' \
     '.spec.template.spec.nodeSelector["kubernetes.io/hostname"] = $node
      | .spec.template.spec.containers[0].image = $image
      | .spec.template.spec.containers[0].args |= map(
          sub("__POD_CIDRS__"; $cidrs) | sub("__ALLOWED_NAMESPACES__"; $ns)
        )' \
     deployment.template.json > deployment.json
   kubectl apply -f deployment.json

   # Change nodePort if 30742 is occupied:
   jq '.spec.ports[0].nodePort = 30742' service.template.json > service.json
   kubectl apply -f service.json
   ```

4. Wait for rollout and confirm the logged `edgePubKey`:

   ```sh
   kubectl -n orbit-cloud-ingress rollout status deployment/orbit-preview-edge
   kubectl -n orbit-cloud-ingress logs deployment/orbit-preview-edge --tail=5
   ```

## Verify

- **Missing or forged target header is refused (`403`):** from the gateway host (`10.66.0.4`), a bare request must
  return `403 Forbidden`:

  ```sh
  curl -sS -o /dev/null -w '%{http_code}\n' http://10.66.0.3:30742/
  ```

- **Non-gateway source is blocked by `orbit-preview-edge-lockdown`:** from any other WireGuard peer (not
  `10.66.0.4`), `curl --connect-timeout 3 http://10.66.0.3:30742/` must fail to connect.
- **No service-account token mounted:**

  ```sh
  kubectl -n orbit-cloud-ingress get pod -l app.kubernetes.io/name=orbit-preview-edge \
    -o jsonpath='{.items[0].spec.automountServiceAccountToken}{"\n"}'
  ```

## Tear down

```sh
kubectl delete -f service.json --ignore-not-found
kubectl delete -f deployment.json --ignore-not-found
kubectl delete -f network-policy.json --ignore-not-found
kubectl -n orbit-cloud-ingress delete secret orbit-preview-edge-keys --ignore-not-found
kubectl delete -f namespace.json --ignore-not-found
```
