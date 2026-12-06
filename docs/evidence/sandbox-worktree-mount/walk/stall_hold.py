#!/usr/bin/env python3
"""Stall the runner side of this sandbox's own mount for SECS seconds, with no reattach getting through.

  stall_hold.py <mount-id> <secs>

stall.py alone leaks: it scans /proc every 20 ms, and a new `ctl mount-attach` relay can finish its handshake in
that window, so the stream is never down for L. This one also holds the rendezvous full: the daemon serves at most
4 unproven connections and refuses the rest, so 4 silent connections, each reopened the moment the daemon closes it
(after 5 s), leave a new relay nowhere to connect. It still SIGSTOPs every relay it sees, scanning every 2 ms.
After SECS it closes the connections and sends SIGCONT to every process it stopped."""
import os, select, signal, socket, sys, time

mid, secs = sys.argv[1], float(sys.argv[2])
addr = "\0orbit-mount/" + mid


def ts():
    return time.strftime("%H:%M:%S", time.gmtime()) + ".%03dZ" % (int(time.time() * 1000) % 1000)


def relays():
    out = {}
    for pid in os.listdir("/proc"):
        if not pid.isdigit() or int(pid) == os.getpid():
            continue
        try:
            argv = [a.decode(errors="replace") for a in open(f"/proc/{pid}/cmdline", "rb").read().split(b"\0") if a]
        except OSError:
            continue
        if "ctl" in argv and ("mount" in argv or "mount-attach" in argv):
            out[int(pid)] = " ".join(argv)
    return out


def connect():
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        s.connect(addr)
    except OSError as e:
        s.close()
        return None, e
    s.setblocking(False)
    return s, None


stopped, conns, reopened, refused = {}, [], 0, 0
end = time.monotonic() + secs
print(f"{ts()} hold start for {secs:.0f} s on @orbit-mount/{mid}", flush=True)
while time.monotonic() < end:
    for pid, argv in relays().items():
        if pid not in stopped:
            try:
                os.kill(pid, signal.SIGSTOP)
                stopped[pid] = argv
                print(f"{ts()} SIGSTOP pid {pid}: {argv}", flush=True)
            except OSError as e:
                print(f"{ts()} SIGSTOP pid {pid} failed: {e}", flush=True)
    if conns:
        r, _, _ = select.select(conns, [], [], 0)
        for s in r:
            try:
                d = s.recv(1)
            except OSError:
                d = b""
            if not d:
                conns.remove(s)
                s.close()
    while len(conns) < 4:
        s, err = connect()
        if s is None:
            refused += 1
            if refused <= 3 or refused % 100 == 0:
                print(f"{ts()} connect refused ({refused}): {err}", flush=True)
            break
        conns.append(s)
        reopened += 1
    time.sleep(0.002)
for s in conns:
    s.close()
for pid in stopped:
    try:
        os.kill(pid, signal.SIGCONT)
    except OSError:
        pass
print(f"{ts()} hold end: {reopened} connections opened, {refused} refused, SIGCONT sent to {len(stopped)} processes",
      flush=True)
