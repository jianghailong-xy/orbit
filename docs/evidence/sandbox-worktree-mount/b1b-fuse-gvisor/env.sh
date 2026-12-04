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
# The prototype's one daemon: stop every b1bfs (SIGKILL), detach every mount on the target, start one with a pid file.
FSM=/.orbit/vol/rootfs/mnt/worktree FSB=/.orbit/vol/b1b/backend FSV=/.orbit/vol/b1b
fs_stop() { px sh -c "for p in \$(pidof b1bfs); do kill -KILL \$p; done; sleep 0.5; n=0; while grep -q ' $FSM ' /proc/mounts && [ \$n -lt 20 ]; do umount -l $FSM; n=\$((n+1)); done; rm -f $FSV/fs.pid; pidof b1bfs && echo 'b1bfs still running' || true"; }
fs_start() { px sh -c "mkdir -p $FSB; : > $FSV/ctl; : > $FSV/fs.log"; px /.orbit/vol/b1b/bin/b1bfs -daemon -pidfile $FSV/fs.pid -log $FSV/fs.log -backend $FSB -mount $FSM -ctl $FSV/ctl -stats $FSV/stats.json "$@"; }
fs_pid() { px cat $FSV/fs.pid; }
