# One CPU-and-memory-bound build with no volume and no network: Go's standard library from an empty cache, all of it in
# tmpfs, REPS times (default 2). probes/page-size.sh runs it natively in a runc Pod, and as the init of a VM that has no
# volume and no network, from a read-only disk whose content is this file (init=/bin/bash -- /dev/vda REPS).
# Prints: BENCH <rep> start=<epoch> end=<epoch> status=<exit>
if [ ! -e /proc/self ]; then VM=1; mount -t proc proc /proc; mount -t sysfs sysfs /sys; mount -t tmpfs -o size=2g tmpfs /tmp; fi
export HOME=/tmp TMPDIR=/tmp GOCACHE=/tmp/gocache PATH=/usr/local/go/bin:/usr/bin:/bin GOTOOLCHAIN=local CGO_ENABLED=0 GOMAXPROCS=2
cd /usr/local/go/src
echo "kernel $(uname -r), $(go version), AnonHugePages $(awk '/AnonHugePages/ { print $2 }' /proc/meminfo) kB"
for rep in $(seq 1 "${1:-2}"); do
  rm -rf /tmp/gocache
  s=$(date +%s.%N)
  go build -p 2 -a std; rc=$?
  echo "BENCH $rep start=$s end=$(date +%s.%N) status=$rc"
done
echo "BENCH done"
[ -z "${VM:-}" ] || { python3 -c 'import ctypes; ctypes.CDLL(None).reboot(0x4321fedc)'; sleep 60; }
exit 0
