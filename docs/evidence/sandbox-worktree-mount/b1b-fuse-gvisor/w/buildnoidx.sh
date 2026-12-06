# go build as w/build.sh, with cmd/go's module index off (GODEBUG=goindex=0): cmd/go reads that index from GOCACHE
# through mmap, which gVisor refuses on a FUSE file, and with the index on the build fails through the mount.
cd "$1/pkg" && GODEBUG=goindex=0 GOCACHE="$1/gocache" go build -o "$1/out/init" . && stat -c '%s bytes' "$1/out/init" && find "$1/gocache" -type f | wc -l
