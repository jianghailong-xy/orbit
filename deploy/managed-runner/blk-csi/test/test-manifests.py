#!/usr/bin/env python3
"""Apply this directory to a real k3s and use it: the dry run, who may write what, the node setup, the storage plugin
starting and stopping a daemon on Ceph, the KVM slots, the image's pin and the runners' NetworkPolicy.

    test-manifests.py PLUGIN_IMAGE [WORK]    (default WORK=/mnt/tmp/orbit-blk-csi-test)

PLUGIN_IMAGE is built from ../Dockerfile and is in the local Docker. As root on a host with KVM, docker,
qemu-system-x86_64, genisoimage and ssh, with 6 GB of memory and 15 GB of disk free. The node is a throwaway Debian 13
VM with a one-node k3s and a one-OSD Ceph 20 in memory, so nothing of the host's or of any cluster it belongs to is
touched. It goes when the test ends (KEEP_NODE=1 leaves it for the next run). No VM runner boots here: that is
../../vm-image/test/test-launcher.py's. Exit 0 only if every check passes.
"""
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ON_NODE = Path("/var/lib/orbit-blk-csi-test")  # exists nowhere but on the test's node
NODE, RUNNERS, SANDBOXES, SYSTEM = "vm-node.1", "orbit-cloud", "orbit-cloud-sandboxes", "orbit-blk-system"
PLUGIN, MANAGER = f"system:serviceaccount:{SYSTEM}:orbit-blk-csi", f"system:serviceaccount:{RUNNERS}:orbit-runner-manager"
RUNNER = "3f8b2c7e-5b1e-4c1a-9d1e-000000000042"
UNIT = f"orbit-blk-{RUNNER}.service"
failures = 0


def sh(*args, ok=True, **kwargs):
    done = subprocess.run([str(a) for a in args], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, **kwargs)
    if ok and done.returncode:
        raise RuntimeError(f"{args}: {done.returncode}: {done.stdout[-2000:]}")
    return done.stdout


def kubectl(*args, **kwargs):
    return sh("kubectl", *args, **kwargs)


def apply(*objects):
    return kubectl("apply", "-f", "-", input=json.dumps({"apiVersion": "v1", "kind": "List", "items": objects}))


def get(*args):
    return json.loads(kubectl("get", *args, "-o", "json"))


def until(what, ready, seconds=90):
    deadline = time.time() + seconds
    while True:
        try:
            if value := ready():
                return value
            why = "not yet"
        except (RuntimeError, KeyError, IndexError, TypeError) as error:
            why = str(error)
        if time.time() > deadline:
            raise RuntimeError(f"{what}: {why}")
        time.sleep(0.5)


def check(what, ok, said=""):
    global failures
    failures += not ok
    print(("PASS: " if ok else "FAIL: ") + what + ("" if ok else f"\n    {said}"), flush=True)


def render(*files):
    return sh(ON_NODE / "blk-csi/render.sh", ON_NODE / "config.env", *files)


# --- Ceph, in a Pod on the node's network

CEPH = r"""
set -e
fsid=$(uuidgen); mkdir -p /etc/ceph /var/lib/ceph/mon/ceph-a /var/lib/ceph/osd/ceph-0
cat > /etc/ceph/ceph.conf <<END
[global]
fsid = $fsid
mon initial members = a
mon host = [v2:$IP:3300,v1:$IP:6789]
public addr = $IP
osd pool default size = 1
osd pool default min size = 1
osd crush chooseleaf type = 0
mon allow pool size one = true
osd objectstore = memstore
memstore device bytes = 1073741824
osd class load list = *
osd class default list = *
ms bind port max = 7568
END
ceph-authtool --create-keyring /tmp/mon.key --gen-key -n mon. --cap mon 'allow *'
ceph-authtool --create-keyring /etc/ceph/ceph.client.admin.keyring --gen-key -n client.admin --cap mon 'allow *' --cap osd 'allow *' --cap mgr 'allow *'
ceph-authtool /tmp/mon.key --import-keyring /etc/ceph/ceph.client.admin.keyring
monmaptool --create --addv a "[v2:$IP:3300,v1:$IP:6789]" --fsid $fsid /tmp/monmap
ceph-mon --mkfs -i a --monmap /tmp/monmap --keyring /tmp/mon.key --setuser root --setgroup root
ceph-mon -i a --setuser root --setgroup root
ceph osd create
ceph auth get-or-create osd.0 mon 'allow profile osd' osd 'allow *' -o /var/lib/ceph/osd/ceph-0/keyring
ceph-osd -i 0 --mkfs --setuser root --setgroup root
ceph osd crush add osd.0 1 root=default host=node
ceph-osd -i 0 --setuser root --setgroup root
ceph osd pool create kubernetes 8
ceph osd pool application enable kubernetes rbd
rbd create kubernetes/csi-vol-test --size 1G --image-feature layering,exclusive-lock
# The kind of key Debian 13's own librbd refuses.
ceph-authtool -C /tmp/blk.key --gen-key --key-type aes256k -n client.orbit-blk --cap mon 'profile rbd' --cap osd 'profile rbd pool=kubernetes namespace=""'
ceph auth import -i /tmp/blk.key
touch /tmp/ready; exec sleep infinity
"""


def start_ceph(address):
    apply({"apiVersion": "v1", "kind": "Pod", "metadata": {"name": "ceph", "namespace": "kube-system"}, "spec": {
        "hostNetwork": True, "terminationGracePeriodSeconds": 0, "tolerations": [{"operator": "Exists"}], "containers": [{
            "name": "ceph", "image": "orbit-blk-csi:test", "imagePullPolicy": "Never", "command": ["bash", "-c", CEPH],
            "env": [{"name": "IP", "value": address}], "securityContext": {"privileged": True}}]}})


def ceph(*args, **kwargs):
    return kubectl("-n", "kube-system", "exec", "ceph", "--", *args, **kwargs)


# --- the checks

def dry_run():
    before = kubectl("get", "daemonsets,networkpolicies,serviceaccounts,roles,rolebindings,resourcequotas", "-A", "-o", "name")
    manifests = render()
    said = kubectl("apply", "--dry-run=server", "-f", "-", input=manifests)
    print(said, end="")
    lines = said.strip().splitlines()
    check(f"the server-side dry run took all {len(lines)} objects", len(lines) == manifests.count("\nkind: ") and all(line.endswith("(server dry run)") for line in lines))
    after = kubectl("get", "daemonsets,networkpolicies,serviceaccounts,roles,rolebindings,resourcequotas", "-A", "-o", "name")
    check("and made none of them", before == after)


def rbac():
    """Every verb on ConfigMaps, in every namespace there is, for both identities."""
    verbs = ["get", "list", "watch", "create", "update", "patch", "delete", "deletecollection"]
    for who, name, want in ((PLUGIN, "the plugin", ["get", "list", "create", "update", "delete"]), (MANAGER, "the manager", ["get"])):
        allowed = {}
        for namespace in [n["metadata"]["name"] for n in get("namespaces")["items"]]:
            allowed[namespace] = [v for v in verbs if kubectl("auth", "can-i", v, "configmaps", "-n", namespace, "--as", who, ok=False).strip() == "yes"]
        print(f"{name}, configmaps: {json.dumps(allowed)}")
        check(f"{name} may {', '.join(want)} ConfigMaps in {SYSTEM} and has no verb on them anywhere else",
              allowed.pop(SYSTEM) == want and not any(allowed.values()))
    for who, verb, what, namespace, want in (
            (PLUGIN, "get", "pods", RUNNERS, "yes"), (PLUGIN, "get", "persistentvolumeclaims", RUNNERS, "yes"), (PLUGIN, "get", "persistentvolumes", None, "yes"),
            (PLUGIN, "get", "nodes", None, "yes"), (PLUGIN, "get", "secrets", RUNNERS, "no"), (PLUGIN, "get", "secrets", SYSTEM, "no"),
            (PLUGIN, "create", "pods", RUNNERS, "no"), (PLUGIN, "patch", "nodes", None, "no"), (PLUGIN, "get", "pods", "kube-system", "no"),
            (MANAGER, "list", "events", RUNNERS, "yes"), (MANAGER, "create", "events", RUNNERS, "no"), (MANAGER, "list", "events", SYSTEM, "no"),
            (MANAGER, "get", "secrets", SYSTEM, "no"), (MANAGER, "create", "pods", SYSTEM, "no")):
        said = kubectl("auth", "can-i", verb, what, *(["-n", namespace] if namespace else ["-A"]), "--as", who, ok=False).strip().splitlines()[-1]
        check(f"{who.split(':')[-1]} {verb} {what} in {namespace or 'the cluster'}: {want}", said == want, said)


def token(node):
    """A token as a plugin Pod on that node has it. No kubelet runs the Pod."""
    if node != NODE:
        apply({"apiVersion": "v1", "kind": "Node", "metadata": {"name": node}})
    pod = f"token-{node.replace('.', '-dot-')}"
    apply({"apiVersion": "v1", "kind": "Pod", "metadata": {"name": pod, "namespace": SYSTEM}, "spec": {
        "serviceAccountName": "orbit-blk-csi", "nodeName": node, "containers": [{"name": "x", "image": "orbit-blk-csi:test", "imagePullPolicy": "Never", "command": ["sleep", "infinity"]}]}})
    return kubectl("-n", SYSTEM, "create", "token", "orbit-blk-csi", "--bound-object-kind=Pod", f"--bound-object-name={pod}").strip()


def admission():
    """The plugin's own records (src/blk-csi/testdata), sent with the token of each of two nodes."""
    server = "https://127.0.0.1:6443"
    base = f"/api/v1/namespaces/{SYSTEM}/configmaps"
    fixtures = {p.stem.removeprefix("record-"): p.read_text() for p in (ON_NODE / "testdata").glob("*.json")}
    mine, other = token(NODE), token("vm-node-1")  # what an unescaped dot in the policy's pattern would let through
    unbound = kubectl("-n", SYSTEM, "create", "token", "orbit-blk-csi").strip()

    def ask(method, bearer, name="", data=None, immutable=False):
        body = {"apiVersion": "v1", "kind": "ConfigMap", "metadata": {"name": f"blk-{RUNNER}-4"}, "data": data, "immutable": immutable} if data else None
        said = sh("curl", "-sk", "-X", method, "-H", f"Authorization: Bearer {bearer}", "-H", "Content-Type: application/json",
                  *(["-d", json.dumps(body)] if body else []), "-w", "\n%{http_code}", f"{server}{base}{name}")
        return int(said.rsplit("\n", 1)[1]), said

    def expect(what, code, answer):
        ours = "orbit-blk-records" in answer[1]
        check(f"{what}: {code}{' by the policy' if code == 403 else ''}", answer[0] == code and (code != 403 or ours), answer[1][:600])

    record = f"/blk-{RUNNER}-4"
    daemon = lambda name: {"daemon.json": fixtures[name]}
    running = fixtures["running"]
    node_part = '"node":{"name":"vm-node.1",'
    assert node_part in running
    expect("another node's plugin creates this node's record", 403, ask("POST", other, data=daemon("reserved")))
    expect("a token bound to no node", 403, ask("POST", unbound, data=daemon("reserved")))
    expect("a second key beside the record", 403, ask("POST", mine, data=daemon("reserved") | {"x": "y"}))
    expect("this node's record with nothing else wrong, sent as text that is no record", 403, ask("POST", mine, data={"daemon.json": "{}"}))
    for what, forged in {
        "a second node key, which JSON.parse would take": running.replace(node_part, node_part.replace("vm-node.1", "vm-node-1") + '"uid":"x"},' + node_part),
        "the same key, escaped": running.replace('"pvcUid"', '"\\u006eode":{"name":"vm-node.1","uid":"x"},"pvcUid"').replace(node_part, node_part.replace("vm-node.1", "vm-node-1")),
        "a second start part": running[:-1].replace(node_part, node_part.replace("vm-node.1", "vm-node-1")) + "," + running[running.index('"start"'):running.index(',"stop"')] + "}",
    }.items():
        assert json.loads(forged)["start"]["node"]["name"] == NODE
        expect(f"another node's plugin forges this node's record with {what}", 403, ask("POST", other, data={"daemon.json": forged}))
    expect("this node's plugin creates its record", 201, ask("POST", mine, data=daemon("reserved")))
    expect("another node's plugin says it has stopped", 403, ask("PUT", other, record, daemon("stopped"), True))
    expect("another node's plugin takes it over", 403, ask("PUT", other, record, {"daemon.json": running.replace("vm-node.1", "vm-node-1")}))
    expect("another node's plugin deletes it", 403, ask("DELETE", other, record))
    for name in ("starting", "opening", "running", "incomplete", "notstopped", "stopped-before-open", "stopped-opening"):
        expect(f"this node's plugin writes it {name}", 200, ask("PUT", mine, record, daemon(name)))
    expect("this node's plugin writes it stopped, for good", 200, ask("PUT", mine, record, daemon("stopped"), True))
    expect("another node's plugin prunes the final record", 200, ask("DELETE", other, record))
    expect("the plugin deletes a ConfigMap that is no record", 403, ask("DELETE", mine, "/kube-root-ca.crt"))
    manager = kubectl("-n", RUNNERS, "create", "token", "orbit-runner-manager").strip()
    expect("this node's plugin creates a record again", 201, ask("POST", mine, data=daemon("running")))
    check("the manager reads it", ask("GET", manager, record)[0] == 200)
    for method, data in (("PUT", daemon("stopped")), ("DELETE", None)):
        check(f"the manager's {method} of it is refused by RBAC", ask(method, manager, record, data)[0] == 403)
    kubectl("-n", SYSTEM, "delete", "configmap", f"blk-{RUNNER}-4")
    kubectl("-n", SYSTEM, "delete", "pods", "--all", "--force", "--grace-period=0")
    kubectl("delete", "node", "vm-node-1")


def node_setup(key):
    setup = ON_NODE / "blk-csi/node/node-setup.sh"
    path = Path("/etc/orbit-blk/ceph-key")
    path.touch(0o600)
    path.write_text(key)
    said = sh(setup, "check", ON_NODE / "config.env", ok=False)
    print(said, end="")
    check("node-setup.sh check passes, with a Ceph key of the new type", "FAIL" not in said and said.count("ok  ") == 9, said)
    dropin = Path("/etc/systemd/system/orbit-blk-.service.d/ceph-client.conf")
    kept = dropin.read_text()
    dropin.unlink()
    sh("systemctl", "daemon-reload")
    said = sh(setup, "check", ON_NODE / "config.env", ok=False)
    check("and fails with Debian 13's own librbd: " + said.strip().splitlines()[-1][-40:], "FAIL  a storage daemon reaches" in said and "Invalid argument" in said, said)
    dropin.write_text(kept)
    sh("systemctl", "daemon-reload")


def daemonsets():
    def ready(namespace, name):
        status = get("-n", namespace, "daemonset", name)["status"]
        return status["desiredNumberScheduled"] == 1 and status.get("numberReady") == 1
    for namespace, name in ((SYSTEM, "orbit-blk-csi"), (SYSTEM, "orbit-vm-image-pin"), ("kube-system", "orbit-vm-kvm-device-plugin")):
        try:
            until(name, lambda: ready(namespace, name), 120)
            check(f"{name} runs on the node, past its taint", True)
        except RuntimeError as error:
            check(f"{name} runs on the node, past its taint", False, f"{error}\n{kubectl('-n', namespace, 'describe', 'pods')[-3000:]}")
    drivers = until("the driver's registration", lambda: [d["name"] for d in get("csinode", NODE)["spec"]["drivers"] or []])
    check(f"the kubelet has the driver: {drivers}", drivers == ["blk.orbit.dev"])
    until("the KVM slots", lambda: get("node", NODE)["status"]["allocatable"].get("devices.kubevirt.io/kvm") == "5")  # 0 while a plugin comes back
    check("the node offers 5 KVM slots, 3 for VM runners and 2 for sandboxes", True)

    def sandbox(name, count):
        return {"apiVersion": "v1", "kind": "Pod", "metadata": {"name": name, "namespace": SANDBOXES}, "spec": {"containers": [{
            "name": "x", "image": "none.invalid/none", "resources": {"limits": {"devices.kubevirt.io/kvm": count}}}]}}
    apply(sandbox("two", "2"))
    said = kubectl("apply", "-f", "-", ok=False, input=json.dumps(sandbox("third", "1")))
    check("the sandboxes' third slot is refused by their quota, not taken from the runners", "exceeded quota: sandbox-kvm" in said, said)
    kubectl("-n", SANDBOXES, "delete", "pods", "--all", "--force", "--grace-period=0")


def image_kept():
    """The kubelet collects images no container uses. crictl says which those are the same way."""
    said = sh("crictl", "ps", "-o", "json")
    used = {c["image"]["image"] for c in json.loads(said[said.index("{"):])["containers"] if c["metadata"]["name"] == "pin"}
    check(f"with no runner awake a container still uses the VM image: {used}", len(used) == 1)


def runner_pod(generation, uid):
    annotations = {"orbit.dev/runner-id": RUNNER, "orbit.dev/generation": str(generation), "orbit.dev/pvc-uid": uid}
    return {"apiVersion": "v1", "kind": "Pod", "metadata": {"name": f"mr-{RUNNER}", "namespace": RUNNERS, "annotations": annotations}, "spec": {
        "nodeSelector": {"orbit.dev/vm-runner": "true"}, "tolerations": [{"key": "orbit.dev/vm-runner", "operator": "Equal", "value": "true", "effect": "NoSchedule"}],
        "restartPolicy": "Never", "terminationGracePeriodSeconds": 1, "automountServiceAccountToken": False,
        "securityContext": {"runAsNonRoot": True, "runAsUser": 10001, "runAsGroup": 10001},
        "containers": [{"name": "vmm", "image": "orbit-blk-csi:test", "imagePullPolicy": "Never", "command": ["sleep", "infinity"],
                        "securityContext": {"allowPrivilegeEscalation": False, "capabilities": {"drop": ["ALL"]}},
                        "volumeMounts": [{"name": "blk", "mountPath": "/run/orbit-blk", "readOnly": True}]}],
        "volumes": [{"name": "blk", "csi": {"driver": "blk.orbit.dev", "readOnly": True, "volumeAttributes": {
            "runner": RUNNER, "generation": str(generation), "pvcUid": uid, "claim": f"mr-data-{RUNNER}"}}}]}}


def record(generation):
    configmap = get("-n", SYSTEM, "configmap", f"blk-{RUNNER}-{generation}")
    return json.loads(configmap["data"]["daemon.json"]) | {"immutable": configmap.get("immutable", False)}


def volume(address):
    claim, size = f"mr-data-{RUNNER}", {"storage": "1Gi"}
    apply({"apiVersion": "v1", "kind": "PersistentVolume", "metadata": {"name": "test"}, "spec": {
        "capacity": size, "accessModes": ["ReadWriteOnce"], "persistentVolumeReclaimPolicy": "Retain", "storageClassName": "test", "claimRef": {"namespace": RUNNERS, "name": claim},
        "csi": {"driver": "rbd.csi.ceph.com", "volumeHandle": "handle", "volumeAttributes": {"clusterID": "lab", "pool": "kubernetes", "imageName": "csi-vol-test"}}}},
        {"apiVersion": "v1", "kind": "PersistentVolumeClaim", "metadata": {"name": claim, "namespace": RUNNERS, "annotations": {"orbit.dev/runner-id": RUNNER}},
         "spec": {"accessModes": ["ReadWriteOnce"], "storageClassName": "test", "volumeName": "test", "resources": {"requests": size}}})
    uid = until("the claim is bound", lambda: (c := get("-n", RUNNERS, "pvc", claim))["status"].get("phase") == "Bound" and c["metadata"]["uid"])
    pod = ("-n", RUNNERS, "pod", f"mr-{RUNNER}")

    def running():
        return until("the Pod runs", lambda: get(*pod)["status"]["phase"] == "Running", 60)

    def plugin_said():
        return kubectl("-n", SYSTEM, "logs", "daemonset/orbit-blk-csi", "-c", "plugin", ok=False) + kubectl("-n", RUNNERS, "describe", "pod", ok=False)[-2500:]

    def in_pod(script):
        return kubectl("-n", RUNNERS, "exec", f"mr-{RUNNER}", "--", "bash", "-c", script, ok=False).strip()

    apply(runner_pod(1, uid))
    try:
        running()
    except RuntimeError as error:
        return check("the plugin publishes a volume", False, f"{error}\n{plugin_said()}")
    said = in_pod("python3 -c \"import socket; s=socket.socket(socket.AF_UNIX); s.connect('/run/orbit-blk/blk.sock'); print('connected')\"; ls /run/orbit-blk; touch /run/orbit-blk/x")
    check("a Pod connects to the socket as uid 10001, and can neither list its directory nor write there",
          said.startswith("connected") and "Permission denied" in said and "Read-only" in said, said)
    held = os.listdir(f"/var/lib/orbit-blk/{RUNNER}/1")
    check(f"the directory holds the socket and nothing else: {held}", held == ["blk.sock"])
    started = record(1)["start"]["daemon"]
    maps = Path(f"/proc/{started['pid']}/maps").read_text()
    check("the storage daemon runs with the Ceph client of node-setup.sh", "/usr/local/lib/orbit-blk/ceph-20.2.5/librbd.so.1" in maps and "x86_64-linux-gnu/librbd" not in maps)
    check("and is the image's one watcher", started["watcher"]["address"] in ceph("rbd", "status", "kubernetes/csi-vol-test"))
    check("the host maps and mounts nothing of the volume", not sh("sh", "-c", "ls /sys/bus/rbd/devices 2>/dev/null; lsblk -rno NAME | grep -E '^(rbd|nbd)[0-9]+$' || true").strip())

    kubectl("-n", SYSTEM, "delete", "pod", "-l", "app.kubernetes.io/name=orbit-blk-csi")
    kubectl("-n", SYSTEM, "rollout", "status", "daemonset/orbit-blk-csi", "--timeout=90s")
    check("a new plugin Pod leaves the storage daemon as it was", sh("systemctl", "show", "--value", "-p", "InvocationID", UNIT).strip() == started["invocationId"])

    # The runners' policy, as ../../network/README.md renders it.
    probe = f"for t in {address}/3300 {address}/6443; do timeout 3 bash -c \"exec 3<>/dev/tcp/$t\" 2>/dev/null && echo open || echo refused; done"
    check("without the runners' policy the VM runner's Pod reaches Ceph and the API server", in_pod(probe).split() == ["open"] * 2, in_pod(probe))
    policy = sh("jq", "--arg", "namespace", RUNNERS, "--argjson", "blocked", '["203.0.113.7/32"]',
                '.metadata.namespace = $namespace | .spec.egress[1].to[0].ipBlock.except |= (map(select(. != "__RUNNER_BLOCKED_CIDRS__")) + $blocked)',
                ON_NODE / "runner-egress.template.json")
    kubectl("apply", "-f", "-", input=policy)
    try:
        until("the policy", lambda: in_pod(probe).split() == ["refused"] * 2, 30)
        check("with it, the same Pod reaches neither", True)
    except RuntimeError as error:
        check("with it, the same Pod reaches neither", False, error)
    dns = in_pod("python3 -c \"import socket; print(socket.gethostbyname('kubernetes.default.svc.cluster.local'))\"")
    check("and still resolves names", dns == "10.43.0.1", dns)

    # Another client holds the image: the record names it and waits. rbd watch ends when its input does.
    holder = subprocess.Popen(["kubectl", "-n", "kube-system", "exec", "ceph", "--", "bash", "-c", "sleep 300 | rbd watch kubernetes/csi-vol-test"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    until("a second watcher", lambda: ceph("rbd", "status", "kubernetes/csi-vol-test").count("watcher=") == 2)
    kubectl("-n", RUNNERS, "delete", "pod", f"mr-{RUNNER}", "--wait=false")
    stop = until("a judgement", lambda: record(1)["stop"], 60)
    print("the waiting record's holders:", json.dumps(stop.get("holders")))
    check("a stop with the image still held is NOT_STOPPED and names the holder", stop["verdict"] == "NOT_STOPPED" and any("ceph watcher" in h for h in stop["holders"]))
    ceph("pkill", "-f", "rbd watch|sleep 300")
    holder.wait()
    final = until("a final record", lambda: (r := record(1))["stop"]["verdict"] == "STOPPED" and r, 90)
    check("once it lets go the record is STOPPED and immutable", final["immutable"])
    until("the Pod is gone", lambda: not kubectl("-n", RUNNERS, "get", "pods", "-o", "name"))

    apply(runner_pod(2, uid))
    running()
    until("the pruning", lambda: f"blk-{RUNNER}-1" not in kubectl("-n", SYSTEM, "get", "configmaps", "-o", "name"), 20)
    check("the next generation runs, and its start removed the earlier record", record(2)["stop"] is None)
    kubectl("-n", RUNNERS, "delete", "pod", f"mr-{RUNNER}", "--wait=false")
    until("a final record", lambda: record(2)["stop"]["verdict"] == "STOPPED", 60)
    check("a plain stop ends STOPPED", True)


def remove():
    until("no Pod left", lambda: not kubectl("-n", RUNNERS, "get", "pods", "-o", "name"))
    kubectl("delete", "--ignore-not-found", "-f", "-", input=render())
    said = sh(ON_NODE / "blk-csi/node/node-setup.sh", "remove", ok=False)
    left = [p for p in ("/etc/orbit-blk", "/var/lib/orbit-blk", "/usr/local/lib/orbit-blk", "/etc/apparmor.d/orbit-win-passt") if os.path.exists(p)]
    check("the runbook's removal leaves nothing", not left and SYSTEM not in kubectl("get", "namespaces", "-o", "name"), f"{left} {said}")


def on_node():
    address = get("node", NODE)["status"]["addresses"][0]["address"]
    config = (ON_NODE / "blk-csi/config.example.env").read_text()
    for key, value in {"BLK_CSI_IMAGE": "orbit-blk-csi:test", "VM_IMAGE": "orbit-blk-csi:test", "KVM_DEVICE_PLUGIN_IMAGE": "device-plugin:test", "VM_RUNNER_KVM_SLOTS": "3",
                       "CEPH_CLUSTER_ID": "lab", "RBD_POOL": "kubernetes", "CEPH_MONITORS": address, "CEPH_OSDS": address, "KUBE_APISERVER_ADDRESS": address}.items():
        config = "\n".join(f"{key}={value}" if line.startswith(key + "=") else line for line in config.splitlines()) + "\n"
    (ON_NODE / "config.env").write_text(config)
    kubectl("label", "--overwrite", "node", NODE, "orbit.dev/vm-runner=true")
    until("the cluster's DNS", lambda: get("-n", "kube-system", "deployment", "coredns")["status"].get("readyReplicas"))  # it has no toleration
    kubectl("taint", "--overwrite", "node", NODE, "orbit.dev/vm-runner=true:NoSchedule")
    apply(*({"apiVersion": "v1", "kind": "Namespace", "metadata": {"name": n}} for n in (RUNNERS, SANDBOXES)))
    apply({"apiVersion": "v1", "kind": "ServiceAccount", "metadata": {"name": "orbit-runner-manager", "namespace": RUNNERS}})
    print(f"node: Linux {os.uname().release}, {sh('k3s', '--version').splitlines()[0]}", flush=True)
    start_ceph(address)
    kubectl("apply", "-f", "-", input=render("namespace.yaml"))  # a dry run makes no namespace for the rest to go in
    dry_run()
    kubectl("apply", "-f", "-", input=render("rbac.yaml", "admission-policy.yaml"))
    rbac()
    time.sleep(5)  # the API server takes a new policy a moment after it answers
    admission()
    until("Ceph", lambda: ceph("ls", "/tmp/ready"), 90)
    node_setup(ceph("ceph", "auth", "print-key", "client.orbit-blk").strip())
    kubectl("apply", "-f", "-", input=render())
    daemonsets()
    image_kept()
    volume(address)
    remove()
    print("every check passed" if not failures else f"{failures} checks FAILED", flush=True)
    return failures > 0


def on_host(image, work):
    spec = importlib.util.spec_from_file_location("launcher", HERE.parents[1] / "vm-image/test/test-launcher.py")
    launcher = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(launcher)
    work.mkdir(parents=True, exist_ok=True)
    cached = Path("/mnt/tmp/orbit-vm-launcher-test") / Path(launcher.NODE_IMAGE).name
    if cached.exists() and not (work / cached.name).exists():
        (work / cached.name).symlink_to(cached)
    started = time.time()
    try:
        ssh = launcher.start_node(work, cpus=4, memory="6G")
        here = work / "for-the-node"
        shutil.rmtree(here, ignore_errors=True)
        here.mkdir()
        repo = HERE.parents[3]
        sh("docker", "run", "--rm", "-v", f"{here}:/out", "--entrypoint", "cp", launcher.K3S, "-a", "/bin", "/out/k3s")
        for source in ("blk-csi", "windows-sandbox-image/node"):
            shutil.copytree(repo / "deploy/managed-runner" / source, here / source)
        shutil.copytree(repo / "src/blk-csi/testdata", here / "testdata")
        shutil.copy(repo / "deploy/managed-runner/network/runner-egress.template.json", here)
        send = subprocess.Popen(["tar", "-C", here, "-c", "."], stdout=subprocess.PIPE)
        sh(*ssh, f"mkdir -p {ON_NODE} && tar -C {ON_NODE} -x", stdin=send.stdout)
        sh("docker", "tag", image, "orbit-blk-csi:test")
        sh("docker", "tag", launcher.DEVICE_PLUGIN, "device-plugin:test")
        # The node's own set-up and k3s with its images, side by side.
        setup = subprocess.Popen([*ssh, f"cloud-init status --wait >/dev/null; {ON_NODE}/blk-csi/node/node-setup.sh install && apt-get -qq install -y jq >/dev/null"],
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        sh(*ssh, f"""set -e; systemctl is-active -q k3s && exit 0
for t in k3s kubectl crictl ctr; do ln -sf {ON_NODE}/k3s/$t /usr/local/bin/; done
systemd-run -q --unit k3s -p Delegate=yes -p LimitNOFILE=1048576 -E PATH={ON_NODE}/k3s:{ON_NODE}/k3s/aux:/usr/sbin:/usr/bin {ON_NODE}/k3s/k3s server --node-name {NODE} --disable=traefik,metrics-server,servicelb,local-storage --disable-helm-controller""")
        launcher.until(lambda: "Ready" in sh(*ssh, "kubectl get nodes --no-headers").split())
        if "/orbit-blk-csi:test\n" not in sh(*ssh, "ctr -n k8s.io images ls -q"):
            save = subprocess.Popen(["docker", "save", "orbit-blk-csi:test", "device-plugin:test"], stdout=subprocess.PIPE)
            sh(*ssh, "ctr -n k8s.io images import -", stdin=save.stdout)
        said, _ = setup.communicate()
        if setup.returncode:
            sys.exit(f"node-setup.sh install failed:\n{said}")
        print(f"node ready in {time.time() - started:.0f} s; node-setup.sh install:\n{said}", flush=True)
        return subprocess.run([*ssh, f"python3 -u {ON_NODE}/blk-csi/test/test-manifests.py --on-node"]).returncode
    finally:
        if not os.environ.get("KEEP_NODE") and (work / "node/pid").exists():
            subprocess.run(["kill", (work / "node/pid").read_text().strip()])
            time.sleep(1)
            shutil.rmtree(work / "node")


if __name__ == "__main__":
    if sys.argv[1:] == ["--on-node"] and ON_NODE.exists():
        sys.exit(on_node())
    if len(sys.argv) not in (2, 3):
        sys.exit(__doc__)
    sys.exit(on_host(sys.argv[1], Path(sys.argv[2] if len(sys.argv) > 2 else "/mnt/tmp/orbit-blk-csi-test").resolve()))
