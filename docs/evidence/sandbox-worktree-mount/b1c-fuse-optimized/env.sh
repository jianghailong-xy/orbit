# Spike B1c helpers, on top of B1b's (the managed-runner lab VM, kubectl, ssh). Source it.
B1C=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$B1C/../b1b-fuse-gvisor/env.sh"
NS=b1c-spike
K() { "$L/bin/kubectl" --kubeconfig "$L/kubeconfig.json" -n $NS "$@"; }
# px: a process started by pods/exec (CAP_SYS_ADMIN, outside the chroot), where v1's ctl and the mount daemon run.
px() { K exec -i sbx -- "$@"; }
# cmd: a v1 command, through the supervisor (CAP_SYS_ADMIN dropped, no_new_privs, chrooted to the rootfs).
cmd() { K exec -i sbx -- /.orbit/init ctl run --cwd /root --env PATH=/usr/local/go/bin:/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin --env GOPATH=/go --env GOTOOLCHAIN=local --env GOFLAGS=-mod=vendor --env HOME=/root -- "$@"; }
FSM=/.orbit/vol/rootfs/mnt/worktree   # the mount as pods/exec sees it; /mnt/worktree in a command
FSV=/.orbit/vol/b1c                   # the daemon's binaries, pid file and stats, outside the rootfs
RUN=/srv/b1c                          # on the lab VM: the runner stand-in, its tree (the worktree's stand-in) and log
