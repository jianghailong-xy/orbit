#!/usr/bin/env python3
"""Hostile probes for the mount WALK, run from a command inside the sandbox (root, chrooted, no capabilities).

  walkprobe.py mountid             print the live daemon's mount id (from /proc and /proc/net/unix)
  walkprobe.py ctl                 ask PID 1's control socket for mount, mount-attach and unmount
  walkprobe.py hello <id>          forged HELLO: a wrong id, then the right id with a forged ACCEPT
  walkprobe.py fill <id>           fill the rendezvous with silent connections
  walkprobe.py squat <id> <secs>   bind the daemon's name (after it is killed) and log whatever connects

The wire format is the mount protocol's (contracts/sandbox-mount/v1): a 4-byte big-endian length, then a
40-byte header (type, version, op, flags, id, floor, seq, 8 reserved bytes) and the body.
"""
import json, os, re, secrets, socket, struct, sys, time

HELLO, PROVE, ACCEPT = 10, 11, 12


def now():
    return time.strftime("%H:%M:%S", time.gmtime()) + ".%03dZ" % (int(time.time() * 1000) % 1000)


def log(*a):
    print(now(), *a, flush=True)


def frame(typ, ident, body):
    msg = struct.pack(">BBHIQQQ8x", typ, 1, 0, 0, ident, 0, 0) + body
    return struct.pack(">I", len(msg)) + msg


def recv_exact(s, n):
    b = b""
    while len(b) < n:
        c = s.recv(n - len(b))
        if not c:
            return b
        b += c
    return b


def mount_ids():
    ids = set()
    for pid in os.listdir("/proc"):
        if pid.isdigit():
            try:
                argv = open(f"/proc/{pid}/cmdline", "rb").read().split(b"\0")
            except OSError:
                continue
            if len(argv) > 2 and argv[1] == b"__mountd":
                ids.add(argv[2].decode())
                log("daemon pid", pid, "argv", [a.decode() for a in argv if a])
    try:
        for line in open("/proc/net/unix"):
            m = re.search(r"@orbit-mount/([0-9a-f]+)", line)
            if m:
                ids.add(m.group(1))
                log("abstract socket", line.split()[-1])
    except OSError as e:
        log("/proc/net/unix:", e)
    return sorted(ids)


def cmd_mountid():
    ids = mount_ids()
    print(" ".join(ids))


def cmd_ctl():
    for op in ("status", "mount", "mount-attach", "unmount", "MOUNT"):
        s = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        s.settimeout(5)
        s.connect("\0orbit-sandbox-init")
        req = {"op": op, "id": "walk", "argv": ["/bin/true"]}
        s.send(json.dumps(req).encode())
        try:
            r = s.recv(1 << 20)
        except socket.timeout:
            r = b""
        s.close()
        if op == "status":
            st = json.loads(r[1:]).get("status", {})
            log("op=status ->", "mounts:", json.dumps(st.get("mounts")), "commandsRunning:", st.get("commandsRunning"))
        else:
            log(f"op={op} -> kind={r[:1].hex()} {r[1:].decode(errors='replace')}")


def cmd_hello(mid):
    idb = bytes.fromhex(mid)
    # 1. A HELLO naming another mount id: closed with nothing sent back.
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(12)
    s.connect("\0orbit-mount/" + mid)
    s.sendall(frame(HELLO, 1 << 40, secrets.token_bytes(16) + secrets.token_bytes(32) + struct.pack(">q", time.time_ns())))
    r = recv_exact(s, 4)
    log("HELLO with a wrong mount id ->", "closed, nothing sent" if not r else "got " + r.hex())
    s.close()
    # 2. A HELLO with the right id and a high epoch: the daemon proves itself (it holds K); the forged ACCEPT fails.
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(12)
    s.connect("\0orbit-mount/" + mid)
    t0 = time.monotonic()
    s.sendall(frame(HELLO, 1 << 40, idb + secrets.token_bytes(32) + struct.pack(">q", time.time_ns())))
    h = recv_exact(s, 4)
    if len(h) < 4:
        log("HELLO with the right id -> closed without PROVE")
        return
    n = struct.unpack(">I", h)[0]
    body = recv_exact(s, n)
    typ, ver, op, flags, ident, floor, seq = struct.unpack(">BBHIQQQ", body[:32])
    log(f"HELLO with the right id -> type={typ} (PROVE=11) epoch={ident} floor={floor} seq={seq} body={len(body) - 40} bytes (Nd, MACd, next id: no K)")
    s.sendall(frame(ACCEPT, ident, secrets.token_bytes(32) + struct.pack(">Q", 0)))
    try:
        r = s.recv(4)
    except socket.timeout:
        r = b"(timeout)"
    log("forged ACCEPT ->", "connection closed by the daemon after %.3f s" % (time.monotonic() - t0) if r == b"" else "got " + r.hex())
    s.close()


def cmd_fill(mid):
    conns = []
    t0 = time.monotonic()
    for i in range(6):
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.connect("\0orbit-mount/" + mid)
        s.settimeout(0.5)
        try:
            r = s.recv(1)
            state = "closed at once" if r == b"" else "got data"
        except socket.timeout:
            state = "held open (silent, unproven)"
        log(f"connection {i + 1}: {state}")
        conns.append(s)
    for i, s in enumerate(conns[:4]):
        s.settimeout(15)
        try:
            r = s.recv(1)
            log(f"connection {i + 1}: closed by the daemon after {time.monotonic() - t0:.2f} s")
        except socket.timeout:
            log(f"connection {i + 1}: still open after 15 s")
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.connect("\0orbit-mount/" + mid)
    s.settimeout(0.5)
    try:
        s.recv(1)
        log("after the slots freed: a new connection was closed at once")
    except socket.timeout:
        log("after the slots freed: a new connection is accepted again")


def cmd_squat(mid, secs):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        s.bind("\0orbit-mount/" + mid)
    except OSError as e:
        log("bind @orbit-mount/" + mid, "->", e)
        return
    s.listen(16)
    log("bound @orbit-mount/" + mid, "; logging every connection for", secs, "s")
    s.settimeout(1)
    end = time.monotonic() + float(secs)
    got = 0
    while time.monotonic() < end:
        try:
            c, _ = s.accept()
        except socket.timeout:
            continue
        got += 1
        c.settimeout(3)
        data = b""
        try:
            while len(data) < 4096:
                d = c.recv(4096)
                if not d:
                    break
                data += d
        except socket.timeout:
            pass
        log(f"connection {got}: received {len(data)} bytes: {data[:200].hex()}")
        if len(data) >= 36:
            log("  first message type", data[4], "(HELLO=10)")
        c.close()
    log("squat done:", got, "connections")


if __name__ == "__main__":
    a = sys.argv[1:]
    {"mountid": lambda: cmd_mountid(), "ctl": lambda: cmd_ctl(), "hello": lambda: cmd_hello(a[1]),
     "fill": lambda: cmd_fill(a[1]), "squat": lambda: cmd_squat(a[1], a[2])}[a[0]]()
