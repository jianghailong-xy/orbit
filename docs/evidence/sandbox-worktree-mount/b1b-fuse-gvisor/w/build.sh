# go build writing outputs: a cold build of sandbox-init (vendored x/sys) with its GOCACHE and binary in the tree
cd "$1/pkg" && GOCACHE="$1/gocache" go build -o "$1/out/init" . && stat -c '%s bytes' "$1/out/init" && find "$1/gocache" -type f | wc -l
