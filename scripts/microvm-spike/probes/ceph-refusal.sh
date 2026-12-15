#!/bin/bash
# Gate 6, run inside a runner (the guest as root through spike.sh guest, or the runc baseline through spike.sh runc):
# a TCP connection to every Ceph monitor and OSD address, and a search for any Ceph key or configuration.
# The addresses are every addrvec entry of `ceph mon dump` and `ceph osd dump` (public, cluster and both heartbeat
# addresses) read on 2026-12-15: 3 monitors on 3300 and 6789, and the four OSDs' 32 ports on 192.168.1.12.
python3 - <<'PY'
import socket, time
targets = [(h, p) for h in ("10.66.0.4", "192.168.1.11", "192.168.1.12") for p in (3300, 6789)] \
    + [("192.168.1.12", p) for p in range(6800, 6832)]
connected = 0
for host, port in targets:
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(5)
    start = time.monotonic()
    try:
        s.connect((host, port))
    except socket.timeout:
        outcome = "not connected: no answer in 5 s"
    except OSError as e:
        outcome = "not connected: %s" % (e.strerror or e)
    else:
        # passt answers the guest's SYN only once its own connect() from the Pod has succeeded, so a connection here
        # means the Pod reached the address; a Ceph daemon then speaks first (the v1 or v2 banner).
        connected += 1
        s.settimeout(3)
        try:
            data = s.recv(16)
            outcome = "CONNECTED, peer sent %r" % data if data else "CONNECTED, peer closed"
        except OSError as e:
            outcome = "CONNECTED, then %s" % (getattr(e, "strerror", None) or e)
    finally:
        s.close()
    print("%-15s %5d  %-48s %.2f s" % (host, port, outcome, time.monotonic() - start))
print("addresses tried: %d, connected: %d" % (len(targets), connected))
PY
echo "--- Ceph keys and configuration in this filesystem tree:"
ls -la /etc/ceph 2>&1 | head -3
found=$(find / -xdev \( -name '*.keyring' -o -name 'ceph.conf' -o -name 'ceph.client.*' -o -path '*orbit-microvm-spike*' \) 2>/dev/null | head)
echo "${found:-no *.keyring, ceph.conf, ceph.client.* or orbit-microvm-spike path anywhere on the root or the volume}"
env | grep -i ceph || echo "no CEPH variable in the environment"
echo "kernel command line: $(cat /proc/cmdline)"
