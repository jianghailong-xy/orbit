# Orbit Cloud sandboxes: enable, check, turn off

This runbook is for the operator of a deployment whose managed runners run on Kubernetes
([managed-runner-kubernetes-operations.md](managed-runner-kubernetes-operations.md)) and which offers agents
[Orbit Cloud sandboxes](sandbox-design.md). It says how to switch sandboxes on, how to check that they are safe to
use, and how to switch them off. The cluster objects and their placeholders are in
[deploy/managed-runner/sandbox/README.md](../deploy/managed-runner/sandbox/README.md). What `.3` runs is in
[the deployment record](managed-runner-k3s-xfs-deployment.md#sandboxes).

Conventions. Name the context and the namespace on every command:

```bash
K="kubectl --kubeconfig $ADMIN_KUBECONFIG --context $ADMIN_CONTEXT"
S="$K --namespace orbit-cloud-sandboxes"
```

The apiserver's profile is `data/managed-runners/profile.json` in the deployment's directory, unless
`ORBIT_MANAGED_RUNNERS_PROFILE` names another file. Every change to it, and to `.env`, applies when the apiserver is
recreated (`docker compose up -d apiserver`; on a two-stage deployment, on its target host).

## Before switching on

Each of these must hold on every node that may run a sandbox. None is written by the install or by an upgrade.

1. **gVisor.** `runsc` and `containerd-shim-runsc-v1` in the node's path, gVisor's `gvisor-bin/` sidecars beside them,
   and a `runsc` runtime in k3s's containerd template (`/var/lib/rancher/k3s/agent/etc/containerd/config-v3.toml.tmpl`)
   pointing at `/etc/containerd/runsc.toml`. The T1 spike's report gives the install.
   Check: `runsc --version`, and `grep -n runsc /var/lib/rancher/k3s/agent/etc/containerd/config.toml`.
2. **The network policy controller.** k3s runs kube-router's unless `--disable-network-policy` is set.
   Check: `iptables-save | grep -c '^:KUBE-NWPLCY'` prints a number above zero.
   Installing gVisor means a k3s restart. Before it, check that the node comes back under its own name: `hostname`
   must equal the node's name, or `node-name` must be set in k3s's configuration. Otherwise a renamed host registers
   a second node, whose kubelet stops every runner on the first
   ([the .3 incident](managed-runner-k3s-xfs-deployment.md#incident-2026-12-02-a-k3s-restart-under-a-new-host-name)).
3. **The cluster objects**, applied in this order. Fill in each template's placeholders first (the README above):
   `namespace.json`, `runtimeclass.json`, `storageclass.json`, `network-policy.json`, `resource-quota.json`,
   `manager-rbac.json`, then both sandbox webhook configurations from `deploy/managed-runner/admission`. Before
   applying, run `$K apply --dry-run=server -f <file>` on each, and `$K diff -f <file>` on any that exists already:
   an object that is already there is adopted, never deleted and made again.
4. **The manager's kubeconfig.** A long-lived token for ServiceAccount `orbit-sandbox-manager`
   (a `kubernetes.io/service-account-token` Secret in `orbit-cloud-sandboxes`), written as a kubeconfig file of
   mode 0600 that the apiserver container can read. It must never be the runners' manager's kubeconfig: the
   apiserver refuses a profile that names the same identity for both.
5. **The images.** The release's `orbit-sandbox-base` and `orbit-sandbox` images, pushed by digest
   (`deploy/two-stage/publish-sandbox-images.sh <tag>`). The script prints the profile's `sandbox.baseImage` and
   `sandbox.defaultImage`; copy them as printed. A two-stage deploy refuses a profile that names a sandbox digest
   its registry does not have.
6. **The profile's `sandbox` section**: `context` (the kubeconfig above, its context, the API server, namespace
   `orbit-cloud-sandboxes`, the manager's username), `runtimeClass` `gvisor`, `storageClass` `sandbox-data-xfs`,
   `baseImage`, `defaultImage`, `sandboxBlockedCidrs`, `sandboxProbeTargets`, `sandboxResolvers`, and
   `clusterDns` only where the cluster DNS service is not `10.43.0.10:53`
   (`$K -n kube-system get svc kube-dns -o jsonpath='{.spec.clusterIP}'`). The section has **no budget**: the
   totals are the ResourceQuota's, and a profile with `sandbox.budget` is refused.
   - `sandboxBlockedCidrs` are the public addresses the policy must refuse beyond the private ranges it always
     refuses: every node's public egress address, the public address of every other host of the cluster and of
     Ceph, and the deployment's own when it shares a host. The same list is in the NetworkPolicy's `except`.
   - `sandboxProbeTargets` are `host:port` pairs that **listen** and that an unconfined Pod reaches: the Kubernetes
     API and the kubelet on each node address, each Ceph monitor, the registry, the cluster's API service. Check
     each from a node before writing it (`timeout 3 bash -c '</dev/tcp/<host>/<port>' && echo open`): a target
     nothing listens on proves nothing.

Check the profile with the apiserver's own parser before it is used:

```bash
docker exec -i orbit-apiserver node -e '
  const m = require("/app/src/apiserver/dist/managed-runners/managed-runner-profile.js");
  const r = m.parseManagedRunnerProfile(JSON.parse(require("fs").readFileSync(0, "utf8")));
  console.log(r.ok ? "ok" : r.problems);' < data/managed-runners/profile.json
```

## Enable

1. Add `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED=true` to `.env` (managed runners must be on too, with the Kubernetes
   backend). The release's `docker-compose.yml` must pass it to the apiserver:
   `docker compose config apiserver | grep SANDBOX_ENABLED` prints `"true"`.
2. `docker compose up -d apiserver`. On a deployment with more apiservers, recreate each.
3. Within a minute of the start, the apiserver runs its first canary. Read its log:

   ```bash
   docker logs --since 10m orbit-apiserver 2>&1 | grep 'sandbox readiness'
   ```

   It prints `sandbox readiness: … is ready` for the runtime, the storage and the network, in some order. Until the
   network is ready, `sandbox_create` and `sandbox_wake` are refused with `SANDBOX_NETWORK_UNPROVEN`.

   The sandbox worker starts once the apiserver listens, so on a deployment with a single apiserver the first
   canary's webhook call, which the cluster sends back to that same apiserver, finds it answering. A build from
   before that fix (commit `fix(sandboxes): start the sandbox worker once the server listens`) started the canary a
   moment earlier, and its first canary after a restart could fail with `SANDBOX_NETWORK_UNPROVEN: the canary Pod
   could not be run (HTTP 500) … failed calling webhook "pods.sandboxes.orbit.dev" … context deadline exceeded`.
   The next sweep's canary then passed about a minute later, and creates were refused until it did. `.3` ran such a
   build when sandboxes were switched on (2026-12-02: the first canary failed at 23:16:34Z, the second passed at
   23:17:36Z), and keeps doing so until its next deploy. A canary that still fails after the apiserver is up is a
   real failure: read its reason.

## Check

After switching on, and after any change to the node, the policy or the profile:

- **Readiness.** The `sandbox readiness` lines above; a `warn` line names the failing check and why. The canary runs
  every 10 minutes and at each apiserver start; its Pods are `sandbox-canary-<uuid>` and are deleted after each run.
- **Objects.** `$S get networkpolicy,resourcequota,role,rolebinding,sa` and
  `$K get runtimeclass gvisor; $K get storageclass sandbox-data-xfs; $K get validatingwebhookconfiguration`
  (`orbit-cloud-runner-pods`, `orbit-cloud-sandbox-pods`, `orbit-cloud-sandbox-exec`).
- **Usage against the totals.** `$S describe resourcequota sandbox-budget`. Change a total with
  `$S edit resourcequota sandbox-budget`; it applies to the next Pod or volume, with no apiserver restart.
- **Sandboxes.** `$S get pods,pvc -o wide`: a running sandbox is `sandbox-<id>-run` and its volume
  `sandbox-<id>`; a sandbox being created has `sandbox-<id>-unpack` first. Pods there that are neither a sandbox's nor a canary are refused by the webhook; finding one
  means the webhook is not in force.
- **An operator's exec** (`$S exec -it sandbox-<id>-run -- sh`) is never sent to Orbit, so it works while the
  apiserver is down. The manager's own exec goes through the webhook, which lets it into sandbox run Pods only.
- **The node's public egress address.** `sandboxBlockedCidrs` and the NetworkPolicy hold each node's public egress
  address. An ISP can change it. From each node:

  ```bash
  curl -4 -s https://api.ipify.org; echo
  $S get networkpolicy sandbox-egress -o jsonpath='{.spec.egress[0].to[0].ipBlock.except}' | tr , '\n' | grep '/32'
  ```

  If the address printed first is not among the `/32`s, it has changed. Add the new `/32` (and remove the old one)
  in both places, the NetworkPolicy first:
  1. edit `network-policy.json`'s `except` and `$S apply -f network-policy.json`. It applies at once;
  2. edit the profile's `sandbox.sandboxBlockedCidrs` the same way, check it with the parser, and recreate the
     apiserver.

  Until step 1, a sandbox can reach a service the node exposes on its new public address.

## Turn off

1. Set `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED=false` in `.env` (or delete the line), and `docker compose up -d
   apiserver`. From then on no session is offered the sandbox tools and every sandbox route answers 404.
2. The sweep, which runs while managed runners are on, stops every running sandbox (stop reason `SWITCHED_OFF`)
   within a sweep, refuses wakes, and goes on purging stopped sandboxes on their 30-day clock. Their volumes are kept
   until then; switching on again lets their accounts wake them.
3. To stop sandboxes at once, without the apiserver, delete their run Pods: `$S delete pod -l orbit.dev/sandbox-pod=run`.
   The volumes stay. Never delete the NetworkPolicy or the RuntimeClass while any sandbox Pod exists: they are the
   two locks between a sandbox and the cluster's data.

The cluster objects can stay in place while sandboxes are off; nothing in them runs.

## Not verified here

What `.3` proved, and how, is in T19's evidence report on Orbit task "T19 Roll sandboxes out on .3".
