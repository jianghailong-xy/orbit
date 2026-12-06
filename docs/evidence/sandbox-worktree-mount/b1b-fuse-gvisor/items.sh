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
start_fs() { fs_start "$@"; }
stop_fs() { fs_stop; }
fsctl() { px sh -c "echo '$*' >> $V/ctl"; sleep 0.6; }
fsstats() { px sh -c "rm -f $V/stats.json; kill -USR1 \$(cat $V/fs.pid); for i in 1 2 3 4 5 6 7 8 9 10; do [ -s $V/stats.json ] && break; sleep 0.2; done; cat $V/stats.json"; }
fsreset() { px sh -c "kill -USR2 \$(cat $V/fs.pid)"; sleep 0.3; }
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
  fsreset
  px /.orbit/vol/b1b/bin/b1bprobe ops $M $B; echo "probe exit $?"
  say "what reached the daemon"
  fsstats
  say "the same opcodes from a v1 command (chrooted, no CAP_SYS_ADMIN)"
  fsreset
  cmd /opt/b1b/b1bprobe ops /mnt/worktree /mnt/worktree/.no-backend-view 2>&1 | grep -E "^(PASS|FAIL|INFO) (CREATE|WRITE|O_APPEND|SETATTR|RENAME2|RENAME|UNLINK|RMDIR|FSYNC|FLUSH|FALLOCATE|SYMLINK|LINK|MKDIR)" | sed 's/backend has.*//; s/backend.*//'
  echo "(a command cannot see the backend; its FAILs above are the backend checks only: the opcodes are counted below)"
  fsstats
  ;;
inval)
  for ttl in 1h 1s; do
    say "invalidation, entry and attribute timeout $ttl: the backend changed behind the kernel's back"
    fresh; start_fs -ttl $ttl
    px sh -c "echo version-1 > $B/x; mkdir -p $B/d; echo kept > $B/d/k"
    px sh -c "stat -c 'stat x: size %s' $M/x; cat $M/x; ls $M/d"
    px sh -c "echo version-2-longer > $B/x"
    echo "-- the backend rewrote x; stat before any read or notice:"; px sh -c "stat -c 'stat x: size %s' $M/x"
    echo "-- read:"; px sh -c "cat $M/x; stat -c 'stat x: size %s' $M/x"
    px sh -c "echo version-3-even-longer > $B/x"; sleep 1.2
    echo "-- the backend rewrote x again, 1.2 s later, stat:"; px sh -c "stat -c 'stat x: size %s' $M/x"
    px sh -c "ls $M/y 2>&1; echo new > $B/y"
    echo "-- y created in the backend after a failed lookup:"; px sh -c "ls $M/y 2>&1"
    px sh -c "rm $B/d/k"
    echo "-- d/k removed in the backend:"; px sh -c "ls $M/d; stat -c 'stat d/k: size %s' $M/d/k 2>&1; cat $M/d/k 2>&1"
    echo "-- notices, with x held open (so the kernel and the daemon hold its inode):"
    px sh -c "sleep 6 < $M/x & sleep 0.5; echo 'inval-inode x' >> $V/ctl; echo 'inval-entry / x' >> $V/ctl; echo 'inval-entry d k' >> $V/ctl; sleep 1"
    fslog | grep -E "NOTIFY|ctl:"
  done
  say "raw notices by node id (the daemon's request log names x's node id); x held open throughout"
  fresh; start_fs -ttl 1h -debug
  px sh -c "echo v1 > $B/x; cat $M/x; sleep 8 < $M/x & sleep 0.5; echo v2-longer > $B/x"
  NODE=$(px sh -c "grep -o 'LOOKUP n1 \[\"x\"\].*' $V/fs.log | head -1; grep -o '\"x\".*n[0-9]*' $V/fs.log | head -1" | grep -o 'NodeId: *[0-9]*\|n[0-9][0-9]*' | grep -o '[0-9]*' | grep -v '^1$' | head -1)
  echo "x is node ${NODE:-?} in the daemon's log"
  px sh -c "grep -m3 'LOOKUP' $V/fs.log"
  fsctl raw-inval-inode ${NODE:-2}
  fsctl raw-inval-entry 1 x
  fsctl raw-delete 1 x
  fslog | grep -E "raw FUSE_NOTIFY"
  echo "-- after the notices:"; px sh -c "stat -c 'stat x: size %s' $M/x; cat $M/x"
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
  say "executing a binary that lives on the mount (needs a private executable mapping)"
  cmd sh -c 'cp /opt/b1b/b1bprobe /mnt/worktree/probe-copy && /mnt/worktree/probe-copy 2>&1 | head -1; echo "exit $?"'
  ;;
maxwrite)
  for mw in 4096 32768 131072 1048576; do
    for wb in "" "-writeback"; do
      say "max_write $mw ${wb:-(no writeback)}: an 8 MiB dd bs=1M, then 64 writes of 100 bytes"
      fresh; start_fs -max-write $mw $wb
      fslog | grep "kernel INIT"
      fsreset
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
  px sh -c "kill -KILL \$(cat $V/fs.pid); sleep 1; cat $M/alive; ls $M; grep worktree /proc/mounts"
  cmd sh -c 'ls /mnt/worktree; echo "ls exit $?"'
  say "detach (umount -l) and remount a new daemon on the same target"
  px sh -c "umount -l $M; echo \"umount -l exit \$?\"; grep worktree /proc/mounts || echo 'no mount on worktree'"
  start_fs
  px sh -c "cat $M/alive; grep worktree /proc/mounts"
  cmd sh -c 'cat /mnt/worktree/alive'
  say "a plain umount (not lazy) of a dead daemon's mount"
  px sh -c "kill -KILL \$(cat $V/fs.pid); sleep 1; umount $M; echo \"umount exit \$?\"; grep worktree /proc/mounts || echo 'no mount on worktree'"
  start_fs; px sh -c "cat $M/alive"
  ;;
isolation)
  for nd in "" "-nodump"; do
    say "can a v1 command ptrace the daemon or open /proc/<daemon>/fd? daemon flags: ${nd:-none (dumpable)}"
    fresh; start_fs $nd
    P=$(fs_pid | tr -d '\r\n ')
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
unshare-why)
  say "which part of the helper refuses unshare? (a) pods/exec, nothing dropped, not chrooted"
  px sh -c "mkdir -p $V/tmp"
  px /.orbit/vol/b1b/bin/b1bprobe unshare $V/tmp
  say "(b) v1's own command helper (orbit-sandbox-init __exec: CAP_SYS_ADMIN out of the bounding set, no_new_privs) chrooted to the Pod's own / rather than the rootfs"
  px /.orbit/init __exec / / -- /.orbit/vol/b1b/bin/b1bprobe unshare $V/tmp
  say "(c) a v1 command: the same helper, chrooted to the rootfs (repeated from the unshare section)"
  cmd sh -c 'mkdir -p /tmp/b1b; /opt/b1b/b1bprobe unshare /tmp/b1b'
  say "a v1 command opening the daemon's /dev/fuse through /proc/<daemon>/fd"
  fresh; start_fs
  P=$(fs_pid | tr -d '\r\n ')
  cmd sh -c "for f in /proc/$P/fd/*; do printf '%s -> ' \$f; readlink \$f || echo '(readlink refused)'; done; exec 9<>/proc/$P/fd/5 && echo 'opened fd 5' || echo 'open /proc/$P/fd/5 refused'"
  ;;
stall)
  say "a stalled backend while a command writes 2x the Pod memory limit (Pod sbx recreated at 512Mi)"
  K delete pod sbx --wait=true; sed 's/MEMORY/512Mi/g' k8s/run.yaml | K apply -f - >/dev/null
  K wait --for=condition=Ready pod/sbx --timeout=180s; sleep 3
  K get pod sbx -o jsonpath='{.spec.containers[0].resources}'; echo
  podcg() { local uid; uid=$(K get pod sbx -o jsonpath='{.metadata.uid}' | tr - _); vm "f=\$(sudo find /sys/fs/cgroup/kubepods.slice -maxdepth 3 -type d -name '*pod${uid}.slice' | head -1); echo \"pod cgroup memory.current \$(( \$(cat \$f/memory.current) / 1048576 )) MiB, memory.max \$(cat \$f/memory.max), \$(grep oom_kill \$f/memory.events | head -1)\""; }
  start_fs
  podcg
  echo "-- dd of 1 GiB starts against an open backend; after 2 s the backend stops answering WRITE, FLUSH and FSYNC"
  ( cmd dd if=/dev/zero of=/mnt/worktree/big bs=1M count=1024 > /tmp/b1b-dd.out 2>&1; echo "dd command ended: exit $?" >> /tmp/b1b-dd.out ) &
  sleep 2; fsctl stall-writes
  px sh -c "stat -c 'backend big at the stall: %s bytes' $B/big"
  for t in 10 20 30 45 60; do
    sleep $([ $t -le 30 ] && echo 10 || echo 15)
    echo "-- t=${t}s after the stall: $(K get pod sbx -o jsonpath='{.status.phase} restarts={.status.containerStatuses[0].restartCount}')"
    podcg
    px sh -c "p=\$(pidof dd); echo dd pid \$p \$(grep -E 'State|VmRSS' /proc/\$p/status | tr '\n' ' ' | tr -s '\t ' ' '); stat -c 'backend big: %s bytes' $B/big"
  done
  say "SIGKILL the blocked writer"
  px sh -c "p=\$(pidof dd); kill -KILL \$p; n=0; while kill -0 \$p 2>/dev/null && [ \$n -lt 300 ]; do usleep 100000; n=\$((n+1)); done; echo \"dd pid \$p: gone after \$n x 100 ms\""
  sleep 2; cat /tmp/b1b-dd.out
  fsstats | tr -d '\n ' | grep -o '"interrupted":{[^}]*}'; echo
  podcg
  say "a sandbox stop (Pod deletion: the supervisor's SIGTERM, 20 s, SIGKILL) with the backend still stalled and a writer blocked"
  ( cmd dd if=/dev/zero of=/mnt/worktree/big2 bs=1M count=1024 > /tmp/b1b-dd2.out 2>&1 ) &
  sleep 5
  px sh -c "stat -c 'big2 so far: %s bytes' $B/big2"
  px sh -c "ps -o pid,comm | grep -E 'dd|b1bfs'"
  t0=$(date +%s.%N); K delete pod sbx --wait=true; t1=$(date +%s.%N)
  echo "Pod deletion took $(echo "$t1 - $t0" | bc) s (terminationGracePeriodSeconds 30; stopGrace 20 s)"
  wait; cat /tmp/b1b-dd2.out
  say "the same Pod at 512Mi: an unstalled 1 GiB write"
  sed 's/MEMORY/512Mi/g' k8s/run.yaml | K apply -f - >/dev/null; K wait --for=condition=Ready pod/sbx --timeout=180s; sleep 3
  start_fs
  cmd sh -c 'dd if=/dev/zero of=/mnt/worktree/big bs=1M count=1024 conv=fsync 2>&1 | tail -1'
  podcg
  K get pod sbx -o jsonpath='{.status.phase} restarts={.status.containerStatuses[0].restartCount}'; echo
  px sh -c "rm -f $B/big $B/big2"
  say "back to 2Gi for the workloads"
  K delete pod sbx --wait=true; sed 's/MEMORY/2Gi/g' k8s/run.yaml | K apply -f - >/dev/null; K wait --for=condition=Ready pod/sbx --timeout=180s
  ;;
*)
  echo "usage: items.sh mount|ops|inval|interrupt|mmap|maxwrite|lifecycle|isolation|unshare|stall" >&2; exit 2 ;;
esac
