# A mount's direct path: the cluster objects

A Cloud runner can carry its worktree mount's stream straight to the sandbox's run Pod instead of through the
apiserver and `pods/exec`; the relay stays its fallback ([docs/sandbox-worktree-mount-plan.md](../../../docs/sandbox-worktree-mount-plan.md)
§6.13). The path is **off by default**: the profile's `sandbox.mountDirect` turns it on, and this kit is what it needs
in the cluster first. The cluster operator applies it. The apiserver writes only the per-mount policies the kit lets
it write, and the webhook below bounds them.

| File | Object | What it is |
| --- | --- | --- |
| `manager-rbac.json` | Role and RoleBinding `orbit-sandbox-manager-mount-peer` | NetworkPolicy get, list, create and delete in `orbit-cloud-sandboxes`, for the sandbox manager |
| `policy-admission-webhook.template.json` | ValidatingWebhookConfiguration `orbit-cloud-sandbox-network-policy` | Holds those rights to a mount's own peer policy (below) |
| `runner-egress.template.json` | NetworkPolicy `runner-mount-direct` | Runner Pods' egress to the sandboxes' run Pods, TCP 7420 only |

## What it lets through

- **Per mount, written by the apiserver:** `mount-peer-<sandbox id>` in `orbit-cloud-sandboxes`. It selects that
  sandbox's run Pod and lets in TCP 7420 from the Pods of the runner namespace labelled
  `orbit.dev/runner-id=<the mounting runner's id>`, and from nothing else. The run Pod owns it, so a stop takes it
  with the Pod; the apiserver's settle pass deletes one whose sandbox has no running mount.
- **The runner side, static:** `runner-mount-direct` lets every labelled runner Pod open TCP 7420 of a run Pod; the
  namespace's `runner-egress` still refuses every other private address. Each run Pod lets in only its own mount's
  runner, and a connection needs both policies, so only the mount's own peer gets through.
- **The label.** Runner Pods carry `orbit.dev/runner-id` as a label as well as an annotation. The runner namespace's
  Pod guard ([../admission](../admission)) keeps it the mapping's runner, refuses it on every other Pod of that
  namespace, and refuses an update that changes it. A runner Pod made by an earlier release has no label: its direct
  attempts never connect, and its mounts stay on the relay until the Pod is replaced.
- **Unchanged:** a sandbox still reaches public IPv4 only and nothing in it can open a connection to a runner (the
  runner dials in, and the replies ride that connection). Runner Pods get no new ingress.

The connection is TLS 1.3 with keys both ends derive from the mount's secret, and the mount's own proof runs inside
it (§6.13.4). A peer that gets through the policies without that secret is refused at TLS, before any mount message.

## What the webhook admits

The configuration's `matchConditions` send Orbit only the sandbox manager's own NetworkPolicy requests, in every
namespace; an operator's `kubectl` never reaches Orbit and keeps working while Orbit is down. From the manager it
admits:

- a create of `mount-peer-<sandbox id>` only while that sandbox has a running mount on this deployment, only while
  the switch is on, and only exactly as the apiserver builds it: that sandbox's run Pod as owner and selector, TCP
  7420, and the runner the mounting session is on, read from the database;
- a delete of a `mount-peer-` policy;
- a create or a delete of a sandbox preview's `expose-<sandbox id>`, under the like bounds
  ([../preview/README.md](../preview/README.md));
- nothing else: no update, no other name (`sandbox-egress` included), no other namespace.

## Turn it on

Bound the rights before granting them, and grant them before the switch:

1. Deploy a release with the direct path (its apiserver answers the webhook's NetworkPolicy reviews; its runner
   image and sandbox base image speak the direct path). Runner Pods take the label as they are replaced.
2. Render and apply the webhook. The placeholders are the sandbox webhooks' ([../sandbox/README.md](../sandbox/README.md),
   "Webhooks"): `__ORBIT_HOST__`, the CA bundle (drop `caBundle` for a publicly trusted certificate) and
   `__SANDBOX_MANAGER_USERNAME__`, the profile's `sandbox.context.username`.

   ```sh
   jq --arg host orbit.example.com --arg ca "$(base64 -w0 ca.pem)" --arg manager "$(jq -r '.sandbox.context.username' profile.json)" \
     '.webhooks[0].clientConfig.url |= sub("__ORBIT_HOST__"; $host)
      | .webhooks[0].clientConfig.caBundle = $ca
      | .webhooks[0].matchConditions[0].expression |= sub("__SANDBOX_MANAGER_USERNAME__"; $manager)' \
     policy-admission-webhook.template.json > policy-admission-webhook.json
   kubectl apply -f policy-admission-webhook.json
   ```

3. `kubectl apply -f manager-rbac.json`
4. Render and apply the runner side; `__MANAGED_RUNNER_NAMESPACE__` is the profile's `kubernetes.namespace`:

   ```sh
   jq --arg namespace orbit-cloud '.metadata.namespace = $namespace' runner-egress.template.json > runner-mount-direct.json
   kubectl apply -f runner-mount-direct.json
   ```

5. Set `"mountDirect": true` in the profile's `sandbox` section and restart the apiservers. Mounts made from then
   on are offered the path; a mount already running stays on the relay.

## Verify

- **The webhook bounds the manager.** Both must be refused with `orbit-cloud-runner-admission: NOT_A_MOUNT_PEER_POLICY`:

  ```sh
  manager=system:serviceaccount:orbit-cloud-sandboxes:orbit-sandbox-manager
  kubectl --as=$manager -n orbit-cloud-sandboxes delete networkpolicy sandbox-egress --dry-run=server
  echo '{"apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy", "metadata": {"name": "allow-all"},
         "spec": {"podSelector": {}, "ingress": [{}]}}' |
    kubectl --as=$manager -n orbit-cloud-sandboxes create -f - --dry-run=server
  ```

- **A mount went direct.** The apiserver logs `sandbox <id>: mount <mount id> went direct (attach <n>)`, and
  `kubectl -n orbit-cloud-sandboxes get networkpolicy` lists `mount-peer-<id>`.
- **Only its runner gets through.** While that mount is direct, from another runner's Pod (labelled, so
  `runner-mount-direct` lets it try) a connection to the run Pod's port must not complete:

  ```sh
  ip=$(kubectl -n orbit-cloud-sandboxes get pod sandbox-<id>-run -o jsonpath='{.status.podIP}')
  kubectl -n orbit-cloud exec mr-<another runner> -c runner -- \
    timeout 5 bash -c "</dev/tcp/$ip/7420" && echo REACHED || echo refused
  ```

  Any Pod without the label is refused by `runner-egress` before it gets that far.

## Turn it off

Set `mountDirect` to false (or take it out) and restart the apiservers: no grant is made from then on, and the
webhook refuses the manager's creates. A direct stream already running goes on until its connection ends, then
falls back to the relay. Then delete the kit, the switch first (keep the Role and the webhook while previews are on:
they bound those policies too):

```sh
kubectl -n orbit-cloud delete networkpolicy runner-mount-direct
kubectl -n orbit-cloud-sandboxes get networkpolicy -o name | grep '/mount-peer-' | xargs -r kubectl -n orbit-cloud-sandboxes delete
kubectl delete -f manager-rbac.json
kubectl delete validatingwebhookconfiguration orbit-cloud-sandbox-network-policy
```

A direct connection the policies stop carrying is lost like any other: its mount falls back to the relay, and the
command running on it does not fail.
