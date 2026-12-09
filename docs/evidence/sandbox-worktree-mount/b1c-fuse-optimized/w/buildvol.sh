# go build writing outputs, with the mmap workaround (plan section 6.8.5): the source in $1, GOCACHE at its default
# on the sandbox's volume ($HOME/.cache/go-build, emptied first so the build is cold) and -o to the volume.
rm -rf /root/.cache/go-build /root/b1c-out && cd "$1/pkg" && go build -o /root/b1c-out/init . && stat -c '%s bytes' /root/b1c-out/init && find /root/.cache/go-build -type f | wc -l
