#!/usr/bin/env python3
"""Run the VM Pod image (image/build-vm-image.sh) in the Pod of docs/cloud-runner-microvm-contract.md §1, under a real
kubelet, and check what the launcher (src/vm-launcher) does when the storage daemon dies, on a SIGTERM, when passt is
killed and when the guest cannot boot, and that no secret gets out.

    test-launcher.py IMAGE [WORK] [CASE ...]    (default WORK=/mnt/tmp/orbit-vm-launcher-test, every case)

IMAGE is the tag build-vm-image.sh printed, or the vm-image-manifest.json it wrote, which names that tag.

As root on a host with nested KVM, docker, qemu-system-x86_64, genisoimage and ssh, with 14 GB of memory and 20 GB of
disk free. The node is a throwaway Debian VM with a one-node k3s in it, so nothing of the host's changes, its sysctls,
AppArmor profiles and own cluster included. It goes when the test ends (KEEP_NODE=1 leaves it for the next run). This
script copies itself there and runs the cases, all at the same time.

The Pod is the manager's (buildManagedVmPod), with RuntimeDefault for the VMM and the node's two orbit-win-passt profiles
for passt. The volume is a file behind a qemu-storage-daemon with the export the storage plugin makes: no Ceph, and no
CSI driver, so the socket's directory comes in by hostPath.

The image has no way in to look around, so what is checked inside the guest runs in the runner's place, as uid 10001: a
wrapper around Cloud Hypervisor adds an initramfs, as test-init.py does. `real-runner`'s runs the image's own runner and
only adds the test server's certificate to those it trusts; most of `boot-failures` have none. ORBIT_SERVER=https://... makes `network` ask that server for a page too. Exit 0 only if every check passes.
"""
import hashlib
import json
import os
import re
import secrets
import select
import shlex
import shutil
import socket
import ssl
import stat
import struct
import subprocess
import sys
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

HERE = Path(__file__).resolve().parent
K3S = "rancher/k3s:v1.37.2-k3s1@sha256:21ea6e0fac4e3930c2ce8aa40ddd41a8b18cb3e9a0222c030dc005e7e88c4332"
DEVICE_PLUGIN = "10.66.0.3:30500/squat/generic-device-plugin@sha256:de2da2359e574d1ebbf7ad8eb46e2c39e7905aea9ec7e00895bd626c3dba0300"
NODE_IMAGE = "20261217-2695/debian-13-generic-amd64-20261217-2695.qcow2"
NODE_SHA512 = "9f1a8c1fbca490070086a4c815400a9e6da6815aabe14cc855f295177feb51b4d24eb88beeafcd8979231f7b0571b03cea264aa4a1c4eb8e18fcbcf8fb953c96"
ON_NODE = Path("/var/lib/orbit-vm-launcher-test")  # where the node keeps the test's files; it exists nowhere else
SERVER = "orbit-server.default.svc.cluster.local"
ALIAS = "aliased.orbit.invalid"  # a name only the Pod's hostAliases know
FINALIZER = "orbit.dev/managed-runner-stop-report"
MIB = 1 << 20
# New for every run, so that finding one anywhere means this run put it there.
TOKEN, DRIVE_TOKEN = "runner-credential-" + secrets.token_hex(16), "drive-credential-" + secrets.token_hex(16)


def sh(*args, **kwargs):
    done = subprocess.run([str(a) for a in args], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, **kwargs)
    if done.returncode:
        raise RuntimeError(f"{args}: {done.returncode}: {done.stdout[-1000:]}{done.stderr[-2000:]}")
    return done.stdout


def kubectl(*args, **kwargs):
    return sh("kubectl", *args, **kwargs)


def create(obj):
    kubectl("create", "-f", "-", input=json.dumps(obj))


class Server(BaseHTTPRequestHandler):
    """What the runner takes for the Orbit server. It keeps who asked for what."""
    asked = []

    def answer(self):
        Server.asked.append((self.path, self.headers.get("Authorization") or "", self.headers.get("User-Agent") or ""))
        body, url = b"{}\n", urlsplit(self.path)
        if url.path == "/api/runner/drive/changes":
            # As the server's (runner-drive.controller.ts): always a cursor, and held for `wait` seconds while nothing changes.
            # Without a cursor the guest's Drive client asks again at once, hundreds of times a second.
            time.sleep(min(25, int(parse_qs(url.query).get("wait", ["0"])[0])))
            body = b'{"changes":[],"cursor":"1:1","more":false,"resync":false}\n'
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = do_PUT = answer

    def log_message(self, *_):
        pass


class Case:
    def __init__(self, name):
        self.name, self.failed, self.generation, self.pods = name, 0, 0, []
        self.work = WORK / name
        shutil.rmtree(self.work, ignore_errors=True)
        self.work.mkdir(parents=True)
        self.volume = self.work / "volume.raw"
        self.make_volume()

    def say(self, text):
        print(f"{self.name}: {text}", flush=True)

    def check(self, what, ok):
        self.failed += not ok
        self.say(("PASS: " if ok else "FAIL: ") + what)

    def make_volume(self):
        with open(self.volume, "wb") as f:
            f.truncate(1024 * MIB)

    def pod(self, *args, **kwargs):
        self.generation += 1
        self.pods.append(Pod(self, self.generation, *args, **kwargs))
        return self.pods[-1]


class Daemon:
    """The storage plugin's daemon (src/blk-csi/linux.go), on a file. log records every write and flush in order."""

    def __init__(self, volume, directory, log=None):
        directory.mkdir(mode=0o710)
        os.chown(directory, 0, 10001)
        self.socket = directory / "blk.sock"
        top, extra = "f0", []
        if log:
            log.write_bytes(b"")
            top, extra = "b0", ["--blockdev", f"driver=file,node-name=l0,filename={log}",
                                "--blockdev", "driver=blklogwrites,node-name=b0,file=f0,log=l0,log-sector-size=512"]
        self.process = subprocess.Popen(
            ["qemu-storage-daemon", "--object", "iothread,id=iot0",
             "--blockdev", f"driver=file,node-name=f0,filename={volume},cache.direct=off,discard=unmap", *extra, "--export",
             f"type=vhost-user-blk,id=exp0,node-name={top},addr.type=unix,addr.path={self.socket},writable=on,num-queues=2,iothread=iot0"])
        while not self.socket.exists():
            assert self.process.poll() is None, "the storage daemon ended"
            time.sleep(0.05)
        os.chown(self.socket, 0, 10001)
        self.socket.chmod(0o660)

    def kill(self):
        self.process.kill()
        self.process.wait()


class Pod:
    """One generation: the manager's Pod (buildManagedVmPod), its Secret and its storage daemon. script runs in the
    runner's place; None is the image as it is."""

    def __init__(self, case, generation, script=None, before_init="", cpus=2, daemon=True, log=None, credential=None, env=None, files=None):
        self.case, self.name, self.lines, self.follower = case, f"mr-{case.name}-{generation}", [], None
        self.changed = threading.Condition()
        self.dir = case.work / f"gen{generation}"
        self.dir.mkdir()
        self.dir.chmod(0o755)
        if daemon:
            self.daemon = Daemon(case.volume, self.dir / "blk", log)
        else:
            self.daemon = None
            (self.dir / "blk").mkdir()
        mounts, volumes = [], []
        files = dict(files or {})
        if script is not None or before_init:
            self.initramfs(script, before_init)
            files["/opt/vm/cloud-hypervisor"] = '#!/bin/sh\nexec /test/cloud-hypervisor "$@" --initramfs /test-pod/initramfs.cpio\n'
        if files:
            volumes += [{"name": "test", "hostPath": {"path": str(WORK / "tools")}}, {"name": "test-pod", "hostPath": {"path": str(self.dir)}}]
            mounts += [{"name": "test", "mountPath": "/test", "readOnly": True}, {"name": "test-pod", "mountPath": "/test-pod", "readOnly": True}]
        for target, text in files.items():
            wrapper = self.dir / Path(target).name
            wrapper.write_text(text)
            wrapper.chmod(0o755)
            mounts.append({"name": "test-pod", "mountPath": target, "subPath": wrapper.name, "readOnly": True})
        environment = {"ORBIT_RUNNER_SERVER_URL": f"http://{SERVER}", "ORBIT_RUNNER_NAME": "launcher test", "ORBIT_RUNNER_MAX_CONCURRENT": "2",
                       "ORBIT_RUNNER_EXPECTED_ID": "3f8b2c7e-5b1e-4c1a-9d1e-000000000042", "ORBIT_RUNNER_CREDENTIAL_FILE": "/run/orbit-bootstrap/token",
                       "ORBIT_RUNNER": "1", "ORBIT_FORMAT": "1", "VCPUS": str(cpus), "MEM": str(2048 * MIB)} | (env or {})
        security = {"allowPrivilegeEscalation": False, "readOnlyRootFilesystem": True, "capabilities": {"drop": ["ALL"]}}
        run = {"name": "vm", "mountPath": "/run/vm"}
        create({"apiVersion": "v1", "kind": "Secret", "metadata": {"name": self.name}, "immutable": True,
                "stringData": {"token": TOKEN, "generation": str(credential or generation), "drive-token": DRIVE_TOKEN}})
        create({
            "apiVersion": "v1", "kind": "Pod",
            "metadata": {"name": self.name, "finalizers": [FINALIZER], "annotations": {"orbit.dev/generation": str(generation)}},
            "spec": {
                "restartPolicy": "Never", "terminationGracePeriodSeconds": 240, "automountServiceAccountToken": False,
                "enableServiceLinks": False, "dnsPolicy": "ClusterFirst",
                "hostAliases": [{"ip": "10.66.0.4", "hostnames": [ALIAS, f"link.{ALIAS}"]}],
                "securityContext": {"runAsNonRoot": True, "runAsUser": 10001, "runAsGroup": 10001, "fsGroup": 10001,
                                    "supplementalGroups": [os.stat("/dev/kvm").st_gid], "seccompProfile": {"type": "RuntimeDefault"}},
                "initContainers": [{
                    "name": "net", "image": IMAGE, "imagePullPolicy": "Never", "restartPolicy": "Always", "command": ["passt"],
                    "args": "--vhost-user --foreground --quiet --ipv4-only --socket /run/vm/passt.sock --address 10.0.2.15 --netmask 24 "
                            "--gateway 10.0.2.2 --no-map-gw --tcp-ports none --udp-ports none --no-dhcp --no-dhcpv6 --no-ndp --no-ra "
                            "--dns-forward 10.0.2.3 --one-off".split(),
                    "securityContext": security | {"seccompProfile": {"type": "Localhost", "localhostProfile": "profiles/orbit-win-passt.json"},
                                                   "appArmorProfile": {"type": "Localhost", "localhostProfile": "orbit-win-passt"}},
                    "resources": {"requests": {"cpu": "5m", "memory": "64Mi"}, "limits": {"cpu": "200m", "memory": "128Mi"}},
                    "volumeMounts": [run]}],
                "containers": [{
                    "name": "vmm", "image": IMAGE, "imagePullPolicy": "Never", "securityContext": security,
                    "env": [*({"name": k, "value": v} for k, v in environment.items() if v is not None),
                            {"name": "ORBIT_MANAGED_RUNNER_GENERATION", "valueFrom": {"fieldRef": {"fieldPath": "metadata.annotations['orbit.dev/generation']"}}},
                            {"name": "ORBIT_MANAGED_RUNNER_POD_UID", "valueFrom": {"fieldRef": {"fieldPath": "metadata.uid"}}}],
                    "resources": {"requests": {"cpu": "100m", "memory": "256Mi", "devices.kubevirt.io/kvm": "1"},
                                  "limits": {"cpu": str(cpus), "memory": "2432Mi", "devices.kubevirt.io/kvm": "1"}},
                    "volumeMounts": [run, {"name": "bootstrap", "mountPath": "/run/orbit-bootstrap", "readOnly": True},
                                     {"name": "scratch", "mountPath": "/scratch"},
                                     {"name": "blk", "mountPath": "/run/orbit-blk", "readOnly": True}, *mounts]}],
                "volumes": [{"name": "bootstrap", "secret": {"secretName": self.name, "defaultMode": 0o444}},
                            {"name": "vm", "emptyDir": {"medium": "Memory", "sizeLimit": "16Mi"}},
                            {"name": "scratch", "emptyDir": {"sizeLimit": "8Gi"}},
                            {"name": "blk", "hostPath": {"path": str(self.dir / "blk")}}, *volumes]}})

    def initramfs(self, script, before_init):
        """Mounts the image's root, binds script (if there is one) over /usr/local/bin/orbit and switches to the root's own init."""
        tree = self.dir / "initramfs"
        for name in ("bin", "proc", "dev", "root"):
            (tree / name).mkdir(parents=True)
        shutil.copy(WORK / "tools/busybox", tree / "bin/busybox")
        (tree / "runner").write_text(script or "")
        (tree / "orbit").write_text('#!/bin/bash\n[ "$*" = "container run" ] && exec bash /mnt/runner\nexec /mnt/real/orbit "$@"\n')
        (tree / "init").write_text("""#!/bin/busybox sh
/bin/busybox --install -s /bin
mount -t proc proc /proc; mount -t devtmpfs dev /dev
until [ -e /dev/pmem0 ]; do sleep 0.1; done
mount -t erofs -o ro,dax=always /dev/pmem0 /root
mount -t tmpfs -o mode=0755 test /root/mnt
mkdir /root/mnt/real && mount --bind /root/usr/local/bin /root/mnt/real
cp /orbit /runner /root/mnt/ && chmod 0755 /root/mnt/orbit
""" + ("mount --bind /root/mnt/orbit /root/usr/local/bin/orbit\n" if script is not None else "") + before_init + "\numount /proc\nexec switch_root /root /usr/sbin/orbit-vm-init\n")
        for name in ("init", "orbit", "bin/busybox"):
            (tree / name).chmod(0o755)
        with open(self.dir / "initramfs.cpio", "wb") as out:
            subprocess.run("find . | cpio -o -H newc --quiet", shell=True, check=True, cwd=tree, stdout=out)
        (self.dir / "initramfs.cpio").chmod(0o644)

    def get(self):
        return json.loads(kubectl("get", "pod", self.name, "-o", "json"))

    def follow(self):
        """Read the containers' logs as they come: the kubelet keeps none of a Pod that was asked to stop."""
        while not any(s.get("state", {}).keys() & {"running", "terminated"} for s in self.get()["status"].get("containerStatuses", [])):
            time.sleep(0.5)
        with open(self.dir / "net.log", "wb") as out:
            subprocess.Popen(["kubectl", "logs", "-f", self.name, "-c", "net"], stdout=out)
        self.follower = subprocess.Popen(["kubectl", "logs", "-f", self.name, "-c", "vmm"],
                                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT)

        def read():
            for line in self.follower.stdout:
                with self.changed:
                    self.lines.append(line.decode(errors="replace").rstrip("\r\n"))
                    self.changed.notify_all()
        self.reader = threading.Thread(target=read, daemon=True)
        self.reader.start()

    def wait_for(self, text, seconds=120, count=1):
        if not self.follower:
            self.follow()
        deadline = time.time() + seconds
        with self.changed:
            while sum(text in line for line in self.lines) < count:
                assert time.time() < deadline, f"no {text!r} in the log of {self.name}"
                self.changed.wait(1)

    def said(self, key):
        """What the script printed as 'T KEY=VALUE'."""
        return next((line.split("=", 1)[1] for line in self.lines if line.startswith(f"T {key}=")), None)

    def stop(self):
        """The manager's stop: the kubelet sends SIGTERM. The finalizer keeps the Pod until its end has been read."""
        kubectl("delete", "pod", self.name, "--wait=false")

    def end(self, seconds=120):
        """Wait for a terminal phase. Returns (exit code, termination message) of the vmm container."""
        deadline = time.time() + seconds
        while (pod := self.get())["status"]["phase"] not in ("Succeeded", "Failed"):
            assert time.time() < deadline, f"{self.name} did not end"
            time.sleep(0.2)
        self.ended = time.time()
        self.status = pod["status"]
        self.vmm = self.status["containerStatuses"][0]["state"]["terminated"]
        self.net = self.status["initContainerStatuses"][0]
        code, message = self.vmm["exitCode"], self.vmm.get("message", "")
        if self.follower:
            self.reader.join(20)
        else:
            self.lines = kubectl("logs", self.name, "-c", "vmm").replace("\r", "").split("\n")
        (self.dir / "vmm.log").write_text("\n".join(self.lines))
        assert any(line.endswith(f"; exit {code}") for line in self.lines), f"the log of {self.name} does not go to its end"
        self.case.say(f"{self.name}: {self.status['phase']}, vmm exited {code}: {message}")
        self.clean()
        return code, message

    def clean(self):
        if self.follower:
            self.follower.kill()
        if self.daemon:
            self.daemon.process.terminate()
            self.daemon.process.wait()
        subprocess.run(["sh", "-c", f"kubectl patch pod {self.name} --type=merge -p '{{\"metadata\":{{\"finalizers\":null}}}}'; "
                        f"kubectl delete pod {self.name} --grace-period=0 --force --ignore-not-found; kubectl delete secret {self.name} --ignore-not-found"],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


# --- the storage daemon is killed

RECORDS = r"""
# Writes that reach the daemon and are never flushed: what a kill may lose.
while :; do dd if=/dev/urandom of=$HOME/unsynced bs=64k count=64 oflag=direct conv=notrunc status=none; done &
[ -f ~/records ] && echo "T records=$(wc -l < ~/records) $(head -c $((16 * @KEPT@)) ~/records | sha256sum | cut -d' ' -f1)"
echo "T log=$(dmesg | grep -c 'Starting recovery') $(dmesg | grep -c 'Ending clean mount')"
i=@KEPT@
while printf 'record-%08d\n' $i | dd of=$HOME/records bs=16 seek=$i conv=notrunc,fsync status=none; do echo "SYNCED $i"; i=$((i + 1)); done
"""


def only_flushed(log, volume):
    """Write to volume what log says was on the disk at its last completed flush, as if the daemon had kept everything
    later in a write-back cache that died with it (librbd's does). Returns the number of flushes and the bytes lost."""
    with open(log, "rb") as f, open(volume, "r+b") as out:
        magic, _, count, sector = struct.unpack("<QQQI", f.read(28))
        assert magic == 0x6A736677736872, "not a write log"
        at, writes, flushed, flushes = sector, [], 0, 0
        for _ in range(count):
            f.seek(at)
            start, sectors, flags, _ = struct.unpack("<QQQQ", f.read(32))
            at += sector
            if flags & 4:  # a discard, which need not have happened
                continue
            if sectors:
                writes.append((at, start * sector, sectors * sector))
                at += sectors * sector
            if flags & 1:
                flushes, flushed = flushes + 1, len(writes)
        for source, target, size in writes[:flushed]:
            f.seek(source)
            out.seek(target)
            out.write(f.read(size))
        f.seek(0, 2)
        return flushes, f.tell() - at


def disk_writes():
    """How many writes the node's disk has done, and the milliseconds they took together."""
    fields = Path("/sys/block/vda/stat").read_text().split()
    return int(fields[4]), int(fields[7])


def case_daemon_killed(case):
    """Three kills of the storage daemon under a runner that syncs one record after another."""
    kept = 0
    for number in range(1, 5):
        log = case.work / "writes.log"
        before = case.work / "before.raw"
        shutil.copy(case.volume, before)  # sparse
        pod = case.pod(RECORDS.replace("@KEPT@", str(kept)), log=log)
        wanted, start, before_writes = 50 + 70 * number, time.time(), disk_writes()
        try:
            # This only gathers records to check, and each waits for the node's disk: where the host's is busy, a write took
            # 400 ms and more, and 260 records more than two minutes. The guest writes on meanwhile, and 480 s of it fits on
            # the node. How soon a kill ends the Pod is checked below.
            pod.wait_for("SYNCED", seconds=480, count=wanted)
        finally:
            writes, took = (now - then for now, then in zip(disk_writes(), before_writes))
            case.say(f"boot {number}: {sum(line.startswith('SYNCED ') for line in pod.lines)} records synced of the {wanted} wanted, "
                     f"{time.time() - start:.0f} s after the Pod was made; the node's disk took {took / max(writes, 1):.0f} ms a write")
        if number > 1:
            want = hashlib.sha256(b"".join(b"record-%08d\n" % i for i in range(kept))).hexdigest()
            count, digest = pod.said("records").split()
            case.check(f"boot {number} has all {kept} records that were synced before the kill (it has {count})", int(count) >= kept and digest == want)
            case.check("and its mount replayed the log", pod.said("log").startswith("1 "))
        if number == 4:
            pod.stop()
            pod.end()
            return
        killed = time.time()
        pod.daemon.kill()
        code, message = pod.end()
        took = pod.ended - killed
        case.check(f"kill {number}: the Pod was terminal {took:.1f} s after it (under 10)", took < 10)
        case.check("kill {}: the launcher exited 75, volume-lost".format(number), code == 75 and message.startswith("volume-lost: "))
        lines = [line for line in pod.lines if re.fullmatch(r"SYNCED \d+", line)]
        kept = int(lines[-1].split()[1]) + 1
        shutil.copy(before, case.volume)
        flushes, rest = only_flushed(log, case.volume)
        case.say(f"{len(lines)} records synced in this boot, {flushes} flushes at the daemon; the next boot gets the volume as of the last one, "
                 f"without the {rest} bytes logged after it")
        case.check("the daemon saw a flush for every record", flushes >= len(lines))


# --- a stop, and passt

NETWORK = f"""
for i in $(seq 20); do getent hosts {SERVER} >/dev/null && break; sleep 1; done
echo "T resolved=$(getent hosts {SERVER} | cut -d' ' -f1)"
echo "T asked=$(curl -s -m 10 -o /dev/null -w '%{{http_code}}' http://{SERVER}/from-the-guest)"
"""
# Written and not synced when the stop comes; what the runner does in its last moments needs the network.
WRITE_THEN_STOP = NETWORK + f"""
trap 'echo "T late=$(curl -s -m 5 -o /dev/null -w "%{{http_code}}" http://{SERVER}/while-stopping)"; sleep 1; exit 0' TERM
echo first > ~/first; sync ~/first
head -c 8M /dev/urandom > ~/just-before
echo "T sum=$(sha256sum < ~/just-before)"
echo READY
while :; do sleep 0.1; done
"""
READ_BACK = r"""
echo "T sum=$(sha256sum < ~/just-before)"
# The volume's own: the Drive's scratch disk (vdc) is formatted afresh at every boot and mounts clean.
echo "T log=$(dmesg | grep -c 'XFS (vda): Starting recovery') $(dmesg | grep -c 'XFS (vda): Ending clean mount')"
"""


def kept_file(case, pod):
    after = case.pod(READ_BACK)
    code, _ = after.end()
    case.check("the next generation has the file whole", code == 0 and after.said("sum") == pod.said("sum") is not None)
    case.check("and found a clean log: the volume had been unmounted", after.said("log") == "0 1")


def pid_of(pod, name):
    """The first process of one of the Pod's containers."""
    container = sh("crictl", "ps", "-q", "--name", name, "--label", f"io.kubernetes.pod.name={pod.name}").strip()
    return json.loads(sh("crictl", "inspect", container))["info"]["pid"]


def end_of(pid):
    """A future of when the process ends, in seconds since the node's boot."""
    fd = os.pidfd_open(pid)

    def wait():
        select.select([fd], [], [])
        return time.clock_gettime(time.CLOCK_BOOTTIME)
    return ThreadPoolExecutor(1).submit(wait)


def case_stop(case):
    """The kubelet's SIGTERM, just after a file was written and not synced."""
    pod = case.pod(WRITE_THEN_STOP)
    pod.wait_for("READY")
    # passt ends by itself some 10 ms after the VM and the launcher some 50 ms after that, while the kubelet tells their ends in
    # whole seconds. So passt's end is taken from its process, and the VM's from Cloud Hypervisor's log, which counts from its start.
    passt_end = end_of(pid_of(pod, "net"))
    vmm = sh("sh", "-c", f"cat /proc/{pid_of(pod, 'vmm')}/task/*/children").split()[0]
    vmm_start = int(Path(f"/proc/{vmm}/stat").read_text().rsplit(")", 1)[1].split()[19]) / os.sysconf("SC_CLK_TCK")
    pod.stop()
    asked = time.time()
    code, message = pod.end()
    case.say(f"terminal {pod.ended - asked:.1f} s after the SIGTERM")
    case.check("the launcher exited 0, stopped", code == 0 and message.startswith("stopped: "))
    case.check("the runner still had the network while it stopped", pod.said("late") == "200")
    passt = pod.net["state"]["terminated"]
    vm_end = vmm_start + next(float(re.search(r"([\d.]+)s: <", line)[1]) for line in pod.lines if "VM guest exit event" in line)
    after = passt_end.result(10) - vm_end
    case.check(f"passt ended no sooner than the VM ({after * 1000:.0f} ms after it), by itself (exit {passt['exitCode']}) and was never restarted",
               after >= 0 and passt["exitCode"] == 0 and pod.net["restartCount"] == 0)
    kept_file(case, pod)


def case_passt_killed(case):
    """The contract's rule: the guest is stopped cleanly and the launcher exits 1, network-lost."""
    pod = case.pod(WRITE_THEN_STOP)
    pod.wait_for("READY")
    case.check("the guest had the network", pod.said("asked") == "200")
    pid = pid_of(pod, "net")
    killed = time.time()
    sh("kill", "-9", pid)
    code, message = pod.end()
    case.say(f"terminal {pod.ended - killed:.1f} s after passt was killed; the kubelet had started passt again {pod.net['restartCount']} times")
    case.check("the launcher exited 1, network-lost", code == 1 and message.startswith("network-lost: "))
    kept_file(case, pod)


# --- the network and the runner as they are

def case_network(case):
    """The guest resolves names through passt and the Pod's resolver, and reaches the server."""
    real = os.environ.get("ORBIT_SERVER", "")
    pod = case.pod(NETWORK + f"""
echo "T interface=$(ip -4 -br addr show eth0 | tr -s ' ') $(ip route show default)"
echo "T resolver=$(grep nameserver /etc/resolv.conf)"
echo "T aliases=$(getent hosts {ALIAS} | tr -s ' ') $(getent hosts link.{ALIAS} | cut -d' ' -f1) $(getent hosts localhost | wc -l)"
[ -z "{real}" ] || echo "T orbit=$(curl -s -m 20 -o /dev/null -w '%{{http_code}} %{{remote_ip}}' "{real}/")"
""")
    code, _ = pod.end()
    for key in ("interface", "resolver", "aliases", "resolved", "asked", "orbit"):
        case.say(f"{key}: {pod.said(key)}")
    service = kubectl("get", "service", "orbit-server", "-o", "jsonpath={.spec.clusterIP}")
    case.check("the kernel took the address and the route from ip=", (pod.said("interface") or "").split()[:6] == "eth0 UP 10.0.2.15/24 default via 10.0.2.2".split())
    case.check("the guest resolves the server's name through 10.0.2.3", pod.said("resolver") == "nameserver 10.0.2.3" and pod.said("resolved") == service)
    case.check("the Pod's hostAliases are in the guest's /etc/hosts, beside its own names",
               pod.said("aliases") == f"10.66.0.4 {ALIAS} link.{ALIAS} 10.66.0.4 1")
    case.check("and reaches the server", pod.said("asked") == "200" and code == 0)
    if real:
        case.check(f"and {real} itself", re.match(r"[23]\d\d ", pod.said("orbit") or "") is not None)


def case_real_runner(case):
    """The image's own runner, with 4 CPUs: it reaches the server with its credential, and stops."""
    trust = "cat > /server.crt <<'END'\n" + (WORK / "server.crt").read_text() + """END
cat /root/etc/ssl/certs/ca-certificates.crt /server.crt > /root/mnt/trusted
mount --bind /root/mnt/trusted /root/etc/ssl/certs/ca-certificates.crt"""
    pod = case.pod(cpus=4, before_init=trust, env={"ORBIT_RUNNER_SERVER_URL": f"https://{SERVER}"})
    pod.wait_for("runner started as uid 10001")
    deadline = time.time() + 90
    while not (mine := [path for path, authorization, _ in list(Server.asked) if TOKEN in authorization]) and time.time() < deadline:
        time.sleep(0.5)
    case.say(f"the runner asked for {sorted(set(mine))[:5]}")
    case.check("the runner reached the server with the credential from the config disk", bool(mine))
    case.check("the guest has the 4 CPUs it asked for", any("4 CPUs and 2048 MiB, as asked" in line for line in pod.lines))
    pod.stop()
    code, message = pod.end(240)
    case.check("it stops with 0", code == 0 and message.startswith("stopped: "))
    case.check("no credential in the log", not any(TOKEN in line or DRIVE_TOKEN in line for line in pod.lines))


# --- secrets and confinement

def files_in(directory):
    """Every regular file. The other cases' Pods come and go meanwhile, so what is gone is passed over, and no other error is."""
    def failed(error):
        if not isinstance(error, FileNotFoundError):
            raise error
    for parent, _, names in os.walk(directory, onerror=failed):
        for path in (os.path.join(parent, name) for name in names):
            try:
                if stat.S_ISREG(os.lstat(path).st_mode):
                    yield path
            except FileNotFoundError:
                pass


def holding_a_credential(*directories):
    """The files with a credential in them, each after the type of its file system, which is asked of the open file: by
    its path it may be gone. The scratch disk is 8 GiB with next to nothing in it, so holes are skipped."""
    wanted, overlap, found = (TOKEN.encode(), DRIVE_TOKEN.encode()), 64, []
    for path in (path for directory in directories for path in files_in(directory)):
        try:
            with open(path, "rb") as f:
                at, size = 0, f.seek(0, 2)
                while at < size:
                    at = os.lseek(f.fileno(), at, os.SEEK_DATA)
                    chunk = os.pread(f.fileno(), MIB, at)
                    if any(token in chunk for token in wanted):
                        found.append((sh("stat", "-f", "-c", "%T", f"/proc/{os.getpid()}/fd/{f.fileno()}").strip(), path))
                        break
                    at += max(len(chunk) - overlap, 1) if at + len(chunk) < size else len(chunk) or size
        except OSError:  # a hole to the end, or a file that is gone
            pass
    return found


def case_secrets(case):
    """Where a secret may not be: arguments, logs, the kernel command line, the termination message, the node's disk."""
    # Stands in for the config disk's tools, which are gone too soon to be caught in /proc, and notes their arguments.
    spy = '#!/bin/sh\necho "$0 $*" >> /run/vm/arguments\nexec /test/${0##*/} "$@"\n'
    pod = case.pod(r"""
echo "T credential=$(sha256sum < /run/orbit-bootstrap/token | cut -d' ' -f1)"
echo "T cmdline=$(cat /proc/cmdline)"
trap 'exit 0' TERM
echo READY
while :; do sleep 0.1; done
""", files={"/usr/bin/mtools": spy, "/usr/sbin/mkfs.fat": spy})
    pod.wait_for("READY")

    def look(script):
        return kubectl("exec", pod.name, "-c", "vmm", "--", "sh", "-c", script)

    def show(what, text):
        case.say(what + ":\n    " + text.strip().replace("\n", "\n    "))

    processes = look(r"for p in /proc/[0-9]*; do tr '\0' ' ' < $p/cmdline; echo; done")
    status = look(r"for p in 1 $(cat /proc/1/task/*/children); do grep -E '^(Name|Uid|CapPrm|CapEff|CapBnd|NoNewPrivs|Seccomp):' /proc/$p/status | tr -s '\t\n' '  '; echo; done")
    arguments = look("cat /run/vm/arguments")
    show("processes in the vmm container", processes)
    show("their confinement", status)
    show("the config disk's tools", arguments)
    confined = [line for line in status.splitlines() if "Name:" in line]
    case.check("the launcher and Cloud Hypervisor are uid 10001 with no capability, no new privileges and a seccomp filter",
               len(confined) == 2 and all(re.search(r"Uid: 10001 10001 .*CapPrm: 0{16} CapEff: 0{16} CapBnd: 0{16} NoNewPrivs: 1 Seccomp: 2", line) for line in confined))
    case.check("the config disk is readable by its owner alone", look("stat -c '%a %u' /run/vm/config.img").split() == ["600", "10001"])

    # Every file of the Pod's on the node, and the logs the node keeps, with the file system each is on.
    found = [f"{kind} {path.split('/pods/')[-1]}" for kind, path in holding_a_credential("/var/lib/kubelet", "/var/log")]
    show("files on the node with a credential in them", "\n".join(found))
    case.check("the config disk is one of them", any("/vm/config.img" in line for line in found))
    case.check("and all of them are on tmpfs, never on the node's disk", all(line.startswith("tmpfs ") for line in found))

    pod.stop()
    _, message = pod.end()
    line = pod.said("cmdline") or ""
    case.say(f"kernel command line: {line}")
    case.check("the guest got the runner's credential", pod.said("credential") == hashlib.sha256((TOKEN + "\n").encode()).hexdigest())
    case.check("init_on_alloc=1 and virtio_blk.ignore_wce=1 are on the kernel command line", {"init_on_alloc=1", "virtio_blk.ignore_wce=1"} <= set(line.split()))
    case.check("the tools' arguments were seen", arguments.count("mcopy") == 7 and "mkfs.vfat" in arguments)
    for where, text in {"the processes' arguments": processes, "the arguments of the config disk's tools": arguments, "the kernel command line": line,
                        "the vmm container's log": "\n".join(pod.lines), "the net container's log": (pod.dir / "net.log").read_text(), "the termination message": message}.items():
        case.check(f"no credential in {where}", TOKEN not in text and DRIVE_TOKEN not in text)


# --- boots that fail

def case_boot_failures(case):
    """Each one's code, and the line the manager can show, in the container's state.terminated.message."""
    def expect(what, code, message, seconds=120, **kwargs):
        got = case.pod(**kwargs).end(seconds)
        case.check(f"{what}: {code} {message}", got[0] == code and got[1].startswith(message))

    expect("an environment with no runner name", 64, "pod-spec: ORBIT_RUNNER_NAME is empty", env={"ORBIT_RUNNER_NAME": None})
    expect("no storage daemon", 70, "volume-backend: nothing served /run/orbit-blk/blk.sock within 1m0s", daemon=False)
    expect("an empty volume that may not be formatted", 71, "volume-empty: ", env={"ORBIT_FORMAT": "0"})
    expect("another generation's credential", 70, "config-disk: the credential was issued for generation 99, this Pod is generation 4", credential=99)
    expect("a guest whose kernel panics", 1, "guest-panic: Attempted to kill init!", before_init="exit 3")
    expect("a pool fill", 0, "volume-ready: ", env={"ORBIT_RUNNER": "0"})
    pod = case.pod("sleep infinity")
    pod.wait_for("Cloud Hypervisor started")
    pod.daemon.kill()
    killed = time.time()
    code, message = pod.end()
    case.check(f"a daemon killed as the VM starts: 75 volume-lost, terminal after {pod.ended - killed:.1f} s", code == 75 and message.startswith("volume-lost: ") and pod.ended - killed < 10)


CASES = {name[5:].replace("_", "-"): run for name, run in list(globals().items()) if name.startswith("case_")}


# --- the node

def start_node(work, cpus=10, memory="14G"):
    """Boot the VM and return how to reach it. blk-csi/test/test-manifests.py boots its own with this."""
    base = work / Path(NODE_IMAGE).name
    if not base.exists():
        sh("curl", "-fsSL", "--retry", "3", "-o", f"{base}.part", "https://cloud.debian.org/images/cloud/trixie/" + NODE_IMAGE)
        Path(f"{base}.part").rename(base)
    with open(base, "rb") as f:
        assert hashlib.file_digest(f, "sha512").hexdigest() == NODE_SHA512, f"{base} is not the pinned image"
    node = work / "node"
    key, pid = node / "key", node / "pid"
    if pid.exists() and Path(f"/proc/{pid.read_text().strip()}").exists():
        port = (node / "port").read_text()
    else:
        shutil.rmtree(node, ignore_errors=True)
        node.mkdir(parents=True)
        sh("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", key)
        (node / "meta-data").write_text("instance-id: node\nlocal-hostname: node\n")
        (node / "user-data").write_text(f"#cloud-config\ndisable_root: false\nssh_authorized_keys: [{Path(f'{key}.pub').read_text().strip()}]\n")
        sh("genisoimage", "-quiet", "-V", "cidata", "-r", "-o", node / "seed.iso", node / "meta-data", node / "user-data")
        sh("qemu-img", "create", "-q", "-f", "qcow2", "-b", base, "-F", "qcow2", node / "disk.qcow2", "40G")
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = str(s.getsockname()[1])
        (node / "port").write_text(port)
        sh("qemu-system-x86_64", "-machine", "q35,accel=kvm", "-cpu", "host", "-smp", cpus, "-m", memory, "-display", "none", "-daemonize", "-pidfile", pid,
           "-drive", f"file={node}/disk.qcow2,if=virtio,cache=unsafe,discard=unmap", "-drive", f"file={node}/seed.iso,if=virtio,format=raw,readonly=on",
           # Not QEMU's usual 10.0.2.0/24, which is what passt gives the guests.
           "-nic", f"user,model=virtio-net-pci,net=192.168.76.0/24,hostfwd=tcp:127.0.0.1:{port}-:22", "-serial", f"file:{node}/console.log")
    ssh = ["ssh", "-q", "-i", str(key), "-p", port, "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "ConnectTimeout=5", "root@127.0.0.1"]
    until(lambda: sh(*ssh, "true") == "")
    return ssh


def fill_node(ssh, image, work):
    here = work / "for-the-node"
    shutil.rmtree(here, ignore_errors=True)
    (here / "tools").mkdir(parents=True)
    sh("docker", "run", "--rm", "-v", f"{here}:/out", "--entrypoint", "cp", K3S, "-a", "/bin", "/out/k3s")
    sh("docker", "run", "--rm", "-u", "0", "-v", f"{here}/tools:/out", "--entrypoint", "sh", image, "-ec",
       "cp /opt/vm/cloud-hypervisor /out/; for t in mcopy mmd; do cp -L /usr/bin/mtools /out/$t; done; cp -L /usr/sbin/mkfs.vfat /out/; chmod 0755 /out /out/*")
    shutil.copytree(HERE.parents[1] / "windows-sandbox-image/node", here / "profiles")
    shutil.copy(__file__, here / "test-launcher.py")
    send = subprocess.Popen(["tar", "-C", here, "-c", "."], stdout=subprocess.PIPE)
    sh(*ssh, f"mkdir -p {ON_NODE} && tar -C {ON_NODE} -x", stdin=send.stdout)
    sh(*ssh, f"""set -e; cd {ON_NODE}
[ -e /bin/busybox ] || {{ cloud-init status --wait >/dev/null || true
  apt-get -qq update; DEBIAN_FRONTEND=noninteractive apt-get -qq install -y --no-install-recommends qemu-utils cpio busybox-static apparmor >/dev/null; }}
cp /bin/busybox tools/
bash profiles/node-profiles.sh install >/dev/null
systemctl is-active -q k3s && exit 0
for t in k3s kubectl crictl ctr; do ln -sf {ON_NODE}/k3s/$t /usr/local/bin/; done
systemctl reset-failed k3s 2>/dev/null || true
systemd-run -q --unit k3s -p Delegate=yes -p LimitNOFILE=1048576 -E PATH={ON_NODE}/k3s:{ON_NODE}/k3s/aux:/usr/sbin:/usr/bin {ON_NODE}/k3s/k3s server --node-name node --disable=traefik,metrics-server,servicelb,local-storage --disable-helm-controller""")
    until(lambda: "Ready" in sh(*ssh, "kubectl get nodes --no-headers").split())
    # A digest names nothing in an archive, so the plugin gets a tag.
    if subprocess.run(["docker", "image", "inspect", DEVICE_PLUGIN], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
        sh("docker", "pull", "-q", DEVICE_PLUGIN)
    sh("docker", "tag", DEVICE_PLUGIN, "device-plugin:test")
    have = sh(*ssh, "ctr -n k8s.io images ls -q")
    if missing := [i for i in ("device-plugin:test", image) if f"/{i}\n" not in have]:
        save = subprocess.Popen(["docker", "save", *missing], stdout=subprocess.PIPE)
        sh(*ssh, "ctr -n k8s.io images import -", stdin=save.stdout)
        assert save.wait() == 0


def prepare():
    """On the node: the KVM device plugin, and the server's name."""
    # What an interrupted run left on a node that was kept.
    subprocess.run(["pkill", "-x", "qemu-storage-da"])
    for pod in kubectl("get", "pods", "-o", "name").split():
        kubectl("patch", pod, "--type=merge", "-p", '{"metadata":{"finalizers":null}}')
    for kind in ("pods", "secrets", "services"):
        kubectl("delete", kind, "--all", "--force", "--grace-period=0")
    kubectl("delete", "endpointslices", "-l", "kubernetes.io/service-name=orbit-server")
    kubectl("apply", "-f", "-", input=json.dumps({
        "apiVersion": "apps/v1", "kind": "DaemonSet", "metadata": {"name": "kvm", "namespace": "kube-system"},
        "spec": {"selector": {"matchLabels": {"app": "kvm"}}, "template": {"metadata": {"labels": {"app": "kvm"}}, "spec": {"containers": [{
            "name": "kvm", "image": "device-plugin:test", "imagePullPolicy": "Never",
            "args": ["--domain=devices.kubevirt.io", '--device={"name":"kvm","groups":[{"count":20,"paths":[{"path":"/dev/kvm"}]}]}'],
            "volumeMounts": [{"name": "plugins", "mountPath": "/var/lib/kubelet/device-plugins"}, {"name": "kvm", "mountPath": "/dev/kvm"}]}],
            "volumes": [{"name": "plugins", "hostPath": {"path": "/var/lib/kubelet/device-plugins"}}, {"name": "kvm", "hostPath": {"path": "/dev/kvm"}}]}}}}))
    until(lambda: kubectl("get", "node", "node", "-o", r"jsonpath={.status.allocatable.devices\.kubevirt\.io/kvm}") == "20")
    until(lambda: kubectl("-n", "kube-system", "get", "deployment", "coredns", "-o", "jsonpath={.status.readyReplicas}") == "1")

    # The server is this process, on the node's own address; the guest knows it by a Service's name.
    address = kubectl("get", "node", "node", "-o", "jsonpath={.status.addresses[?(@.type=='InternalIP')].address}").split()[0]
    key, certificate = WORK / "server.key", WORK / "server.crt"
    sh("openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", "-keyout", key, "-out", certificate,
       "-subj", "/CN=orbit-server", "-addext", f"subjectAltName=DNS:{SERVER}")
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(certificate, key)
    plain, secure = ThreadingHTTPServer((address, 0), Server), ThreadingHTTPServer((address, 0), Server)
    secure.socket = tls.wrap_socket(secure.socket, server_side=True, do_handshake_on_connect=False)
    for server in (plain, secure):
        threading.Thread(target=server.serve_forever, daemon=True).start()
    ports = {"http": (80, plain.server_port), "https": (443, secure.server_port)}
    create({"apiVersion": "v1", "kind": "Service", "metadata": {"name": "orbit-server"},
            "spec": {"ports": [{"name": name, "port": port, "targetPort": target} for name, (port, target) in ports.items()]}})
    create({"apiVersion": "discovery.k8s.io/v1", "kind": "EndpointSlice", "addressType": "IPv4",
            "metadata": {"name": "orbit-server", "labels": {"kubernetes.io/service-name": "orbit-server"}},
            "endpoints": [{"addresses": [address]}], "ports": [{"name": name, "port": target, "protocol": "TCP"} for name, (_, target) in ports.items()]})
    service = kubectl("get", "service", "orbit-server", "-o", "jsonpath={.spec.clusterIP}")
    until(lambda: sh("curl", "-s", "-m", "2", f"http://{service}/") == "{}\n")
    until(lambda: sh("curl", "-s", "-m", "2", "--cacert", certificate, "--resolve", f"{SERVER}:443:{service}", f"https://{SERVER}/") == "{}\n")


def until(ready, seconds=180):
    deadline = time.time() + seconds
    while True:
        try:
            if ready():
                return
            why = "not yet"
        except RuntimeError as error:
            why = str(error)
        assert time.time() < deadline, why
        time.sleep(1)


def run(name):
    case = Case(name)
    start = time.time()
    try:
        CASES[name](case)
    except Exception:
        case.failed += 1
        case.say("FAIL: " + traceback.format_exc())
        for pod in case.pods[-1:]:
            case.say(f"{pod.name}, the end of its log:\n" + "\n".join(pod.lines[-25:]))
            pod.clean()
    case.say(f"{'FAILED' if case.failed else 'ok'} in {time.time() - start:.0f} s")
    return case.failed


def on_node(chosen):
    prepare()
    print(f"node: Linux {os.uname().release}, {sh('k3s', '--version').splitlines()[0]}, AppArmor "
          f"{sh('cat', '/sys/module/apparmor/parameters/enabled').strip()}; cases: {' '.join(chosen)}", flush=True)
    with ThreadPoolExecutor(len(chosen)) as pool:
        failures = sum(pool.map(run, chosen))
    print("every check passed" if not failures else f"{failures} checks FAILED", flush=True)
    return failures > 0


def image_reference(given):
    """docker runs a reference, never a file. The only file that stands for the image is its build's manifest."""
    image = given
    if Path(given).is_file():
        try:
            image = json.loads(Path(given).read_text())["image"]
        except (ValueError, KeyError, TypeError):
            sys.exit(f"{given} is a file, not an image: give the tag build-vm-image.sh printed, or its vm-image-manifest.json")
    if subprocess.run(["docker", "image", "inspect", image], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
        sys.exit(f"docker has no image {image}: build it with image/build-vm-image.sh, and give the tag it prints or its vm-image-manifest.json")
    return image


def on_host(image, work, chosen):
    started = time.time()
    work.mkdir(parents=True, exist_ok=True)
    try:
        ssh = start_node(work)
        fill_node(ssh, image, work)
        print(f"image {image} {sh('docker', 'image', 'inspect', image, '-f', '{{.Id}}').strip()[:19]}, host Linux {os.uname().release}; "
              f"node ready in {time.time() - started:.0f} s", flush=True)
        server = shlex.quote(os.environ.get("ORBIT_SERVER", ""))
        return subprocess.run([*ssh, f"ORBIT_SERVER={server} python3 -u {ON_NODE}/test-launcher.py --on-node {image} {' '.join(chosen)}"]).returncode
    finally:
        if not os.environ.get("KEEP_NODE") and (work / "node/pid").exists():
            subprocess.run(["kill", (work / "node/pid").read_text().strip()])
            time.sleep(1)
            shutil.rmtree(work / "node")


if __name__ == "__main__":
    if sys.argv[1:2] == ["--on-node"] and ON_NODE.exists():
        IMAGE, WORK = sys.argv[2], ON_NODE
        sys.exit(on_node(sys.argv[3:]))
    if len(sys.argv) < 2 or not set(sys.argv[3:]) <= set(CASES):
        sys.exit(f"{__doc__}\ncases: {' '.join(CASES)}")
    sys.exit(on_host(image_reference(sys.argv[1]), Path(sys.argv[2] if len(sys.argv) > 2 else "/mnt/tmp/orbit-vm-launcher-test").resolve(), sys.argv[3:] or list(CASES)))
