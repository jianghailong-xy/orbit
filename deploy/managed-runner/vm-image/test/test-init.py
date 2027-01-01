#!/usr/bin/env python3
"""Boot the production guest init (src/vm-runner-init) on a KVM host and check what it does with a volume, a config disk, a
stop, an idle runner and the clock (docs/cloud-runner-microvm-contract.md §4, §5, §7).

    test-init.py VMLINUX ROOTFS_EROFS [WORK] [CASE ...]    (default WORK=/mnt/tmp/orbit-vm-image/test-init, every case)

As root, with KVM, docker, cpio and qemu-storage-daemon. The cases run at the same time, each with VMs, disks and logs
of its own under WORK. Most take seconds; `stubborn` takes 3 minutes (the runner's time to stop), `idle` 13 (the init waits
five before it calls a runner idle) and `clock` 30, which is the time the clock has to hold.

The VM is the launcher's: the kernel, the erofs root on virtio-pmem with DAX, the volume from a qemu-storage-daemon over
vhost-user-blk, the config disk, the verdict's serial port. The production image has no way in to look around, so the
checks inside the guest run as the runner itself: a small initramfs mounts the root and binds a script over
/usr/local/bin/orbit, then switches to the root's own, unchanged init. `real-runner` has no initramfs and no script.
`drive` needs a real Orbit server and runs only when named, from src/apiserver/src/drive/drive-mount-vm.pg.e2e.ts.
Exit 0 only if every check passes.
"""
import bisect
import hashlib
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
PINS = dict(re.findall(r"^([A-Z0-9_]+)=(\S+)$", (HERE / "../pins.env").read_text(), re.M))
MIB = 1 << 20
RUNNER = "3f8b2c7e-5b1e-4c1a-9d1e-000000000042"
TOKEN, DRIVE_TOKEN = "runner-credential-of-the-test", "drive-credential-of-the-test"
TOOLS = "orbit-vm-test-tools:local"
CLOCK_MINUTES = 30


def sh(*args, **kwargs):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, text=True, **kwargs).stdout


def tools(work, script):
    return sh("docker", "run", "--rm", "--network=none", "-v", f"{work}:/w", "-w", "/w", TOOLS, "bash", "-euc", script)


class Case:
    def __init__(self, name):
        self.name, self.failed, self.boots = name, 0, 0
        self.work = WORK / name
        shutil.rmtree(self.work, ignore_errors=True)
        self.work.mkdir(parents=True)
        self.volume = self.work / "volume.raw"

    def say(self, text):
        print(f"{self.name}: {text}", flush=True)

    def check(self, what, ok):
        self.failed += not ok
        self.say(("PASS: " if ok else "FAIL: ") + what)

    def make_volume(self, mib):
        """A new RBD image: it reads as zeros."""
        with open(self.volume, "ab") as f:
            f.truncate(mib * MIB)

    def digest(self):
        with open(self.volume, "rb") as f:
            return hashlib.file_digest(f, "sha256").hexdigest()

    def config_disk(self, **change):
        files = {"bootstrap/token": TOKEN, "bootstrap/generation": "7", "drive/token": DRIVE_TOKEN,
                 "instance/generation": "7", "instance/pod-uid": "9c31f2d4-0a4b-4c63-8a25-7d2f0b1a3c55",
                 "env": "ORBIT_RUNNER_SERVER_URL=https://orbit.invalid\nORBIT_RUNNER_NAME=init test\n"
                        f"ORBIT_RUNNER_MAX_CONCURRENT=2\nORBIT_RUNNER_EXPECTED_ID={RUNNER}\n"} | change
        shutil.rmtree(self.work / "config", ignore_errors=True)
        for name, text in files.items():
            path = self.work / "config" / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
        tools(self.work, "rm -f config.img; mkfs.vfat -F 12 -C config.img 1024 >/dev/null; mcopy -s -i config.img config/* ::")

    def boot(self, **kwargs):
        self.boots += 1
        return VM(self, self.boots, **kwargs)


class VM:
    """One boot. script is what runs in the runner's place; None is the image's own runner, with no initramfs."""

    def __init__(self, case, number, script=None, args="", cpus=2, memory=2048, asked=None, before_init="", net=None):
        self.case, self.lines, self.changed = case, [], threading.Condition()
        self.dir = case.work / f"boot{number}"
        self.dir.mkdir()
        blk = self.dir / "blk.sock"
        self.daemon = subprocess.Popen(
            ["qemu-storage-daemon", "--blockdev", f"driver=file,node-name=f0,filename={case.volume},cache.direct=off,discard=unmap",
             "--export", f"type=vhost-user-blk,id=e0,node-name=f0,addr.type=unix,addr.path={blk},writable=on,num-queues={cpus}"])
        while not blk.exists():
            assert self.daemon.poll() is None, "the storage daemon ended"
            time.sleep(0.05)
        asked = asked or (cpus, memory)
        line = (f"console=hvc0 quiet init_on_alloc=1 virtio_blk.ignore_wce=1 orbit.cpus={asked[0]} "
                f"orbit.memory_mib={asked[1]} {args} ")
        command = [WORK / "cloud-hypervisor", "--api-socket", f"path={self.dir}/api.sock", "--kernel", VMLINUX]
        if script is None:
            line += "root=/dev/pmem0 ro rootfstype=erofs rootflags=dax=always init=/usr/sbin/orbit-vm-init"
        else:
            command += ["--initramfs", self.initramfs(script, before_init)]
        disks = [f"vhost_user=on,socket={blk},num_queues={cpus},queue_size=256"]
        if (case.work / "config.img").exists():
            disks.append(f"path={case.work}/config.img,readonly=on,image_type=raw")
            # The Drive's scratch disk, as the launcher makes it at every boot: a sparse file the host never reads (§8).
            with open(self.dir / "scratch.raw", "wb") as f:
                f.truncate(8 << 30)
            disks.append(f"path={self.dir}/scratch.raw,image_type=raw")
        if net:
            # A tap the caller made, in place of passt: the guest reaches the host's address on it, and nothing else.
            tap, guest, host = net
            command += ["--net", f"tap={tap},mac=52:54:00:4f:52:42"]
            line += f"ip={guest}::{host}:255.255.255.0::eth0:off "
        command += ["--cmdline", line, "--cpus", f"boot={cpus}", "--memory", f"size={memory}M,shared=on",
                    "--pmem", f"file={ROOTFS},discard_writes=on", "--disk", *disks,
                    "--balloon", "size=0,deflate_on_oom=on,free_page_reporting=on",
                    "--serial", f"file={self.dir}/exit", "--console", "tty"]
        self.vmm = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        self.reader = threading.Thread(target=self.read)
        self.reader.start()

    def initramfs(self, script, before_init):
        tree = self.dir / "initramfs"
        for name in ("bin", "proc", "dev", "root"):
            (tree / name).mkdir(parents=True)
        shutil.copy(WORK / "busybox", tree / "bin/busybox")
        shutil.copy(WORK / "tscclock", tree / "tscclock")
        (tree / "runner").write_text(script)
        (tree / "orbit").write_text("#!/bin/bash\n"
                                    '[ "$*" = "container run" ] && exec bash /mnt/runner\nexec /mnt/real/orbit "$@"\n')
        (tree / "init").write_text("""#!/bin/busybox sh
/bin/busybox --install -s /bin
mount -t proc proc /proc; mount -t devtmpfs dev /dev
until [ -e /dev/pmem0 ]; do sleep 0.1; done
mount -t erofs -o ro,dax=always /dev/pmem0 /root
mount -t tmpfs -o mode=0755 test /root/mnt
mkdir /root/mnt/real && mount --bind /root/usr/local/bin /root/mnt/real
cp /orbit /runner /tscclock /root/mnt/ && chmod 0755 /root/mnt/orbit
mount --bind /root/mnt/orbit /root/usr/local/bin/orbit
umount /proc
""" + before_init + "\nexec switch_root /root /usr/sbin/orbit-vm-init\n")
        for name in ("init", "orbit", "bin/busybox"):
            (tree / name).chmod(0o755)
        archive = self.dir / "initramfs.cpio"
        with open(archive, "wb") as out:
            subprocess.run("find . | cpio -o -H newc --quiet", shell=True, check=True, cwd=tree, stdout=out)
        return archive

    def read(self):
        """The console, each line with the host's time at which it came."""
        with open(self.dir / "console.log", "wb") as log:
            rest = b""
            while chunk := os.read(self.vmm.stdout.fileno(), 65536):
                now = time.time()
                log.write(chunk)
                log.flush()
                *lines, rest = (rest + chunk).split(b"\n")
                with self.changed:
                    self.lines += [(now, line.decode(errors="replace").rstrip("\r")) for line in lines]
                    self.changed.notify_all()

    def wait_for(self, text, seconds=90):
        deadline = time.time() + seconds
        with self.changed:
            while not any(text in line for _, line in self.lines):
                if self.vmm.poll() is not None or not self.changed.wait(max(0.01, min(1, deadline - time.time()))) and time.time() > deadline:
                    raise AssertionError(f"no {text!r} on the console of {self.dir}")

    def press_power_button(self):
        with socket.socket(socket.AF_UNIX) as api:
            api.connect(str(self.dir / "api.sock"))
            api.sendall(b"PUT /api/v1/vm.power-button HTTP/1.1\r\nHost: vm\r\nContent-Length: 0\r\n\r\n")
            assert b" 204 " in api.recv(4096), "the power button was refused"

    def end(self, seconds=90):
        """Wait for the VM to power off and return its verdict, 'CODE NAME DETAIL'."""
        try:
            self.vmm.wait(seconds)
        finally:
            self.kill()
        found = re.findall(r"^orbit-exit (.*)$", (self.dir / "exit").read_text(errors="replace"), re.M)
        verdict = found[-1].strip() if found else "none"
        self.case.say(f"{self.dir.name} ended: {verdict}")
        return verdict

    def kill(self):
        for process in (self.vmm, self.daemon):
            process.kill() if process is self.vmm else process.terminate()
            process.wait()
        self.reader.join()

    def said(self, key):
        """What the script printed as 'T KEY=VALUE'."""
        return next((line.split("=", 1)[1] for _, line in self.lines if line.startswith(f"T {key}=")), None)

    def console(self):
        return "\n".join(line for _, line in self.lines)


def volume_format(case):
    """Read from the image file with xfs_db: the host mounts nothing (owner rule 1)."""
    text = tools(case.work, "xfs_db -r -c 'sb 0' -c 'p uuid features_incompat features_ro_compat' volume.raw; xfs_db -r -c info volume.raw")
    return text, dict(re.findall(r"(\w+) *= *([\w-]+)", text))


def case_format(case):
    """An empty volume is formatted with the flag and refused without it, and holds what a 6.1 host can mount."""
    case.make_volume(2048)
    empty = case.digest()
    vm = case.boot(script="", args="orbit.runner=0")
    case.check("an empty volume without the flag ends the boot with 71 volume-empty", vm.end().startswith("71 volume-empty"))
    case.check("and is still empty", case.digest() == empty)
    vm = case.boot(script="", args="orbit.runner=0 orbit.format=1")
    case.check("a pool fill formats it and powers off with 0", vm.end().startswith("0 volume-ready"))
    text, info = volume_format(case)
    case.say(" ".join(text.split()))
    case.check("the volume has reflink=1", info["reflink"] == "1")
    case.check("the volume has nrext64=0", info["nrext64"] == "0")
    # What Linux 6.1 knows and does not call experimental: ftype, sparse inodes, meta_uuid, bigtime, needsrepair;
    # finobt, rmapbt, reflink, inobtcount.
    case.check("the volume has no feature Linux 6.1 lacks",
               int(info["features_incompat"], 16) & ~0x1F == 0 and int(info["features_ro_compat"], 16) & ~0xF == 0)


def case_never_formats(case):
    """With the flag set, whatever is on the volume stays."""
    for what, make in {
        "ext4": "mkfs.ext4 -q volume.raw",
        "a partition table": "echo ',,L' | sfdisk -q volume.raw",
        "bytes in its last MiB only": "dd if=/dev/urandom of=volume.raw bs=1M count=1 seek=511 conv=notrunc status=none",
    }.items():
        case.volume.unlink(missing_ok=True)
        case.make_volume(512)
        tools(case.work, make)
        before = case.digest()
        verdict = case.boot(script="", args="orbit.runner=0 orbit.format=1").end()
        case.check(f"a volume with {what} ends the boot with 71 volume-foreign", verdict.startswith("71 volume-foreign"))
        case.check("and not one byte of it has changed", case.digest() == before)


def case_mismatch(case):
    """A boot that is not what was asked for stops before it touches the volume, format flag or not."""
    case.make_volume(512)
    empty = case.digest()
    flags = "orbit.runner=0 orbit.format=1"
    case.check("2 CPUs where 4 were asked for: 70 cpu-mismatch",
               case.boot(script="", args=flags, asked=(4, 2048)).end().startswith("70 cpu-mismatch asked for 4 CPUs, the kernel has 2"))
    case.check("2048 MiB where 4096 were asked for: 70 memory-mismatch",
               case.boot(script="", args=flags, asked=(2, 4096)).end().startswith("70 memory-mismatch asked for 4096 MiB, the kernel has 2047"))
    case.check("no config disk: 70 config-disk", case.boot(script="", args="orbit.format=1").end().startswith("70 config-disk"))
    case.config_disk(**{"bootstrap/generation": "6"})
    vm = case.boot(script="", args="orbit.format=1")
    case.check("another generation's credential: 70 config-disk", vm.end().startswith("70 config-disk the credential was issued for generation 6"))
    case.check("no credential on the console", TOKEN not in vm.console() and DRIVE_TOKEN not in vm.console())
    case.check("the volume is untouched by all of them", case.digest() == empty)


IDENTITY = r"""
echo "T id=$(id -u):$(id -g):$(id -G)"
echo "T caps=$(awk '/^Cap/ { printf "%s", $2 }' /proc/self/status)"
echo "T no_new_privs=$(awk '/^NoNewPrivs/ { print $2 }' /proc/self/status)"
echo "T setuid=$(su -c 'id -u' root </dev/null 2>/dev/null || echo refused)"
echo "T nofile=$(ulimit -Hn)"
echo "T home=$(awk '$2 == "/home/orbit" { print $3, $4 }' /proc/mounts)"
echo "T tmp=$(stat -c '%a %D' /tmp) $(stat -c %D /home/orbit)"
cd /sys/block/vda/queue
echo "T queue=$(cat scheduler) $(cat rotational read_ahead_kb max_sectors_kb wbt_lat_usec write_cache | tr '\n' ' ')"
cd
echo "T token=$(cat "$ORBIT_RUNNER_CREDENTIAL_FILE") $(cat /run/orbit-bootstrap/generation)"
echo "T instance=$ORBIT_MANAGED_RUNNER_GENERATION $ORBIT_MANAGED_RUNNER_POD_UID $ORBIT_RUNNER_NAME"
echo "T drive=$(awk '$5 == "/run/orbit-drive/drive" { for (i = 7; $i != "-"; i++); t = $(i + 1) } END { print t }' /proc/self/mountinfo) $(stat -c %u:%g /run/orbit-drive/drive)"
for f in /run/orbit-drive/token /dev/vda /dev/vdb /dev/vdc /dev/pmem0 /dev/ttyS0 /dev/ptp0 /dev/input/event0 /dev/fuse /dev/mem /proc/1/environ /proc/1/mem; do
  [ -e "$f" ] || echo "T missing=$f"
  timeout 2 head -c 1 "$f" >/dev/null 2>&1; [ $? = 1 ] || echo "T readable=$f"
done
# The pattern is read from a file, so that this search does not find itself.
printf 'drive-credential\n' > /tmp/pattern
echo "T leaked=$(grep -rlsa -f /tmp/pattern /run /etc /proc/cmdline /proc/[0-9]*/cmdline /proc/[0-9]*/environ | tr '\n' ' ')"
echo "T listening=$(ss -Hlntu | wc -l) $(ss -Hl --vsock | wc -l)"
echo "T cmdline=$(cat /proc/cmdline)"
"""

CODEX = r"""
mkdir -p ~/box && cd ~/box
INSIDE='echo "T box=$(id -u) $(readlink /proc/self/ns/user) $(readlink /proc/self/ns/net)"
(echo x > ok) 2>/dev/null; (echo x > ~/outside) 2>/dev/null
(exec 3<>/dev/tcp/10.0.2.2/80) 2>/dev/null && echo "T box_network=allowed"; true'
codex sandbox -P :workspace -C ~/box -- bash -c "$INSIDE"; echo "T codex=$?"
codex sandbox -P :read-only -C ~/box -- bash -c '(echo x > readonly) 2>/dev/null; true'; echo "T codex_readonly=$?"
echo "T box_files=$(cd ~ && ls box/ok outside box/readonly 2>/dev/null | tr '\n' ' ')"
echo "T outside_ns=$(readlink /proc/self/ns/user) $(readlink /proc/self/ns/net)"
bwrap --unshare-all --die-with-parent --ro-bind / / --dev /dev --proc /proc -- /bin/true; echo "T bwrap=$?"
echo "T codex_version=$(codex --version 2>/dev/null)"
echo DONE; exec sleep infinity
"""

# The first file is synced, so that the log has something to replay after a kill. The last one is written and not synced when the stop comes, a
# detached process still holds the volume open and writes, and the runner takes a moment to end.
WRITE_THEN_STOP = r"""
echo first > ~/first; sync ~/first
setsid bash -c 'trap "" TERM; exec >> ~/still-writing; while :; do echo x; sleep 0.01; done' &
trap 'sleep 1; echo "T stopping=yes"; exit 0' TERM
head -c 8M /dev/urandom > ~/just-before
echo "T sum=$(sha256sum < ~/just-before)"
echo READY
while :; do sleep 0.1; done
"""

READ_BACK = r"""
echo "T sum=$(sha256sum < ~/just-before)"
# The volume's own: the Drive's scratch disk (vdc) is formatted afresh at every boot and mounts clean.
echo "T log=$(dmesg | grep -c 'XFS (vda): Starting recovery') $(dmesg | grep -c 'XFS (vda): Ending clean mount')"
echo "T blocks=$(stat -f -c '%b %S' ~)"
echo "T kept=$(find ~/kept -type f | wc -l) $(cat ~/kept/* | sha256sum)"
"""


def case_runner(case):
    """What the runner may do, and what it may not see."""
    case.make_volume(1024)
    case.config_disk()
    vm = case.boot(script=IDENTITY + "\necho DONE; exec sleep infinity", args="orbit.format=1")
    vm.wait_for("DONE")
    for key in ("id", "caps", "no_new_privs", "setuid", "nofile", "home", "tmp", "queue", "instance", "drive", "leaked", "listening", "cmdline"):
        case.say(f"{key}: {vm.said(key)}")
    case.check("the runner is uid 10001 in group 10001 alone", vm.said("id") == "10001:10001:10001")
    case.check("with no capability in any set", vm.said("caps") == "0" * 80)
    case.check("and no way to one", vm.said("no_new_privs") == "1" and vm.said("setuid") == "refused")
    case.check("the volume has runc's mount options", vm.said("home").startswith("xfs ") and {"noatime", "discard"} <= set(vm.said("home").split()[1].split(",")))
    mode, tmp, home = vm.said("tmp").split()
    case.check("/tmp is on the volume, open to all", mode == "1777" and tmp == home)
    case.check("the disk's queue has the settings of finding 16, and a write cache to flush",
               "[mq-deadline]" in vm.said("queue") and vm.said("queue").split("[mq-deadline]")[1].split()[-6:] == ["0", "4096", "4096", "2000", "write", "back"])
    case.check("the runner has its own credential", vm.said("token") == f"{TOKEN} 7")
    case.check("and its instance", vm.said("instance") == "7 9c31f2d4-0a4b-4c63-8a25-7d2f0b1a3c55 init test")
    case.check(f"it cannot read the Drive credential, the disks or init (readable: {vm.said('readable')}, missing: {vm.said('missing')})",
               vm.said("readable") is None and vm.said("missing") is None)
    case.check("the Drive credential is nowhere it can look", vm.said("leaked") == "")
    case.check("the Drive is mounted for it, its server unreachable", vm.said("drive") == "fuse.orbit-drive 10001:10001")
    case.check("no credential on the kernel command line", "credential" not in vm.said("cmdline"))
    case.check("nothing in the guest listens, vsock included", vm.said("listening") == "0 0")
    vm.press_power_button()
    case.check("the power button stops it with 0", vm.end().startswith("0 stopped"))
    case.check("no Drive credential on the console", DRIVE_TOKEN not in vm.console())


def case_codex(case):
    """Codex's own sandbox works for the runner (finding 6)."""
    case.make_volume(1024)
    case.config_disk()
    vm = case.boot(script='echo "T id=$(id -u)"' + CODEX, args="orbit.format=1")
    vm.wait_for("DONE")
    for key in ("codex_version", "id", "codex", "box", "outside_ns", "box_files", "codex_readonly", "bwrap"):
        case.say(f"{key}: {vm.said(key)}")
    uid, *spaces = (vm.said("box") or "none").split()
    case.check("codex sandbox runs as uid 10001", vm.said("id") == "10001" and vm.said("codex") == "0" and uid == "10001")
    case.check("in user and network namespaces of its own", len(spaces) == 2 and not set(spaces) & set(vm.said("outside_ns").split()))
    case.check("it writes in its workspace and nowhere else, and not at all when read-only", vm.said("box_files") == "box/ok " and vm.said("codex_readonly") == "0")
    case.check("it has no network", vm.said("box_network") is None)
    case.check("plain bwrap runs with every namespace unshared", vm.said("bwrap") == "0")
    vm.press_power_button()
    case.check("the power button stops it with 0", vm.end().startswith("0 stopped"))


def case_stop_and_grow(case):
    """What was written just before a stop is there at the next boot, on a volume that has grown in between."""
    case.make_volume(1024)
    case.config_disk()
    keep = "mkdir ~/kept; for i in $(seq 200); do head -c 100K /dev/urandom > ~/kept/$i; done\n"
    vm = case.boot(script=keep + 'echo "T kept=200 $(cat ~/kept/* | sha256sum)"' + WRITE_THEN_STOP, args="orbit.format=1")
    vm.wait_for("READY")
    vm.press_power_button()
    pressed = time.time()
    case.check("the power button stops it with 0", vm.end().startswith("0 stopped asked to stop"))
    case.say(f"down {time.time() - pressed:.1f} s after the press")
    case.check("the runner had its SIGTERM and the time to act on it", vm.said("stopping") == "yes")
    uuid = volume_format(case)[1]["uuid"]

    case.make_volume(3072)  # the next generation's daemon opens an image that has been resized
    # The flag is set again, as on the retry of a first boot: the volume must keep everything.
    after = case.boot(script=READ_BACK, args="orbit.format=1")
    case.check("a runner that ends by itself powers the VM off with 0", after.end().startswith("0 runner-ended"))
    case.check("the file written just before the stop is whole", after.said("sum") == vm.said("sum") is not None)
    case.check("the mount found a clean log", after.said("log") == "0 1")
    blocks, size = map(int, after.said("blocks").split())
    case.say(f"the file system has {blocks * size // MIB} MiB, on an image grown from 1024 to 3072 MiB")
    case.check("the file system has the new size", blocks * size > 2900 * MIB)
    case.check("the data of before is intact", after.said("kept") == vm.said("kept") is not None)
    case.check("with the flag set, the volume was not formatted again", volume_format(case)[1]["uuid"] == uuid)
    case.check("a runner that fails powers the VM off with 1",
               case.boot(script="exit 71").end().startswith("1 runner-failed exit status 71"))


def case_killed(case):
    """The control for stop-and-grow: the same write, and the VM killed in place of the stop, loses the file."""
    case.make_volume(1024)
    case.config_disk()
    vm = case.boot(script=WRITE_THEN_STOP, args="orbit.format=1")
    vm.wait_for("READY")
    vm.kill()
    after = case.boot(script=READ_BACK)
    after.end()
    case.check("a killed VM loses the file: only the stop saved it", after.said("sum") != vm.said("sum"))
    case.check("and its mount replays the log", after.said("log").startswith("1 "))


def case_early_stop(case):
    """A stop that comes while the guest boots is not lost."""
    case.make_volume(1024)
    case.config_disk()
    vm = case.boot(script="sleep infinity", args="orbit.format=1")
    vm.wait_for("clock: ")
    vm.press_power_button()
    case.check("a press during the boot stops it with 0", vm.end().startswith("0 stopped"))
    after = case.boot(script=READ_BACK)
    after.end()
    case.check("and leaves a clean volume", after.said("log") == "0 1")


def case_stubborn(case):
    """A runner that ignores its SIGTERM is killed after three minutes, and what it wrote is kept."""
    case.make_volume(1024)
    case.config_disk()
    vm = case.boot(script=WRITE_THEN_STOP.replace("trap 'sleep 1; echo \"T stopping=yes\"; exit 0' TERM", "trap '' TERM"), args="orbit.format=1")
    vm.wait_for("READY")
    vm.press_power_button()
    case.check("a runner that ignores SIGTERM is killed and the VM still ends with 0",
               vm.end(240).startswith("0 stopped asked to stop; the runner was killed after 3m0s"))
    after = case.boot(script=READ_BACK)
    after.end()
    case.check("the file written just before the stop is whole", after.said("sum") == vm.said("sum") is not None)
    case.check("the mount found a clean log", after.said("log") == "0 1")


def case_real_runner(case):
    """The boot as the launcher does it: the image's own runner, on a credential from the config disk."""
    case.make_volume(1024)
    case.config_disk()
    vm = case.boot(args="orbit.format=1", memory=4608)
    vm.wait_for("orbit-vm-init[", 60)
    vm.wait_for("runner started as uid 10001", 60)
    vm.wait_for("online", 90)
    vm.press_power_button()
    case.check("the image's runner comes online and stops with 0", vm.end(200).startswith("0 stopped"))
    case.check("no credential on the console", TOKEN not in vm.console() and DRIVE_TOKEN not in vm.console())
    after = case.boot(script='echo "T marker=$(cat ~/.orbit/managed-instance.json)"')
    after.end()
    case.say(f"the volume's instance marker: {after.said('marker')}")
    case.check("it took the credential of generation 7", '"generation":7' in (after.said("marker") or ""))


def guest_memory(vm):
    """MiB of guest memory the host holds: the VMM's resident shared memory. Not its Pss: the storage daemon maps the
    same pages, so each would count as half."""
    status = Path(f"/proc/{vm.vmm.pid}/status").read_text()
    return int(re.search(r"^RssShmem:\s+(\d+)", status, re.M)[1]) // 1024


def case_idle(case):
    """The file cache stays while the runner works and goes back to the host once it is idle (gate 1)."""
    case.make_volume(2048)
    case.config_disk()
    vm = case.boot(script="""head -c 1G /dev/zero > ~/big; sync; cat ~/big > /dev/null; echo WORKING
while [ $SECONDS -lt 420 ]; do :; done
echo IDLE; exec sleep infinity""", args="orbit.format=1")
    try:
        vm.wait_for("WORKING")
        time.sleep(15)
        start = guest_memory(vm)
        vm.wait_for("IDLE", 500)
        working = guest_memory(vm)
        case.say(f"the host holds {start} MiB of the guest after 1 GiB of file cache, {working} MiB after 7 minutes of work")
        case.check("while the runner works its file cache stays", working > 1024 and "reclaim" not in vm.console())
        went_idle = time.time()
        vm.wait_for("after the reclaim", 400)
        case.say(f"{time.time() - went_idle:.0f} s later: " + next(line for _, line in vm.lines if "after the reclaim" in line))
        time.sleep(20)
        idle = guest_memory(vm)
        case.say(f"the host holds {idle} MiB")
        case.check("once it is idle the host has the cache back", working - idle > 900)
        vm.press_power_button()
        case.check("the power button stops it with 0", vm.end().startswith("0 stopped"))
    finally:
        vm.kill()


def tsc_offset(vm):
    """What KVM adds to the host's TSC to make the guest's. KVM names a VM's directory after the thread that made it."""
    threads = {task.name for task in Path(f"/proc/{vm.vmm.pid}/task").iterdir()}
    offsets = {int(path.read_text()) for path in Path("/sys/kernel/debug/kvm").glob("*-*/vcpu*/tsc-offset")
               if path.parts[-3].split("-")[0] in threads}
    assert len(offsets) == 1, f"the guest's CPUs have the TSC offsets {offsets}"
    return offsets.pop()


def clock_offsets(vm, mark, host, tsc):
    """[(time, host minus guest in ms)], one for each of the guest's 'MARK TSC TIME' lines: the host's time at that TSC,
    between its own two nearest readings, less the guest's. When a line arrives does not count: a busy host delivers
    lines seconds late, which once read as an offset of 723 ms in a guest that was 0.1 ms off."""
    counters = [counter for counter, _ in host]
    offsets = []
    for _, line in vm.lines:
        if found := re.fullmatch(mark + r" (\d+) (\d+)", line):
            counter, guest = int(found[1]) - tsc, int(found[2])
            after = bisect.bisect(counters, counter)
            (c0, t0), (c1, t1) = host[after - 1], host[after]
            at = t0 + (t1 - t0) * (counter - c0) // (c1 - c0)
            offsets.append((at / 1e9, (at - guest) / 1e6))
    return offsets


def case_clock(case):
    """The guest's clock against the host's, four times a second: each reads its own beside the TSC they share."""
    case.make_volume(1024)
    case.config_disk()
    readings = case.work / "host-clock"
    with open(readings, "w") as out:
        host = subprocess.Popen([WORK / "tscclock", "H", "250"], stdout=out)
    try:
        vm = case.boot(script="exec /mnt/tscclock C 250", args="orbit.format=1",
                       before_init="chroot /root timeout 3 /mnt/tscclock B 250")
        try:
            vm.wait_for("clock: ")
            tsc = tsc_offset(vm)
            time.sleep(CLOCK_MINUTES * 60 + 20)
            case.check("the guest's TSC kept its offset from the host's", tsc_offset(vm) == tsc)
            vm.press_power_button()
            vm.end()
        finally:
            vm.kill()
        time.sleep(1)
    finally:
        host.kill()
        host.wait()
    host = [tuple(map(int, line.split()[1:])) for line in readings.read_text().splitlines()]
    before = min(late for _, late in clock_offsets(vm, "B", host, tsc))
    case.say(f"before init set the clock, the same reading says it was {before:.2f} ms behind the host's")
    for _, line in vm.lines:
        if "clock: " in line:
            case.say(line)
    offsets = clock_offsets(vm, "C", host, tsc)
    minutes = (offsets[-1][0] - offsets[0][0]) / 60
    windows = {}
    for at, late in offsets:
        windows[at // 5] = max(windows.get(at // 5, 0), late, key=abs)
    case.say(f"{len(offsets)} readings over {minutes:.1f} min, the furthest of each 5 s, host minus guest in ms: "
             + " ".join(f"{late:.2f}" for late in windows.values()))
    furthest = max((late for _, late in offsets), key=abs)
    case.check(f"over {CLOCK_MINUTES} minutes the clock stayed within 10 ms of the host's (furthest {furthest:.2f} ms)",
               minutes >= CLOCK_MINUTES and len(windows) >= 12 * CLOCK_MINUTES and abs(furthest) < 10)


# The Drive case's guest side, as the runner: $D is the mount, SESSION the session its writes are made for. `conn` is the
# mount's FUSE connection, which a remount changes. The two kill files are read by a root helper the initramfs leaves
# behind, standing in for a daemon or a parent that dies: the runner itself can do neither.
DRIVE = r"""
D=/run/orbit-drive/drive
conn() { awk -v p=$D '$5 == p { c = $3 } END { print c }' /proc/self/mountinfo; }
answers() { [ -n "$(conn)" ] && timeout 5 stat $D >/dev/null 2>&1; }
remounted() { for i in $(seq 300); do c=$(conn); [ -n "$c" ] && [ "$c" != "$1" ] && answers && return; sleep 0.1; done; }
write() { printf '%s\n' "$2" > /tmp/w && ORBIT_SESSION_ID=$SESSION cp /tmp/w "$D/$1"; }
for i in $(seq 200); do answers && break; sleep 0.1; done
echo "T id=$(id -u):$(id -g)"
echo "T fstype=$(awk -v p=$D '$5 == p { for (i = 7; $i != "-"; i++); t = $(i + 1) } END { print t }' /proc/self/mountinfo)"
echo "T read=$(sha256sum < $D/$OWNER_FILE | cut -d' ' -f1)"
echo "T owner=$(stat -c %u:%g $D/$OWNER_FILE)"
write from-guest.txt "written in the guest as uid $(id -u)"; echo "T wrote=$?"
echo "T back=$(cat $D/from-guest.txt)"
echo "T listed=$(ls -n $D | awk 'NR > 1 { print $3 ":" $4, $9 }' | sort | tr '\n' ' ')"

before=$(conn); touch /tmp/.kill-drive-daemon; remounted "$before"
echo "T daemon_remount=$before $(conn)"
echo "T read_after_daemon=$(sha256sum < $D/$OWNER_FILE | cut -d' ' -f1)"
write after-daemon.txt "written after the daemon was killed"; echo "T wrote_after_daemon=$?"

before=$(conn); touch /tmp/.kill-drive-parent; remounted "$before"
echo "T parent_remount=$before $(conn)"
write after-parent.txt "written after the parent was killed"; echo "T wrote_after_parent=$?"

echo REVOKE
for i in $(seq 120); do
  if ! write after-revoke-$i.txt "written while revoking" 2>/tmp/refusal; then
    echo "T refused=$i $EPOCHREALTIME $(tr '\n' ' ' < /tmp/refusal)"; break
  fi
  sleep 1
done
before=$(conn); sleep 5
echo "T status=$(tr -d '\n' < /run/orbit-drive/status.json)"
echo "T read_revoked=$(cat $D/$OWNER_FILE >/dev/null 2>&1 && echo allowed || echo refused)"
echo "T conn_revoked=$before $(conn)"
echo DONE; exec sleep infinity
"""

KILLER = r"""chroot /root /bin/bash -c 'while :; do
  [ -e /tmp/.kill-drive-daemon ] && rm -f /tmp/.kill-drive-daemon && pkill -KILL -u 65532
  [ -e /tmp/.kill-drive-parent ] && rm -f /tmp/.kill-drive-parent && pkill -KILL -f "^/usr/local/bin/orbit-drive-mount guest"
  sleep 0.2; done' </dev/null >/dev/null 2>&1 &"""


def case_drive(case):
    """The Drive client in the guest against a real server: a read and a write as uid 10001, a write attributed to its
    session, a remount after the daemon and then the parent are killed, and a refusal once the credential is revoked.
    Only when named, and only from src/apiserver/src/drive/drive-mount-vm.pg.e2e.ts, which runs the server, writes
    $ORBIT_DRIVE_VM_E2E and checks the server's side; the two meet at the files revoke and revoked in its directory."""
    import json
    setup_file = os.environ.get("ORBIT_DRIVE_VM_E2E")
    assert setup_file, "the drive case runs from drive-mount-vm.pg.e2e.ts, which sets ORBIT_DRIVE_VM_E2E"
    setup = json.loads(Path(setup_file).read_text())
    control = Path(setup_file).parent
    case.make_volume(1024)
    case.config_disk(**{"bootstrap/generation": setup["generation"], "instance/generation": setup["generation"],
                        "instance/pod-uid": setup["podUid"], "drive/token": setup["token"],
                        "env": f"ORBIT_RUNNER_SERVER_URL={setup['server']}\nORBIT_RUNNER_NAME=drive test\n"
                               f"ORBIT_RUNNER_MAX_CONCURRENT=2\nORBIT_RUNNER_EXPECTED_ID={RUNNER}\n"})
    script = f"SESSION={setup['session']}\nOWNER_FILE={setup['ownerFile']}\n" + DRIVE
    vm = case.boot(script=script, args="orbit.format=1", before_init=KILLER, net=(setup["tap"], setup["guestIp"], setup["hostIp"]))
    try:
        vm.wait_for("REVOKE", 180)
        (control / "revoke").touch()
        deadline = time.time() + 60
        while not (control / "revoked").exists():
            assert time.time() < deadline, "the server's side did not revoke the credential"
            time.sleep(0.1)
        revoked_at = float((control / "revoked").read_text())
        vm.wait_for("DONE", 180)
        said = {key: vm.said(key) for key in ("id", "fstype", "read", "owner", "wrote", "back", "listed", "daemon_remount",
                                              "read_after_daemon", "wrote_after_daemon", "parent_remount", "wrote_after_parent",
                                              "refused", "status", "read_revoked", "conn_revoked")}
        for key, value in said.items():
            case.say(f"{key}: {value}")
        (control / "said.json").write_text(json.dumps(said))
        case.check("the runner is uid 10001", said["id"] == "10001:10001")
        case.check("the runner's mount check sees fuse.orbit-drive", said["fstype"] == "fuse.orbit-drive")
        case.check("it reads the owner's file whole", said["read"] == setup["ownerSha256"])
        case.check("every entry is the runner's, 10001:10001", said["owner"] == "10001:10001" and
                   all(item.startswith("10001:10001 ") for item in re.findall(r"\S+ \S+", said["listed"] or "")))
        case.check("it writes a file and reads it back", said["wrote"] == "0" and said["back"] == "written in the guest as uid 10001")
        old, new = (said["daemon_remount"] or "- -").split()
        case.check(f"a killed daemon is replaced by a new mount ({old} → {new})", old != new and new != "-")
        case.check("which reads and writes", said["read_after_daemon"] == setup["ownerSha256"] and said["wrote_after_daemon"] == "0")
        old, new = (said["parent_remount"] or "- -").split()
        case.check(f"a killed parent is started again by init and mounts again ({old} → {new})", old != new and new != "-")
        case.check("which writes", said["wrote_after_parent"] == "0")
        refused = (said["refused"] or "").split(maxsplit=2)
        case.check("once the credential is revoked a write is refused", len(refused) >= 2 and float(refused[1]) > revoked_at - 2)
        status = json.loads(said["status"] or "{}")
        case.check("the daemon says the credential was refused", status.get("fenced") == "DRIVE_MOUNT_CREDENTIAL_REFUSED" and status.get("connected") is False)
        case.check("and the drive reads nothing more", said["read_revoked"] == "refused")
        old, new = (said["conn_revoked"] or "- -").split()
        case.check("and is not mounted again", old == new)
        for line in vm.console().splitlines():
            if "drive" in line:
                case.say(f"console: {line}")
        vm.press_power_button()
        case.check("the power button stops it with 0", vm.end().startswith("0 stopped"))
        case.check("no credential on the console", setup["token"] not in vm.console())
    finally:
        vm.kill()


CASES = {name[5:].replace("_", "-"): run for name, run in list(globals().items()) if name.startswith("case_")}


def check_root():
    """The init under test is the one in ROOTFS. An older root boots another one, or panics without any: switch_root,
    which is PID 1 until it execs the init, exits when it is not there."""
    build = HERE / "../rootfs/build-rootfs.sh"
    stamp = Path(f"{ROOTFS}.inputs")
    built_from = stamp.read_text().strip() if stamp.exists() else "not recorded"
    now = sh("bash", build, "--inputs").strip()
    if built_from != now:
        sys.exit(f"{ROOTFS} was not built from this checkout (its inputs: {built_from}; the checkout's: {now}).\n"
                 f"Build it: {build.resolve()} '' {ROOTFS.parent}")


def prepare():
    WORK.mkdir(parents=True, exist_ok=True)
    vmm = WORK / "cloud-hypervisor"
    if not vmm.exists():
        sh("curl", "-fsSL", "--retry", "3", "-o", vmm, "https://github.com/cloud-hypervisor/cloud-hypervisor/releases/download/"
           f"{PINS['CH_VERSION']}/cloud-hypervisor-static")
    assert hashlib.sha256(vmm.read_bytes()).hexdigest() == PINS["CH_SHA256"], f"{vmm} is not the pinned Cloud Hypervisor"
    vmm.chmod(0o755)
    snapshot = f"http://snapshot.debian.org/archive/debian/{PINS['DEBIAN_SNAPSHOT']}/"
    sh("docker", "build", "-q", "-t", TOOLS, "-", input=f"""FROM {PINS['BUILDER_IMAGE']}
RUN rm -f /etc/apt/sources.list.d/* && echo 'deb [check-valid-until=no] {snapshot} trixie main' > /etc/apt/sources.list \\
 && apt-get -qq update && apt-get -qq install -y --no-install-recommends busybox-static dosfstools mtools xfsprogs e2fsprogs fdisk gcc libc6-dev
""")
    shutil.copy(HERE / "tscclock.c", WORK)
    tools(WORK, "cp /bin/busybox .; gcc -static -O2 -o tscclock tscclock.c")


def run(name):
    case = Case(name)
    start = time.time()
    try:
        CASES[name](case)
    except Exception:
        case.failed += 1
        case.say("FAIL: " + traceback.format_exc())
        for log in sorted(case.work.glob("boot*/console.log")):
            case.say(f"{log}:\n" + "\n".join(log.read_text(errors="replace").splitlines()[-25:]))
    case.say(f"{'FAILED' if case.failed else 'ok'} in {time.time() - start:.0f} s")
    return case.failed


if __name__ == "__main__":
    if len(sys.argv) < 3 or not set(sys.argv[4:]) <= set(CASES):
        sys.exit(f"{__doc__}\ncases: {' '.join(CASES)}")
    VMLINUX, ROOTFS = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()
    WORK = Path(sys.argv[3] if len(sys.argv) > 3 else "/mnt/tmp/orbit-vm-image/test-init").resolve()
    check_root()
    prepare()
    chosen = sys.argv[4:] or [name for name in CASES if name != "drive"]
    print(f"kernel {hashlib.sha256(VMLINUX.read_bytes()).hexdigest()[:16]}, root {ROOTFS}, Cloud Hypervisor {PINS['CH_VERSION']}, "
          f"host Linux {os.uname().release}; cases: {' '.join(chosen)}", flush=True)
    with ThreadPoolExecutor(len(chosen)) as pool:
        failures = sum(pool.map(run, chosen))
    print("every check passed" if not failures else f"{failures} checks FAILED", flush=True)
    sys.exit(failures > 0)
