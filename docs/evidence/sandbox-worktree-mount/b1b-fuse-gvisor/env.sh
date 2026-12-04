# Spike B1b helpers for the managed-runner lab VM (scripts/managed-runner/lab). Source it.
L=/mnt/data/managed-runner-lab
SSHO="-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -i $L/ssh/id_ed25519"
vm() { ssh $SSHO -p 16222 ubuntu@127.0.0.1 "$@"; }
K() { "$L/bin/kubectl" --kubeconfig "$L/kubeconfig.json" -n b1b-spike "$@"; }
# A command in the sandbox's pods/exec context (CAP_SYS_ADMIN, outside the chroot), as v1's ctl runs.
px() { K exec -i sbx -- "$@"; }
# A v1 command: through the supervisor (CAP_SYS_ADMIN dropped from the bounding set, no_new_privs, chroot).
cmd() { K exec -i sbx -- /.orbit/init ctl run --cwd /root --env PATH=/usr/local/go/bin:/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin --env GOPATH=/go --env GOTOOLCHAIN=local --env GOFLAGS=-mod=vendor -- "$@"; }
# Copy the current bin/ onto the volume: /.orbit/vol/b1b/bin for pods/exec, /opt/b1b in the rootfs for commands.
push_bins() { for b in b1bfs b1bprobe; do K exec -i sbx -- sh -c "mkdir -p /.orbit/vol/b1b/bin && cat > /.orbit/vol/b1b/bin/$b.new && chmod 755 /.orbit/vol/b1b/bin/$b.new && mv /.orbit/vol/b1b/bin/$b.new /.orbit/vol/b1b/bin/$b && cp /.orbit/vol/b1b/bin/$b /.orbit/vol/rootfs/opt/b1b/$b" < "$(dirname "${BASH_SOURCE[0]}")/bin/$b"; done; }
