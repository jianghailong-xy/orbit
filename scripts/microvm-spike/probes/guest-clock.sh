#!/bin/bash
# The guest's clock against the host's, to a few microseconds: spike.sh guest POD < guest-clock.sh, twice in one boot.
# /dev/ptp0 in the guest is KVM's clock of the host (CONFIG_PTP_1588_CLOCK_KVM), read by a hypercall.
for d in /sys/class/ptp/ptp*; do [ -e "$d" ] && echo "${d##*/}: $(cat "$d/clock_name")"; done
echo "the guest keeps time by $(cat /sys/devices/system/clocksource/clocksource0/current_clocksource)"
python3 - <<'PY'
import os, time
fd = os.open("/dev/ptp0", os.O_RDONLY)
host = ((~fd) << 3) | 3  # the kernel's clock id for an open clock device
best = None
for _ in range(200):
    a = time.clock_gettime_ns(time.CLOCK_REALTIME); h = time.clock_gettime_ns(host); b = time.clock_gettime_ns(time.CLOCK_REALTIME)
    if best is None or b - a < best[0]:
        best = (b - a, (a + b) / 2 - h, h)
up = float(open("/proc/uptime").read().split()[0])
print(f"guest clock - host clock = {best[1] / 1e6:+.4f} ms (+/- {best[0] / 2e6:.4f}), guest uptime {up:.1f} s, at {time.strftime('%T', time.gmtime(best[2] / 1e9))}Z")
PY
