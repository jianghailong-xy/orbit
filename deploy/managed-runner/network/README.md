# Runner egress: the NetworkPolicy of the managed-runner namespace

On the Kubernetes backend, a runner Pod with no NetworkPolicy reaches every private address its node does: the
node's own ports, the Kubernetes API, the storage cluster, the deployment's database, and the network behind them.
This kit is the limit. The cluster operator applies it; the apiserver never creates or reads it. The Docker backend
has its own, the [managed runners' firewall](../../../docs/managed-runner-docker-operations.md#the-managed-runners-firewall).

| File | What it is |
| --- | --- |
| `runner-egress.template.json` | NetworkPolicy `runner-egress`: every Pod of the runner namespace, runc or VM, egress only |
| `verify.sh` | Runs a canary Pod in a namespace and proves its policy is enforced |

The Drive plugin's namespace gets the same policy with one more rule:
[../drive-csi/network-policy.template.yaml](../drive-csi/network-policy.template.yaml).

## What a runner Pod reaches

- **Cluster DNS**: the `kube-dns` Pods of `kube-system`, UDP and TCP port 53. The rule is a selector, not the
  Service's address: the policy is judged after the Service's DNAT, where the destination is a CoreDNS Pod.
- **Public IPv4**, any port.

Everything else is refused: every private, shared, link-local, loopback and reserved IPv4 range (the same fifteen
as the [sandbox policy](../sandbox/README.md), and a spec holds the two lists equal), the addresses on the blocked
list below, and all of IPv6, since the policy names no IPv6 block. That covers other runner Pods, every Service of
the cluster, the node and the cloud metadata address.

A VM runner's guest is covered as a runc runner is: its traffic leaves through passt as the Pod's own, so the policy
judges it by the same rules, and the template needs no change for it.

Ingress is not limited here. The policy is `Egress` only, so a connection into a runner Pod and its replies work as
before.

## Render

Two placeholders:

- `__MANAGED_RUNNER_NAMESPACE__`: the profile's `kubernetes.namespace`.
- `__RUNNER_BLOCKED_CIDRS__`: the one entry of `except` to replace with the blocked list, which is the public
  addresses that lead back into this deployment's own machines:
  - the node's public addresses (a Pod's connection to its own node's public address arrives at the node's ports);
  - the same of every other node that runs runners, the VM runners' node included;
  - the public address of every other host of the cluster and of the storage cluster.

  **Not on the list:** the public addresses runners must reach, which are the Orbit server's and the runner link
  gateway's. A link gateway with [a host name of its own](../../../docs/self-hosting.md#a-link-gateway-of-its-own)
  resolves to its host's public address, so that address stays off the list even when the host is one of this
  deployment's. A deployment with sandboxes starts from the profile's `sandbox.sandboxBlockedCidrs`, which also
  refuses the deployment's own public addresses, and takes those out.

```sh
jq --arg namespace orbit-cloud --argjson blocked '["203.0.113.7/32", "203.0.113.8/32"]' \
  '.metadata.namespace = $namespace
   | .spec.egress[1].to[0].ipBlock.except |= (map(select(. != "__RUNNER_BLOCKED_CIDRS__")) + $blocked)' \
  runner-egress.template.json > runner-egress.json
kubectl apply -f runner-egress.json
```

The policy covers running Pods at once. Connections already open stay open; new ones are judged.

The blocked list is addresses of real machines. In a public repository keep it out of the tree, as the sandbox
list is kept.

## A named exception

Add nothing by default. When the deployment's owner confirms that sessions need one private destination, add it as
its own rule: one address, one port, and an annotation saying what it is, who agreed and when.

```sh
jq '.metadata.annotations["orbit.dev/egress-exception-1"] = "10.0.5.20:8443, the internal model endpoint, agreed by <owner> on <date>"
    | .spec.egress += [{ "to": [{ "ipBlock": { "cidr": "10.0.5.20/32" } }], "ports": [{ "protocol": "TCP", "port": 8443 }] }]' \
  runner-egress.json > runner-egress.with-exception.json
```

An exception is open to every runner Pod and so to every account's sessions. Never widen `except` instead, and
never add a range.

## The deployment's internal address

Where runners reach the Orbit server over a private network instead of its public route (the profile's
`runner.hostAliases`, [An internal route for managed runners on Kubernetes](../../../docs/self-hosting.md#an-internal-route-for-managed-runners-on-kubernetes)),
the policy needs one hole: the web gateway's internal listener, one address and TCP 443. Render the policy as above,
then add it as its own rule:

```sh
jq --arg cidr 10.66.0.4/32 \
  '.metadata.annotations["orbit.dev/internal-route"] = "\($cidr) TCP 443: the web gateway'"'"'s internal listener"
   | .spec.egress += [{ "to": [{ "ipBlock": { "cidr": $cidr } }], "ports": [{ "protocol": "TCP", "port": 443 }] }]' \
  runner-egress.json > runner-egress.internal.json
kubectl apply -f runner-egress.internal.json
```

This is the only exception to the private ranges the kit makes without the owner, and only where the internal
listener exists: the template stays without it, so a deployment with no internal route never gets a hole. Every
other port of that address (its database, its message bus, its plain-HTTP gateway port) stays refused. Prove both
with `verify.sh`, listing the address's other ports under `--refused` and `10.66.0.4:443` under `--reached`.

Put the rule in before any runner Pod gets the alias, and take the alias out of the profile before taking the rule
out: a Pod with the alias and without the rule has no server.

## Verify

A NetworkPolicy is only a request: a cluster whose network plugin does not enforce policies accepts the object and
refuses nothing. On k3s the enforcer is its network policy controller (kube-router), which must not be disabled
(`--disable-network-policy`). `verify.sh` proves enforcement from inside the namespace:

```sh
./verify.sh --namespace orbit-cloud \
  --image <registry>/orbit-sandbox-base@sha256:<digest> \
  --refused 10.66.0.4:5432,10.66.0.3:10250,10.66.0.1:22,192.168.1.12:6789,10.43.0.1:443
```

It starts one Pod in the namespace (`egress-canary-<random>`: no volume, no service account token, uid 65534,
read-only root, no capability, 120 seconds at most) that runs the sandbox supervisor's canary from the
`orbit-sandbox-base` image every release publishes. The canary passes only when no TCP connection completes to any
`--refused` target, the cluster's DNS answers, and a public address accepts a connection. The script prints the
canary's report, deletes the Pod, and exits 0; a failure exits 3 with the canary's own message, which names the
targets that still connect.

- **List only targets that are open without the policy.** A closed port is refused with or without it and proves
  nothing. Run `verify.sh` once before the first apply: it must fail, and the targets it names are the ones worth
  keeping. Pick them from what a runner must never reach: the database and message bus of the Orbit host, the node's
  kubelet and API server, the API Service, the storage cluster's monitors, SSH on other hosts, the router.
- **Never list the cluster's DNS.** The canary requires a DNS server among its targets to stay silent, and here the
  cluster's DNS must answer. The script refuses it.
- `--reached IP:PORT --reach-image <image with bash>` adds a second Pod that must connect to each target: for a
  private address the policy lets through on purpose. The profile's runner image has bash.
- `--dns` names the cluster DNS address when the Service is not `kube-system/kube-dns`; `KUBECTL="k3s kubectl"`
  names another kubectl.
- `--node` runs the check on one node. Each node enforces the policy for its own Pods, so check every node that runs
  runners, the VM runners' one ([../blk-csi](../blk-csi/README.md)) included: its taint keeps the Pod off otherwise.

The runner namespace's admission webhook lets the canary through: it names no managed volume.

Nothing re-runs this check by itself. Run it again after every upgrade or restart of k3s and after every change to
the policy.

## Remove

```sh
kubectl -n orbit-cloud delete networkpolicy runner-egress
```

It takes effect at once, with no restart, and the namespace's Pods are back to reaching every private address.
