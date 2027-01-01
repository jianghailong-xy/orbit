#!/usr/bin/env python3
"""The VM runner end to end in a lab, off production (docs/vm-runner-lab-2026-12-22.md).

Two throwaway Debian 13 VMs on this host form a k3s of their own: `orbit-vmlab-k3s` (the server, Ceph-CSI and the
runc runners) and `orbit-vmlab-vm` (the VM runner node, installed by the runbook in
deploy/managed-runner/blk-csi/README.md). The apiserver of this checkout runs on the host with its own PostgreSQL,
on loopback only; the VMs reach it at 192.168.76.2 through their QEMU user networks. Runner volumes are RBD images
in the scratch namespace kubernetes/orbit-vm-lab of the Ceph this host belongs to, under two keys that open that
namespace alone (the owner's OK, 2026-12-22). Nothing of the host's own k3s is used or touched.

    vm-runner-lab.py nodes up|down|ssh NODE CMD
    vm-runner-lab.py server start [--storage-usable Q] | stop | restart [--storage-usable Q]
    vm-runner-lab.py install STEP          the runbook's install, one step at a time
    vm-runner-lab.py walk STEP             one step of the walk
    vm-runner-lab.py remove STEP           the runbook's removal, then the removal check

Each command prints what it did and ends with PASS or FAIL lines; it exits 1 if any check failed. As root.
"""
import base64
import hashlib
import json
import os
import re
import secrets
import shlex
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
LAB = Path("/mnt/tmp/orbit-vm-lab")
SERVER_DIR, NODES, STATE = LAB / "server", LAB / "nodes", LAB / "state"
NODE_IMAGE = NODES / "debian-13-generic-amd64-20261217-2695.qcow2"
K3S_IMAGE = "rancher/k3s:v1.37.2-k3s1@sha256:21ea6e0fac4e3930c2ce8aa40ddd41a8b18cb3e9a0222c030dc005e7e88c4332"
HOST = "192.168.76.2"  # the host, as either VM's QEMU user network shows it
NAME = "orbit.vmlab.invalid"  # the server's name in the lab: the runner Pods' hostAliases and the certificate
PG_PORT, API_PORT, TLS_PORT, FAKE_PORT, KAPI_PORT, LINK_PORT = 15533, 13810, 13811, 13812, 16543, 16530
SERVER_URL = f"https://{NAME}:{TLS_PORT}"
API = f"http://127.0.0.1:{API_PORT}/api"
NODE_SPEC = {  # name: cpus, memory, ssh port, link address, link MAC
    "k3s": ("orbit-vmlab-k3s", 6, "10G", 16522, "10.77.9.1", "52:54:00:77:09:01"),
    "vm": ("orbit-vmlab-vm", 8, "14G", 16523, "10.77.9.2", "52:54:00:77:09:02"),
}
RUNNERS, SYSTEM, SANDBOXES = "orbit-cloud", "orbit-blk-system", "orbit-cloud-sandboxes"
MANAGER = "orbit-runner-manager"
CEPH_IMAGE = "quay.io/ceph/ceph:v20.2.5"
POOL, RADOS_NAMESPACE = "kubernetes", "orbit-vm-lab"
CEPH_FSID = "d9488c2e-e04a-11f1-9c2c-b082e2ec060c"
CEPH_MONITORS, CEPH_OSDS = "192.168.1.12,10.66.0.4,192.168.1.11", "192.168.1.12"
CSI_CLIENT, BLK_CLIENT = "orbit-vm-lab-csi", "orbit-vm-lab-blk"
STORAGE_CLASS = "runner-data-xfs"
ON_NODE = "/root/orbit-checkout"  # the runbook's "same checkout", on the node
CONFIG_ON_NODE = "/root/orbit-vm/config.env"  # the runbook's $C
PG, API_UNIT, TLS_UNIT, FAKE_UNIT = "orbit-vmlab-pg", "orbit-vmlab-api", "orbit-vmlab-tls", "orbit-vmlab-fake-model"
# The runner link (docs/self-hosting.md, "Runner link"), which runners work only over: NATS and the link gateway, as
# docker-compose.yml runs them, on this host's loopback; the runners reach the gateway at NAME, as they reach the server.
NATS, LINK_GW, LINK_GW_IMAGE = "orbit-vmlab-nats", "orbit-vmlab-link-gateway", "orbit-link-gateway:vmlab"
LINK_GW_PORT, NATS_PORT, LINK_INTERNAL_PORT, LINK_METRICS_PORT = 13813, 13814, 13815, 13816
FAKE_KEY = "sk-lab-fake-model-not-a-key"
failures = 0


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def say(text):
    print(f"{now()} {text}", flush=True)


def check(what, ok, said=""):
    global failures
    failures += not ok
    print(("PASS: " if ok else "FAIL: ") + what + ("" if ok or not said else f"\n    {str(said)[-3000:]}"), flush=True)
    return ok


def sh(*args, ok=True, input=None, timeout=None, env=None):
    done = subprocess.run([str(a) for a in args], input=input, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                          timeout=timeout, env=env)
    if ok and done.returncode:
        raise RuntimeError(f"{' '.join(map(str, args))[:300]}: exit {done.returncode}: {done.stdout[-3000:]}")
    return done.stdout


def private(path, text):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(text)


def until(what, ready, seconds=180, every=1.0):
    deadline = time.time() + seconds
    why = "not yet"
    while True:
        try:
            if value := ready():
                return value
            why = "not yet"
        except (RuntimeError, KeyError, IndexError, TypeError, ValueError, urllib.error.URLError, OSError) as error:
            why = str(error)
        if time.time() > deadline:
            raise RuntimeError(f"{what}: {why}"[-3000:])
        time.sleep(every)


# --- the nodes ---------------------------------------------------------------------------------------

def ssh_args(node):
    name, _, _, port, _, _ = NODE_SPEC[node]
    return ["ssh", "-q", "-i", str(NODES / node / "key"), "-p", str(port), "-o", "StrictHostKeyChecking=no",
            "-o", "UserKnownHostsFile=/dev/null", "-o", "ConnectTimeout=5", "-o", "ServerAliveInterval=15", "root@127.0.0.1"]


def on(node, script, ok=True, input=None, timeout=None):
    """Run a bash script as root on a node."""
    return sh(*ssh_args(node), "bash -c " + shlex.quote(script), ok=ok, input=input, timeout=timeout)


def boot(node):
    name, cpus, memory, port, _, mac = NODE_SPEC[node]
    d = NODES / node
    pid = d / "pid"
    if pid.exists() and Path(f"/proc/{pid.read_text().strip()}").exists():
        return
    d.mkdir(parents=True, exist_ok=True)
    if not (d / "key").exists():
        sh("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", d / "key")
        (d / "meta-data").write_text(f"instance-id: {name}\nlocal-hostname: {name}\n")
        (d / "user-data").write_text("#cloud-config\ndisable_root: false\n"
                                     f"ssh_authorized_keys: [{(d / 'key.pub').read_text().strip()}]\n")
        sh("genisoimage", "-quiet", "-V", "cidata", "-r", "-o", d / "seed.iso", d / "meta-data", d / "user-data")
        sh("qemu-img", "create", "-q", "-f", "qcow2", "-b", NODE_IMAGE, "-F", "qcow2", d / "disk.qcow2", "80G")
    # The link: Ethernet frames between the two qemu processes over one loopback TCP connection.
    link = f"socket,id=link,listen=127.0.0.1:{LINK_PORT}" if node == "k3s" else f"socket,id=link,connect=127.0.0.1:{LINK_PORT}"
    forward = f"hostfwd=tcp:127.0.0.1:{port}-:22" + (f",hostfwd=tcp:127.0.0.1:{KAPI_PORT}-:6443" if node == "k3s" else "")
    sh("systemd-run", f"--unit=orbit-vmlab-node-{node}", "--collect", "-q", "-p", f"MemoryMax={int(memory[:-1]) + 1}G",
       "-p", "OOMScoreAdjust=800", "qemu-system-x86_64", "-machine", "q35,accel=kvm", "-cpu", "host", "-smp", cpus, "-m", memory,
       "-display", "none", "-pidfile", pid, "-qmp", f"unix:{d}/qmp.sock,server,nowait",
       "-drive", f"file={d}/disk.qcow2,if=virtio,cache=unsafe,discard=unmap",
       "-drive", f"file={d}/seed.iso,if=virtio,format=raw,readonly=on",
       # Not QEMU's usual 10.0.2.0/24, which is what passt gives the guests.
       "-nic", f"user,model=virtio-net-pci,net=192.168.76.0/24,{forward}",
       "-netdev", link, "-device", f"virtio-net-pci,netdev=link,mac={mac}",
       "-serial", f"file:{d}/console.log")
    until(f"ssh to {name}", lambda: sh(*ssh_args(node), "true", ok=False, timeout=20) == "" and on(node, "true") == "", 300, 2)


def link_up(node):
    _, _, _, _, address, mac = NODE_SPEC[node]
    on(node, f"""set -e; i=$(ip -o link | awk -F': ' '/{mac}/ {{print $2}}'); ip link set "$i" up
ip -4 addr show dev "$i" | grep -q {address}/ || ip addr add {address}/24 dev "$i"; echo "$i" > /run/orbit-link""")
    return on(node, "cat /run/orbit-link").strip()


def k3s_bin(node):
    if on(node, "test -x /opt/k3s/k3s && echo yes", ok=False).strip() == "yes":
        return
    out = LAB / "k3s-bin"
    if not (out / "k3s").exists():
        out.mkdir(exist_ok=True)
        sh("docker", "run", "--rm", "-v", f"{out}:/out", "--entrypoint", "cp", K3S_IMAGE, "-a", "/bin/.", "/out/")
    send = subprocess.Popen(["tar", "-C", out, "-c", "."], stdout=subprocess.PIPE)
    subprocess.run([*ssh_args(node), "mkdir -p /opt/k3s && tar -C /opt/k3s -x && "
                    "for t in k3s kubectl crictl ctr; do ln -sf /opt/k3s/$t /usr/local/bin/; done"], stdin=send.stdout, check=True)
    send.wait()


ADMISSION_DIR = "/etc/orbit-vmlab/admission"


def admission_files():
    """The k3s API server's admission configuration: the token the Orbit webhook is called with."""
    token = webhook_token()
    kubeconfig = {"apiVersion": "v1", "kind": "Config", "users": [{"name": f"{NAME}:{TLS_PORT}", "user": {"token": token}}]}
    config = {"apiVersion": "apiserver.config.k8s.io/v1", "kind": "AdmissionConfiguration", "plugins": [
        {"name": "ValidatingAdmissionWebhook", "configuration": {
            "apiVersion": "apiserver.config.k8s.io/v1", "kind": "WebhookAdmissionConfiguration",
            "kubeConfigFile": f"{ADMISSION_DIR}/webhook-kubeconfig.json"}}]}
    return kubeconfig, config


def webhook_token():
    path = SERVER_DIR / "secrets/admission-webhook-token"
    if not path.exists():
        private(path, secrets.token_hex(32))
    return path.read_text().strip()


def k3s_server():
    name, _, _, _, address, _ = NODE_SPEC["k3s"]
    kubeconfig, config = admission_files()
    on("k3s", f"install -d -m 0700 {ADMISSION_DIR} && umask 077 && cat > {ADMISSION_DIR}/webhook-kubeconfig.json", input=json.dumps(kubeconfig))
    on("k3s", f"cat > {ADMISSION_DIR}/admission-configuration.json", input=json.dumps(config))
    # The server's name for the webhook: the host, as the node reaches it.
    on("k3s", f"grep -q '{NAME}' /etc/hosts || echo '{HOST} {NAME}' >> /etc/hosts")
    iface = link_up("k3s")
    if on("k3s", "systemctl is-active k3s", ok=False).strip() != "active":
        on("k3s", f"""systemctl reset-failed k3s 2>/dev/null || true
systemd-run -q --unit k3s -p Delegate=yes -p LimitNOFILE=1048576 -p KillMode=process -E PATH=/opt/k3s:/opt/k3s/aux:/usr/sbin:/usr/bin:/sbin:/bin \
  /opt/k3s/k3s server --node-name {name} --node-ip {address} --flannel-iface {iface} --tls-san 127.0.0.1 \
  --disable=traefik,metrics-server,servicelb,local-storage --disable-helm-controller \
  --kube-apiserver-arg=admission-control-config-file={ADMISSION_DIR}/admission-configuration.json""")
    until("the k3s server", lambda: name in on("k3s", "kubectl get nodes --no-headers", ok=False) and
          " Ready " in on("k3s", f"kubectl get node {name} --no-headers", ok=False), 240, 2)
    admin = on("k3s", "cat /etc/rancher/k3s/k3s.yaml").replace("https://127.0.0.1:6443", f"https://127.0.0.1:{KAPI_PORT}")
    private(LAB / "kubeconfig.yaml", admin.replace(": default", ": orbit-vmlab"))


def k3s_agent():
    name, _, _, _, address, _ = NODE_SPEC["vm"]
    token = on("k3s", "cat /var/lib/rancher/k3s/server/node-token").strip()
    iface = link_up("vm")
    on("vm", f"grep -q '{NAME}' /etc/hosts || echo '{HOST} {NAME}' >> /etc/hosts")
    if on("vm", "systemctl is-active k3s-agent", ok=False).strip() != "active":
        on("vm", f"""systemctl reset-failed k3s-agent 2>/dev/null || true
systemd-run -q --unit k3s-agent -p Delegate=yes -p LimitNOFILE=1048576 -p KillMode=process -E K3S_TOKEN={shlex.quote(token)} \
  -E PATH=/opt/k3s:/opt/k3s/aux:/usr/sbin:/usr/bin:/sbin:/bin \
  /opt/k3s/k3s agent --server https://{NODE_SPEC['k3s'][4]}:6443 --node-name {name} --node-ip {address} --flannel-iface {iface}""")
    until("the VM node joins", lambda: " Ready " in kubectl("get", "node", name, "--no-headers", ok=False), 240, 2)


def kubectl(*args, ok=True, input=None, manager=False):
    if manager:
        config = ["--kubeconfig", str(SERVER_DIR / "manager-kubeconfig.json"), "--context", "orbit-vmlab-manager"]
    else:
        config = ["--kubeconfig", str(LAB / "kubeconfig.yaml"), "--context", "orbit-vmlab"]
    return sh("env", "-u", "KUBECONFIG", "kubectl", *config, *args, ok=ok, input=input)


def kget(*args):
    said = kubectl("get", *args, "-o", "json", ok=False)
    try:
        return json.loads(said)
    except json.JSONDecodeError:
        return None


def import_image(node, image, base):
    """docker image -> the node's containerd, named base@sha256:<digest>; returns that reference."""
    ident = sh("docker", "image", "inspect", "-f", "{{.Id}}", image).strip()
    found = [r for r in on(node, f"ctr -n k8s.io images ls -q | grep -F {base}@ || true").split() if r.endswith(ident)]
    marker = f"/var/lib/orbit-vmlab-imported-{hashlib.sha256(image.encode()).hexdigest()[:12]}"
    if found and on(node, f"cat {marker} 2>/dev/null || true").strip() == base:
        return found[0]
    save = subprocess.Popen(["docker", "save", image], stdout=subprocess.PIPE)
    subprocess.run([*ssh_args(node), f"ctr -n k8s.io images import --digests --base-name {base} - >/dev/null && echo {base} > {marker}"],
                   stdin=save.stdout, check=True)
    assert save.wait() == 0
    found = [r for r in on(node, f"ctr -n k8s.io images ls -q | grep -F {base}@").split() if "@sha256:" in r]
    # Docker's containerd store saves an index beside its platform manifest: the index is the image's own ID.
    ident = sh("docker", "image", "inspect", "-f", "{{.Id}}", image).strip()
    found = [r for r in found if r.endswith(ident)] or found
    if len(found) != 1:
        raise RuntimeError(f"expected one digest reference of {base} on {node}, found {found}")
    return found[0]


def cmd_nodes(args):
    if args[0] == "up":
        for node in ("k3s", "vm"):
            boot(node)
            say(f"{NODE_SPEC[node][0]} is up: Linux {on(node, 'uname -r').strip()}")
        for node in ("k3s", "vm"):
            on(node, "cloud-init status --wait >/dev/null 2>&1 || true; command -v jq >/dev/null || "
                     "{ apt-get -qq update && DEBIAN_FRONTEND=noninteractive apt-get -qq install -y --no-install-recommends jq >/dev/null; }")
            k3s_bin(node)
        on("k3s", "modprobe nbd nbds_max=32 && echo nbd > /etc/modules-load.d/nbd.conf")
        k3s_server()
        k3s_agent()
        say(kubectl("get", "nodes", "-o", "wide"))
        print(kubectl("version"))
    elif args[0] == "down":
        for node in ("vm", "k3s"):
            sh("systemctl", "stop", f"orbit-vmlab-node-{node}", ok=False)
        say("both node VMs stopped")
    elif args[0] == "ssh":
        sys.stdout.write(on(args[1], " ".join(args[2:]), ok=False))
    else:
        sys.exit(__doc__)


# --- the runbook's install (deploy/managed-runner/blk-csi/README.md, "1. Install") -------------------

CONFIG = LAB / "config.env"  # the runbook's $C on the admin host (this host); the node has it at CONFIG_ON_NODE
DEVICE_PLUGIN = "10.66.0.3:30500/squat/generic-device-plugin@sha256:de2da2359e574d1ebbf7ad8eb46e2c39e7905aea9ec7e00895bd626c3dba0300"


def runbook(script, where="admin"):
    """A block of the runbook, run as written with its variables set: on this host (the admin host) or as root on the
    VM node. Its output is printed; returns (exit code, output)."""
    prelude = (f'K="env -u KUBECONFIG kubectl --kubeconfig {LAB}/kubeconfig.yaml --context orbit-vmlab"; C={CONFIG}; NODE={NODE_SPEC["vm"][0]}\n'
               f'ssh() {{ shift; {" ".join(shlex.quote(a) for a in ssh_args("vm"))} "$@"; }}\n'
               f'cd {REPO}/deploy/managed-runner/blk-csi; . "$C"\n') if where == "admin" else \
              f'C={CONFIG_ON_NODE}; cd {ON_NODE}/deploy/managed-runner/blk-csi; . "$C"\n'
    print(f"$ # {where}\n" + "\n".join("  " + line for line in script.strip().splitlines()), flush=True)
    if where == "admin":
        done = subprocess.run(["bash", "-c", "set -o pipefail\n" + prelude + script], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    else:
        done = subprocess.run([*ssh_args("vm"), "bash -c " + shlex.quote("set -o pipefail\n" + prelude + script)],
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    print(done.stdout, end="" if done.stdout.endswith("\n") or not done.stdout else "\n", flush=True)
    print(f"  (exit {done.returncode})", flush=True)
    return done.returncode, done.stdout


def install_images():
    """1.1: the images, built from this clean checkout, imported into the nodes by digest (nothing is published)."""
    # The plugin's image is named by the last commit of its sources, so a commit elsewhere does not rename it.
    head = sh("git", "-C", REPO, "log", "-1", "--format=%h", "--", "src/blk-csi", "deploy/managed-runner/blk-csi").strip()
    manifest = json.loads((LAB / "image/vm-image-manifest.json").read_text())
    sh("docker", "tag", DEVICE_PLUGIN, "lab.invalid/generic-device-plugin:lab")
    got = {
        "plugin": import_image("vm", f"orbit-blk-csi:{head}", "lab.invalid/orbit-blk-csi"),
        "vm": import_image("vm", manifest["image"], "lab.invalid/orbit-vm-runner"),
        "devicePlugin": import_image("vm", "lab.invalid/generic-device-plugin:lab", "lab.invalid/generic-device-plugin"),
        "runner": import_image("k3s", "orbit-cloud-runner-vmlab:ca", "lab.invalid/orbit-cloud-runner"),
        "cephcsi": import_image("k3s", "orbit-vm-lab/cephcsi:xfs-reflink-v3.18.2", "lab.invalid/cephcsi"),
        "sandboxBase": import_image("vm", "orbit-sandbox-base:vmlab", "lab.invalid/orbit-sandbox-base"),
        "vmManifest": manifest, "pluginSource": head,
        "kvmGid": int(on("vm", "stat -c %g /dev/kvm").strip()),
    }
    private(STATE / "images.json", json.dumps(got, indent=2))
    print(json.dumps({k: v for k, v in got.items() if k != "vmManifest"}, indent=2))
    check("every image is on its node by digest", all("@sha256:" in got[k] for k in ("plugin", "vm", "devicePlugin", "runner", "cephcsi", "sandboxBase")))


def ceph_conf():
    mons = ",".join(f"[v2:{m}:3300,v1:{m}:6789]" for m in CEPH_MONITORS.split(","))
    return f"[global]\nfsid = {CEPH_FSID}\nmon_host = {mons}\n"


def install_cephcsi():
    """What the cluster already has in production: Ceph-CSI RBD (v3.18.2 with the repository's two patches) and the
    runners' StorageClass (deploy/managed-runner/csi-xfs-reflink/README.md), here in the scratch namespace."""
    got = images()
    d = LAB / "csi"
    docs = []
    for f in ("csidriver.yaml", "csi-provisioner-rbac.yaml", "csi-nodeplugin-rbac.yaml", "csi-rbdplugin-provisioner.yaml", "csi-rbdplugin.yaml"):
        text = (d / f).read_text().replace("quay.io/cephcsi/cephcsi:v3.18.2", got["cephcsi"])
        docs.append(text)
    manifests = "\n---\n".join(docs)
    key = (LAB / "secrets/csi.key").read_text().strip()
    config = [{"clusterID": CEPH_FSID, "monitors": [f"{m}:6789" for m in CEPH_MONITORS.split(",")],
               "rbd": {"radosNamespace": RADOS_NAMESPACE}}]
    objects = [
        {"apiVersion": "v1", "kind": "ConfigMap", "metadata": {"name": "ceph-config", "namespace": "default"},
         "data": {"ceph.conf": ceph_conf(), "keyring": ""}},
        {"apiVersion": "v1", "kind": "ConfigMap", "metadata": {"name": "ceph-csi-config", "namespace": "default"},
         "data": {"config.json": json.dumps(config)}},
        {"apiVersion": "v1", "kind": "ConfigMap", "metadata": {"name": "ceph-csi-encryption-kms-config", "namespace": "default"},
         "data": {"config.json": "{}"}},
        {"apiVersion": "v1", "kind": "Secret", "metadata": {"name": "csi-rbd-secret", "namespace": "default"},
         "stringData": {"userID": CSI_CLIENT, "userKey": key}},
        {"apiVersion": "storage.k8s.io/v1", "kind": "StorageClass", "metadata": {"name": STORAGE_CLASS},
         "provisioner": "rbd.csi.ceph.com",
         "parameters": {"clusterID": CEPH_FSID, "pool": POOL, "imageFeatures": "layering", "mounter": "rbd-nbd",
                        "csi.storage.k8s.io/fstype": "xfs", "reflink": "enabled",
                        **{f"csi.storage.k8s.io/{k}-secret-{n}": v for k in ("provisioner", "controller-publish", "controller-expand", "node-stage")
                           for n, v in (("name", "csi-rbd-secret"), ("namespace", "default"))}},
         "mountOptions": ["noatime", "discard"], "reclaimPolicy": "Retain", "allowVolumeExpansion": True, "volumeBindingMode": "Immediate"},
    ]
    kubectl("apply", "-f", "-", input=json.dumps({"apiVersion": "v1", "kind": "List", "items": objects}))
    kubectl("apply", "-f", "-", input=manifests)
    # One provisioner, and the node plugin on the runc node only (the VM node needs none: the runbook's 1.4).
    kubectl("-n", "default", "scale", "deployment/csi-rbdplugin-provisioner", "--replicas=1")
    kubectl("-n", "default", "patch", "daemonset/csi-rbdplugin", "--type=merge", "-p",
            json.dumps({"spec": {"template": {"spec": {"nodeSelector": {"kubernetes.io/hostname": NODE_SPEC["k3s"][0]}}}}}))
    kubectl("-n", "default", "rollout", "status", "deployment/csi-rbdplugin-provisioner", "--timeout=600s")
    kubectl("-n", "default", "rollout", "status", "daemonset/csi-rbdplugin", "--timeout=600s")
    # A scratch claim: provisioned in the namespace, then deleted with its image.
    claim = {"apiVersion": "v1", "kind": "PersistentVolumeClaim", "metadata": {"name": "csi-check", "namespace": "default"},
             "spec": {"accessModes": ["ReadWriteOnce"], "storageClassName": STORAGE_CLASS, "resources": {"requests": {"storage": "1Gi"}}}}
    kubectl("apply", "-f", "-", input=json.dumps(claim))
    pv = until("the scratch claim binds", lambda: (kget("-n", "default", "pvc", "csi-check") or {}).get("spec", {}).get("volumeName"), 180, 2)
    attrs = kget("pv", pv)["spec"]["csi"]["volumeAttributes"]
    print(json.dumps(attrs, indent=1))
    check("Ceph-CSI provisions in the scratch namespace", attrs.get("radosNamespace") == RADOS_NAMESPACE and attrs.get("pool") == POOL, attrs)
    kubectl("-n", "default", "delete", "pvc", "csi-check")
    kubectl("delete", "pv", pv)
    image = attrs["imageName"]
    ceph("rbd", "rm", f"{POOL}/{RADOS_NAMESPACE}/{image}")
    check("and the scratch image is gone again", image not in ceph("rbd", "ls", f"{POOL}/{RADOS_NAMESPACE}"))


def ceph(*args, ok=True):
    """The Ceph admin host: the cluster's own image with this host's admin keyring."""
    return sh("docker", "run", "--rm", "-i", "--net", "host", "-v", "/etc/ceph:/etc/ceph:ro", "--entrypoint", args[0], CEPH_IMAGE, *args[1:], ok=ok)


def install_config():
    got = images()
    values = {"BLK_CSI_IMAGE": got["plugin"], "VM_IMAGE": got["vm"], "KVM_DEVICE_PLUGIN_IMAGE": got["devicePlugin"],
              "VM_RUNNER_KVM_SLOTS": "2", "SANDBOX_KVM_SLOTS": "1", "CEPH_CLUSTER_ID": CEPH_FSID, "RBD_POOL": POOL,
              "RADOS_NAMESPACE": RADOS_NAMESPACE, "CEPH_CLIENT": BLK_CLIENT, "CEPH_MONITORS": CEPH_MONITORS, "CEPH_OSDS": CEPH_OSDS,
              "KUBE_APISERVER_ADDRESS": NODE_SPEC["k3s"][4], "KUBE_APISERVER_PORT": "6443"}
    lines = []
    for line in (REPO / "deploy/managed-runner/blk-csi/config.example.env").read_text().splitlines():
        key = line.split("=", 1)[0]
        lines.append(f"{key}={values[key]}" if key in values and not line.startswith("#") else line)
    text = "\n".join(lines) + "\n"
    private(CONFIG, text)
    # The node gets the same file, and the checkout as it is committed.
    on("vm", f"install -d -m 0700 {Path(CONFIG_ON_NODE).parent} && umask 077 && cat > {CONFIG_ON_NODE}", input=text)
    archive = subprocess.Popen(["git", "-C", REPO, "archive", "HEAD", "deploy/managed-runner"], stdout=subprocess.PIPE)
    subprocess.run([*ssh_args("vm"), f"rm -rf {ON_NODE} && mkdir -p {ON_NODE} && tar -C {ON_NODE} -x"], stdin=archive.stdout, check=True)
    assert archive.wait() == 0
    # The runbook's command; kubectl adds a deprecation warning for v1 Endpoints on its own line.
    endpoint = kubectl("get", "endpoints", "kubernetes", "-o", "jsonpath={.subsets[0].addresses[0].ip} {.subsets[0].ports[0].port}").strip().splitlines()[-1]
    print(text)
    check(f"KUBE_APISERVER_* is what the runbook's command reads: {endpoint}", endpoint == f"{NODE_SPEC['k3s'][4]} 6443")


def install_node():
    """1.3, as root on the node."""
    code, said = runbook("node/node-setup.sh install\ninstall -m 0600 /dev/null /etc/orbit-blk/ceph-key", "node")
    check("node-setup.sh install", code == 0, said)
    # "paste the key alone (ceph auth print-key client.orbit-blk), then Ctrl-D": the key on the command's input.
    subprocess.run([*ssh_args("vm"), "cat > /etc/orbit-blk/ceph-key"], input=(LAB / "secrets/blk.key").read_text().strip() + "\n", text=True, check=True)
    code, said = runbook('node/node-setup.sh check "$C"', "node")
    oks = [line for line in said.splitlines() if line.startswith("ok ")]
    check(f"the check prints nine ok lines ({len(oks)}) and no FAIL", code == 0 and len(oks) == 9 and "FAIL" not in said, said)


def install_base():
    """What the runbook takes as given: a cluster that already runs runc Cloud runners, so the runners' and the
    sandboxes' namespaces and the manager's identity exist before step 1."""
    print(manager_identity())


def install_cluster():
    """1.4 to 1.6, on the admin host."""
    code, said = runbook("""$K label node "$NODE" orbit.dev/vm-runner=true
$K taint node "$NODE" orbit.dev/vm-runner=true:NoSchedule""")
    check("1.4 the node is labelled and tainted", code == 0, said)
    code, said = runbook("""./render.sh "$C" namespace.yaml | $K apply -f -
./render.sh "$C" | $K apply --dry-run=server -f -""")
    check("1.5 the namespace, and the server's dry run of every object", code == 0, said)
    runbook('./render.sh "$C" | $K diff -f -')  # diff exits 1 when there is a difference: that is its answer
    code, said = runbook("""./render.sh "$C" | $K apply -f -
$K -n orbit-blk-system rollout status daemonset/orbit-blk-csi
$K -n orbit-blk-system rollout status daemonset/orbit-vm-image-pin --timeout=15m    # the first pull
$K get csinode "$NODE" -o jsonpath='{.spec.drivers[*].name}'; echo
$K get node "$NODE" -o jsonpath='{.status.allocatable.devices\\.kubevirt\\.io/kvm}'; echo""")
    lines = said.strip().splitlines()
    check("1.5 applied: both DaemonSets roll out, the CSINode names blk.orbit.dev, the node offers 2 + 1 KVM slots",
          code == 0 and "blk.orbit.dev" in said and lines[-1].strip() == "3", said)
    code, said = runbook("""PLUGIN=system:serviceaccount:orbit-blk-system:orbit-blk-csi
MANAGER=system:serviceaccount:$MANAGER_SERVICE_ACCOUNT_NAMESPACE:$MANAGER_SERVICE_ACCOUNT
for ns in $($K get ns -o jsonpath='{.items[*].metadata.name}'); do for who in $PLUGIN $MANAGER; do
  for verb in get list create update patch delete; do
    [ "$($K auth can-i $verb configmaps -n $ns --as $who)" = yes ] && echo "$ns ${who##*:} $verb"
  done; done; done""")
    got = sorted(line for line in said.splitlines() if line.count(" ") == 2 and not line.startswith("$"))
    plugin = sorted(l for l in got if " orbit-blk-csi " in l)
    manager = sorted(l for l in got if f" {MANAGER} " in l)
    check("1.6 the plugin may get list create update delete in orbit-blk-system alone",
          plugin == sorted(f"orbit-blk-system orbit-blk-csi {v}" for v in ("get", "list", "create", "update", "delete")), plugin)
    check("1.6 the manager only get, there and in its own namespace",
          manager == sorted([f"orbit-blk-system {MANAGER} get", f"{RUNNERS} {MANAGER} get"]), manager)


def install_network():
    """1.7: the runners' policy with the lab's blocked list, the lab server's hole (self-hosting.md's internal route), and
    the proof of enforcement on this node."""
    template = json.loads((REPO / "deploy/managed-runner/network/runner-egress.template.json").read_text())
    template["metadata"]["namespace"] = RUNNERS
    ex = template["spec"]["egress"][1]["to"][0]["ipBlock"]["except"]
    template["spec"]["egress"][1]["to"][0]["ipBlock"]["except"] = [c for c in ex if c != "__RUNNER_BLOCKED_CIDRS__"] + [f"{m}/32" for m in CEPH_MONITORS.split(",")]
    template["metadata"].setdefault("annotations", {})["orbit.dev/egress-exception-1"] = \
        f"{HOST}:{TLS_PORT}, :{LINK_GW_PORT} and :{FAKE_PORT}, the lab's server, its runner link and its stand-in model, for this lab only"
    template["spec"]["egress"].append({"to": [{"ipBlock": {"cidr": f"{HOST}/32"}}],
                                       "ports": [{"protocol": "TCP", "port": p} for p in (TLS_PORT, LINK_GW_PORT, FAKE_PORT)]})
    kubectl("apply", "-f", "-", input=json.dumps(template))
    got = images()
    code, said = runbook(f"""KUBECTL="$K" ../network/verify.sh --namespace "$MANAGED_RUNNER_NAMESPACE" --node "$NODE" \\
  --image "{got['sandboxBase']}" \\
  --refused "${{CEPH_MONITORS//,/:3300,}}:3300,$KUBE_APISERVER_ADDRESS:$KUBE_APISERVER_PORT" """)
    check("1.7 the runners' policy is enforced on the VM node", code == 0, said)


def install_server():
    """1.8, with what the lab adds: the manager's identity, the Orbit admission webhook, the apiserver."""
    print(manager_identity())
    webhook = (REPO / "deploy/managed-runner/admission/pod-admission-webhook.template.json").read_text()
    for placeholder, value in {"__TEST_ENVIRONMENT_ID__": "orbit-vmlab", "__AUTHORIZED_TEST_NAMESPACE__": RUNNERS,
                               "__AUTHORIZED_TEST_ORBIT_HOST__": f"{NAME}:{TLS_PORT}",
                               "__BASE64_PEM_CA_BUNDLE_OF_THAT_HOST__": base64.b64encode((SERVER_DIR / "tls/ca.crt").read_bytes()).decode()}.items():
        webhook = webhook.replace(placeholder, value)
    server_start("40Gi")
    kubectl("apply", "-f", "-", input=webhook)
    time.sleep(3)
    probe = {"apiVersion": "v1", "kind": "Pod", "metadata": {"name": "admission-check", "namespace": RUNNERS},
             "spec": {"containers": [{"name": "c", "image": "busybox", "command": ["true"]}],
                      "volumes": [{"name": "d", "persistentVolumeClaim": {"claimName": f"mr-data-{uuid.uuid4()}"}}]}}
    said = kubectl("create", "--dry-run=server", "-f", "-", input=json.dumps(probe), ok=False)
    check("the Orbit admission webhook answers the lab's k3s and refuses a Pod on a claim nobody owns", "denied" in said, said)


INSTALL = {"images": install_images, "cephcsi": install_cephcsi, "config": install_config, "node": install_node,
           "base": install_base, "cluster": install_cluster, "network": install_network, "server": install_server}


def install_upgrade():
    """Runbook 2, "The plugin": the new image into BLK_CSI_IMAGE, then the DaemonSet. A Pod the old plugin could not
    take down (no daemon record for its target) leaves the node once the new one answers its unpublish."""
    install_images()
    install_config()
    # Section 2 applies the DaemonSet alone; a commit that changed rbac.yaml needs it applied as well (the report's
    # runbook findings), and step 1.6's check of the manager's events then holds.
    code, said = runbook("""./render.sh "$C" rbac.yaml | $K apply -f -
MANAGER=system:serviceaccount:$MANAGER_SERVICE_ACCOUNT_NAMESPACE:$MANAGER_SERVICE_ACCOUNT
$K auth can-i list events -n "$MANAGED_RUNNER_NAMESPACE" --as $MANAGER""")
    check("1.6 the manager may list events in the runner namespace", code == 0 and said.strip().splitlines()[-1].strip() == "yes", said)
    code, said = runbook("""./render.sh "$C" daemonset.yaml | $K apply -f -
$K -n orbit-blk-system rollout status daemonset/orbit-blk-csi
$K -n orbit-blk-system logs daemonset/orbit-blk-csi -c plugin --tail=50""")
    check(f"2 the plugin upgraded to {images()['plugin']}", code == 0 and images()["plugin"].split("@")[-1] in kubectl(
        "-n", SYSTEM, "get", "daemonset/orbit-blk-csi", "-o", "jsonpath={.spec.template.spec.containers[*].image}"), said)
    stuck = on("vm", "ls -d /var/lib/kubelet/pods/*/volumes/kubernetes.io~csi/blk 2>/dev/null | cut -d/ -f6", ok=False).split()
    running = mapping(walk_state())["pod_uid"]
    left = [uid for uid in stuck if uid != running]
    say(f"Pods with a blk volume on the node: {stuck}; the running one: {running}")
    gone = until("the old Pods' volumes taken down", lambda: not [u for u in on("vm", "ls /var/lib/kubelet/pods", ok=False).split()
                                                                   if u in left] or None, 420, 10) if left else True
    check(f"the Pods the old plugin could not take down ({left}) have left the node", bool(gone))


INSTALL["upgrade"] = install_upgrade


def cmd_install(args):
    for step in args:
        say(f"install {step}")
        INSTALL[step]()


# --- the lab's apiserver -----------------------------------------------------------------------------

def server_secrets():
    s = SERVER_DIR / "secrets"
    for name in ("pg-password", "jwt-secret", "provider-secret-key"):
        if not (s / name).exists():
            private(s / name, secrets.token_hex(24))
    return {name: (s / name).read_text().strip() for name in ("pg-password", "jwt-secret", "provider-secret-key")}


def manager_objects():
    """The manager's ServiceAccount with the access kubernetes-backend.ts uses (single-writer.py's, in orbit-cloud)."""
    meta = {"name": MANAGER, "namespace": RUNNERS, "labels": {"app.kubernetes.io/name": "orbit-cloud-runner-manager"}}
    subject = [{"kind": "ServiceAccount", "name": MANAGER, "namespace": RUNNERS}]
    storage = f"{MANAGER}-storage"
    return [
        {"apiVersion": "v1", "kind": "Namespace", "metadata": {"name": RUNNERS}},
        {"apiVersion": "v1", "kind": "Namespace", "metadata": {"name": SANDBOXES}},
        {"apiVersion": "v1", "kind": "ServiceAccount", "metadata": meta, "automountServiceAccountToken": False},
        {"apiVersion": "rbac.authorization.k8s.io/v1", "kind": "Role", "metadata": meta, "rules": [
            {"apiGroups": [""], "resources": ["pods"], "verbs": ["get", "create", "delete", "patch"]},
            {"apiGroups": [""], "resources": ["persistentvolumeclaims"], "verbs": ["get", "create", "patch"]},
            {"apiGroups": [""], "resources": ["secrets"], "verbs": ["get", "create", "delete"]},
            {"apiGroups": [""], "resources": ["configmaps"], "verbs": ["get"]}]},
        {"apiVersion": "rbac.authorization.k8s.io/v1", "kind": "RoleBinding", "metadata": meta, "subjects": subject,
         "roleRef": {"apiGroup": "rbac.authorization.k8s.io", "kind": "Role", "name": MANAGER}},
        {"apiVersion": "rbac.authorization.k8s.io/v1", "kind": "ClusterRole", "metadata": {"name": storage, "labels": meta["labels"]},
         "rules": [{"apiGroups": [""], "resources": ["persistentvolumes"], "verbs": ["get"]},
                   {"apiGroups": ["storage.k8s.io"], "resources": ["volumeattachments"], "verbs": ["list"]}]},
        {"apiVersion": "rbac.authorization.k8s.io/v1", "kind": "ClusterRoleBinding", "metadata": {"name": storage, "labels": meta["labels"]},
         "subjects": subject, "roleRef": {"apiGroup": "rbac.authorization.k8s.io", "kind": "ClusterRole", "name": storage}},
        {"apiVersion": "v1", "kind": "Secret", "type": "kubernetes.io/service-account-token",
         "metadata": {"name": f"{MANAGER}-token", "namespace": RUNNERS, "annotations": {"kubernetes.io/service-account.name": MANAGER}}},
    ]


def manager_identity():
    kubectl("apply", "-f", "-", input=json.dumps({"apiVersion": "v1", "kind": "List", "items": manager_objects()}))
    token = until("the manager's token", lambda: ((kget("-n", RUNNERS, "secret", f"{MANAGER}-token") or {}).get("data") or {}).get("token"), 60)
    admin = json.loads(kubectl("config", "view", "--raw", "-o", "json"))
    cluster = admin["clusters"][0]["cluster"]
    private(SERVER_DIR / "manager-kubeconfig.json", json.dumps({
        "apiVersion": "v1", "kind": "Config",
        "clusters": [{"name": "orbit-vmlab", "cluster": {"server": cluster["server"], "certificate-authority-data": cluster["certificate-authority-data"]}}],
        "users": [{"name": MANAGER, "user": {"token": base64.b64decode(token).decode()}}],
        "contexts": [{"name": "orbit-vmlab-manager", "context": {"cluster": "orbit-vmlab", "user": MANAGER, "namespace": RUNNERS}}],
        "current-context": "orbit-vmlab-manager"}))
    return kubectl("auth", "whoami", manager=True)


def images():
    return json.loads((STATE / "images.json").read_text())


def profile(storage_usable="40Gi"):
    got = images()
    return {
        "schemaVersion": 1, "valueKind": "actual", "backend": "kubernetes",
        "environmentId": "orbit-vmlab", "clusterKey": "orbit-vmlab", "resourceProfileId": "orbit-vmlab-1",
        "kubernetes": {"kubeconfig": str(SERVER_DIR / "manager-kubeconfig.json"), "context": "orbit-vmlab-manager",
                       "apiServer": f"https://127.0.0.1:{KAPI_PORT}", "namespace": RUNNERS},
        # 2 GiB per core: the 2-core runner's volume is 4 GiB, and a resize to 4 cores grows it to 8 GiB.
        "storage": {"className": STORAGE_CLASS, "capacity": "4Gi", "diskGiBPerCore": 2},
        "runner": {
            # The runbook's section 1.8, as written, plus the lab's image.
            "vm": {"enabled": True, "image": got["vm"],
                   "nodeSelector": {"orbit.dev/vm-runner": "true"},
                   "tolerations": [{"key": "orbit.dev/vm-runner", "operator": "Equal", "value": "true", "effect": "NoSchedule"}],
                   "kvmResourceName": "devices.kubevirt.io/kvm", "kvmGid": got["kvmGid"]},
            "image": got["runner"], "serverUrl": SERVER_URL, "hostAliases": [{"ip": HOST, "hostnames": [NAME]}],
            "maxConcurrent": 2, "tmpSizeLimit": "2Gi",
            "resources": {"runner": {"requests": {"cpu": "1", "memory": "2Gi"}, "limits": {"cpu": "2", "memory": "2Gi"}},
                          "init": {"requests": {"cpu": "50m", "memory": "64Mi"}, "limits": {"cpu": "200m", "memory": "128Mi"}}},
        },
        "admission": {"managerUsername": f"system:serviceaccount:{RUNNERS}:{MANAGER}",
                      "webhookTokenSha256": hashlib.sha256(webhook_token().encode()).hexdigest()},
        "capacity": {"compute": {"cpu": "8", "memory": "16Gi", "ephemeralStorage": "40Gi", "pods": 4, "attachments": 4, "kvmSlots": 2},
                     "storage": {"usable": storage_usable, "headroom": "2Gi"}, "maxActiveUsers": 4},
        "lifecycle": {"maxAttempts": 6, "backoffBaseSeconds": 5, "backoffMaxSeconds": 60, "startupDeadlineSeconds": 600,
                      "requestTimeoutSeconds": 20, "leaseSeconds": 60, "pollIntervalSeconds": 5, "heartbeatFreshSeconds": 120,
                      "idleSeconds": 3600, "capacityRetrySeconds": 30, "drainSeconds": 300},
    }


def link_secrets():
    """The runner link's seven secrets, made once by the gateway's own image, as scripts/install-server.sh makes them."""
    path = SERVER_DIR / "secrets/link.env"
    if not path.exists():
        sh("docker", "build", "-q", "--build-arg", f"ORBIT_SOURCE_SHA={sh('git', '-C', REPO, 'log', '-1', '--format=%H', '--', 'src/link-gateway').strip()}",
           "-t", LINK_GW_IMAGE, REPO / "src/link-gateway")
        private(path, sh("docker", "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL", LINK_GW_IMAGE, "secrets"))
    found = dict(re.findall(r'^(RUNNER_LINK_[A-Z_]+)="([^"]+)"$', path.read_text(), re.M))
    assert len(found) == 7, sorted(found)
    return found


def server_env(s):
    link = link_secrets()
    return {
        "RUNNER_LINK_SIGNING_KEY": link["RUNNER_LINK_SIGNING_KEY"], "RUNNER_LINK_GATEWAY_TOKEN": link["RUNNER_LINK_GATEWAY_TOKEN"],
        "RUNNER_LINK_URL": f"wss://{NAME}:{LINK_GW_PORT}", "RUNNER_LINK_NATS_URL": f"nats://127.0.0.1:{NATS_PORT}",
        "RUNNER_LINK_NATS_SEED": link["RUNNER_LINK_NATS_APISERVER_SEED"],
        "RUNNER_LINK_INTERNAL_PORT": str(LINK_INTERNAL_PORT), "RUNNER_LINK_INTERNAL_HOST": "127.0.0.1",
        "DATABASE_URL": f"postgresql://orbit:{s['pg-password']}@127.0.0.1:{PG_PORT}/orbit",
        "JWT_SECRET": s["jwt-secret"], "PROVIDER_SECRET_KEY": s["provider-secret-key"], "PORT": str(API_PORT),
        "PUBLIC_ORIGIN": f"http://127.0.0.1:{API_PORT}", "CORS_ORIGINS": f"http://127.0.0.1:{API_PORT}",
        "MODEL_CATALOG_URL": "http://127.0.0.1:9/models.json", "ORBIT_RECAP_ENABLED": "0",
        "HOME": str(SERVER_DIR / "home"), "PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8", "NODE_ENV": "production",
        "ORBIT_MANAGED_RUNNERS_ENABLED": "true", "ORBIT_MANAGED_RUNNERS_PROFILE": str(SERVER_DIR / "profile.json"),
        "ORBIT_DRIVE_ENABLED": "true", "ORBIT_DRIVE_BACKEND": "local", "ORBIT_DRIVE_DIR": str(SERVER_DIR / "drive"),
    }


def active(unit):
    return sh("systemctl", "is-active", unit, ok=False).strip() == "active"


def server_start(storage_usable):
    assert (REPO / "src/apiserver/dist/main.js").exists(), "build the apiserver first"
    s = server_secrets()
    for d in ("logs", "home", "drive", "pgdata"):
        (SERVER_DIR / d).mkdir(parents=True, exist_ok=True, mode=0o700)
    private(SERVER_DIR / "profile.json", json.dumps(profile(storage_usable), indent=2))
    env = server_env(s)
    private(SERVER_DIR / "secrets/api.env", "".join(f"{k}={v}\n" for k, v in env.items()))
    if sh("docker", "inspect", "-f", "{{.State.Running}}", PG, ok=False).strip() != "true":
        sh("docker", "rm", PG, ok=False)
        sh("docker", "run", "-d", "--name", PG, "--label", "orbit.lab=vm-runner-lab", "--memory", "1g", "-p", f"127.0.0.1:{PG_PORT}:5432",
           "-e", "POSTGRES_USER=orbit", "-e", "POSTGRES_DB=orbit", "-e", f"POSTGRES_PASSWORD={s['pg-password']}",
           "-v", f"{SERVER_DIR / 'pgdata'}:/var/lib/postgresql/data", "postgres:16-alpine")
    link = link_secrets()
    if sh("docker", "inspect", "-f", "{{.State.Running}}", NATS, ok=False).strip() != "true":
        sh("docker", "rm", NATS, ok=False)
        sh("docker", "run", "-d", "--name", NATS, "--label", "orbit.lab=vm-runner-lab", "--memory", "256m", "--read-only",
           "--cap-drop", "ALL", "-p", f"127.0.0.1:{NATS_PORT}:4222",
           "-e", f"RUNNER_LINK_NATS_APISERVER_KEY={link['RUNNER_LINK_NATS_APISERVER_KEY']}",
           "-e", f"RUNNER_LINK_NATS_GATEWAY_KEY={link['RUNNER_LINK_NATS_GATEWAY_KEY']}",
           "-v", f"{REPO / 'src/link-gateway/nats.conf'}:/etc/orbit-nats/nats.conf:ro", "nats:2.15-alpine", "--config", "/etc/orbit-nats/nats.conf")
    until("PostgreSQL", lambda: sh("docker", "exec", PG, "pg_isready", "-q", "-U", "orbit", "-h", "127.0.0.1", ok=False) == "", 120, 2)
    prisma = subprocess.run(["node", "-p", 'require.resolve("prisma/build/index.js")'], cwd=REPO / "src/apiserver",
                            capture_output=True, text=True, check=True).stdout.strip()
    # A first start of the image runs initdb on a server it then restarts, so the first answer may come from that one.
    def migrated():
        with open(SERVER_DIR / "logs/migrate.log", "a") as log:
            return subprocess.run(["env", "-i", "PATH=/usr/local/bin:/usr/bin:/bin", f"HOME={SERVER_DIR / 'home'}",
                                   f"DATABASE_URL={env['DATABASE_URL']}", "node", prisma, "migrate", "deploy"],
                                  cwd=REPO / "src/apiserver", stdout=log, stderr=log).returncode == 0
    until("the database migrations", migrated, 120, 5)
    if not active(API_UNIT):
        sh("systemctl", "reset-failed", API_UNIT, ok=False)
        sh("systemd-run", f"--unit={API_UNIT}", "--collect", "-q", "-p", "MemoryMax=2G", "-p", "OOMScoreAdjust=900",
           "-p", f"EnvironmentFile={SERVER_DIR / 'secrets/api.env'}", "-p", f"WorkingDirectory={SERVER_DIR / 'home'}",
           "-p", f"StandardOutput=append:{SERVER_DIR / 'logs/apiserver.log'}", "-p", f"StandardError=append:{SERVER_DIR / 'logs/apiserver.log'}",
           "/usr/local/bin/node", "--require", REPO / "src/android/scripts/a11-stack/loopback-only.cjs", REPO / "src/apiserver/dist/main.js")
    if not active(TLS_UNIT):
        sh("systemctl", "reset-failed", TLS_UNIT, ok=False)
        sh("systemd-run", f"--unit={TLS_UNIT}", "--collect", "-q", "-p", "MemoryMax=256M",
           "-p", f"StandardOutput=append:{SERVER_DIR / 'logs/tls.log'}", "-p", f"StandardError=append:{SERVER_DIR / 'logs/tls.log'}",
           "/usr/bin/socat", f"OPENSSL-LISTEN:{TLS_PORT},bind=127.0.0.1,reuseaddr,fork,cert={SERVER_DIR / 'tls/server.pem'},verify=0",
           f"TCP:127.0.0.1:{API_PORT}")
    if not active(FAKE_UNIT):
        sh("systemctl", "reset-failed", FAKE_UNIT, ok=False)
        sh("systemd-run", f"--unit={FAKE_UNIT}", "--collect", "-q", "-p", "MemoryMax=128M",
           "-p", f"StandardOutput=append:{SERVER_DIR / 'logs/fake-model.out'}", "-p", f"StandardError=append:{SERVER_DIR / 'logs/fake-model.out'}",
           "/usr/bin/python3", "-I", REPO / "scripts/managed-runner/lab/fake-model.py", FAKE_PORT, SERVER_DIR / "logs/fake-model.jsonl")
    until("the apiserver", lambda: urllib.request.urlopen(f"{API}/health", timeout=5).status == 200, 300, 3)
    if sh("docker", "inspect", "-f", "{{.State.Running}}", LINK_GW, ok=False).strip() != "true":
        sh("docker", "rm", LINK_GW, ok=False)
        tls = SERVER_DIR / "link-tls"
        tls.mkdir(mode=0o755, exist_ok=True)
        (tls / "fullchain.pem").write_text((SERVER_DIR / "tls/server.crt").read_text() + (SERVER_DIR / "tls/ca.crt").read_text())
        shutil.copyfile(SERVER_DIR / "tls/server.key", tls / "privkey.pem")
        os.chmod(tls / "privkey.pem", 0o644)  # read by the gateway's own user; SERVER_DIR above it is 0700
        sh("docker", "run", "-d", "--name", LINK_GW, "--label", "orbit.lab=vm-runner-lab", "--memory", "512m", "--read-only",
           "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "--network", "host",
           "-e", f"LINK_LISTEN_ADDR=127.0.0.1:{LINK_GW_PORT}", "-e", f"LINK_METRICS_ADDR=127.0.0.1:{LINK_METRICS_PORT}",
           "-e", f"LINK_PUBLIC_KEYS={link['RUNNER_LINK_PUBLIC_KEY']}", "-e", f"LINK_GATEWAY_TOKEN={link['RUNNER_LINK_GATEWAY_TOKEN']}",
           "-e", f"LINK_API_URL=http://127.0.0.1:{API_PORT}", "-e", f"LINK_INTERNAL_API_URLS=http://127.0.0.1:{LINK_INTERNAL_PORT}",
           "-e", f"LINK_NATS_URL=nats://127.0.0.1:{NATS_PORT}", "-e", f"LINK_NATS_SEED={link['RUNNER_LINK_NATS_GATEWAY_SEED']}",
           "-e", "LINK_TLS_MODE=files", "-e", "LINK_TLS_CERT_FILE=/tls/fullchain.pem", "-e", "LINK_TLS_KEY_FILE=/tls/privkey.pem",
           "-v", f"{tls}:/tls:ro", LINK_GW_IMAGE)
    until("the link gateway", lambda: subprocess.run(["docker", "exec", LINK_GW, "/link-gateway", "health"],
                                                     capture_output=True).returncode == 0, 60, 2)
    probe = sh("sh", "-c", f"curl -sS -o /dev/null -w '%{{http_code}}' --cacert {SERVER_DIR / 'tls/ca.crt'} "
                           f"--resolve {NAME}:{LINK_GW_PORT}:127.0.0.1 https://{NAME}:{LINK_GW_PORT}/ || true").strip()
    check(f"the link gateway answers TLS as {NAME}:{LINK_GW_PORT} (HTTP {probe})", probe not in ("", "000"))
    check(f"the lab apiserver answers on 127.0.0.1:{API_PORT}, behind TLS on :{TLS_PORT}, source {sh('git', '-C', REPO, 'rev-parse', 'HEAD').strip()}", True)


def server_stop():
    sh("docker", "stop", LINK_GW, ok=False)
    for unit in (FAKE_UNIT, TLS_UNIT, API_UNIT):
        sh("systemctl", "stop", unit, ok=False)


def cmd_server(args):
    usable = args[args.index("--storage-usable") + 1] if "--storage-usable" in args else "40Gi"
    if args[0] == "start":
        server_start(usable)
    elif args[0] == "stop":
        server_stop()
        if "--all" in args:
            sh("docker", "stop", PG, NATS, ok=False)
    elif args[0] == "restart":
        sh("systemctl", "stop", API_UNIT, ok=False)
        server_start(usable)
    else:
        sys.exit(__doc__)


# --- the walk -----------------------------------------------------------------------------------------

def http(method, path, body=None, token=None, raw=None, headers=None, timeout=60):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    request = urllib.request.Request(API + path, data=data, method=method)
    if body is not None:
        request.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        request.add_header(k, v)
    if token:
        request.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            text = response.read()
            status = response.status
    except urllib.error.HTTPError as error:
        text, status = error.read(), error.code
    try:
        return status, json.loads(text)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return status, text


def sql(query):
    """Rows as JSON, from the lab's own database."""
    said = sh("docker", "exec", "-i", PG, "psql", "-U", "orbit", "-d", "orbit", "-At", "-v", "ON_ERROR_STOP=1",
              input=f"select coalesce(json_agg(lab_row), '[]') from ({query}) lab_row;\n")
    return json.loads(said.strip())


def walk_state():
    path = STATE / "walk.json"
    return json.loads(path.read_text()) if path.exists() else {}


def save_walk(state):
    private(STATE / "walk.json", json.dumps(state, indent=2))


def to_uuid(public_id):
    if re.fullmatch(r"[0-9a-f-]{36}", public_id):
        return public_id
    return sh("node", "-e", "console.log(require(process.argv[1]).toUuid(process.argv[2]))",
              REPO / "src/shared/dist/index.js", public_id).strip()


def token(state, who=None):
    """The pilot's sign-in, or the administrator's (who="admin"), refreshed by signing in again when it has lapsed."""
    account = state[who] if who else state
    status, _ = http("GET", "/managed-runner", token=account.get("accessToken"))
    if status == 401 or not account.get("accessToken"):
        status, answer = http("POST", "/auth/login", {"email": account["email"], "password": account["password"]})
        assert status in (200, 201), (status, answer)
        account["accessToken"] = answer["accessToken"]
        save_walk(state)
    return account["accessToken"]


def fake_key(t):
    """The stand-in model's key, without which a runner waits in STARTING (MODEL_UNAVAILABLE). Answers its slug."""
    status, key = http("POST", "/providers/mine", {"label": "FAKE model (lab, not a model)", "presetSlug": "deepseek",
                                                    "baseUrl": f"http://{HOST}:{FAKE_PORT}/anthropic", "apiKey": FAKE_KEY}, token=t)
    assert status in (200, 201), (status, key)
    return key["slug"]


def sign_in(account):
    """A sign-in, which also gives an eligible account its runner (managed-runner.service.ts signedIn)."""
    status, answer = http("POST", "/auth/login", {"email": account["email"], "password": account["password"]})
    assert status in (200, 201), (status, answer)
    account.update(accessToken=answer["accessToken"], userId=answer["user"]["id"], userUuid=to_uuid(answer["user"]["id"]))


def mapping(state):
    rows = sql(f"select m.*, m.reservation::text as reservation_text from managed_runner m where m.owner_id = '{state['userUuid']}' "
               f"and m.deleted_at is null")
    return rows[0] if rows else None


def wait_ready(state, before=None, seconds=900, vm=True, above=None):
    """READY on a Pod other than `before`'s. The generation moves on when a runner stops (a sleep included), not when
    it starts, so a wake is told by its Pod; `above` asks for a generation past it as well (a start after a failed one)."""
    old_pod = (before or {}).get("pod_uid")
    what = f"READY on a new Pod" + (f", generation above {above}" if above is not None else "")
    def ready():
        m = mapping(state)
        if m["management_state"] == "FAILED":
            raise RuntimeError(f"FAILED: {m['last_error']}")
        fresh = m["pod_uid"] and m["pod_uid"] != old_pod and (above is None or m["generation"] > above)
        return m if m["management_state"] == "READY" and fresh else None
    started = time.time()
    try:
        m = until(what, ready, seconds, 3)
    except RuntimeError as error:
        m = mapping(state)
        check(what, False, f"{error}; now {m['management_state']} gen {m['generation']} Pod {m['pod_uid']} {m['last_error']}")
        return m
    pod = kget("-n", RUNNERS, "pod", f"mr-{m['runner_id']}") or {}
    is_vm = any((v.get("csi") or {}).get("driver") == "blk.orbit.dev" for v in pod.get("spec", {}).get("volumes", []))
    say(f"READY: generation {m['generation']}, {time.time() - started:.0f} s, Pod {pod.get('metadata', {}).get('uid')} on "
        f"{pod.get('spec', {}).get('nodeName')}, {'VM' if is_vm else 'runc'}")
    check(f"generation {m['generation']} is READY as a {'VM' if vm else 'runc'} Pod on "
          f"{NODE_SPEC['vm' if vm else 'k3s'][0]}", is_vm == vm and pod["spec"]["nodeName"] == NODE_SPEC["vm" if vm else "k3s"][0],
          json.dumps(pod.get("spec", {}).get("volumes")))
    return m


def record(runner, generation):
    cm = kget("-n", SYSTEM, "configmap", f"blk-{runner}-{generation}")
    if not cm:
        return None
    return {**json.loads(cm["data"]["daemon.json"]), "immutable": cm.get("immutable", False)}


def unit_state(runner):
    """The storage daemon's unit on the node, by name: systemctl show prints its properties in its own order."""
    said = on("vm", f"systemctl show -p ActiveState -p InvocationID -p MainPID orbit-blk-{runner}.service", ok=False)
    return dict(line.split("=", 1) for line in said.splitlines() if "=" in line)


def rbd_status(state):
    return ceph("rbd", "status", f"{POOL}/{RADOS_NAMESPACE}/{state['image']}", ok=False)


def watchers(state):
    return re.findall(r"watcher=(\S+)", rbd_status(state))


def console(runner, lines=80):
    return kubectl("-n", RUNNERS, "logs", f"mr-{runner}", "-c", "vmm", f"--tail={lines}", ok=False)


def facts(state, label):
    """What the walk keeps of a runner at a point: its row, Pod, record, unit, watchers."""
    m = mapping(state)
    gen = m["generation"]
    rec = record(m["runner_id"], gen)
    found = {"label": label, "at": now(), "state": m["management_state"], "generation": gen, "vmShape": m["vm_shape"],
             "podUid": m["pod_uid"], "pvcUid": m["pvc_uid"], "volumeHandle": m["volume_handle"],
             "volumeInitializedAt": m["volume_initialized_at"], "lastError": m["last_error"],
             "record": rec and {"stop": rec.get("stop"), "rbdOpen": ((rec.get("start") or {}).get("daemon") or {}).get("rbdOpen"),
                                "daemon": (rec.get("start") or {}).get("daemon"), "immutable": rec["immutable"]},
             "unit": unit_state(m["runner_id"]), "watchers": watchers(state),
             "records": sorted(c["metadata"]["name"] for c in (kget("-n", SYSTEM, "configmaps", "-l", f"blk.orbit.dev/runner={m['runner_id']}") or {"items": []})["items"])}
    print(json.dumps(found, indent=1, default=str), flush=True)
    return found


def run_in_session(state, command, word, seconds=300, new_session=False, wait=True):
    """A turn whose engine runs `command` with its own Bash tool (fake-model.py's FAKE-SH), in the session's worktree.
    Returns the tool result's text, once it is in the session's events."""
    t = token(state)
    encoded = base64.b64encode(command.encode()).decode()
    marker = f"VMLAB-{word.upper()}"
    prompt = f"{marker} FAKE-SH {encoded} {word}"
    since = sql("select now()::text as t")[0]["t"]
    if new_session or not state.get("session"):
        status, session = http("POST", "/sessions", {"workspaceId": state["workspaceId"], "prompt": prompt, "title": f"vm lab {word}",
                                                     "provider": state["provider"], "permissionMode": "bypassPermissions"}, token=t)
        assert status in (200, 201), (status, session)
        state["session"], state["sessionUuid"] = session["id"], to_uuid(session["id"])
        save_walk(state)
    else:
        status, answer = http("POST", f"/sessions/{state['session']}/turns", {"clientTurnId": str(uuid.uuid4()), "content": prompt}, token=t)
        assert status in (200, 201, 202), (status, answer)
    if not wait:
        return None
    rows = until(f"the result of {word}", lambda: sql(
        f"select seq, type, payload::text as p, ingested_at::text as at from run_event where session_id = '{state['sessionUuid']}' "
        f"and type = 'tool_result' and ingested_at > '{since}' and payload::text like '%{marker}-END%' order by seq limit 1"), seconds, 2)
    text = json.loads(rows[0]["p"])
    flat = json.dumps(text)
    return flat


def sh_marked(word, body):
    """A command whose output the walk can find: its lines, then a marker the payload alone does not contain."""
    return f"{body}\necho VMLAB-{word.upper()}-END\n"


def said(result, key):
    found = re.search(rf"{key}=([^\s\\\\\"]*)", result or "")
    return found.group(1) if found else None


def walk_first_wake():
    """A new account's runner, VM from its first start: its volume empty, formatted in the guest."""
    state = walk_state()
    # A storage pool with room for one volume (6 GiB less 2 GiB headroom), which the administrator's own runner takes
    # first: the pilot's runner then waits for capacity with no compute held and no Pod, the only state but REQUESTED in
    # which a runner that never started may be switched (section 4 asks for ready or asleep). A sign-in gives an account
    # its runner, so the pilot is made only once the pool is taken.
    if not state.get("admin"):
        admin = {"email": "admin@vmlab.invalid", "password": secrets.token_hex(12)}
        sh("systemctl", "stop", API_UNIT, ok=False)
        server_start("6Gi")
        status, answer = http("POST", "/auth/bootstrap", {**admin, "name": "VM lab administrator"})
        assert status in (200, 201), (status, answer)
        sign_in(admin)
        admin["provider"] = fake_key(admin["accessToken"])
        state["admin"] = admin
        save_walk(state)
    admin = state["admin"]
    a = token(state, "admin")
    if not state.get("email"):
        held = until("the administrator's runner holding the pool's storage",
                     lambda: (r := mapping(admin)) and r["management_state"] in ("PROVISIONING", "STARTING", "READY") and r, 180)
        say(f"the administrator's runner: {held['management_state']}, the pool's one volume held")
        pilot = {"email": "vm-pilot@vmlab.invalid", "password": secrets.token_hex(12)}
        status, answer = http("POST", "/admin/users", {**pilot, "name": "VM lab pilot"}, token=a)
        assert status in (200, 201), (status, answer)
        sign_in(pilot)
        state.update(pilot)
        save_walk(state)
    t = token(state)
    status, prefs = http("PATCH", "/users/me/preferences", {"defaultPermissionMode": "bypassPermissions"}, token=t)
    if not mapping(state):  # a sign-in that could not record it leaves it to an explicit ensure
        status, answer = http("POST", "/managed-runner/ensure", {"idempotencyKey": str(uuid.uuid4())}, token=t)
        assert status in (200, 202), (status, answer)
    m = until("a mapping", lambda: mapping(state), 60)
    say(f"the mapping: {m['management_state']} {m['last_error']}")
    if not state.get("provider"):
        state["provider"] = fake_key(t)
        save_walk(state)
    if not m["vm_shape"]:  # a run again after the switch has nothing of this left to see
        m = until("waiting for capacity", lambda: (r := mapping(state))["management_state"] in ("WAITING_CAPACITY", "READY", "STARTING", "PROVISIONING") and r, 120)
        check("the new runner waits for storage, nothing created", m["management_state"] == "WAITING_CAPACITY" and not m["pvc_uid"] and not m["pod_uid"],
              f"{m['management_state']} {m['last_error']}")
        # The runbook's section 4, as written: an administrator's own sign-in.
        status, answer = http("PUT", f"/admin/users/{state['userId']}/cloud-runner-vm-shape", {"enabled": True}, token=a)
        check(f"PUT cloud-runner-vm-shape {{\"enabled\": true}} answers {status} {answer}", status == 200 and answer == {"vmShape": True})
    sh("systemctl", "stop", API_UNIT)
    server_start("40Gi")
    # Its part done: asleep, its compute free (a managed runner cannot be deleted yet: 409 MANAGED_RUNNER_TRANSITION_REFUSED),
    # once it is ready (a STARTING one is not put to sleep).
    until("the administrator's runner READY", lambda: mapping(admin)["management_state"] == "READY", 600, 5)
    status, answer = http("POST", "/managed-runner/sleep", {"idempotencyKey": str(uuid.uuid4()), "revision": mapping(admin)["revision"]},
                          token=token(state, "admin"))
    say(f"the administrator's runner put to sleep: {status} {answer.get('state') if isinstance(answer, dict) else answer}")
    m = wait_ready(state)
    pod = kget("-n", RUNNERS, "pod", f"mr-{m['runner_id']}")
    env = {e["name"]: e.get("value") for e in pod["spec"]["containers"][0]["env"]}
    check("the first Pod asks the guest to format the empty volume (ORBIT_FORMAT=1)", env.get("ORBIT_FORMAT") == "1", env)
    pvc = kget("-n", RUNNERS, "pvc", m["pvc_name"])
    pv = kget("pv", pvc["spec"]["volumeName"])
    attrs = pv["spec"]["csi"]["volumeAttributes"]
    state.update(runner=m["runner_id"], image=attrs["imageName"], pvName=pv["metadata"]["name"])
    save_walk(state)
    check(f"its volume is {POOL}/{RADOS_NAMESPACE}/{attrs['imageName']}", attrs.get("radosNamespace") == RADOS_NAMESPACE, attrs)
    text = console(m["runner_id"], 400)
    print("\n".join(l for l in text.splitlines() if re.search(r"mkfs|volume|xfs|format|mount|orbit-vm-init", l, re.I))[-4000:])
    check("the guest formatted it: \"formatting the empty volume\" on its console", "formatting the empty volume" in text, text[-2000:])
    check("the manager recorded the volume initialized", m["volume_initialized_at"] is not None)
    f = facts(state, "first wake")
    check("its daemon record is open and names one watcher, the image's only one",
          f["record"] and f["record"]["rbdOpen"] is True and f["record"]["stop"] is None and len(f["watchers"]) == 1, f)
    host_maps = sh("sh", "-c", "ls /sys/bus/rbd/devices 2>/dev/null; lsblk -rno NAME | grep -E '^(rbd|nbd)[0-9]+$' || true").strip()
    node_maps = on("vm", "ls /sys/bus/rbd/devices 2>/dev/null; lsblk -rno NAME,SIZE | awk '$2 != \"0B\"' | grep -E '^(rbd|nbd)[0-9]+ ' || true").strip()
    check("neither this host nor the VM node maps the volume", not node_maps, f"host: {host_maps!r} node: {node_maps!r}")


def walk_session():
    state = walk_state()
    t = token(state)
    if not state.get("workspaceId"):
        status, runners = http("GET", "/runners", token=t)
        runner = next(r for r in runners if to_uuid(r["id"]) == state["runner"])
        status, ws = http("POST", "/workspaces", {"name": "vm lab", "runnerId": runner["id"], "workDir": "/home/orbit/orbit-repos/vmlab",
                                                   "enableWorktree": True, "autoInitGit": True}, token=t)
        assert status in (200, 201), (status, ws)
        state["workspaceId"] = ws["id"]
        save_walk(state)
    word = "session"
    nonce = secrets.token_hex(8)
    result = run_in_session(state, sh_marked(word, f"set -e; uname -r; id -u; pwd; echo vm-lab-session-{nonce} > vmlab-session.txt; git add vmlab-session.txt; "
                                                   f"git -c user.email=lab@vmlab.invalid -c user.name=lab commit -qm 'vm lab session {nonce}'; "
                                                   "echo COMMIT=$(git rev-parse HEAD); echo SUBJECT=$(git log -1 --format=%s | tr ' ' _); "
                                                   "echo ROOTDEV=$(findmnt -no SOURCE,FSTYPE /home/orbit | tr ' ' :)"), word, new_session=True)
    print(result[:3000])
    session = sql(f"select assigned_runner_id::text as r from session where id = '{state['sessionUuid']}'")[0]
    check("the session ran on the VM runner", session["r"] == state["runner"], session)
    state["commit"], state["sessionFile"] = said(result, "COMMIT"), f"vm-lab-session-{nonce}"
    save_walk(state)
    check(f"the engine committed in the guest: {state['commit']} 'vm lab session {nonce}', on {said(result, 'ROOTDEV')}",
          bool(state["commit"]) and said(result, "SUBJECT") == f"vm_lab_session_{nonce}" and "xfs" in (said(result, "ROOTDEV") or ""), result[-1500:])


def drive_upload(t, name, data):
    status, up = http("POST", "/drive/uploads", {"name": name, "size": len(data)}, token=t)
    assert status in (200, 201), (status, up)
    status, chunk = http("PUT", f"/drive/uploads/{up['id']}/chunks/0", raw=data, token=t,
                         headers={"X-Orbit-Chunk-Sha256": hashlib.sha256(data).hexdigest(), "Content-Type": "application/octet-stream"})
    assert status in (200, 201), (status, chunk)
    status, done = http("POST", f"/drive/uploads/{up['id']}/complete", token=t)
    assert status in (200, 201), (status, done)
    return done


def drive_entry(t, name):
    status, listed = http("GET", "/drive/entries", token=t)
    assert status == 200, (status, listed)
    items = listed["entries"]  # GET /drive/entries: {folder, entries, nextCursor}
    return next((e for e in items if e.get("name") == name), None)


def walk_drive():
    state = walk_state()
    t = token(state)
    data = os.urandom(256 * 1024)
    name = f"from-owner-{int(time.time())}.bin"
    drive_upload(t, name, data)
    word = "drive"
    nonce = secrets.token_hex(8)
    # ~/Drive is a link to the mount (/run/orbit-drive/drive): -T names the filesystem that holds it, and $D/ follows it.
    result = run_in_session(state, sh_marked(word, f"set -e; D=$HOME/Drive; findmnt -no FSTYPE -T $D/ | sed 's/^/FSTYPE=/'; "
                                                   f"echo READ=$(sha256sum $D/{name} | cut -c1-64); "
                                                   f"echo 'written in the guest of a VM runner {nonce}' > $D/from-guest.txt; sync $D/from-guest.txt; "
                                                   f"echo WROTE=$(sha256sum $D/from-guest.txt | cut -c1-64); ls -ln $D/ | tail -n +2 | awk '{{print \"LS=\"$3\":\"$4\":\"$9}}'"), word)
    print(result[:3000])
    check("the Drive is mounted in the guest", said(result, "FSTYPE") == "fuse.orbit-drive", result[-1500:])
    check("the guest reads the owner's file whole", said(result, "READ") == hashlib.sha256(data).hexdigest(), result[-1500:])
    entry = until("from-guest.txt in the owner's Drive", lambda: drive_entry(t, "from-guest.txt"), 120, 3)
    status, content = http("GET", f"/drive/entries/{entry['id']}/content", token=t)
    content = content if isinstance(content, bytes) else json.dumps(content).encode()
    check("the owner reads the file the guest wrote", status == 200 and hashlib.sha256(content).hexdigest() == said(result, "WROTE"),
          f"{status} {content[:200]!r}")


def walk_sleep():
    state = walk_state()
    t = token(state)
    before = mapping(state)
    if before["management_state"] != "SLEEPING":  # a run again on a runner already asleep looks at the same generation
        state["sleptGeneration"] = before["generation"]
        save_walk(state)
    slept = state["sleptGeneration"]
    if before["management_state"] != "SLEEPING":  # asleep, a sleep is refused (409 MANAGED_RUNNER_TRANSITION_REFUSED)
        status, answer = http("POST", "/managed-runner/sleep", {"idempotencyKey": str(uuid.uuid4()), "revision": before["revision"]}, token=t)
        say(f"sleep: {status} {json.dumps(answer)[:300]}")
        check("the owner's sleep is accepted", status in (200, 202), answer)
    m = until("SLEEPING", lambda: (r := mapping(state))["management_state"] == "SLEEPING" and r, 600, 3)
    rec = record(m["runner_id"], slept)
    f = facts(state, "asleep")
    check("the Pod is gone", not kget("-n", RUNNERS, "pod", f"mr-{m['runner_id']}"))
    check(f"the record of generation {slept} is STOPPED and immutable",
          rec and (rec.get("stop") or {}).get("verdict") == "STOPPED" and rec["immutable"], rec and rec.get("stop"))
    check("no storage daemon, no watcher", f["unit"].get("ActiveState") in ("inactive", "failed", None)
          and f["unit"].get("MainPID") in ("0", None) and not f["watchers"], f)
    pool = sql("select kvm_slots_reserved from managed_runner_capacity")
    check(f"its KVM slot is given back: {pool}", pool and pool[0]["kvm_slots_reserved"] == 0)


def walk_wake():
    state = walk_state()
    before = mapping(state)
    word = "wake"
    # A message to the sleeping runner's session wakes it.
    run_in_session(state, sh_marked(word, f"set -e; git log --format=%H -1 | sed 's/^/COMMIT=/'; cat vmlab-session.txt | sed 's/^/FILE=/'; "
                                          f"ls $HOME/Drive | grep -c from-guest | sed 's/^/DRIVE=/'"), word, wait=False)
    m = wait_ready(state, before)
    pod = kget("-n", RUNNERS, "pod", f"mr-{m['runner_id']}")
    env = {e["name"]: e.get("value") for e in pod["spec"]["containers"][0]["env"]}
    check("a wake does not format again (ORBIT_FORMAT=0)", env.get("ORBIT_FORMAT") == "0", env)
    check("the same claim", m["pvc_uid"] == before["pvc_uid"] and m["volume_handle"] == before["volume_handle"])
    rows = until("the wake's answer", lambda: sql(f"select payload::text as p from run_event where session_id = '{state['sessionUuid']}' and type = 'tool_result' "
                                                   f"and payload::text like '%VMLAB-WAKE-END%' order by seq desc limit 1"), 300, 2)
    result = rows[0]["p"]
    check("the commit, the file and the Drive file are there after the wake",
          said(result, "COMMIT") == state["commit"] and said(result, "FILE") == state["sessionFile"] and said(result, "DRIVE") == "1", result[-1500:])
    facts(state, "awake")


def walk_stop_writes():
    """An operator's stop (the runbook's `delete pod`) while the engine writes and syncs to the volume."""
    state = walk_state()
    before = mapping(state)
    word = "writes"
    # A file of this run's own, and a writer that does nothing where it already is: after a runner restart the session
    # resumes the interrupted turn and tells the model not to repeat side effects, which the stand-in model does anyway.
    nonce = secrets.token_hex(4)
    log, marked = f"vmlab-writes-{nonce}.log", f"vmlab-writes-{nonce}.synced"
    state["writesLog"] = log
    save_walk(state)
    writer = (f"F={log}; if [ -e $F ]; then echo ALREADY=$(wc -l < $F); exit 0; fi; i=0; end=$((SECONDS+150)); "
              "while [ $SECONDS -lt $end ]; do i=$((i+1)); "
              "printf 'line %08d %s\\n' $i $(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \\n') >> $F; sync $F; "
              f"[ $((i % 50)) = 0 ] && echo SYNCED=$i > {marked} && sync {marked}; done; echo DONE=$i")
    run_in_session(state, sh_marked(word, writer), word, wait=False)
    time.sleep(40)
    say(f"deleting Pod mr-{before['runner_id']} while it writes")
    started = time.time()
    stopped_at = sql("select now()::text as t")[0]["t"]
    code, out = runbook(f'$K -n "$MANAGED_RUNNER_NAMESPACE" delete pod mr-{before["runner_id"]} --wait=false')
    check("the runbook's delete pod", code == 0, out)
    # Each second: once the next generation is up, the stopped one's record is cleared away.
    rec = until("the record of the stopped generation", lambda: (r := record(before["runner_id"], before["generation"])) and r.get("stop") and r, 400, 1)
    say(f"generation {before['generation']} ended after {time.time() - started:.0f} s: {json.dumps(rec['stop'])[:600]}")
    check("the stopped generation's record is STOPPED", rec["stop"].get("verdict") == "STOPPED", rec["stop"])
    m = wait_ready(state, before)
    interrupted = until("the interrupted tool call's record", lambda: sql(
        f"select payload::text as p from run_event where session_id = '{state['sessionUuid']}' and type = 'tool_result' "
        f"and ingested_at > '{stopped_at}' and payload->>'interrupted' = 'runner_restart' limit 1"), 120, 2)
    check("the session records the writer's call as interrupted by the runner's restart", bool(interrupted), interrupted)
    # The resumed turn ends before the check is sent, so the check is a turn of its own.
    until("the resumed turn's end", lambda: sql(f"select seq from run_event where session_id = '{state['sessionUuid']}' and type = 'turn_end' "
                                                 f"and ingested_at > '{stopped_at}' limit 1"), 400, 2)
    word = "afterwrites"
    result = run_in_session(state, sh_marked(word, f"n=$(wc -l < {log}); echo LINES=$n; "
                                                  f"echo BAD=$(grep -vcE '^line [0-9]{{8}} [0-9a-f]{{32}}$' {log}); "
                                                  f"echo ORDER=$(awk '{{if ($2+0 != NR) {{print \"broken@\"NR; exit}}}} END {{print \"ok\"}}' {log} | tail -1); "
                                                  f"cat {marked}; tail -c 300 {log} | tail -2 | sed 's/^/TAIL=/'"), word, 600)
    print(result[:2000])
    lines, synced = int(said(result, "LINES") or 0), int(said(result, "SYNCED") or 0)
    check(f"after the stop: {lines} lines, every one whole and in order, none lost of the {synced} last marked synced",
          said(result, "BAD") == "0" and said(result, "ORDER") == "ok" and lines >= synced > 0, result[-1500:])


def follow_to_stopped(runner, generation, seconds=400):
    """Each verdict on a generation's record, each second, until STOPPED: the first may be NOT_STOPPED, and the record
    is cleared away once the next generation is up. Answers the STOPPED stop and every verdict seen."""
    seen = []
    def stopped():
        r = record(runner, generation)
        stop = (r or {}).get("stop")
        if stop and (not seen or seen[-1]["judgedAt"] != stop.get("judgedAt")):
            seen.append({"verdict": stop.get("verdict"), "judgedAt": stop.get("judgedAt"), "proof": stop.get("proof"),
                         "holders": stop.get("holders"), "immutable": r["immutable"]})
            say(f"generation {generation}: {json.dumps(seen[-1])}")
        return stop if stop and stop.get("verdict") == "STOPPED" else None
    return until(f"generation {generation}'s record STOPPED", stopped, seconds, 1), seen


def started_after(m, stop, generation, seen):
    """The next generation's storage daemon started after the old one was judged STOPPED: never beside it."""
    nxt = record(m["runner_id"], m["generation"]) or {}
    started = ((nxt.get("start") or {}).get("daemon") or {}).get("startedAt", "")
    check(f"generation {m['generation']}'s storage daemon started at {started}, after generation {generation} was judged "
          f"STOPPED at {stop.get('judgedAt')}: never beside it", bool(started) and started > stop.get("judgedAt", "~"), {"seen": seen, "next": started})


def walk_daemon_kill():
    state = walk_state()
    before = mapping(state)
    unit = f"orbit-blk-{before['runner_id']}.service"
    said_unit = on("vm", f"systemctl show -p MainPID -p InvocationID {unit}")
    say(f"SIGKILL to the storage daemon: {said_unit.split()}")
    on("vm", f"systemctl kill -s KILL {unit}")
    # The first verdict may be NOT_STOPPED: Ceph keeps a killed client's watch until it times out, and the plugin
    # judges again.
    stop, seen = follow_to_stopped(before["runner_id"], before["generation"])
    print(json.dumps(stop, indent=1))
    check("its record ends STOPPED", stop.get("verdict") == "STOPPED", seen)
    m = wait_ready(state, before)
    print(json.dumps(m["last_error"], indent=1))
    started_after(m, stop, before["generation"], seen)
    row = sql(f"select last_error::text as e from managed_runner where id = '{m['id']}'")
    word = "afterkill"
    result = run_in_session(state, sh_marked(word, f"git log --format=%H -1 | sed 's/^/COMMIT=/'; wc -l < {state['writesLog']} | sed 's/^/LINES=/'"), word, 600)
    check("the next generation runs on the same volume with the data", said(result, "COMMIT") == state["commit"] and m["pvc_uid"] == before["pvc_uid"], result[-800:])
    events = kubectl("-n", RUNNERS, "get", "events", "--sort-by=.lastTimestamp", ok=False)[-2500:]
    print(events)


def walk_grow():
    state = walk_state()
    t = token(state)
    before = mapping(state)
    pvc = kget("-n", RUNNERS, "pvc", before["pvc_name"])
    status, answer = http("PUT", f"/admin/users/{state['userId']}/cloud-runner-size", {"cpu": "4", "memory": "4Gi"}, token=token(state, "admin"))
    print(status, json.dumps(answer)[:800])
    check("the administrator's resize to 4 cores is accepted", status == 200, answer)
    m = wait_ready(state, before, 1200)
    pvc2 = kget("-n", RUNNERS, "pvc", before["pvc_name"])
    pv = kget("pv", pvc2["spec"]["volumeName"])
    info = ceph("rbd", "info", f"{POOL}/{RADOS_NAMESPACE}/{state['image']}", "--format", "json")
    size = json.loads(info)["size"]
    print(json.dumps({"pvcBefore": pvc["spec"]["resources"], "pvc": pvc2["spec"]["resources"], "pvcStatus": pvc2["status"],
                      "pv": pv["spec"]["capacity"], "rbdBytes": size}, indent=1))
    check("the claim, the PV and the RBD image grew to 8 GiB", pv["spec"]["capacity"]["storage"] == "8Gi" and size == 8 << 30)
    word = "grown"
    result = run_in_session(state, sh_marked(word, "echo SIZE=$(df -B1 --output=size /home/orbit | tail -1 | tr -d ' '); nproc | sed 's/^/CPUS=/'; "
                                                   "git log --format=%H -1 | sed 's/^/COMMIT=/'"), word, 600)
    grown = int(said(result, "SIZE") or 0)
    check(f"the guest's file system is the new size ({grown} bytes), with 4 CPUs and the data", grown > 7 << 30 and said(result, "CPUS") == "4"
          and said(result, "COMMIT") == state["commit"], result[-800:])
    print("\n".join(l for l in console(m["runner_id"], 400).splitlines() if re.search(r"grow|xfs", l, re.I)))


def walk_old_daemon():
    """A wake while the old generation's storage daemon still runs: the plugin is away while the runner goes to sleep,
    so nobody stops its daemon; the wake must wait for that daemon's end, and start after it, never beside it."""
    state = walk_state()
    t = token(state)
    before = mapping(state)
    unit = unit_state(before["runner_id"])
    say(f"the daemon of generation {before['generation']}: {unit}")
    # The plugin goes from the node (its DaemonSet selects nothing there); the storage daemons, the node's units, stay.
    kubectl("-n", SYSTEM, "patch", "daemonset/orbit-blk-csi", "--type=json", "-p",
            json.dumps([{"op": "add", "path": "/spec/template/spec/nodeSelector/orbit.dev~1vmlab-away", "value": "yes"}]))
    until("the plugin is gone", lambda: not kubectl("-n", SYSTEM, "get", "pods", "-l", "app.kubernetes.io/name=orbit-blk-csi", "-o", "name"), 120, 2)
    status, answer = http("POST", "/managed-runner/sleep", {"idempotencyKey": str(uuid.uuid4()), "revision": mapping(state)["revision"]}, token=t)
    check(f"sleep accepted: {status}", status in (200, 202), answer)
    time.sleep(90)
    m = mapping(state)
    say(f"90 s later: {m['management_state']} {m['last_error']}; unit {unit_state(before['runner_id'])}")
    still = unit_state(before["runner_id"])
    check("the old daemon still runs with the plugin away", still.get("ActiveState") == "active", still)
    word = "olddaemon"
    run_in_session(state, sh_marked(word, "git log --format=%H -1 | sed 's/^/COMMIT=/'"), word, wait=False)
    time.sleep(90)
    m = mapping(state)
    pods = kubectl("-n", RUNNERS, "get", "pods", "-o", "wide", ok=False)
    f = facts(state, "wake while the old daemon runs")
    print(pods)
    new_pod = kget("-n", RUNNERS, "pod", f"mr-{m['runner_id']}")
    running_new = new_pod and (new_pod["metadata"].get("annotations") or {}).get("orbit.dev/generation") != str(before["generation"]) and \
        new_pod.get("status", {}).get("phase") == "Running"
    check("while the old daemon runs, no new generation runs on the volume and it has one watcher",
          not running_new and len(f["watchers"]) <= 1 and m["management_state"] != "READY", f"{m['management_state']} {m['last_error']} {pods}")
    kubectl("-n", SYSTEM, "patch", "daemonset/orbit-blk-csi", "--type=json", "-p",
            json.dumps([{"op": "remove", "path": "/spec/template/spec/nodeSelector/orbit.dev~1vmlab-away"}]))
    stop, seen = follow_to_stopped(before["runner_id"], before["generation"], 900)
    check("the plugin came back, ended the old daemon and sealed its record STOPPED", stop.get("verdict") == "STOPPED", seen)
    m = wait_ready(state, before, 900)
    started_after(m, stop, before["generation"], seen)
    rows = until("the answer", lambda: sql(f"select payload::text as p from run_event where session_id = '{state['sessionUuid']}' and type = 'tool_result' "
                                            f"and payload::text like '%VMLAB-OLDDAEMON-END%' limit 1"), 300, 2)
    check("the waiting message is answered on the new generation", said(rows[0]["p"], "COMMIT") == state["commit"], rows[0]["p"][-500:])


def walk_shape(enabled):
    state = walk_state()
    t = token(state)
    before = mapping(state)
    status, answer = http("PUT", f"/admin/users/{state['userId']}/cloud-runner-vm-shape", {"enabled": enabled}, token=token(state, "admin"))
    check(f"PUT cloud-runner-vm-shape {{\"enabled\": {str(enabled).lower()}}}: {status} {answer}", status == 200 and answer == {"vmShape": enabled})
    m = wait_ready(state, before, 1200, vm=enabled)
    check("the same claim and volume", m["pvc_uid"] == before["pvc_uid"] and m["volume_handle"] == before["volume_handle"])
    word = "shape" + ("vm" if enabled else "runc")
    result = run_in_session(state, sh_marked(word, "git log --format=%H -1 | sed 's/^/COMMIT=/'; cat vmlab-session.txt | sed 's/^/FILE=/'; "
                                                   "findmnt -no FSTYPE,SOURCE /home/orbit | tr ' ' : | sed 's/^/MOUNT=/'; "
                                                   "touch shape-$(date +%s).txt; ls shape-*.txt | wc -l | sed 's/^/SHAPES=/'"), word, 600)
    check(f"the files from before, on {said(result, 'MOUNT')}", said(result, "COMMIT") == state["commit"] and said(result, "FILE") == state["sessionFile"],
          result[-800:])
    shapes = int(said(result, "SHAPES") or 0)
    if "shapes" in state:
        check(f"what the other shape wrote is here: {shapes} shape files, {state['shapes']} before", shapes == state["shapes"] + 1)
    state["shapes"] = shapes
    save_walk(state)


def walk_runc():
    walk_shape(False)
    state = walk_state()
    m = mapping(state)
    rec = record(m["runner_id"], m["generation"])
    check("a runc generation has no daemon record", rec is None)


def walk_vm_again():
    walk_shape(True)


def failed_start(label, break_it, mend_it, refused_before_start=False):
    """A fault on the lab VM node while a wake comes. Either the plugin's own Ceph check refuses it before any record
    or daemon (refused_before_start), or the storage daemon's start fails before RBD is opened and its record seals
    STOPPED. Neither writes a receipt or powers off the node, and once mended the runner starts and answers."""
    state = walk_state()
    t = token(state)
    until("READY before the fault", lambda: mapping(state)["management_state"] == "READY", 900, 3)
    # Sleep never interrupts work: a turn still ending from the step before is MANAGED_RUNNER_BUSY, so ask again.
    def slept():
        status, answer = http("POST", "/managed-runner/sleep", {"idempotencyKey": str(uuid.uuid4()), "revision": mapping(state)["revision"]}, token=t)
        return (status, answer) if status != 409 or (answer or {}).get("code") != "MANAGED_RUNNER_BUSY" else None
    status, answer = until("sleep accepted once the runner is idle", slept, 300, 10)
    check(f"{label}: sleep accepted: {status}", status in (200, 202), answer)
    before = mapping(state)
    until("SLEEPING", lambda: mapping(state)["management_state"] == "SLEEPING", 600, 3)
    asleep = mapping(state)
    break_it()
    gen = None
    try:
        boots = on("vm", "journalctl --list-boots --no-pager | tail -1 | awk '{print $2}'").strip()
        word = label.replace("-", "")
        run_in_session(state, sh_marked(word, "git log --format=%H -1 | sed 's/^/COMMIT=/'"), word, wait=False)
        if refused_before_start:
            def refused():
                m = mapping(state)
                if not m["pod_uid"] or m["pod_uid"] == asleep["pod_uid"]:
                    return None
                events = json.loads(kubectl("-n", RUNNERS, "get", "events", "--field-selector", f"involvedObject.uid={m['pod_uid']}", "-o", "json"))
                said_ = [e.get("message", "") for e in events["items"] if e.get("reason") == "FailedMount"]
                return (m, said_[-1]) if said_ else None
            m, why = until("the wake's Pod refused its volume", refused, 600, 5)
            say(f"generation {m['generation']}'s Pod {m['pod_uid']}: {why[-400:]}")
            time.sleep(120)
            m = mapping(state)
            rec = record(before["runner_id"], m["generation"])
            unit = unit_state(before["runner_id"])
            print(json.dumps({"state": m["management_state"], "generation": m["generation"], "lastError": m["last_error"],
                              "record": rec and {"start.daemon": rec.get("start", {}).get("daemon"), "stop": rec.get("stop")}, "unit": unit},
                             indent=1, default=str))
            check(f"{label}: the plugin's Ceph check refused the start before any daemon: {why[-200:]}",
                  "cannot read Ceph watchers" in why and (rec is None or not (rec.get("start") or {}).get("daemon"))
                  and unit.get("ActiveState") != "active", rec)
            check(f"{label}: the runner waits, it is not READY and not FAILED", m["management_state"] not in ("READY", "FAILED"), m["last_error"])
            shown = m["last_error"] or {}
            check(f"{label}: the runner's last error says why: {shown.get('code')}: {shown.get('detail')}",
                  shown.get("code") == "VOLUME_NOT_MOUNTED" and "Ceph" in (shown.get("detail") or ""), shown)
        else:
            gen = until("a generation whose start failed", lambda: next(
                (g for g in range(before["generation"] + 1, before["generation"] + 6)
                 if (r := record(before["runner_id"], g)) and r.get("stop")), None), 900, 5)
            rec = record(before["runner_id"], gen)
            print(json.dumps({"start": {k: (rec.get("start") or {}).get(k) for k in ("rbdOpen", "daemon")}, "stop": rec.get("stop")}, indent=1))
            stop = rec["stop"]
            # BEFORE_RBD_OPEN when the start failed before the open was attempted; once the open intent is recorded, the
            # stop needs the usual proof from the node and from Ceph.
            check(f"{label}: generation {gen}'s record sealed STOPPED, proof {stop.get('proof')}",
                  stop.get("verdict") == "STOPPED" and stop.get("proof") in ("BEFORE_RBD_OPEN", "NODE_AND_CEPH") and rec["immutable"], stop)
            m = until("the manager past the sealed generation by itself", lambda: (lambda m: m if m["generation"] > gen else None)(mapping(state)), 600, 3)
            shown = m["last_error"] or {}
            print(json.dumps({"state": m["management_state"], "generation": m["generation"], "lastError": shown}, indent=1, default=str))
            check(f"{label}: with the fault still there, the manager retired generation {gen} by itself and went on to {m['generation']}: "
                  f"{shown.get('code')}", m["generation"] > gen and shown.get("code") in ("POD_RESTARTING_VOLUME_FAILED", "POD_VOLUME_FAILED", "VOLUME_NOT_MOUNTED"), shown)
        receipts = kubectl("-n", RUNNERS, "get", "configmaps", "-o", "name", ok=False)
        check(f"{label}: no fencing receipt was written, the node was not powered off",
              "mr-fence-" not in receipts and on("vm", "journalctl --list-boots --no-pager | tail -1 | awk '{print $2}'").strip() == boots, receipts)
        plugin_log = kubectl("-n", SYSTEM, "logs", "daemonset/orbit-blk-csi", "-c", "plugin", "--since=20m", ok=False)
        print("\n".join(l for l in plugin_log.splitlines() if before["runner_id"] in l)[-3000:])
    finally:
        mend_it()
    if mapping(state)["management_state"] == "FAILED":
        status, answer = http("POST", "/managed-runner/retry", {"idempotencyKey": str(uuid.uuid4()), "revision": mapping(state)["revision"]}, token=token(state))
        check(f"{label}: FAILED while broken; a retry once mended: {status}", status in (200, 202), answer)
        until("off FAILED", lambda: mapping(state)["management_state"] != "FAILED", 60, 1)
    m = wait_ready(state, asleep, 1200, above=gen)
    if gen is not None:
        check(f"{label}: once mended, a new generation ({m['generation']}) starts past the failed one ({gen})", m["generation"] > gen)
    rows = until("the answer", lambda: sql(f"select payload::text as p from run_event where session_id = '{state['sessionUuid']}' and type = 'tool_result' "
                                            f"and payload::text like '%VMLAB-{word.upper()}-END%' limit 1"), 300, 2)
    check(f"{label}: the waiting message is answered with the data", said(rows[0]["p"], "COMMIT") == state["commit"], rows[0]["p"][-500:])


def walk_wrong_key():
    def break_it():
        # A well-formed key of the right type that Ceph does not know.
        wrong = base64.b64encode(base64.b64decode((LAB / "secrets/blk.key").read_text().strip())[:12] + os.urandom(32)).decode()
        on("vm", "cp -a /etc/orbit-blk/ceph-key /root/orbit-vm/ceph-key.good && cat > /etc/orbit-blk/ceph-key", input=wrong + "\n")
    failed_start("wrong-key", break_it, lambda: on("vm", "cp -a /root/orbit-vm/ceph-key.good /etc/orbit-blk/ceph-key && rm /root/orbit-vm/ceph-key.good"), refused_before_start=True)


def walk_monitor_away():
    # On the lab VM node, which reaches the monitors through the lab host's NAT: its own packets to them are dropped.
    chain = "ORBIT-VMLAB-MONITORS"
    def break_it():
        on("vm", f"iptables -N {chain} && iptables -A {chain} -p tcp -d {CEPH_MONITORS} -m multiport --dports 3300,6789 -j DROP && "
                 f"iptables -I OUTPUT 1 -j {chain} && iptables -S {chain}")
    failed_start("monitor-away", break_it, lambda: on("vm", f"iptables -D OUTPUT -j {chain}; iptables -F {chain}; iptables -X {chain}"))


def walk_unstick():
    """The operator's way out of a Pod stuck on a sealed generation (task 35IhVpJCUswbMbjxBIrc1): delete the Pod,
    as the runbook does, and see the next generation start and answer what is waiting."""
    state = walk_state()
    before = mapping(state)
    say(f"stuck: {before['management_state']} generation {before['generation']} Pod {before['pod_uid']}")
    code, out = runbook(f'$K -n "$MANAGED_RUNNER_NAMESPACE" delete pod mr-{before["runner_id"]} --wait=false')
    check(f"the stuck Pod deleted: {out.strip()}", code == 0, out)
    m = wait_ready(state, before, 900, above=before["generation"])
    check(f"generation {m['generation']} starts past the stuck one ({before['generation']})", m["generation"] > before["generation"])
    for word in ("monitoraway", "wrongkey"):
        rows = sql(f"select payload::text as p from run_event where session_id = '{state['sessionUuid']}' and type = 'tool_result' "
                   f"and payload::text like '%VMLAB-{word.upper()}-END%' limit 1")
        say(f"{word}: {'answered with ' + said(rows[0]['p'], 'COMMIT') if rows else 'not answered'}")
    rows = until("the waiting message's answer", lambda: sql(f"select payload::text as p from run_event where session_id = '{state['sessionUuid']}' "
                 f"and type = 'tool_result' and payload::text like '%VMLAB-MONITORAWAY-END%' limit 1"), 300, 2)
    check("the message that waited through the fault is answered with the data", said(rows[0]["p"], "COMMIT") == state["commit"], rows[0]["p"][-500:])


WALK = {"first-wake": walk_first_wake, "session": walk_session, "drive": walk_drive, "sleep": walk_sleep, "wake": walk_wake,
        "stop-writes": walk_stop_writes, "daemon-kill": walk_daemon_kill, "grow": walk_grow, "old-daemon": walk_old_daemon,
        "runc": walk_runc, "vm-again": walk_vm_again, "wrong-key": walk_wrong_key, "monitor-away": walk_monitor_away,
        "unstick": walk_unstick}


def cmd_walk(args):
    for step in args:
        say(f"walk {step}")
        try:
            WALK[step]()
        except Exception as error:  # a step that cannot go on is a failed step, with what it saw
            import traceback
            traceback.print_exc()
            check(f"{step} ran to its end", False, error)


# --- the runbook's removal ("6. Remove everything"), then the lab's own, then the check -------------

def remove_runners():
    """6.1: every VM runner back to runc, and the runbook's four checks that none is left."""
    state = walk_state()
    m = mapping(state)
    if m and m["vm_shape"]:
        walk_shape(False)
    rows = sql("select runner_id, management_state from managed_runner where vm_shape and deleted_at is null")
    check(f"6.1 no VM runner is left: {rows}", rows == [])
    code, out = runbook("""$K -n "$MANAGED_RUNNER_NAMESPACE" get pods -o json | jq -r '.items[] | select(any(.spec.volumes[]?; .csi.driver == "blk.orbit.dev")) | .metadata.name'
echo ---
$K -n orbit-blk-system get configmaps -l blk.orbit.dev/runner -o json | jq -r '.items[] | select(.immutable != true) | .metadata.name'
echo ---
ssh "$NODE" "systemctl list-units --all --plain --no-legend 'orbit-blk-*.service'" """)
    parts = [p.strip() for p in out.rsplit("(exit", 1)[0].split("---")]
    check("6.1 no VM Pod, no open record, no storage daemon unit", code == 0 and all(not p for p in parts[-3:]) if len(parts) >= 3 else False, out)


def remove_profile():
    """6.2: runner.vm.enabled false and kvmSlots 0, and the apiserver restarted."""
    p = profile()
    p["runner"]["vm"] = {"enabled": False}
    p["capacity"]["compute"]["kvmSlots"] = 0
    sh("systemctl", "stop", API_UNIT, ok=False)
    server_start("40Gi")
    private(SERVER_DIR / "profile.json", json.dumps(p, indent=2))
    sh("systemctl", "stop", API_UNIT)
    # server_start writes the VM profile again: start the unit by hand on the one just written.
    sh("systemd-run", f"--unit={API_UNIT}", "--collect", "-q", "-p", "MemoryMax=2G", "-p", f"EnvironmentFile={SERVER_DIR / 'secrets/api.env'}",
       "-p", f"WorkingDirectory={SERVER_DIR / 'home'}", "-p", f"StandardOutput=append:{SERVER_DIR / 'logs/apiserver.log'}",
       "-p", f"StandardError=append:{SERVER_DIR / 'logs/apiserver.log'}",
       "/usr/local/bin/node", "--require", REPO / "src/android/scripts/a11-stack/loopback-only.cjs", REPO / "src/apiserver/dist/main.js")
    until("the apiserver", lambda: urllib.request.urlopen(f"{API}/health", timeout=5).status == 200, 300, 3)
    state = walk_state()
    status, answer = http("PUT", f"/admin/users/{state['userId']}/cloud-runner-vm-shape", {"enabled": True}, token=token(state, "admin"))
    check(f"6.2 with VM runners off, a switch is refused: {status} {answer}", status == 409)


def remove_manifests():
    code, out = runbook("""./render.sh "$C" | $K delete -f -
$K label node "$NODE" orbit.dev/vm-runner-
$K taint node "$NODE" orbit.dev/vm-runner-""")
    check("6.3 the manifests, the label and the taint are gone", code == 0 and SYSTEM not in kubectl("get", "ns", "-o", "name"), out)


def remove_node():
    code, out = runbook("node/node-setup.sh remove", "node")
    left = on("vm", "ls -d /etc/orbit-blk /var/lib/orbit-blk /usr/local/lib/orbit-blk /etc/apparmor.d/orbit-win-passt "
                    "/etc/systemd/system/orbit-blk-.service.d 2>/dev/null; true").strip()
    check("6.4 node-setup.sh remove leaves none of its files, the key included", code == 0 and not left, f"{out}\n{left}")


def remove_key():
    ceph("ceph", "auth", "rm", f"client.{BLK_CLIENT}")
    check(f"6.5 client.{BLK_CLIENT} is gone", f"client.{BLK_CLIENT}" not in ceph("ceph", "auth", "ls"))


def remove_lab():
    """What the lab made beyond the runbook: the pilot's volume, Ceph-CSI's key, the namespace, the VMs, the server.
    It can run again after a partial run, also once the lab's cluster is gone."""
    if (LAB / "kubeconfig.yaml").exists() and active(f"orbit-vmlab-node-k3s"):
        state = walk_state()
        m = mapping(state) if state.get("userUuid") else None
        if m and m["management_state"] != "SLEEPING":
            status, _ = http("POST", "/managed-runner/sleep", {"idempotencyKey": str(uuid.uuid4()), "revision": m["revision"]}, token=token(state))
            until("SLEEPING", lambda: mapping(state)["management_state"] == "SLEEPING", 600, 3)
        server_stop()
        for pvc in json.loads(kubectl("-n", RUNNERS, "get", "pvc", "-o", "json"))["items"]:
            kubectl("-n", RUNNERS, "delete", "pvc", pvc["metadata"]["name"], "--wait=true")
        for pv in json.loads(kubectl("get", "pv", "-o", "json"))["items"]:
            kubectl("delete", "pv", pv["metadata"]["name"])
    server_stop()
    for node in ("vm", "k3s"):
        sh("systemctl", "stop", f"orbit-vmlab-node-{node}", ok=False)
    if RADOS_NAMESPACE in ceph("rbd", "namespace", "ls", POOL):
        # A client of a stopped node keeps its watch until Ceph times it out (about 30 s).
        for image in ceph("rbd", "ls", f"{POOL}/{RADOS_NAMESPACE}", ok=False).split():
            until(f"rbd rm {image}", lambda: ceph("rbd", "rm", f"{POOL}/{RADOS_NAMESPACE}/{image}", ok=False) is not None
                  and image not in ceph("rbd", "ls", f"{POOL}/{RADOS_NAMESPACE}", ok=False).split() or None, 300, 15)
        ceph("rbd", "trash", "purge", f"{POOL}/{RADOS_NAMESPACE}", ok=False)
        # Ceph-CSI keeps its own omap objects (csi.volumes.default and the like) in the namespace: they go with it.
        for obj in ceph("rados", "-p", POOL, "-N", RADOS_NAMESPACE, "ls", ok=False).split():
            ceph("rados", "-p", POOL, "-N", RADOS_NAMESPACE, "rm", obj, ok=False)
        ceph("rbd", "namespace", "remove", f"{POOL}/{RADOS_NAMESPACE}")
    ceph("ceph", "auth", "rm", f"client.{CSI_CLIENT}", ok=False)
    sh("docker", "rm", "-f", PG, NATS, LINK_GW, ok=False)


# The images this lab built or tagged. The public bases it ran (postgres, nats, the Ceph CLI) and other work's
# orbit-vm-runner tags stay.
LAB_IMAGES = re.compile(r"^(orbit-blk-csi:|orbit-cloud-runner-vmlab:|orbit-link-gateway:vmlab$|orbit-sandbox-base:vmlab$|orbit-vm-lab/|"
                        r"orbit-vm-runner:a6da2bf4f362$|orbit-vm-rootfs:local$|lab\.invalid/)")


def lab_images():
    return [i for i in sh("docker", "images", "--format", "{{.Repository}}:{{.Tag}}").split() if LAB_IMAGES.match(i)]


def remove_files():
    """The lab's images on this host, and its directory (the nodes' disks, the server's data, the keys)."""
    for image in lab_images():
        sh("docker", "rmi", image, ok=False)
    for node in ("vm", "k3s"):
        sh("systemctl", "stop", f"orbit-vmlab-node-{node}", ok=False)
    shutil.rmtree(LAB, ignore_errors=True)


def removal_check():
    """Nothing of the lab on this host or in Ceph."""
    units = sh("systemctl", "list-units", "--all", "--plain", "--no-legend", "orbit-vmlab-*", ok=False).strip()
    check("no unit of the lab on the host", not units, units)
    procs = sh("sh", "-c", f"ps -eo pid,args | grep -E 'orbit-vm-lab|{LAB}' | grep -v grep || true").strip()
    check("no process of the lab on the host", not procs, procs)
    ports = sh("sh", "-c", f"ss -Hltn | grep -E ':({PG_PORT}|{API_PORT}|{TLS_PORT}|{FAKE_PORT}|{KAPI_PORT}|{LINK_PORT}|{LINK_GW_PORT}|{NATS_PORT}|{LINK_INTERNAL_PORT}|{LINK_METRICS_PORT}|16522|16523) ' || true").strip()
    check("no port of the lab listens", not ports, ports)
    containers = sh("docker", "ps", "-a", "--filter", "label=orbit.lab=vm-runner-lab", "-q").strip()
    check("no container of the lab", not containers, containers)
    pictures = lab_images()
    check("no image of the lab", not pictures, pictures)
    check(f"no {LAB}", not LAB.exists(), sh("ls", "-la", LAB, ok=False))
    namespaces = ceph("rbd", "namespace", "ls", POOL)
    check("no RBD namespace orbit-vm-lab", RADOS_NAMESPACE not in namespaces, namespaces)
    objects = ceph("rados", "-p", POOL, "-N", RADOS_NAMESPACE, "ls", ok=False).strip()
    check("no RADOS object in that namespace", not objects, objects)
    clients = [c for c in ceph("ceph", "auth", "ls").split() if "orbit-vm-lab" in c]
    check("no Ceph client of the lab", not clients, clients)
    blocked = ceph("ceph", "osd", "blocklist", "ls", ok=False)
    print(blocked[-1500:])


REMOVE = {"runners": remove_runners, "profile": remove_profile, "manifests": remove_manifests, "node": remove_node, "key": remove_key,
          "lab": remove_lab, "files": remove_files, "check": removal_check}


def cmd_remove(args):
    for step in args:
        say(f"remove {step}")
        REMOVE[step]()


if __name__ == "__main__":
    if os.geteuid() != 0 or len(sys.argv) < 3:
        sys.exit(__doc__)
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    {"nodes": cmd_nodes, "server": cmd_server, "install": cmd_install, "walk": cmd_walk, "remove": cmd_remove}[sys.argv[1]](sys.argv[2:])
    sys.exit(1 if failures else 0)
