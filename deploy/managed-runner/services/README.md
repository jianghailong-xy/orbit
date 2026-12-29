# Orbit Cloud hosted services: `orbit-cloud-services` cluster kit

The Kubernetes objects of `orbit-cloud-services`, the namespace Orbit Cloud persistent hosted services run in
([docs/cloud-services-design.md](../../../docs/cloud-services-design.md) §1, §3.3, §3.4, §4.2, §4.3; milestone S1).
The cluster operator applies these objects; the apiserver never creates or modifies them. They leave
`orbit-cloud` and `orbit-cloud-sandboxes` (including `orbit-cloud-sandboxes/sandbox-egress`) untouched.

| File | Object | What it is |
| --- | --- | --- |
| `namespace.json` | Namespace `orbit-cloud-services` | Isolated namespace separate from `orbit-cloud` and `orbit-cloud-sandboxes` |
| `resource-quota.template.json` | ResourceQuota `service-budget` | Namespace compute and storage totals (raised 2026-12-29: `6` CPU, `24Gi` memory request, `40Gi` memory limit, `24` Pods, `48` PVCs, `512Gi` storage, `24Gi` ephemeral-storage) |
| `manager-rbac.json` | ServiceAccount, Role, RoleBinding, ClusterRole, ClusterRoleBinding `orbit-service-manager` | Dedicated service manager identity (no agent exec path; no `secrets` or `resourcequotas` access) |
| `network-policy.template.json` | NetworkPolicy `sandbox-egress` | Byte-identical spec copy of `orbit-cloud-sandboxes/sandbox-egress` (`ingress: []`, public IPv4 egress only) |
| `pod-admission-webhook.template.json` | ValidatingWebhookConfiguration `orbit-cloud-service-pods` | Admits only the exact service run, unpack and sandbox copier Pod shapes from `orbit-service-manager`; refuses secrets in Pod specs |
| `exec-admission-webhook.template.json` | ValidatingWebhookConfiguration `orbit-cloud-service-exec` | Restricts `pods/exec` by `orbit-service-manager` to `/.orbit/init ctl configure-service`, `ctl service-logs` and `ctl status` on active service run Pods and `/.orbit/init import-release …` on the one-shot promotion copier; refuses `pods/attach`, `pods/portforward`, shells, and all other commands |
| `policy-admission-webhook.template.json` | ValidatingWebhookConfiguration `orbit-cloud-service-network-policy` | Admits only `expose-<serviceId>` CREATE/DELETE backed by a live service route; refuses any touch of `sandbox-egress` |

## Security invariants

- **No agent exec path.** The manager streams service configuration over stdin to
  `/.orbit/init ctl configure-service` after the run Pod proves egress confinement. Sandbox promotion
  streams a filesystem archive from the source namespace into the dedicated copier's
  `/.orbit/init import-release` command. Admission checks the exact command, Pod and service state.
- **Write-only secrets never touch Kubernetes manifests or volumes.** Service Pods carry only
  `ORBIT_SANDBOX_PROBE_TARGETS` in `spec.containers[].env` (no `envFrom`, no Kubernetes `Secret` volumes, no
  plaintext in Pod specs). `orbit-service-manager` has zero RBAC on `secrets`.
- **Confinement parity.** Every service Pod runs under `runtimeClassName: gvisor`, `dnsPolicy: None` with public
  resolvers, `automountServiceAccountToken: false`, `enableServiceLinks: false`, and `sandbox-egress`. Per-service
  ingress on TCP `7421` from `orbit-preview-edge` uses an `expose-<serviceId>` NetworkPolicy owned by the run Pod.

## Install

1. Create the namespace and apply `sandbox-egress` (rendering `__SANDBOX_BLOCKED_CIDRS__` from `profile.json`):

   ```sh
   kubectl apply -f namespace.json
   jq --argjson blocked "$(jq '.sandbox.sandboxBlockedCidrs' profile.json)" \
     '.spec.egress[0].to[0].ipBlock.except |= (map(select(. != "__SANDBOX_BLOCKED_CIDRS__")) + $blocked)' \
     network-policy.template.json > network-policy.json
   kubectl apply -f network-policy.json
   ```

2. Render and apply `service-budget` (the owner's values of 2026-12-29, in place of the O3 defaults):

   ```sh
   jq '.spec.hard["requests.cpu"] = "6"
     | .spec.hard["requests.memory"] = "24Gi"
     | .spec.hard["limits.memory"] = "40Gi"
     | .spec.hard["requests.ephemeral-storage"] = "24Gi"
     | .spec.hard["limits.ephemeral-storage"] = "24Gi"
     | .spec.hard["requests.storage"] = "512Gi"
     | .spec.hard["sandbox-data-xfs.storageclass.storage.k8s.io/requests.storage"] = "512Gi"
     | .spec.hard["pods"] = "24"
     | .spec.hard["persistentvolumeclaims"] = "48"' \
     resource-quota.template.json > resource-quota.json
   kubectl apply -f resource-quota.json
   ```

3. Apply RBAC and the three admission webhooks (replacing `__ORBIT_HOST__`, `__BASE64_PEM_CA_BUNDLE_OF_THAT_HOST__`,
   and `__SERVICE_MANAGER_USERNAME__` = `system:serviceaccount:orbit-cloud-services:orbit-service-manager`):

   ```sh
   kubectl apply -f manager-rbac.json
   # Render and apply pod-admission-webhook, exec-admission-webhook, and policy-admission-webhook.
   ```

4. Re-apply `deploy/managed-runner/preview/network-policy.template.json` in `orbit-cloud-ingress` so
   `orbit-preview-edge-lockdown` permits TCP `7421` egress to `orbit-cloud-services` run Pods as well as
   `orbit-cloud-sandboxes` run Pods. Include both namespaces in the edge Deployment's
   `--allowed-namespaces` argument.
