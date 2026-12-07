# The same build with -o into the tree (reported, not judged): Go's linker writes the binary with write(2) when it
# cannot map it, and that binary cannot then be run from the mount.
rm -rf /root/.cache/go-build && cd "$1/pkg" && go build -o "$1/out/init" . && stat -c '%s bytes' "$1/out/init" && find /root/.cache/go-build -type f | wc -l
