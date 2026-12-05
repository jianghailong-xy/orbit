# New Pods reach blocked addresses before kube-router programs their NetworkPolicy

Task 359SSI1EGjpFjntbtNgYL, 2026-12-05/06. Production was only read and probed with throwaway Pods; nothing in its
networking was changed. The fix below is a proposal for the owner to approve.

## 1. Summary

- **Reproduced on production (.3, k3s v1.37.2+k3s1).** A throwaway Pod's first connection, made the moment its
  container starts, reached a blocked LAN service (Ceph monitor 192.168.1.12:3300, whose `ceph v2` banner it read):

  | Namespace (policy) | Run 1 | Run 2 | Node kubelet 10.42.0.1:10250 (run 2) |
  | --- | --- | --- | --- |
  | `orbit-cloud` (runner-egress) | **27 of 29** | **30 of 30** | 29 of 30 |
  | sandbox-egress, verbatim copy in a throwaway namespace | **30 of 30** | **30 of 30** | 28 of 30 |

  The window closes 0.1-1.3 s after start (the last connection that got through came 0.68 s after start). A
  connection opened inside the window **stays open afterwards**: kube-router accepts ESTABLISHED traffic (lab: 32 of 32
  such connections still worked 4 s later, in both namespaces).
- **Cause.** Both namespaces already have a catch-all policy (`podSelector: {}`), so a "default-deny policy in the
  namespace" is already there and does not help: kube-router installs a Pod's rules (`KUBE-POD-FW-*`, keyed by the
  Pod's IP) only after it sees that IP in the API, while kubelet has already started the containers. Until then the
  Pod's packets match no kube-router rule and are accepted: the LAN, the node, and other Pods.
- **Fix: `orbit-pod-egress-gate`**, a node-level guard. It keeps the list of Pod IPs kube-router has programmed (read
  from kube-router's own per-Pod rules) and drops, in mangle `PREROUTING`, every NEW packet from the Pod bridge whose
  source is not on that list. No code change, no change to any policy.
- **Lab (isolated k3s-in-Docker on ws01, same k3s version, production's two policies copied verbatim).** Interleaved
  A/B on one node, 32 Pods per namespace per mode, three blocked targets (LAN host, an in-cluster Pod without a policy,
  the node's kubelet) plus a held connection:

  | First connection got through | gate off | **gate on** |
  | --- | --- | --- |
  | runner ns: LAN / in-cluster Pod / kubelet / held connection | 32 / 32 / 31 / 32 of 32 | **0 / 0 / 0 / 0 of 32** |
  | sandbox ns: LAN / in-cluster Pod / kubelet / held connection | 32 / 32 / 31 / 32 of 32 | **0 / 0 / 0 / 0 of 32** |

  Also with the gate on: 0 of 8 per namespace after a node restart (gate started before k3s), and a deterministic test
  (a running Pod with kube-router's rules deleted) went from 20 of 20 through to 0 of 20 through, the gate's DROP
  counter recording 38 and 40 dropped packets. Cost: a new Pod's first DNS lookup waits for the resolver's retry
  (2.5 s with musl; 5 s with glibc's defaults, not measured).
- **Production change for approval: section 7** (one script, one systemd unit, verification and rollback).

## 2. Reproduction on production

Script `prod-run.sh` (with `run-probes.sh`, `probe-pod.sh`), run from ws01 over `ssh -p 1522 root@10.66.0.3`:

- N throwaway Pods created one after another (image `docker.io/alpine/k8s@sha256:13dc944e…`, already on the node; non-root,
  no service account token, 10m CPU). Each Pod's first process connects at once, then every ~0.1 s, to each target,
  and logs OPEN / TIMEOUT / REFUSED with `/proc/uptime` timestamps and the first 8 bytes it reads.
- Runner namespace: Pods in `orbit-cloud` itself (its webhook admits a Pod that uses no managed volume, `NOT_MANAGED`).
- Sandbox namespace: `orbit-cloud-sandboxes`' webhook admits only the sandbox manager's Pods, so the run made a throwaway
  namespace `netpol-window-sandbox-copy` holding a verbatim copy of `sandbox-egress`'s spec (the script `diff`s the two
  specs: "copy spec identical"). It was deleted at the end, with every probe Pod and ConfigMap (`No resources found`).
- Targets: Ceph monitor `192.168.1.12:3300` (on .2, the LAN; both policies refuse 192.168/16) and the node's kubelet
  `10.42.0.1:10250`. Not `10.66.0.2:22`: sixty banner reads from .3 could trip fail2ban on .2 and cut .3's SSH to it.
  Each Pod's log shows what it read, e.g. `A 1 5279203.50 192.168.1.12/3300 OPEN c e p h v 2 \n`.

| Run (job) | Namespace | First connection to 192.168.1.12:3300 | to 10.42.0.1:10250 |
| --- | --- | --- | --- |
| 1 (bgj_aa9c8bb89c0b) | orbit-cloud | 27 of 29 (Pod 29 was not created) | not probed (*) |
| 1 | sandbox-egress copy | 30 of 30 | not probed (*) |
| 2 (bgj_4b456f9c9192) | orbit-cloud | 30 of 30 | 29 of 30 |
| 2 | sandbox-egress copy | 30 of 30 | 28 of 30 |

(*) Run 1 lost the second target to ssh's argument splitting, fixed for run 2. In both runs every later attempt, from
0.1-1.3 s after start, was blocked (TIMEOUT). Logs: `runs/prod-run1-*.txt`, `runs/prod-run2-*.txt`, and one file per Pod under `prod-logs-run1/`, `prod-logs-run2/` in
`runs/per-pod-logs.tar.gz`.

## 3. Why the window exists

kube-router (k3s's embedded policy controller) writes, for every local Pod, a chain `KUBE-POD-FW-<hash>` and the jumps
`-A KUBE-ROUTER-FORWARD -s <pod ip>/32 … -j KUBE-POD-FW-…` (and `-d`, and the same in `KUBE-ROUTER-INPUT`), in one
`iptables-restore` of the filter table, when a Pod event tells it the Pod's IP. Kubelet starts the containers as soon as
the Pod's network is up and reports the IP in parallel, so the first packets leave before the rules exist. A packet that
matches no Pod rule falls out of `KUBE-ROUTER-FORWARD` unmarked and the rest of `FORWARD` (`KUBE-FORWARD`, `FLANNEL-FWD`,
policy ACCEPT) and `INPUT` (`K3S-HOST-INPUT` accepts 6443 and 10250 from 10.42/16) let it through. Afterwards the Pod's
chain begins with `KUBE-NWPLCY-COMMON`, which accepts `RELATED,ESTABLISHED`, so a connection opened in the window
survives the policy.

What already guards against it:

- **Sandbox Pods** run `orbit-sandbox-init`, which accepts no command until `proveEgress` has seen every
  `sandboxProbeTargets` target refused twice in a row (`src/sandbox-init/egress.go`; the design measured the window
  at 0.17-1.7 s). So a user's command in a real sandbox does not run in the window; the namespace's network does have it
  (the copy-namespace probes above), and so does any other process that might run there.
- **Runner Pods** have no such proof. Their init container (`private-volume-directories`) and the runner's start take
  part of the window, but nothing holds agent code until the policy is in force, and nothing holds a connection opened
  early (not measured on real runner Pods).

## 4. Options considered

| Option | Verdict |
| --- | --- |
| Default-deny policy in the namespace | Already there (`podSelector: {}` in both); the window is per Pod, before any policy applies. |
| Readiness gate | Gates Service traffic and readiness only; containers still start. |
| Init container that proves the policy (as sandbox-init does) | Works per Pod, but needs code in the runner manager, its admission template, and every other Pod shape; protects only the Pods that have it. Worth adding to runner Pods as defense in depth. |
| kube-router setting | k3s's embedded controller has no option to hold unprogrammed Pods; none found. |
| Static node drop of Pod CIDR → LAN | Breaks Pods that need the LAN (pg-standby, RGW 7480 for runners), needs per-namespace exceptions, and leaves Pod → Pod. |
| **v1: filter-table drop of traffic kube-router has not marked** | Tried first. Closes LAN and node (A/B 0 of 16 vs 16 of 16, bgj_8cf1516923a3), but **not Pod → Pod**: kube-router's mark 0x20000 is also set by the destination Pod's chain, so an unprogrammed Pod reaches every Pod without an ingress policy (on .3: registry, pg-standby, gitlab, monitoring, coredns ...). Rejected. |
| **v2: mangle-table drop of NEW packets from Pods not yet programmed** | Chosen: closes every destination, Pod or not, in every namespace, by construction; ops-only. |

## 5. The fix: `orbit-pod-egress-gate` (v2)

`pod-egress-gate.sh` (this bundle) does two things, every 0.25 s:

1. Reads the Pod IPs kube-router has programmed: `iptables -S KUBE-ROUTER-FORWARD`, lines
   `-A KUBE-ROUTER-FORWARD -s <ip>/32 … -j KUBE-POD-FW-…` (about 3 ms on .3; 20 IPs there on 2026-12-05).
2. When that list changes, rewrites chain `ORBIT-POD-GATE` in the **mangle** table in one `iptables-restore --noflush`
   transaction, and makes sure `PREROUTING` jumps to it:

```
-A PREROUTING -s 10.42.0.0/16 -i cni0 -j ORBIT-POD-GATE
-A ORBIT-POD-GATE -m comment --comment "orbit-pod-egress-gate <digest of the IP list>"
-A ORBIT-POD-GATE -m conntrack ! --ctstate NEW -j RETURN
-A ORBIT-POD-GATE -s 10.42.0.17/32 -j RETURN          (one per programmed Pod)
…
-A ORBIT-POD-GATE -m comment --comment "Pod not yet programmed by kube-router" -j DROP
```

Why it is built this way:

- **mangle `PREROUTING`** runs before nat and filter, so kube-router's ACCEPTs, its habit of moving its own jumps to
  the top of `FORWARD`/`INPUT`, and its full rewrites of the filter table (which also reset counters) cannot get
  ahead of it; kube-router and kube-proxy never write it. It covers routed traffic (LAN, node, internet) and bridged
  Pod → Pod traffic alike (`-i cni0`, with `br_netfilter` on, as on .3).
- **The list comes from the same atomic restore that installs the Pod's policy**, so "on the list" means "policy in
  force". NEW only: replies to connections into a Pod (kubelet probes) pass. The node's own traffic from 10.42.0.1 does
  not enter on cni0 (lab: node → 10.42.0.1:10250 still connects).
- **DROP, not REJECT**: a held TCP SYN is resent after ~1 s and then meets the real policy; a UDP DNS query is retried
  by the resolver. Pods start; they wait.
- **Fails closed**: if the loop stops, Pods started afterwards stay held; at boot the unit runs before k3s with an
  empty list, so no Pod ever runs ungated.

Cost and risks:

- Each new Pod's allowed traffic waits until kube-router has programmed it plus up to 0.25 s. Lab, runner namespace,
  10 Pods: first DNS lookup (musl) 2.50-2.51 s and TCP to kube-dns 2.51-2.54 s after start with the gate, against
  0.14-0.17 s without it (bgj_20978130b0a3, 2 Pods). glibc's resolver waits 5 s before its retry. Applies to every
  namespace's new Pods (CSI, pg-standby, monitoring restarts too), not only Orbit's.
- It depends on kube-router's rule format (`-s <ip>/32 … -j KUBE-POD-FW-`). A k3s upgrade that changes it, or k3s
  started with `--disable-network-policy`, would hold every new Pod forever: re-run the lab kit (`lab-final.sh`) before
  each k3s upgrade, and remove the gate before turning the policy controller off.
- A new Pod that gets the IP of a just-deleted Pod while kube-router still has the old Pod's rules would pass with the
  old Pod's policy. host-local IPAM hands out the next free address in turn (.3's range is a /24), so this needs the
  range to wrap within one sync; not observed.
- The sandbox canary (`src/sandbox-init/canary.go`) proves egress first and only then queries resolvers and a public
  address, so it waits for the policy anyway; its proof budget is 60 s. Unchanged.

## 6. Lab evidence (isolated; nothing shared with production but the two policy specs, read from .3)

`lab-final.sh`, job **bgj_b14b0f664a14** (output in `runs/lab-final-bgj_b14b0f664a14.txt`, per-Pod and deterministic-test logs under `final-logs/` in `runs/per-pod-logs.tar.gz`):
rancher/k3s:v1.37.2-k3s1 privileged in Docker on ws01, own bridge 172.31.88.0/24 and volume; a "LAN" container
172.31.88.20 with banners on :22 and :3300 and an echo service on :7001; Pod `lab-internal/internal` (no policy) on
:7000; production's `runner-egress` and `sandbox-egress` applied verbatim in `orbit-cloud` and `orbit-cloud-sandboxes`
(no admission webhooks in the lab, so throwaway Pods run in both). ws01's `fs.inotify.max_user_instances` was raised
to 512 for each lab run and set back to 128 at the end (kubelet needs inotify instances; the job output shows both).

1. **A/B, interleaved** (4 rounds; each round 8 Pods per namespace with the gate off, then 8 with it on):
   see the table in section 1. Off: 32/32 LAN, 32/32 in-cluster Pod, 31/32 kubelet, 32/32 held connections, per
   namespace. On: 0 of 32 for every target and the held connection, per namespace.
2. **Deterministic** (a running Pod with every kube-router rule naming its IP deleted, i.e. a Pod as kube-router sees
   it in its first second; 20 tries per namespace per mode):

   | | gate off | gate on |
   | --- | --- | --- |
   | runner ns: LAN / in-cluster Pod | 20 / 20 of 20 | 0 / 0 of 20 (gate dropped 38 packets) |
   | sandbox ns: LAN / in-cluster Pod | 20 / 20 of 20 | 0 / 0 of 20 (gate dropped 40 packets) |

3. **Cost**: section 5. Node → its own cni0 address: connected. System Pods (coredns, local-path, the internal Pod)
   Running throughout.
4. **Node restart with the gate started before k3s** (as the systemd unit does): 0 of 8 per namespace, every target
   and held connection; `mangle PREROUTING` holds the jump; the gate's log shows it following Pods in and out.

Also found on the way: on a first k3s boot flannel "recycles" `FORWARD`/`INPUT` rules and removed filter-table jumps
installed before it (v1's); the mangle table is not touched, and the loop re-checks its jump every 20 passes anyway.

## 7. The production change, for the owner's approval

On .3 (the only node; Pod CIDR 10.42.0.0/24 inside the gate's 10.42.0.0/16, bridge `cni0`, iptables nft backend, as
`k3s-host-firewall.service` already uses):

```bash
install -m 0755 pod-egress-gate.sh /usr/local/sbin/orbit-pod-egress-gate.sh
install -m 0644 orbit-pod-egress-gate.service /etc/systemd/system/orbit-pod-egress-gate.service
systemctl daemon-reload
systemctl enable --now orbit-pod-egress-gate.service
```

`orbit-pod-egress-gate.service` (this bundle): `Before=k3s.service`, `After=k3s-host-firewall.service`;
`ExecStartPre=` one sync, `ExecStart=… --loop`, `Restart=always`. Enabling it on the running node does not disturb
running Pods: the first sync lists every Pod kube-router has already programmed.

Check right after:

```bash
iptables -t mangle -S PREROUTING | grep ORBIT-POD-GATE          # the jump
iptables -t mangle -S ORBIT-POD-GATE | grep -c -- '-j RETURN'    # = programmed Pods + 1
journalctl -u orbit-pod-egress-gate -n 5
```

Then re-run `prod-run.sh` (N=30, both namespaces): expect **0 of 30** first connections through; then start an Orbit
Cloud runner and a sandbox and see each work (a runner registers; `sandbox_create` passes its canary).

Rollback (stopping the service alone is not enough: the frozen chain would keep holding new Pods):

```bash
systemctl disable --now orbit-pod-egress-gate.service
iptables -t mangle -D PREROUTING -s 10.42.0.0/16 -i cni0 -j ORBIT-POD-GATE
iptables -t mangle -F ORBIT-POD-GATE && iptables -t mangle -X ORBIT-POD-GATE
rm /etc/systemd/system/orbit-pod-egress-gate.service /usr/local/sbin/orbit-pod-egress-gate.sh && systemctl daemon-reload
```

Suggested follow-ups (not done here): a proof step for runner Pods like sandbox-init's, as defense in depth; the gate
and this kit in `deploy/managed-runner/` beside the other host firewall, if the owner wants it kept in the repository.

## 8. Limits of this evidence

- Production was probed at 192.168.1.12:3300 and 10.42.0.1:10250, not at 10.66.0.2:22 (fail2ban risk); the mechanism
  does not depend on the port.
- The sandbox numbers come from a copy of `sandbox-egress` in a throwaway namespace, not from `orbit-cloud-sandboxes`
  itself (its webhook admits only the manager's Pods). Real sandbox commands are already held by sandbox-init's proof.
- The fix was tested only in the lab, not on .3. Its real-runner cost (time to a runner's first allowed connection
  with the gate on) is not measured; the lab figure is for a bare Pod.
- glibc resolver delay (5 s) is from its defaults, not measured.

## Files

| File | What |
| --- | --- |
| `pod-egress-gate.sh`, `orbit-pod-egress-gate.service` | The proposed production change |
| `prod-run.sh`, `run-probes.sh`, `probe-pod.sh` | Production reproduction (and post-change check) |
| `lab-final.sh`, `unprogrammed-test.sh` | The isolated lab |
| `runs/prod-run1-*.txt`, `runs/prod-run2-*.txt` | Production driver output (per-Pod logs in `runs/per-pod-logs.tar.gz`) |
| `runs/lab-final-*.txt` | Final lab run driver output (per-Pod and deterministic logs in the archive) |
| `runs/lab-v1-ab-*.txt` | v1 gate A/B (the rejected design) |
| `runs/lab-final-smoke-*.txt` | Smoke run of `lab-final.sh` (N=2) |
