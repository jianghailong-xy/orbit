#!/usr/bin/env bash
# Spike B1b, lab only: the FUSE yes/no items, one section per run (bash items.sh SECTION).
# The sandbox is Pod sbx in namespace b1b-spike (k8s/run.yaml): v1's run Pod shape under gVisor.
#   px CMD   a process started by pods/exec (CAP_SYS_ADMIN, outside the chroot), where v1's ctl runs
#   cmd CMD  a v1 command through the supervisor (CAP_SYS_ADMIN dropped, no_new_privs, chrooted to the rootfs)
set -uo pipefail
cd "$(dirname "$0")"
. ./env.sh
M=/.orbit/vol/rootfs/mnt/worktree   # the mount, as pods/exec sees it; /mnt/worktree in a command
B=/.orbit/vol/b1b/backend           # the backend directory (the runner's worktree stand-in)
V=/.orbit/vol/b1b
say() { printf '\n## %s\n' "$*"; }
start_fs() { px sh -c "mkdir -p $B; : > $V/ctl; : > $V/fs.log"; px /.orbit/vol/b1b/bin/b1bfs -daemon -log $V/fs.log -backend $B -mount $M -ctl $V/ctl -stats $V/stats.json "$@"; }
stop_fs() { px sh -c "p=\$(pidof b1bfs); [ -n \"\$p\" ] && kill \$p; sleep 1; umount -l $M 2>/dev/null; true"; }
fsctl() { px sh -c "echo '$*' > $V/ctl"; sleep 0.6; }
fsstats() { fsctl stats; px cat $V/stats.json; }
fslog() { px cat $V/fs.log; }
fresh() { stop_fs; px sh -c "rm -rf $B; mkdir -p $B"; }

case "${1:-}" in
mount)
  say "FUSE mount from a process started by pods/exec (daemon detaches; this exec session ends)"
  fresh
  start_fs
  px sh -c "grep worktree /proc/mounts; ls -la /dev/fuse"
  fslog
  say "a v1 command writes through the mount; the backend has it"
  cmd sh -c 'echo from-a-command > /mnt/worktree/hello && cat /mnt/worktree/hello && grep worktree /proc/mounts'
  px cat $B/hello
  ;;
ops)
  say "every write opcode through the mount (b1bprobe ops), checked in the backend"
  fresh; start_fs
  fsctl reset
  px /.orbit/vol/b1b/bin/b1bprobe ops $M $B; echo "probe exit $?"
  say "what reached the daemon"
  fsstats
  say "the same opcodes from a v1 command (chrooted, no CAP_SYS_ADMIN)"
  fsctl reset
  cmd /opt/b1b/b1bprobe ops /mnt/worktree /mnt/worktree/.no-backend-view 2>&1 | grep -E "^(PASS|FAIL|INFO) (CREATE|WRITE|O_APPEND|SETATTR|RENAME2|RENAME|UNLINK|RMDIR|FSYNC|FLUSH|FALLOCATE|SYMLINK|LINK|MKDIR)" | sed 's/backend has.*//; s/backend.*//'
  echo "(a command cannot see the backend; its FAILs above are the backend checks only: the opcodes are counted below)"
  fsstats
  ;;
inval)
  say "invalidation: entry and attribute timeout 1 h, the backend changed behind the kernel's back"
  fresh; start_fs -ttl 1h
  px sh -c "echo version-1 > $B/x"
  px sh -c "cat $M/x; stat -c 'size %s' $M/x"
  px sh -c "echo version-2-longer > $B/x"
  echo "-- after the backend changed, before any notice:"; px sh -c "cat $M/x; stat -c 'size %s' $M/x"
  fsctl inval-inode x
  echo "-- after FUSE_NOTIFY_INVAL_INODE x:"; px sh -c "cat $M/x; stat -c 'size %s' $M/x"
  px sh -c "ls $M/y 2>&1"
  px sh -c "echo new > $B/y"
  echo "-- y created in the backend, before any notice:"; px sh -c "ls $M/y 2>&1; cat $M/y 2>&1"
  fsctl inval-entry / y
  echo "-- after FUSE_NOTIFY_INVAL_ENTRY / y:"; px sh -c "ls $M/y 2>&1; cat $M/y 2>&1"
  px sh -c "rm $B/x"
  echo "-- x removed in the backend, before any notice:"; px sh -c "ls $M/x 2>&1; cat $M/x 2>&1"
  fsctl inval-entry / x
  echo "-- after FUSE_NOTIFY_INVAL_ENTRY / x:"; px sh -c "ls $M/x 2>&1; cat $M/x 2>&1"
  say "daemon log (notify results)"; fslog | grep -E "ctl|NOTIFY"
  say "the same with the default 1 s timeouts and no notice (staleness bound)"
  fresh; start_fs
  px sh -c "echo a > $B/z; cat $M/z; echo bb > $B/z; cat $M/z; sleep 1.2; cat $M/z"
  ;;
interrupt)
  say "interrupts: a read blocked on a stalled backend"
  fresh; start_fs -ttl 0s
  px sh -c "echo data > $B/r"
  fsctl stall
  echo "-- perl sysread with a SIGALRM handler (no SA_RESTART), alarm 2 s:"
  cmd perl -e '$SIG{ALRM}=sub{print "alarm\n"}; alarm 2; my $t=time; open(F,"<","/mnt/worktree/r") or do { print "open: $!\n"; exit 1 }; my $n=sysread(F,my $b,10); printf "sysread returned %s err=%s after %ds\n", defined $n?$n:"undef", $!, time-$t;'
  echo "-- cat killed by SIGTERM after 2 s:"
  px sh -c "cat $M/r & p=\$!; sleep 2; t0=\$(date +%s); kill -TERM \$p; wait \$p; echo \"exit \$? after \$((\$(date +%s)-t0)) s\""
  echo "-- cat killed by SIGKILL after 2 s:"
  px sh -c "cat $M/r & p=\$!; sleep 2; t0=\$(date +%s); kill -KILL \$p; wait \$p; echo \"exit \$? after \$((\$(date +%s)-t0)) s\""
  fsctl unstall
  say "what reached the daemon (interrupted = requests whose interrupt arrived while the backend was stalled)"
  fsstats | grep -A8 '"interrupted"'
  ;;
mmap)
  for mode in "" "-direct-io" "-writeback"; do
    say "shared writable mmap with msync, daemon flags: ${mode:-none}"
    fresh; start_fs $mode
    px /.orbit/vol/b1b/bin/b1bprobe mmap $M $B; echo "probe exit $?"
    cmd sh -c 'cd /mnt/worktree && /opt/b1b/b1bprobe mmap /mnt/worktree /nonexistent 2>&1 | grep -v "msync\|after munmap"'
    fsstats | tr -d '\n ' | grep -o '"ops":{[^}]*}'; echo
  done
  ;;
maxwrite)
  for mw in 4096 32768 131072 1048576; do
    for wb in "" "-writeback"; do
      say "max_write $mw ${wb:-(no writeback)}: an 8 MiB dd bs=1M, then 64 writes of 100 bytes"
      fresh; start_fs -max-write $mw $wb
      fslog | grep "kernel INIT"
      fsctl reset
      cmd sh -c 'dd if=/dev/zero of=/mnt/worktree/w bs=1M count=8 conv=fsync 2>&1 | tail -1; for i in $(seq 64); do head -c 100 /dev/zero; done > /mnt/worktree/s'
      fsstats | tr -d '\n ' | grep -o '"writeSizes":{[^}]*},"writeFlags":{[^}]*}'; echo
    done
  done
  ;;
lifecycle)
  say "the daemon outlives its pods/exec session"
  fresh; start_fs
  echo "-- the exec session that started it has ended; a new one:"
  px sh -c "sleep 5; pidof b1bfs; ps -o pid,ppid,comm | grep b1bfs; echo hi > $M/alive && cat $B/alive"
  say "a dead daemon: SIGKILL, then what a reader sees"
  px sh -c "kill -KILL \$(pidof b1bfs); sleep 1; cat $M/alive; ls $M; grep worktree /proc/mounts"
  cmd sh -c 'ls /mnt/worktree; echo "ls exit $?"'
  say "detach (umount -l) and remount a new daemon on the same target"
  px sh -c "umount -l $M; echo \"umount -l exit \$?\"; grep worktree /proc/mounts || echo 'no mount on worktree'"
  start_fs
  px sh -c "cat $M/alive; grep worktree /proc/mounts"
  cmd sh -c 'cat /mnt/worktree/alive'
  say "a plain umount (not lazy) of a dead daemon's mount"
  px sh -c "kill -KILL \$(pidof b1bfs); sleep 1; umount $M; echo \"umount exit \$?\"; grep worktree /proc/mounts || echo 'no mount on worktree'"
  start_fs; px sh -c "cat $M/alive"
  ;;
isolation)
  for nd in "" "-nodump"; do
    say "can a v1 command ptrace the daemon or open /proc/<daemon>/fd? daemon flags: ${nd:-none (dumpable)}"
    fresh; start_fs $nd
    P=$(px pidof b1bfs | tr -d '\r\n ')
    echo "daemon pid $P"
    cmd /opt/b1b/b1bprobe snoop "$P"
    echo "-- the same from another pods/exec process (CAP_SYS_ADMIN, not chrooted):"
    px /.orbit/vol/b1b/bin/b1bprobe snoop "$P"
    cmd sh -c "kill -0 $P && echo 'a command can signal the daemon (kill -0)'"
  done
  say "PID 1 (the supervisor, PR_SET_DUMPABLE 0) from a v1 command, for comparison"
  cmd /opt/b1b/b1bprobe snoop 1
  ;;
unshare)
  say "v1 finding: can a v1 command (CAP_SYS_ADMIN out of its bounding set, no_new_privs, chroot) unshare and mount?"
  cmd sh -c 'mkdir -p /tmp/b1b; /opt/b1b/b1bprobe unshare /tmp/b1b'
  echo "-- util-linux unshare from a v1 command:"
  cmd sh -c 'mkdir -p /tmp/u; unshare -m sh -c "mount -t tmpfs t /tmp/u && echo unshare -m: MOUNTED" 2>&1; unshare -Urm sh -c "id; grep -E \"^Cap(Eff|Bnd)\" /proc/self/status; mount -t tmpfs t /tmp/u && echo unshare -Urm: tmpfs MOUNTED && grep /tmp/u /proc/self/mounts" 2>&1'
  echo "-- a working FUSE filesystem mounted by a v1 command inside its own user and mount namespace:"
  cmd sh -c 'mkdir -p /tmp/ufs-b /tmp/ufs-m; echo planted > /tmp/ufs-b/f; unshare -Urm sh -c "/opt/b1b/b1bfs -backend /tmp/ufs-b -mount /tmp/ufs-m >/tmp/ufs.log 2>&1 & sleep 2; grep ufs-m /proc/self/mounts; cat /tmp/ufs-m/f; kill %1" 2>&1; tail -3 /tmp/ufs.log'
  echo "-- the namespace's mounts are not visible to other commands:"
  cmd sh -c 'grep -c "/tmp/u\b\|ufs-m" /proc/mounts || true'
  ;;
*)
  echo "usage: items.sh mount|ops|inval|interrupt|mmap|maxwrite|lifecycle|isolation|unshare" >&2; exit 2 ;;
esac
