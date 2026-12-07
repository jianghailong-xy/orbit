# New Pods reach blocked addresses before kube-router programs their NetworkPolicy

Task 359SSI1EGjpFjntbtNgYL, 2026-12-05/06. Production was only read and probed with throwaway Pods; nothing in its
networking was changed. The fix below is a proposal for the owner to approve.

**Update 2026-12-05T23:25Z:** the owner approved it, and it is now installed on .3 (task 359fV9HazWFmLbLa1xvzy). Section 8
has the production results: 0 of 30 in every case, and what it costs.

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

## 8. Production install (2026-12-05/06, task 359fV9HazWFmLbLa1xvzy)

Installed on .3 (10.66.0.3, node `workstation`, k3s v1.37.2+k3s1) on **2026-12-05T23:25:04Z**, as section 7 says, after
the owner approved it on 2026-12-05T23:16:16Z. k3s was not restarted and the node was not rebooted. Every Pod that was
running kept running. Everything was run from ws01 over `ssh -p 1522 root@10.66.0.3` with the scripts in `prod-install/`.
Each script's output is in `runs/prod-install/`, named with the Orbit job that ran it.

### 8.1 State before (`01-pre-state.sh`, job bgj_122541730473)

- `iptables-save -t mangle` and `-t filter` (15 and 498 lines) are in `prod-install/pre-state/`. mangle had no
  `ORBIT-POD-GATE` and nothing in `PREROUTING`.
- Units: `k3s.service` active/running, `k3s-host-firewall.service` active/exited, `orbit-runner-root.service` running.
  No `orbit-pod-egress-gate` unit or script existed, so the install overwrote nothing. The install still made
  `/root/orbit-pod-egress-gate-backup-20261205T232504Z/` on .3, holding the mangle and filter tables from just before.
- Pods: `prod-install/pre-state/pods.txt`. 4 runner Pods (`orbit-cloud/mr-*`), 1 sandbox Pod, and 15 other Pod-network
  Pods. **Every running Pod-network Pod's IP was already on kube-router's list** (19 IPs, 0 missing), so the gate
  could not cut any running Pod's new connections. `br_netfilter` was loaded with `bridge-nf-call-iptables = 1`, and
  `cni0` had 10.42.0.1/24.

### 8.2 Install (`03-install.sh`, job bgj_a87d6776385a)

The bundle's two files (sha256 `7edc69bc…` script, `3e9a1e34…` unit) were copied to .3 and checked there. Then:

```bash
install -m 0755 pod-egress-gate.sh /usr/local/sbin/orbit-pod-egress-gate.sh
install -m 0644 orbit-pod-egress-gate.service /etc/systemd/system/orbit-pod-egress-gate.service
systemctl daemon-reload
systemctl enable --now orbit-pod-egress-gate.service
```

Two seconds later, a safety check confirmed every running Pod-network Pod's IP was on the gate's RETURN list: 19 of
19 listed. Had any been missing, the script would have run the section 7 rollback at once. It did not need to.

Status (`04-status.sh`, job bgj_b1dcb2c2655a right after the install; job bgj_649388d282c7 33 min later):

```
== is-enabled: enabled  is-active: active
== ordering:
WantedBy=multi-user.target
Before=k3s.service multi-user.target shutdown.target
After=network-online.target systemd-journald.socket k3s-host-firewall.service basic.target sysinit.target system.slice
k3s.service After= contains orbit-pod-egress-gate: 1
● orbit-pod-egress-gate.service - Hold new Pods' connections until kube-router has programmed their NetworkPolicy
     Loaded: loaded (/etc/systemd/system/orbit-pod-egress-gate.service; enabled; preset: enabled)
     Active: active (running) since Sun 2026-12-06 07:25:06 CST; 33min ago
    Process: 3438313 ExecStartPre=/usr/local/sbin/orbit-pod-egress-gate.sh (code=exited, status=0/SUCCESS)
   Main PID: 3438331 (orbit-pod-egres)
     Memory: 624.0K
        CPU: 1min 19.104s
-A PREROUTING -s 10.42.0.0/16 -i cni0 -j ORBIT-POD-GATE
== RETURN rules in ORBIT-POD-GATE: 20 (programmed Pods now: 19, expected programmed + 1)
== journal lines since install: 285; errors (sync failed / error / not found / denied): 0
== restarts: NRestarts=0
```

The installed unit is `orbit-pod-egress-gate.service` from this bundle, unchanged; `systemctl cat` prints it whole in
both status outputs. In its first 33 minutes the gate logged one line per change to its Pod list (two per probe Pod),
with no errors and no restarts. Its loop used 79 s of CPU in 33 min, about 4% of one core.

### 8.3 Reproduction after the install: 0 of 30 in every case

| Run (job) | Namespace (policy) | Target | First connection got through | Before (section 2) |
| --- | --- | --- | --- | --- |
| `prod-run.sh`, N=30 (bgj_5e0baf7499e5) | `orbit-cloud` (runner-egress) | LAN 192.168.1.12:3300 | **0 of 30** | 30 of 30 |
| same | `orbit-cloud` | node kubelet 10.42.0.1:10250 | **0 of 30** | 29 of 30 |
| same | sandbox-egress copy | LAN 192.168.1.12:3300 | **0 of 30** | 30 of 30 |
| same | sandbox-egress copy | node kubelet 10.42.0.1:10250 | **0 of 30** | 28 of 30 |
| `07-repro-lan22.sh`, N=30 (bgj_9644bac34eb1) | `orbit-cloud` | LAN SSH 10.66.0.2:22 | **0 of 30** | 1 of 1 (below) |

- No Pod got any connection through to any of these targets at any point, not only on its first attempt. Each first
  attempt was TIMEOUT. In 3 of the 120 first attempts in `prod-run.sh` (30 Pods × 2 targets × 2 namespaces) the answer was REFUSED: the SYN the gate held was
  resent after kube-router had programmed the Pod, and kube-router's own `REJECT --reject-with icmp-port-unreachable`
  (in every `KUBE-POD-FW-*` chain) refused it. The target never saw it.
- **The gate did the holding.** `07-repro-lan22.sh` sampled the gate's DROP counter every 0.1 s. Each Pod's IP change
  rewrites the chain and resets its counters, so the count is kept per chain version: **32 packets dropped over 30
  versions, one version per Pod**. That is each Pod's first SYN to 10.66.0.2:22, plus two resends. In the killed
  first attempt's samples, the version that took in the Pod's IP came 2-5 samples (under a second) after the drop.
- 10.66.0.2:22 was probed only after `prod-run.sh` had shown the gate holds. Section 2 had avoided this target because
  of fail2ban on .2. With the gate on, no SYN reached .2: the gate dropped the first ones and kube-router's policy
  dropped the rest. Before the install, the same target was reached once: in `05-allowed-egress.sh`'s baseline
  (bgj_057fe9898380), a fresh runner-image Pod in `orbit-cloud` connected to 10.66.0.2:22 within 0.1 s of starting.
  That is the window itself.
- An earlier attempt at this run (bgj_a84aba3de64f) was killed after 27 Pods when its ssh session was killed. Its
  samples showed the same pattern: 27 dropped over 27 versions, 0 of 27 through. Every throwaway Pod, ConfigMap and
  namespace was deleted afterwards (each script's last lines print `No resources found` or `probe Pods left: 0`).

### 8.4 Startup cost, before and after (`02-startup-cost.sh`)

Same script, before the install (bgj_f53a6d504d33) and after it (bgj_8ea15b7f7a44). Each throwaway Pod in
`orbit-cloud` makes a timed DNS lookup of `kubernetes.default.svc.cluster.local.` as its very first act. Then it
connects to RGW 10.66.0.2:7480, which runner-egress allows. N=10 per image and per run:

| | Before | **After** |
| --- | --- | --- |
| Runner image (`orbit-cloud-runner`, glibc resolver): first DNS lookup | min 0.00 / median 0.01 / max 0.04 s | **5.00 / 5.01 / 5.06 s** |
| Runner image: first RGW :7480 connect, from start | 0.01 / 0.02 / 0.05 s | **5.01 / 5.02 / 5.12 s** |
| musl probe image: first DNS lookup | 0.00 / 0.01 / 0.02 s | **2.50 / 2.51 / 3.06 s** |
| Pod created → container started | 0-1 s | 0-1 s |
| Real runner Pods, created → Ready | 5, 9, 12, 23 s (the 4 Pods running before) | 7, 7, 11 s (3 Pods started after) |
| Real runner Pods, created → first `runner link: connection` | 7, 12, 28, 31 s | 8, 13, 21 s |

- The first DNS query is dropped while the Pod is unprogrammed. glibc resends it after its default 5 s timeout, and
  musl after 2.5 s. This confirms section 5's estimate with a measurement. Later lookups are normal (each probe's
  connect, right after its lookup, took 0.01-0.1 s).
- Real runner Pods did not get slower to start or to connect. The "after" Pods are the 3 that Orbit's manager
  recreated at 23:35:40-52Z for an image roll (runner image `0e8938e9…` → `d04f4fdb…`, generation +1). The gate did not
  cause that roll. Their time to Ready (the runner has no readiness probe) and to the runner link stayed in the range
  of the 4 Pods from before. A runner spends its first seconds on its volume check, which takes longer than the hold.
  The time to Ready of a new Pod does not depend on the gate: containers start at once and only their network waits.

### 8.5 Nothing regressed

- **Existing runner Pods** (`05-allowed-egress.sh`, 90 s window right after the install, bgj_b1dcb2c2655a). No exec into
  anyone's Pod: the check read the gate's per-Pod counters and the kernel's conntrack table. All 4 runner Pods kept
  opening NEW connections, and the gate passed them on their RETURN rules (+87, +44, +82 and +27 packets). Their new
  flows went to DNS 10.43.0.10:53 (replied), the apiserver 10.66.0.4:443 (ASSURED, i.e. answered), and public :443
  hosts (ASSURED).
- **New runner-image Pod** (same job, part B): DNS for `kubernetes.default` and `c1.link.orbitd.io` worked, as did the
  apiserver 10.66.0.4:443, RGW 10.66.0.2:7480 and RGW 192.168.1.12:7480. All of them answered from 5.0-5.1 s after
  start (the first DNS lookup's wait). 10.66.0.2:22 did not connect; before the install it did.
- **Fresh runner Pods start and connect:** the 3 Pods from the image roll (8.4) started under the gate. They reached
  Ready in 7-11 s and connected to Orbit over the runner link (`wss://c1.link.orbitd.io`) 8-21 s after creation. The
  watcher `08-watch-runner-pods.sh` (bgj_db787300c60d, then as the transient unit `orbit-gate-watch` on .3) recorded
  them.
- **Existing sandbox Pod** (`orbit-cloud-sandboxes/sandbox-4a785aaa…-run`, created before the install, checked from
  inside it with `bg_run` on its sandbox, bgj_624021f697aa). DNS for orbitd.io took 0.05 s. `https://orbitd.io` and
  `https://github.com` returned HTTP 200. 10.66.0.2:22 did not connect, as sandbox-egress requires.
- **Gate journal:** 0 error lines and 0 restarts (8.2). At 2026-12-06T00:00:14Z (bgj_4cceee6717a4) the gate was still
  enabled and active, with NRestarts=0 and 0 error lines. The watcher unit had seen no other new runner or sandbox Pod.
  It was then stopped and its script removed, along with the install's staging copy; the backup dir stays. No probe
  Pod, ConfigMap or namespace was left.

### 8.6 Rollback (not needed; written down so it is one command)

`prod-install/06-rollback.sh` runs section 7's rollback verbatim:

```bash
systemctl disable --now orbit-pod-egress-gate.service
iptables -t mangle -D PREROUTING -s 10.42.0.0/16 -i cni0 -j ORBIT-POD-GATE
iptables -t mangle -F ORBIT-POD-GATE && iptables -t mangle -X ORBIT-POD-GATE
rm /etc/systemd/system/orbit-pod-egress-gate.service /usr/local/sbin/orbit-pod-egress-gate.sh && systemctl daemon-reload
```

Stopping the service alone is not enough. The frozen chain would keep holding every Pod started afterwards, which is
the fail-closed behaviour, so all four lines are needed. Nothing was overwritten, so there is nothing to restore. The
mangle and filter tables from just before the install are in `/root/orbit-pod-egress-gate-backup-20261205T232504Z/` on
.3 and in `prod-install/pre-state/`.

### 8.7 What this does not show

- A fresh **sandbox** (`sandbox_create` and its canary) was not started under the gate. The account's 2 sandbox slots
  were held by other sessions (one running, one queued) throughout, and stopping their sandboxes was not this task's
  call. The sandbox namespace's policy is covered by the sandbox-egress copy (0 of 30) and by the existing sandbox Pod's
  egress. sandbox-init's proof waits for refusals, so a held first packet only lengthens it. Its budget is 60 s.
- The gate was not tested across a k3s restart or a reboot on .3; the task ruled both out. The lab measured that case
  (0 of 8, section 6).
- Only the runner namespace was timed (8.4). Other namespaces' new Pods (CSI, pg-standby, monitoring, the hourly
  `registry-prune` job) get the same one-off wait on their first packets.

## 9. Limits of the evidence in sections 1-7

- Production was probed at 192.168.1.12:3300 and 10.42.0.1:10250, not at 10.66.0.2:22 (fail2ban risk); the mechanism
  does not depend on the port.
- The sandbox numbers come from a copy of `sandbox-egress` in a throwaway namespace, not from `orbit-cloud-sandboxes`
  itself (its webhook admits only the manager's Pods). Real sandbox commands are already held by sandbox-init's proof.
- The fix was tested only in the lab, not on .3. Its real-runner cost (time to a runner's first allowed connection
  with the gate on) is not measured; the lab figure is for a bare Pod. *Answered by section 8: 0 of 30 on .3, and
  runner Pods' time to Ready and to the runner link did not grow.*
- glibc resolver delay (5 s) is from its defaults, not measured. *Measured in section 8.4: 5.00-5.06 s.*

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
| `prod-install/01-…08-*.sh` | Section 8: state before, startup cost, install, status, allowed egress, rollback, 10.66.0.2:22 run, watcher |
| `prod-install/pre-state/` | .3's mangle and filter tables and Pod list before the install |
| `runs/prod-install/*-bgj_*.txt` | Section 8's driver outputs, by job (per-Pod logs of the after-install `prod-run.sh` in `prod-run-after-per-pod-logs.tar.gz`) |
