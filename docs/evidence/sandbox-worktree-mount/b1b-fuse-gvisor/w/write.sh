# one 500 MB sequential write
dd if=/dev/zero of="$1/big" bs=1M count=500 conv=fsync 2>&1 | tail -1
