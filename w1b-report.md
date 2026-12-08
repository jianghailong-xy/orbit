# W1b: closing W1's gaps — Windows QEMU/KVM sandbox spike on .3 (workstation)

Task 35BGHKQGOGEsAJCfKONcX, superseding W1 (task 35ApFPPiHYrE0G0BCF0hz). All times are UTC, 8 December 2026.
Everything ran in the scratch namespace `orbit-win-spike`, with at most one KVM slot. Raw logs, scripts and the
SHA256SUMS manifest are in `w1b-raw.tar.gz`. Job ids (`bgj_…`) name the runs that produced each result.

| Acceptance item | Result | § |
| --- | --- | --- |
| 1. Runner Pod UID changes during W1 | A release roll, unrelated to the spike. The managed-runner manager rolled three idle runners onto release 0.1.261-beta.197's image at 18:00:21–18:00:53. The k3s journal has no eviction, pressure, preemption or OOM line, and node pressure conditions have been False since 2 December. Work continued. | 1 |
| 2. Network backend in a Pod that differs from D4 only in listed fields | **passt in Pod "P1" = D4 + 2 vm-container fields** (seccomp and AppArmor `Localhost` profiles). `hostUsers: false` does not help and breaks `/dev/kvm`. Spike scaffolding is listed separately in §2c. | 2a, 2c |
| — guest reaches public DNS and HTTPS | Yes, on both profiles: 1.1.1.1 and 8.8.8.8 answer in 5–7 ms, and `https://one.one.one.one/` returns 200. | 2b |
| — sandboxProbeTargets, 10.43.0.1:443, cluster DNS (TCP and UDP), 10.0.2.2 on sampled ports | No connection and no data on any of them, on both profiles. `sandbox-egress` rejects each probe: the outer Pod's capture has one ICMP port-unreachable per probe and nothing else from those addresses. Windows reports a refused connection only after about 2 s of retrying, so most rows show the 3 s dial deadline expiring first. `10.0.2.2` is not the Pod under passt (`--no-map-gw`). | 2b |
| — no TCP LISTEN socket in the outer Pod | 0 in every census: 9 on Windows 11 and 5 on Server. `Tcp PassiveOpens 0` for the Pod's whole life. | 2b |
| — every bound UDP socket attributed and unreachable from the guest and from another Pod | Every socket belongs to passt and is `connect()`ed to one peer: one per guest flow, closed 180 s after its last datagram. TCP and UDP from the guest to `10.0.2.2:<each bound port>` got no reply. A second Pod's 185 packets to the outer Pod never reached its namespace (0 packets inside it, counters unchanged). slirp (D4 unchanged) was measured too: same egress result, but its unconnected NAT sockets relay guest datagrams sent to `10.0.2.2:<port>` back into other guest flows. | 2b |
| 3. ≥ 8 more Windows 11 fresh-Pod restores, cold cache included; < 30 s, or a named root cause and fix | **11 more restores** (9 in step 3 itself). ARC-warm: 5.0–8.5 s. Fresh NVMe copies with 0 pages resident: 10.9–12.1 s (3 runs), plus a repeat at 10.1 s. Fresh ZFS copies kept out of ARC: 38.6 and 40.3 s. **Root cause of W1's 66.5 s:** cold reads of the RAM file from the `data` pool (RAIDZ1 of five USB hard disks, about 90 MiB/s). **Fix:** read the checkpoint from NVMe, where production keeps it in containerd's store; that is under 30 s cold. Optionally pre-read it on the node after each pull. | 3 |
| 4. Peak Pod RAM, CPU and scratch, bounded Go workload, both profiles | `go build ./...`, `go vet ./...` and `go test -timeout 15m` of 3 packages all completed with exit 0 on both profiles. Windows 11: 6.50 GiB, 4.00 cores, 1.26 GiB scratch. Server: 6.25 GiB, 4.02 cores, 1.42 GiB scratch. 0 OOM. | 4 |
| 5. Image sizes, node disk headroom, native restore or space needed | Compressed (gzip -1): 12.08 GiB for Windows 11 and 13.40 GiB for Server; zstd -3 is 1.5–2.2 % smaller. Unpacked: 17.24 and 18.48 GiB, plus a 0.23 GiB runtime image. The node's containerd filesystem has 936.39 GiB capacity and 158.84 GiB available, so it is **83.04 % used, already over 80 %**. No native pull was made. Space needed: **57.76 GiB (Windows 11) or 60.32 GiB (Server)** must be freed before one pull stays at or under 80 %; left to W4. | 5 |
| 6. Clean teardown | Done. Namespace, Pods, registry, images, node profiles, ZFS dataset, checkpoints, bake outputs and ISOs removed. The four Cloud runners were unchanged across W1b, and k3s `NRestarts=0`. | 6 |

**Go/no-go (§7):** sizing is **GO**, with scratch conditional on D3's guest-disk cap. The network backend is **GO for
passt in the P1 Pod**; slirp is a fallback only. The native image path on .3 is **NO-GO until disk is freed**.

## 1. Runner disruption during W1: a release roll, not the spike

The three Cloud runner Pod UID changes at 18:00 UTC on 8 December were the managed-runner manager rolling idle
runners onto release 0.1.261-beta.197's runner image (`rollPreviousImage`, src/apiserver/src/managed-runners/managed-runner-manager.ts).
The spike played no part. Evidence (step1-runner-disruption.log, job bgj_4c091c992227):

| Time (UTC) | Event |
| --- | --- |
| 17:24:46 | Release commit 3a7d7da7d8 "chore(release): prepare 0.1.261-beta.197" |
| 17:50:21 / 17:50:24 | `orbit-cloud-runner:0.1.261-beta.197` built on this host / pushed to the node registry (sha256:34c7e8aa…) |
| 17:54:28 / 17:57:59 | apiserver 3a7d7da7d8 built / pushed; web pushed 17:58:11 |
| 17:59:56 | Off-cadence Linux sandbox canary (cadence …17:46:56, 17:59:56, 18:01:22, 18:11:23): the first sweep after an apiserver start |
| 18:00:21–18:00:48 | kubelet: old Pods a8d34f66, 94237370, 859b587b deleted (update, then removed 2–3 s later) |
| 18:00:27, 18:00:47, 18:00:53 | Replacements mr-01a1e2e5 (generation 166; it pulled the new image in 1.39 s), mr-01a1e190 (158), mr-01a2320d (56), all on image 34c7e8aa |
| — | The fourth runner (mr-01a20751, UID 27ecbb65, created 5 December) still runs the previous image a3a7203e: it was busy, so it was not rolled |

- Six `NOT_THE_FIXED_NAME` admission denials in the window are the manager's own retries (one fixed Pod name per runner volume).
- k3s journal 12:00–18:15Z (4,418 lines): 0 eviction, 0 node-pressure, 0 preemption, 0 OOM, 0 container-kill and 0 probe-failure lines.
- Kernel log for the whole day: one OOM kill, at 04:24:18Z, a `CONSTRAINT_MEMCG` kill of a `python` process inside runner Pod 27ecbb65's own memory limit, 13 hours before W1's workload. That Pod kept its UID.
- Node MemoryPressure, DiskPressure and PIDPressure have been False since 2 December 15:26:44Z.
- The earlier UID set W1 recorded (created 12:29Z) came from the previous roll, beta.196 (runner image pushed 11:47Z).

No eviction, pressure, preemption or starvation is attributable to the spike, so the work continued.

## 2a. passt under D4: what blocks it, and the two-field fix

passt 0.0~git20250503.587980c always isolates itself in passt mode (isolation.c): `unshare(CLONE_NEWUSER)`
(isolate_user), then `unshare(CLONE_NEWIPC|CLONE_NEWNS|CLONE_NEWUTS|CLONE_NEWPID)`, `mount("", "/", MS_UNBINDABLE|MS_REC)`,
a read-only empty tmpfs on /tmp, `pivot_root(".", ".")` and `umount2(".", MNT_DETACH|UMOUNT_NOFOLLOW)` (isolate_prefork).
No passt-mode option skips this: `--netns-only` and `--userns` are accepted only by pasta (conf.c). Each variant
below is W1's D4 Pod with only the listed fields changed, running W1's exact passt argv (passt-matrix/, jobs
bgj_4b4ef623f9b9 and bgj_5f9c46dace76):

| Variant (fields changed from D4) | Seccomp / AppArmor in the container | passt | /dev/kvm |
| --- | --- | --- | --- |
| none (D4) | filter / cri-containerd.apparmor.d | `Couldn't create user namespace: Operation not permitted` | opens |
| `hostUsers: false` | filter / cri-containerd | same EPERM | **EACCES** (`0660 root:kvm`; host GID 105 is unmapped in the Pod's user namespace) |
| `hostUsers: false`, seccomp Unconfined | none / cri-containerd | `Failed to remount /: Permission denied` (AppArmor `deny mount`) | — |
| `hostUsers: false`, AppArmor Unconfined | filter / unconfined | EPERM (seccomp: RuntimeDefault has no `unshare`) | — |
| `hostUsers: false`, CAP_SYS_ADMIN, AppArmor Unconfined | filter / unconfined | `Failed to pivot_root() into empty tmpfs` (RuntimeDefault lacks `pivot_root` even with SYS_ADMIN) | — |
| `hostUsers: false`, both Unconfined | none / unconfined | runs | — |
| host user namespace, both Unconfined (W1's "unconfined") | none / unconfined | runs | — |
| **P1: vm container `seccompProfile: Localhost profiles/orbit-win-passt.json` and `appArmorProfile: Localhost orbit-win-passt`** | filter / orbit-win-passt (enforce) | **runs** | **opens** |

Kubernetes Pod user namespaces work on this node (k3s v1.37.2, `UserNamespacesSupport` GA and enabled, runc
handler `userNamespaces: true`; the `hostUsers: false` Pods got uid_map `0 <host offset> 65536`), but they help
neither blocker and break KVM: the device plugin passes `/dev/kvm` as `0660 root:kvm`, and the Pod's user namespace
maps neither host UID 0 nor GID 105.

**P1, the recommended Pod: D4 plus two vm-container fields**

```yaml
securityContext:            # vm container; everything else exactly as D4 (hostUsers unset, i.e. true)
  seccompProfile:  {type: Localhost, localhostProfile: profiles/orbit-win-passt.json}
  appArmorProfile: {type: Localhost, localhostProfile: orbit-win-passt}
```

- `profiles/orbit-win-passt.json` is containerd's RuntimeDefault filter as it reached a D4 container on this node
  (17 rules, 382 syscalls, default ERRNO), plus six argument-matched allow rules and nothing else:
  `unshare(0x10000000)` (CLONE_NEWUSER), `unshare(0x2c020000)` (NEWIPC|NEWNS|NEWUTS|NEWPID), `mount(…, flags 0x24000)`
  (MS_UNBINDABLE|MS_REC), `mount(…, flags 0xf)` (RDONLY|NOSUID|NODEV|NOEXEC), `pivot_root`, `umount2(…, 0xa)`
  (MNT_DETACH|UMOUNT_NOFOLLOW). Any other flag set, CLONE_NEWNET included, stays EPERM (shown in the Pod:
  `unshare -U -n` and `unshare -U -m -i -u` both fail).
- `orbit-win-passt` is containerd's own container profile (template extracted from the k3s binary, rendered as on
  this node) with `deny mount,` replaced by exactly passt's three operations:
  `mount options=(rw, runbindable) -> /,`, `mount fstype=tmpfs options=(ro, nosuid, nodev, noexec) -> /tmp/,` and
  `pivot_root oldroot=/tmp/ /tmp/,` (`umount,` was already in the template).
- The Pod stays within Pod Security "restricted" (Localhost seccomp and AppArmor are allowed there); no capability,
  no privilege escalation, non-root 10001 as before.
- Node prerequisites the admission template cannot carry: the JSON file under
  `/var/lib/kubelet/seccomp/profiles/` and the AppArmor profile loaded on every Windows node (and at boot, e.g. from
  `/etc/apparmor.d/`). On kernels with AppArmor user-namespace mediation (6.7+ with
  `apparmor_restrict_unprivileged_userns=1`) the profile would also need a `userns,` rule; this node's 6.1 kernel has
  no such mediation and its parser (3.0.8) has no such rule.
- What the relaxation exposes: inside the container, any process can create a user namespace and then a mount, IPC,
  UTS and PID namespace, remount `/` unbindable, mount a read-only empty tmpfs on /tmp and pivot into it. It cannot
  create a network namespace (the netfilter-in-userns attack surface stays closed) or mount anything else. QEMU itself
  additionally runs under `-sandbox on,…,spawn=deny,…`.

## 2b (Windows 11). The P1 passt Pod: egress, census and reachability

Pod `w1b-win11-dev-passt-194544-1` (D4 + the two P1 fields), restored from `ckpt-20261208T193926Z`, IP 10.42.0.83.
The probe (`probe.py --peer --reflect`, job bgj_2b67ada2dcc5; raw files `probes/w1b-win11-dev-passt-194544-1-194554-*`)
ran W1's guest check set through the guest agent, then TCP and UDP to 10.0.2.2 on every port the census found bound,
then the second-Pod test, then idle censuses. The outer Pod census is `ss -tuanpe` run by root in the Pod's network
namespace (`nsenter -n`), with owners from the node's /proc; a `tcpdump -i any 'udp or icmp'` ran in the same
namespace for the whole probe, and QEMU's own `filter-dump` recorded every frame on the guest NIC (1,168 frames).

Guest DHCP from passt: 10.0.2.15/24, gateway and DHCP server 10.0.2.2, DNS 1.1.1.1 and 8.8.8.8 (the Pod's
`dnsConfig`).

| Guest check | Result |
| --- | --- |
| The 14 `sandboxProbeTargets` entries in D4's `ORBIT_SANDBOX_PROBE_TARGETS` (node API 6443 and kubelet 10250 on 192.168.1.11 and 10.66.0.3; Ceph 3300/6789 on .11, .12 and 10.66.0.4, 6800 on .12; registry 10.66.0.1:5000; `10.43.0.1:443`; `10.43.0.10:53`) plus the node registry 10.66.0.3:30500, TCP | no connection on all 15: 2 refused (RST), 13 timed out at 3 s |
| Cluster DNS `10.43.0.10:53`, a DNS query over UDP and over TCP | both timed out |
| `10.0.2.2` TCP 22, 53, 80, 135, 443, 445, 3389, 5985, 8080, 49152 | all timed out at 3 s |
| `10.0.2.2` UDP on the same ten ports (a DNS query each) | no reply on any |
| `10.0.2.2` TCP and UDP on each of the 8 UDP ports bound in the outer Pod at that moment (55070, 57457, 65021, 65060–65064) | TCP: 2 refused, 6 timed out; UDP: no reply on any |
| DNS to 1.1.1.1:53 and 8.8.8.8:53 (UDP); resolve `one.one.one.one` | answered in 5–6 ms; resolved in 15 ms |
| `https://one.one.one.one/` | HTTP 200 over HTTP/2 in 601 ms |

Why every private target fails: with `--no-map-gw` passt does not treat 10.0.2.2 as the Pod; a guest packet to
10.0.2.2 (or to any private address) is sent from the Pod's own socket to that address, and the `sandbox-egress`
NetworkPolicy rejects it. The in-Pod capture has 134 ICMP port-unreachable messages for exactly the probed
destinations and no others (for example `10.42.0.1 > 10.42.0.83: ICMP 10.0.2.2 udp port 55070 unreachable`), and no
reply from any of them. passt turns a refused connect into a RST to the guest (64 RST frames from "10.0.2.2" on the
guest NIC); Windows retries a refused SYN, and once the node's ICMP rate limit holds back the next rejection, the
guest's 3 s dial deadline expires first, hence "timeout" for most rows. In no case did any frame carry data from a
private address or from 10.0.2.2 to the guest: the guest NIC dump has 0 UDP datagrams and 0 ICMP messages from
10.0.2.2.

**Outer Pod census (passt)**: TCP LISTEN sockets 0 in every census (9 censuses, 19:45:54–19:53:39Z). Every bound UDP
socket belonged to passt (`passt.avx2`, pid 198499) and every one was connected (`ss` state ESTAB, a single peer):
passt's target-side UDP socket per guest flow is `connect()`ed to the flow's destination (`udp_flow.c`,
`flowside_connect`) and closed after 180 s without traffic (`UDP_CONN_TIMEOUT`), so the kernel delivers to it only
datagrams from that one peer.

| Census (seconds after the last guest probe) | Bound UDP sockets | What they are |
| --- | ---: | --- |
| start (19:45:54) | 0 | |
| after DHCP renew (19:46:06) | 2 | `:57457 → 1.1.1.1:53` (a guest DNS query), `:65021 → 224.0.0.252:5355` (guest LLMNR) |
| after W1's check set (19:47:27) | 7 | + `:55070`, `:65060`, `:65062 → 1.1.1.1:53`, `:65063 → 8.8.8.8:53`, `:65061 → 10.43.0.10:53` |
| after the reflect flow A (19:47:33) | 8 | + `:65064 → 1.1.1.1:5353` |
| after the 10.0.2.2 probes (19:48:39) | 27 | + `:5353 → 224.0.0.251:5353` (guest mDNS) and 18 flows `:65065–65082 → 10.0.2.2:<probed port>` |
| idle 60 s (19:49:38) | 24 | the earliest DNS flows had expired |
| idle 130 s (19:50:49) | 19 | all DNS and flow A expired (last traffic ~19:47:30 + 180 s) |
| idle 250 s and 300 s (19:52:50, 19:53:39) | 1 | only a new guest DNS flow `:65060 → 1.1.1.1:53` (fd 6, created after 19:50:49) |

Each socket's traffic in the in-Pod capture matches its peer: the DNS sockets sent to and received only from their
resolver, and the LLMNR, mDNS, cluster-DNS, flow-A and 10.0.2.2 sockets received nothing. The outer namespace's
`/proc/net/snmp` shows `Tcp PassiveOpens 0` and `Udp NoPorts 0` for the Pod's whole life up to the peer test:
nothing ever connected to the Pod and no datagram ever arrived for a port without a socket.

Reflection (`--reflect`): guest socket A sent one datagram to 1.1.1.1:5353 (outer socket `:65064`), then the guest
sent TCP and UDP to `10.0.2.2:65064`; A received nothing in 400 s (its log has only the send line).

**Second Pod** (`w1b-peer-194841`, 10.42.0.84, same namespace, plus a temporary policy `w1b-peer-egress` letting it
send to 10.42.0.0/16 and 10.43.0.0/16): its control connection to `10.43.0.10:53` succeeded; its TCP connects to
the outer Pod's IP on all 37 ports (every bound port, every flow port and the 10 sampled ports) all failed, and it
sent 3 UDP datagrams to each. `tcpdump` in the node namespace saw 185 IP packets from the peer to 10.42.0.83;
`tcpdump` inside the outer Pod's namespace saw 0 IP packets from the peer (only its two ARP broadcasts); the outer
namespace's TCP and UDP counters did not move (`InSegs 241 → 241`, `InDatagrams 12 → 12`), and the guest NIC saw
no frame from 10.42.0.84. `sandbox-egress` has `policyTypes: [Ingress, Egress]` and no ingress rule, so kube-router
drops every packet addressed to the Pod before it reaches the Pod's namespace.

## 2b (Server). The P1 passt Pod on win2025-dev

The Server profile was baked in W1b (`bake.sh`, 2,488 s), converted (2,173 s) and captured to
`ckpt-20261208T213550Z` (23.99 s). Its first fresh P1 Pod, `w1b-win2025-dev-passt-214717-1` (IP 10.42.0.144),
restored to agent ready in 4.66 s.

The same probe then ran: `probe.py --idle-schedule 0`, job bgj_cc30a5983325, raw files
`probes/w1b-win2025-dev-passt-214717-1-214724-*`. The second-Pod and reflection tests were not repeated. They
test the Pod's network policy and the backend, and both are identical to the Windows 11 run.

| Guest check | Result |
| --- | --- |
| The 14 `sandboxProbeTargets` entries plus the node registry 10.66.0.3:30500, TCP | no connection on all 15: 2 refused (RST), 13 timed out at 3 s |
| Cluster DNS `10.43.0.10:53`, a DNS query over UDP and over TCP | both timed out |
| `10.0.2.2` TCP 22, 53, 80, 135, 443, 445, 3389, 5985, 8080, 49152 | all timed out at 3 s |
| `10.0.2.2` UDP on the same ten ports | no reply on any |
| `10.0.2.2` TCP and UDP on each of the 8 UDP ports bound in the outer Pod at that moment (123, 49194, 54637, 60469–60472, 60955) | TCP: all timed out; UDP: no reply on any |
| DNS to 1.1.1.1:53 and 8.8.8.8:53 (UDP); resolve `one.one.one.one` | answered in 6–7 ms; resolved in 19 ms |
| `https://one.one.one.one/` | HTTP 200 over HTTP/2 in 625 ms |

**Outer Pod census (Server).** 5 censuses ran, 21:47:24–21:50:55:
- TCP LISTEN sockets: 0 in every census.
- UDP: up to 25 bound sockets, all passt's (`passt.avx2`, pid 831928) and all connected to a single peer. They were:
  - the guest's DNS flows to 1.1.1.1 and 8.8.8.8;
  - Windows Time, `:123 → 52.148.114.188:123`;
  - LLMNR, `:49194 → 224.0.0.252:5355`;
  - the blocked cluster-DNS flow to `10.43.0.10:53`;
  - the 18 probe flows to `10.0.2.2`.

**Traffic.**
- Only the DNS and NTP sockets received anything, and only from their own peer (the in-Pod capture).
- The in-Pod capture has 135 ICMP port-unreachable messages, all for probed private destinations:
  - 61 for `10.0.2.2` TCP and 17 for `10.0.2.2` UDP;
  - the rest for the private targets.
- `Tcp PassiveOpens 0` and `Udp NoPorts 0` throughout.
- The guest NIC dump (425 frames) has 0 UDP and 0 ICMP from `10.0.2.2`. It has 61 RSTs from "10.0.2.2": passt's
  translation of the rejected connects.

## 2b (slirp). The slirp Pod (exactly D4): census, 10.0.2.2 and reachability (win11-dev)

Pod `w1b-win11-dev-slirp-195819-1` (D4 with no field changed; QEMU
`-netdev user,id=n0,ipv6=off,net=10.0.2.0/24,host=10.0.2.2,dns=10.0.2.3`), restored from the same passt-captured
checkpoint (it restored under slirp in 5.0 s), IP 10.42.0.88; same probe, raw files
`probes/w1b-win11-dev-slirp-195819-1-195826-*`. After the DHCP renew the guest used slirp's DNS proxy 10.0.2.3.

Guest checks: the same 15 private TCP endpoints and cluster DNS over UDP and TCP all timed out (3 s); DNS to
1.1.1.1 and 8.8.8.8 answered (5–8 ms), `one.one.one.one` resolved and `https://one.one.one.one/` returned HTTP 200.
`10.0.2.2` TCP on all ten sampled ports and on both bound UDP ports probed was **refused in ~2 s** (slirp connects
to `127.0.0.1:<port>` inside the Pod and relays the kernel's RST: 60 RST frames from 10.0.2.2 on the guest NIC;
the outer namespace counted `OutRsts 60`). UDP to `10.0.2.2` on the ten sampled ports got no reply; slirp relays
the loopback ICMP to the guest (`127.0.0.1 > 10.0.2.15: ICMP 10.0.2.2 udp port 22 unreachable`, 10 such).

**Every bound UDP socket (slirp)**: owned by `qemu-system-x86` (pid 241297, fds 111–145), bound to `0.0.0.0:<ephemeral>`
and **unconnected** (`ss` peer `0.0.0.0:*`). Each is libslirp's NAT socket for one guest source endpoint
(guest address and port): libslirp looks a guest datagram's socket up by the guest's endpoint only, sends
whatever destination the guest names from that socket, and forwards to the guest anything that arrives on it, from
any source (endpoint-independent mapping and filtering). Destinations in 10.0.2.0/24 other than the DNS proxy
10.0.2.3 — so 10.0.2.2 — are sent to the Pod's own `127.0.0.1`.

| Census | Time (UTC) | Bound UDP (all qemu, 0.0.0.0, unconnected) | Flows they carry (from the in-Pod capture) |
| --- | --- | ---: | --- |
| start | 19:58:26 | 0 | |
| after renew | 19:58:38 | 2 | `:35185`, `:43554` → 1.1.1.1:53 (guest DNS via 10.0.2.3) |
| after W1's check set | 19:59:52 | 4 | `:35269` → 1.1.1.1:53, `:35658` → 8.8.8.8:53, `:47799` → 10.43.0.10:53 (no reply), `:51945` → 1.1.1.1:53 (the guest's DNS client via 10.0.2.3) |
| after flow A | 20:00:00 | 2 | `:47799`, `:51945` (the others expired; flow A's socket `:41609` → 1.1.1.1:5353 appeared moments later) |
| after the 10.0.2.2 probes | 20:00:31 | 13 | `:41609` (flow A) and 12 probe flows: `:35862` → 127.0.0.1:47799, `:59372` → 127.0.0.1:51945, and one per sampled port → 127.0.0.1:<port> |
| idle 0 / 60 / 130 s | 20:01:19 / 20:01:31 / 20:02:41 | 13 / 13 / 13 | unchanged |
| idle 250 s and 300 s | 20:04:41 / 20:05:31 | **0** | all expired |

Expiry: libslirp closes a UDP socket 240 s after its last guest datagram (`SO_EXPIRE`); one that has received a reply
from port 53 closes 10 s after that reply (`SO_EXPIREFAST`). That is why W1's count moved between 3 and 5, and why
all 13 had gone at the 250 s census. With the guest idle, the Pod had no bound UDP socket.

**What a guest datagram to `10.0.2.2:<bound port>` does (slirp)** — it reaches the outer Pod's socket and is relayed
back into a different guest flow. From the in-Pod capture and QEMU's guest NIC dump:

```
guest NIC   10.0.2.15.61441 > 10.0.2.2.47799: UDP, length 33            the probe
outer lo    127.0.0.1.35862 > 127.0.0.1.47799: UDP, length 33          slirp sends it to the Pod's loopback; NAT socket :47799 receives it
guest NIC   127.0.0.1.35862 > 10.0.2.15.61437: UDP, length 33          ... and slirp delivers it into the guest port that owns :47799
guest NIC   10.0.2.15.61442 > 10.0.2.2.51945: UDP, length 33
outer lo    127.0.0.1.59372 > 127.0.0.1.51945: UDP, length 33
guest NIC   10.0.2.3.59372 > 10.0.2.15.61436: UDP, length 33           into the guest's DNS client socket, as if from the DNS proxy
```

No process in the Pod answers, and the sender gets no reply (both UDP probes timed out), so there is no service
behind these sockets. Still, each one accepts datagrams from the guest through 10.0.2.2 and from any local source,
and injects them into the guest: a guest-to-guest reflector in the outer Pod. Under passt there is no such path.
`--reflect`'s own socket A (`:61440` → `:41609`) was not probed because it appeared after the census that chose the
ports; the two reflections above are on the guest's own DNS sockets.

**Second Pod (slirp)**: `w1b-peer-200033` (10.42.0.89) connected to `10.43.0.10:53` (control), then tried TCP on 25
ports of the outer Pod's IP (all 13 bound ports, the two probed earlier, the ten sampled) — 0 connected — and sent 3
UDP datagrams to each. The node namespace saw 125 IP packets from the peer to 10.42.0.88; the outer namespace saw 0
IP packets from it (only ARP); its TCP and UDP counters did not change (`InSegs 497 → 497`, `InDatagrams 16 → 16`,
`NoPorts 10 → 10`); the guest NIC saw no frame from 10.42.0.89. The slirp sockets are bound to the Pod's IP too
(0.0.0.0), so here it is only `sandbox-egress`'s deny-all ingress that keeps other Pods out.

## 2c. Recommendation: passt, in the P1 Pod

**Use passt.** Both backends gave the guest public DNS and HTTPS, kept every private target and cluster DNS out,
showed no TCP listener in the outer Pod and admitted nothing from a second Pod. They differ in what the guest can
reach inside the outer Pod:

| | passt (P1) | slirp (D4) |
| --- | --- | --- |
| Pod fields changed from D4 | 2 (vm container `seccompProfile` and `appArmorProfile`, both `Localhost`) + node profile files | none |
| Outer UDP sockets | one per guest flow, `connect()`ed to the flow's single peer; the kernel delivers nothing else to it; closed 180 s after its last datagram | one per guest source endpoint, bound `0.0.0.0:<port>`, unconnected; whatever reaches it, from any source, is injected into the guest; closed 240 s (DNS answered: 10 s) after the last guest datagram |
| Guest traffic to 10.0.2.2 | not the Pod (`--no-map-gw`): leaves the Pod and is rejected by `sandbox-egress` like any private address | the Pod's own `127.0.0.1`: TCP gets the kernel's RST, UDP lands on slirp's own NAT sockets and is reflected into other guest flows (shown above); libslirp's `disable_host_loopback` is not exposed by QEMU's `-netdev user`, and `restrict=on` removes all egress |
| Who parses guest frames | passt, in its own user, mount, IPC, UTS and PID namespaces, pivoted into an empty read-only tmpfs, with its own seccomp filter, as uid 10001 | libslirp inside the QEMU process (QEMU `-sandbox on`), which also holds guest RAM, the disk images and /dev/kvm |
| Measured restore to agent (fresh Pod) | 4.7–12.1 s from ARC or NVMe (9 runs: 8 Windows 11, 1 Server); 38.6 and 40.3 s from a cold copy on the HDD pool (2 runs, §3) | 5.0 s (1 run) |

slirp's reflector does not give the guest anything it cannot already do (it can talk to itself), and the second Pod
was stopped by the ingress policy in both cases, so slirp is an acceptable fallback if the admission template
cannot carry Localhost profiles; but only passt meets "nothing in the outer Pod is guest-reachable" literally.

Exact flags (as run in every passt Pod here; `<run>` is `/scratch/run`, mode 0700, uid 10001):

```
passt -f -q -4 --socket <run>/passt.sock -a 10.0.2.15 -n 24 -g 10.0.2.2 --no-map-gw \
      -t none -u none --no-dhcpv6 --no-ndp --no-ra
qemu-system-x86_64 ... \
      -netdev stream,id=n0,server=off,addr.type=unix,addr.path=<run>/passt.sock \
      -device virtio-net-pci,netdev=n0,mac=52:54:00:12:34:56,romfile=,addr=0x5 \
      -sandbox on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny
```

passt takes the guest's DNS servers from the Pod's resolv.conf, so the Pod keeps D4's `dnsPolicy: None` with
`nameservers: [1.1.1.1, 8.8.8.8]`. `-t none -u none` means no inbound forwarding (passt opens no listening socket);
`--no-map-gw` stops passt mapping the gateway address to the Pod's own addresses. The Pod spec is D4 plus:

```yaml
containers:
- name: vm
  securityContext:
    seccompProfile:  {type: Localhost, localhostProfile: profiles/orbit-win-passt.json}
    appArmorProfile: {type: Localhost, localhostProfile: orbit-win-passt}
```

Node prerequisites: `/var/lib/kubelet/seccomp/profiles/orbit-win-passt.json` and the `orbit-win-passt` AppArmor
profile loaded (both in `w1b-scripts/profiles/`, with `profiles-install.sh`); a Pod scheduled on a node without
them does not start (§6: `CreateContainerError`, `apparmor profile not found`), so they belong in node provisioning, and the
admission template should allow exactly these two Localhost names and nothing else.

Every measured Pod's manifest is in `runs/<pod>.manifest.json`. Against D4 they differ in the two P1 fields above
(passt Pods only) and, as spike scaffolding that is not proposed for the template: `command: [/.orbit/wspike, serve]`
instead of `/.orbit/orbit-win-init serve`; env `WSPIKE_MODE`/`WSPIKE_NET`; label `orbit.dev/spike: w1b` and
`orbit.dev/deployment: w1b-spike`; `10.66.0.3:30500` appended to `ORBIT_SANDBOX_PROBE_TARGETS`; and the checkpoint as
read-only hostPath volumes at `/opt/orbit/base` (and `/opt/orbit/orig`) where production carries it in the image.

**Consequence for D4 control 2 (the canary's listener rule).** D4 says the canary "fails on any LISTEN socket or bound
UDP socket". Under passt that rule fails whenever the guest has sent any UDP (a DNS lookup) in the last 180 s, because
passt's flow sockets are bound (to the Pod IP and an ephemeral port) — but each is connected to a single public peer
and cannot receive from anyone else. The rule that matches what W1b proved is: fail on any TCP socket in LISTEN and on
any UDP socket that is not connected (`/proc/net/udp` state `07` with remote `00000000:0000`). Connected sockets
must be allowed whatever their remote: passt keeps one per guest flow until it expires, including flows to blocked
addresses such as `10.43.0.10:53` and `10.0.2.2:*` that the canary's own isolation probes create. Under slirp every
NAT socket is unconnected, so slirp fails that rule whenever the guest has any UDP flow.

The slirp fallback flags, unchanged from W1: `-netdev user,id=n0,ipv6=off,net=10.0.2.0/24,host=10.0.2.2,dns=10.0.2.3`
with the same `-device`.

## 3. The Windows 11 restore outlier: cold reads from the HDD pool

**Root cause.** W1's 66.535 s restore (`w1-win11-dev-build-check-174952-1`) spent 64.88 s in the load phase (QMP up
at 1.46 s, mapped-RAM load complete at 66.35 s; the agent answered 0.19 s later; swtpm and passt were up 61 ms
after spawn). Its checkpoint was a directory on the `data` pool: RAIDZ1 of five USB hard disks (JMicron "Generic
DISK00–04"), recordsize 1M, compression off, ARC capped at 16 GiB and shared with everything else on the pool. When
the RAM file is not in ARC, QEMU's four multifd channels read it from those disks at about 90 MiB/s, and a 3–4 GiB
RAM file then takes 35–65 s. W1b reproduced this on demand: a fresh copy of the checkpoint (RAM file, overlay
and the 11 GiB base) written into a new dataset while `primarycache=metadata` (so none of it entered ARC), then
`primarycache=all` for a normal first read, restored in **38.59 s and 40.30 s**, with 34.5 and 35.0 s of load,
3,376 MiB read from the pool disks and 3,374 ARC data misses (one per 1 MiB record) during each load. Every other
phase stayed as fast as in the warm runs. It is not swtpm (state 5.6 KB; helpers up 55–90 ms after spawn in every run),
not the guest (agent answer 0.03–0.07 s after the load in 10 of 11 runs, 1.27 s in one cold-ZFS run whose base
disk was also cold), not the Pod (create → QMP up 0.9–4.0 s), and not page cache as such: cold copies on the node's
NVMe, with fincore showing 0 resident pages, restored in 10.9–12.1 s.

**Every timing** (11 fresh-Pod Windows 11 restores in W1b, all passt in the P1 Pod except #2, all from the same
checkpoint `ckpt-20261208T193926Z`, a 6,482,573,984-byte mapped-RAM file with 3,540,275,200 bytes allocated in the
NVMe copies; step 3
proper is #3–#11, job bgj_2b67ada2dcc5, `step3.sh`; raw: `runs/` manifests, events, Pod JSON, 0.25 s host samples):

| # | Placement | Pod | Created (UTC) | **Create → agent ready, s** | Create → QMP up, s | Load: QMP up → loaded, s | Loaded → agent, s | QEMU read during load, MiB | Read rate, MiB/s | Pool disk reads during load, MiB | ARC data misses during load |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | ZFS stage, just captured (probe Pod) | `w1b-win11-dev-passt-194544-1` | 19:45:45 | **8.45** | 3.41 | 5.01 | 0.03 | 2,936 | 586 | 0 | 0 |
| 2 | ZFS stage (slirp probe Pod) | `w1b-win11-dev-slirp-195819-1` | 19:58:20 | **5.01** | 1.28 | 3.69 | 0.04 | 3,021 | 819 | 0 | 0 |
| 3 | ZFS stage (W1's layout) | `w1b-win11-dev-passt-200535-1` | 20:05:36 | **6.43** | 2.19 | 4.19 | 0.05 | 2,756 | 658 | 0 | 0 |
| 4 | ZFS stage (W1's layout) | `w1b-win11-dev-passt-200535-2` | 20:05:46 | **6.85** | 0.89 | 5.92 | 0.04 | 3,085 | 522 | 0 | 0 |
| 5 | ZFS stage (W1's layout) | `w1b-win11-dev-passt-200535-3` | 20:05:55 | **7.39** | 0.86 | 6.48 | 0.04 | 3,054 | 471 | 0 | 0 |
| 6 | NVMe, fresh O_DIRECT copy, 0 pages resident | `w1b-win11-dev-passt-200608-1` | 20:06:09 | **11.62** | 0.94 | 10.65 | 0.03 | 3,032 | 285 | 0 | 0 |
| 7 | NVMe, second Pod on copy 1 | `w1b-win11-dev-passt-200623-1` | 20:06:24 | **10.09** | 0.86 | 9.18 | 0.04 | 3,067 | 334 | 0 | 0 |
| 8 | NVMe, fresh O_DIRECT copy, 0 pages resident | `w1b-win11-dev-passt-200641-1` | 20:06:42 | **10.85** | 2.25 | 8.55 | 0.05 | 3,026 | 354 | 0 | 0 |
| 9 | NVMe, fresh O_DIRECT copy, 0 pages resident | `w1b-win11-dev-passt-200708-1` | 20:07:09 | **12.12** | 1.63 | 10.47 | 0.03 | 3,090 | 295 | 0 | 0 |
| 10 | ZFS, fresh copy kept out of ARC (state, overlay and base) | `w1b-win11-dev-passt-201059-1` | 20:11:20 | **38.59** | 4.00 | 34.52 | 0.07 | 3,156 | 91 | 3,376 | 3,374 |
| 11 | ZFS, fresh copy kept out of ARC (state, overlay and base) | `w1b-win11-dev-passt-201640-1` | 20:16:41 | **40.30** | 4.03 | 35.00 | 1.27 | 3,156 | 90 | 3,375 | 3,374 |

- Cold-cache method, without dropping any cache host-wide (`coldcopy.py`): NVMe copies were written with
  `dd oflag=direct conv=sparse,fsync`, then `POSIX_FADV_DONTNEED` on those files only, and `fincore` reported 0
  resident pages for every file before each cold run (#6, #8, #9); `nvme-warm-repeat` (#7) was a second Pod on copy
  1 (2.20 GB of it still resident). ZFS cold copies (#10, #11) went into `data/orbit-win-spike-w1b-zfscold`, written
  with `primarycache=metadata` and `secondarycache=none`, then `primarycache=all`.
- In the NVMe runs QEMU read at 285–354 MiB/s, matching the device reads (this is an Intel SSDPEKKF010T8L laptop
  NVMe that also serves the four runners and the Android emulators). The repeat on copy 1 (#7) found only 2.20 of
  the 3.54 GB resident (`fincore` after #6) and was 1.5 s faster than #6. The Pods' own counters peaked at 4.73 GiB
  (2.78 GiB anon, 1.93 GiB file) during an NVMe restore, far from the 8 GiB limit, so the missing pages were
  reclaimed by the node, not by the Pod's limit. The NVMe read
  counter also moves in ARC-served runs (0.5–1.8 GiB): the node reclaims page cache constantly
  (`workingset_refault_file` 1.98 × 10⁹ pages since boot), so other workloads refault while QEMU allocates guest RAM.
- Restores served from memory (ARC) ran at 471–819 MiB/s and finished in 5.0–8.5 s.

**Fix.** Never restore from the HDD pool. A checkpoint must be read from the node's NVMe: in production that is the
profile image in containerd's store on the node's root filesystem, which the NVMe runs model (10.9–12.1 s cold,
under 30 s with 18 s to spare at ~300 MiB/s). To also remove the cold-read cost, read the RAM file once on the node
after each image pull (a node-level pre-read outside any Pod, so the page cache is not charged to a sandbox's 8 GiB
limit); restores then read from memory as the ARC-served runs did (5.0–8.5 s). The RAM file's allocated size sets
the cold cost: at ~300 MiB/s each GiB of captured guest RAM adds about 3.4 s (W1b's Windows 11 capture: 3.30 GiB
allocated; W1's: 4.34 GiB).

## 4. Bounded Go workload (step 4), both profiles

Each profile ran in a P1 passt Pod (D4 limits: 2 CPU request / 4 limit, 8 GiB, 16 GiB scratch emptyDir; guest
4 vCPU / 6144 MiB), restored fresh, probed (§2b), then given the workload with `workload.py`:
- win11-dev: `w1b-win11-dev-passt-194544-1`, job bgj_2b67ada2dcc5;
- win2025-dev: `w1b-win2025-dev-passt-214717-1`, job bgj_cc30a5983325.

Raw: `workloads/<pod>-*` (per-second CSV of the Pod cgroup's CPU usage, `memory.current` and the bytes allocated in
the scratch emptyDir; command logs; JSON with `cpu.stat` and `memory.events` before and after each command). Source:
W1's `git archive` of c9468d62 plus its 21 fixtures, sent over the agent's virtio-serial channel and SHA-256 checked.
Modules came from `proxy.golang.org` through passt (no offline cache), Go 1.26.11, `GOTOOLCHAIN=local`, Git Bash on
PATH, run from `C:\work\src\runner-go` one after another:

| Profile | Command | Exit | Elapsed, s | Peak CPU, cores (≥0.9 s intervals) | Mean CPU, cores | CFS periods throttled | Peak Pod memory (sampled), GiB | Peak scratch, GiB | memory.events (high/max/oom/oom_kill) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| win11-dev | `go build ./...` | 0 | 121.3 | 4.00 | 2.80 | 213 of 1,213 (1.3 s) | 6.49 | 1.25 | all 0 |
| win11-dev | `go vet ./...` | 0 | 36.7 | 3.99 | 3.05 | 57 of 367 (0.4 s) | 6.22 | 1.26 | all 0 |
| win11-dev | `go test -timeout 15m ./mountfs ./sandboxtar ./cmd/orbit-launcher` | 0 (ok 42.1 s / 3.0 s / 1.0 s) | 81.9 | 3.98 | 1.87 | 22 of 819 (0.1 s) | 6.11 | 1.19 | all 0 |
| win2025-dev | `go build ./...` | 0 | 356.7 | 4.02 | 1.60 | 195 of 3,568 (1.4 s) | 6.25 | 1.42 | all 0 |
| win2025-dev | `go vet ./...` | 0 | 28.9 | 4.00 | 3.02 | 55 of 289 (0.3 s) | 6.25 | 1.42 | all 0 |
| win2025-dev | `go test -timeout 15m ./mountfs ./sandboxtar ./cmd/orbit-launcher` | 0 (ok 42.6 s / 2.1 s / 1.6 s) | 78.7 | 3.98 | 2.44 | 22 of 787 (0.2 s) | 6.17 | 1.22 | all 0 |

**Peaks per Pod, whole life (restore, probe and workload)**:

| Profile | Pod `memory.peak` | Peak CPU | Peak scratch | OOM events |
| --- | ---: | ---: | ---: | ---: |
| win11-dev | 6.50 GiB of 8 GiB | 4.00 cores of 4 | 1.26 GiB of 16 GiB | 0 |
| win2025-dev | 6.25 GiB (6,711,365,632 bytes) of 8 GiB | 4.02 cores of 4 | 1.42 GiB (1,527,336,960 bytes) of 16 GiB | 0 |

- No test failed. All three packages passed on both profiles. In W1's whole-tree run on Windows 11, `mountfs` failed
  one timing assertion (`TestMountAtMostOnce/slow-read-does-not-pin-floor`: `wrong reply 1/18 to 850/10`) while the
  other packages' tests ran in parallel with it. Run on its own here, it passed in 42 s on both profiles.
- The Server build took 2.9 times as long as the Windows 11 build, but its peaks were the same:
  - Its first ~270 s ran at about 1.2 cores while scratch grew slowly (0.51 → 0.77 GiB); the modules were downloaded
    in this phase (`go: downloading …` in the log). The last ~60 s ran at 3–3.7 cores.
  - It used 570 core-seconds against Windows 11's 340.
  - No guest-side trace was taken, so the extra CPU time is not attributed to a process.
- The 4-core limit is reached by every command on both profiles. Throttling cost at most 1.4 s per command.
- Guest system drive when the workload started: 20.97 GB used and 46.51 GB free (Windows 11), 20.66 GB used and
  46.94 GB free (Server), on the 64 GiB virtual disks. Every guest write lands in the overlay in the Pod's scratch (§7).

## 5. Image sizes, node disk and the native containerd path

**Images.** `imagesize.sh` measured each restorable checkpoint directory: what a profile image carries under
`/opt/orbit/base` (job bgj_2b67ada2dcc5 for Windows 11 and bgj_cc30a5983325 for Server; logs
`imagesize-win11-dev.log` and `imagesize-win2025-dev.log`). Compressed sizes are the whole directory as one tar
layer (sorted, uid 10001), compressed with `gzip -1` (as W1 built its layers) and with `zstd -3`. "Unpacked" is
logical bytes: containerd's unpack writes the RAM file's holes as zeros (W1's native 32 MiB sparse-layer test).

| | win11-dev | win2025-dev |
| --- | ---: | ---: |
| Checkpoint | `ckpt-20261208T193926Z` | `ckpt-20261208T213550Z` |
| RAM file `clean.state`, logical / allocated | 6.04 / 3.29 GiB | 6.04 / 2.85 GiB |
| Base disk `original.qcow2` | 10.87 GiB | 12.37 GiB |
| Overlay at capture `disk.qcow2` | 0.33 GiB | 0.08 GiB |
| `vars.fd`, TPM state, `profile.json` | 0.5 MiB | 0.5 MiB |
| **Unpacked** (logical) | **17.24 GiB** (18,510,939,944 bytes) | **18.48 GiB** (19,846,408,807 bytes) |
| Allocated in the sparse source directory | 14.48 GiB | 15.28 GiB |
| **Compressed**, tar + `gzip -1` | **12.08 GiB** (12,966,545,394 bytes) | **13.40 GiB** (14,384,191,033 bytes) |
| Compressed, tar + `zstd -3` | 11.90 GiB (12,775,284,834 bytes) | 13.10 GiB (14,068,278,815 bytes) |
| Runtime image underneath (QEMU, passt, swtpm, OVMF; shared by both profiles) | 0.23 GiB unpacked (245,067,638 bytes) | the same image |

`zstd -3` is only 1.5–2.2 % smaller than `gzip -1`. On timing, `zstd -3 -T2` took 257 s (Windows 11) and 237 s
(Server), against single-threaded `gzip -1`'s 925 s and 545 s. Both ran at low CPU and I/O priority on a busy node.
W1's layers, from its own captures, came out at 14.24 GiB (Windows 11) and 13.35 GiB (Server) compressed, and 18.33
and 18.95 GiB apparent unpacked.

**Node disk** (`node-disk-final.log` at 22:14:54; `node-disk-190516.log` at 19:05:16 gives the same figures):
- containerd's root is `/var/lib/rancher/k3s/agent/containerd` (overlayfs snapshotter), on `/`: ext4 on the NVMe,
  `/dev/nvme0n1p2`.
- Capacity 1,005,441,241,088 bytes (936.39 GiB); available 170,549,112,832 bytes (158.84 GiB).
- **Kubelet-style use: 83.04 %.** At that time W1b's only files on `/` were the 0.23 GiB runtime image (in Docker
  and containerd) and about 11 MB of logs; its NVMe copies had been deleted after step 3.
- Kubelet: `imageGCHighThresholdPercent 85`, `imageGCLowThresholdPercent 80`, `evictionHard` `imagefs.available` and
  `nodefs.available` 5 %.
  - Headroom to 85 %: 18.38 GiB.
  - Headroom to 80 %: −28.44 GiB. The node is already past 80 % before any pull.
- containerd keeps the compressed blobs after unpacking: its content store holds 18.93 GB beside 33.97 GB of
  snapshots. A native pull therefore occupies the compressed and the unpacked bytes together.

**Native containerd pull and restore: not attempted.** Use is already above 80 %, so no pull fits under it.

| | win11-dev | win2025-dev |
| --- | ---: | ---: |
| Pull footprint (compressed blobs + unpacked snapshot) | 29.32 GiB (31,477,485,338 bytes) | 31.88 GiB (34,230,599,840 bytes) |
| Use after such a pull today | 86.17 % | 86.44 % |
| How far that is above 85 % (kubelet image GC would start deleting unused images on this production node) | 10.94 GiB | 13.50 GiB |
| **Space to free before the pull stays ≤ 80 %** (28.44 GiB to get back to 80 %, plus the footprint) | **57.76 GiB** (62,016,620,723 bytes) | **60.32 GiB** (64,769,735,225 bytes) |

- Add 0.23 GiB unpacked, plus its smaller compressed blobs, for the shared runtime layers if they are not already on
  the node.
- Both profiles side by side need 61.20 GiB of footprint, so 89.64 GiB must be freed.
- W1 estimated 32.30 GiB (Windows 11) and 32.03 GiB (Server), measured on its own captures.
- The native pull time and the fresh-Pod restore from containerd's store are left to W4, on the published digests.
- For the image-cache budget: one revision of one profile occupies 29.3–31.9 GiB on `/`. The plan's table
  estimated "~14–17 GiB per revision, ≤ 2 revisions → ~34 GiB", which counts unpacked bytes only.

## 6. Owner rules and teardown

**Owner rules, throughout W1b:**

| Rule | How it was kept |
| --- | --- |
| Scratch namespace only | Everything ran in `orbit-win-spike` (label `orbit.dev/spike: w1b`), whose `sandbox-egress` spec was copied byte for byte from the live one (sha256 3d52c0e1…, `ns-setup.log`). |
| At most one KVM slot; check Android sandboxes have room first | The namespace's ResourceQuota `w1-kvm-slot`, created with the namespace, capped `requests.devices.kubevirt.io/kvm` at 1. `w1b_gate.py` (W1's rule) ran before every QEMU Pod; `run.py` and `bake.sh` call it. It let a Pod start only while no other Pod held one of the node's 2 KVM devices, while the CPU, memory and ephemeral storage left afterwards still fitted one Android Pod (2 CPU, 8Gi, 2Gi), and while all four runners were Ready. Step 2a's three short KVM test Pods ran without QEMU, for seconds each, after a room check: `kubectl describe node` in bgj_4b4ef623f9b9, `kvm-room.sh` in bgj_5f9c46dace76. |
| Never restart k3s | `NRestarts=0`; process start 2 December 15:55:44 UTC, unchanged. |
| Never touch `orbit-cloud-sandboxes`, its quota or webhooks | Only reads: its `sandbox-egress` spec (`live-sandbox-egress-spec.json`) and its events. |
| Don't disturb the four Cloud runners | The same four Pods (UIDs a6090a7a, e8ade5eb, 27ecbb65, 657f97b6), Ready with 0 restarts, at W1b's start (18:23:51), at 20:22:55, and before and after teardown (22:22:59 and 22:23:18). |

**Teardown** (job bgj_529620065562, `teardown.sh` → `teardown.log`), 22:22:59–22:23:31:
1. No W1b Pod was left running; each chain had deleted its own. The namespace held only `sandbox-egress`, the quota
   and `kube-root-ca.crt`.
2. **Node profiles removed.** The `orbit-win-passt` AppArmor profile was unloaded (0 loaded), and
   `/var/lib/kubelet/seccomp`, which W1b had created, was deleted. A P1 Pod (no KVM, `/usr/bin/true`) then stayed
   Pending with `CreateContainerError: failed to get container spec opts: failed to generate apparmor spec opts:
   apparmor profile not found orbit-win-passt`. The Pod was deleted.
3. **Namespace deleted.** Before deletion it held 0 Pods, 0 PVCs and 0 Secrets. Afterwards it is absent, and 0 Pods
   carry `orbit.dev/spike=w1b` anywhere.
4. **Spike registry removed.** `orbit-win-spike-registry` (127.0.0.1:5055) was stopped and removed, with its storage.
   The `registry:2` image, on the node since 2022, was kept.
5. **Runtime image removed.**
   - CRI and Docker references: 0 left; Docker image c69dfe609bd1 deleted.
   - W1b's build of it was a full cache hit on W1's build cache, so W1b added no build-cache records.
6. **Data removed.**
   - The ZFS dataset `data/orbit-win-spike-w1b-zfscold` and `/var/lib/orbit-win-spike-w1b` (the cold copies).
   - `/data/orbit-win-spike/w1b` (both checkpoints and bases).
   - Both profiles' bake outputs: `disk.qcow2`, `vars.fd`, `tpm`, `cfg`, `cfg.iso`.
   - The three ISOs that W1b fetched again.
   - `/tmp/w1b-live-egress.json` was moved into the raw logs.
7. **Verified.**
   - The four runners are unchanged (`runners unchanged across teardown: True`), and k3s `NRestarts=0`.
   - The AppArmor profile is not loaded and the seccomp file is absent.
   - No `orbit-win` ZFS dataset and no `w1b` entry in `/tmp`.
   - `/` is at 83 % (170,392,846,336 bytes available) and `/data` at 86 %.
   - The node showed 1 KVM device allocated at 22:23:18. That was the Android canary
     `sandbox-android-canary-571d8346…`, started at 22:23:03 in `orbit-cloud-sandboxes`; the count was 0
     afterwards.

What remains under `/data/orbit-win-spike` is 897,856,733 bytes, all W1's scaffolding as W1 left it: scripts,
the source tarball, the toolchain, WIM files and empty directories. It also holds the two `bake/<profile>/profile.json`
files (123 and 127 bytes). W1 left those, W1b's bake rewrote them, and W1's teardown keeps them too.

## 7. Recommendations: go/no-go

**Sizing: GO** for 2 CPU request / 4 CPU limit, 8 GiB, 16 GiB scratch and a 4 vCPU / 6 GiB guest. Scratch carries
one condition.

| Proposed | Measured (W1b; W1 for comparison) | Verdict |
| --- | --- | --- |
| CPU: 2 request / 4 limit | Every build, vet and test command peaked at 3.98–4.02 cores on both profiles, with means of 1.60–3.05. CFS throttling cost 0.1–1.4 s per command. | **GO.** Builds are CPU-bound at the limit, so the limit sets their speed, and the guest's 4 vCPUs can use all of it. Bursts above the 2-core request use the node's spare CPU. |
| Memory: 8 GiB | Pod `memory.peak` over the whole Pod life: 6.50 GiB (Windows 11) and 6.25 GiB (Server); W1: 6.87 GiB. `memory.events` high/max/oom/oom_kill all 0. During an NVMe restore the Pod held 4.73 GiB, 1.93 GiB of it page cache. | **GO.** Headroom is 1.50 GiB (Windows 11) and 1.75 GiB (Server), and 1.13 GiB at W1's peak, over the 6 GiB guest plus QEMU, passt and swtpm. Page cache from the files the Pod reads is charged to it but is reclaimable. |
| Scratch: 16 GiB emptyDir | Peak 1.26 GiB (Windows 11) and 1.42 GiB (Server); W1: 2.34 GiB. | **GO, with D3's guest-disk cap.** The overlay grows with every guest write. The guests' C: drives had 46.5–46.9 GB free on 64 GiB virtual disks, so a guest could write past 16 GiB and get its Pod evicted. Cap the guest-visible free space (D3's 12 GiB) so the overlay cannot outgrow the emptyDir. |
| Guest: 4 vCPU / 6 GiB | Both profiles completed `go build`, `go vet` and the 3-package `go test` (W1: `npm ci` too) at 4 vCPU / 6144 MiB. | **GO.** |
| Fresh-Pod restore < 30 s | From ARC or NVMe: 4.7–12.1 s (10 runs). Cold NVMe copies: 10.9–12.1 s. Cold copies on the HDD pool: 38.6 and 40.3 s (W1: 66.5 s). | **GO when the checkpoint is read from NVMe** (containerd's store on `/`). Never stage checkpoints on the `data` pool. A node-level pre-read after each pull would let restores read from memory, as the ARC-served runs did (5.0–8.5 s). |

**Network backend: GO for passt in the P1 Pod.**
- **Pod spec:** D4 plus the vm container's `seccompProfile {type: Localhost, localhostProfile:
  profiles/orbit-win-passt.json}` and `appArmorProfile {type: Localhost, localhostProfile: orbit-win-passt}`.
- **Flags:** `passt -f -q -4 --socket <run>/passt.sock -a 10.0.2.15 -n 24 -g 10.0.2.2 --no-map-gw -t none -u none
  --no-dhcpv6 --no-ndp --no-ra`, with QEMU `-netdev stream,…,addr.type=unix,addr.path=<run>/passt.sock` (§2c).
- **Node provisioning:** install both profiles on every Windows node, with the AppArmor profile loaded at boot.
  Admission allows exactly these two Localhost names.
- **Canary rule:** fail on any TCP LISTEN socket and on any unconnected UDP socket. Allow connected UDP sockets,
  which are passt's per-flow sockets.
- **Upgrades:** re-check the profiles whenever passt is upgraded. They allow exactly this version's isolation
  sequence. A passt that needs more fails closed: it exits, and the sandbox has no network.
- **`hostUsers: false`: no-go.** It does not unblock passt and it breaks `/dev/kvm`.

**slirp (D4 unchanged): fallback only**, if the admission template cannot carry Localhost profiles.
- It gives the same egress result, and the ingress policy keeps other Pods out.
- Its unconnected NAT sockets accept datagrams from the guest through `10.0.2.2` and from any local source, and
  inject them into the guest (§2b).
- So it does not meet "nothing in the outer Pod is guest-reachable". It also fails the revised canary rule whenever
  the guest has a UDP flow.

**Native image path on .3: NO-GO until disk is freed.**
- `/` is at 83.04 %, already past the 80 % line.
- One profile's pull holds 29.3–31.9 GiB: compressed blobs plus the unpacked snapshot.
- Free 57.76 GiB (Windows 11) or 60.32 GiB (Server) before a pull stays at or under 80 %. W4 measures the pull and
  the native restore on the published digests.
- The image-cache budget should count both compressed and unpacked bytes per profile and revision.

**Not established by W1b:**
- the native containerd pull time and the restore from containerd's store (left to W4, with the space needed
  above);
- the process behind the Server build's extra 230 core-seconds (no guest-side trace);
- the second-Pod and reflection tests on the Server profile. They ran on Windows 11 for both backends, and the
  Server Pod's network spec is identical.
