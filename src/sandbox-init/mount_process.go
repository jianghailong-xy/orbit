package main

import (
	"fmt"
	"net"
	"os"
	"os/signal"
	"runtime"
	"strconv"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// The lab builds both ACCESS paths with the base image's MOUNT_ACCESS_ENOSYS argument.
var mountAccessEnosys = "false"

// Capabilities are per thread. Empty the calling thread's sets, then exec on that same locked
// thread: every thread in the resulting Go daemon starts with those credentials. No other thread
// in the short-lived launcher handles input or creates children.
func launchMountDaemon(args []string) error {
	if len(args) != 1 || !validMountID(args[0]) {
		return fmt.Errorf("invalid mount id")
	}
	if err := unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0); err != nil {
		return err
	}
	for cap := uintptr(0); ; cap++ {
		bit, err := unix.PrctlRetInt(unix.PR_CAPBSET_READ, cap, 0, 0, 0)
		if err == unix.EINVAL {
			break
		}
		if err != nil {
			return err
		}
		if bit != 0 {
			if err := unix.Prctl(unix.PR_CAPBSET_DROP, cap, 0, 0, 0); err != nil {
				return err
			}
		}
	}
	if err := unix.Prctl(unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0); err != nil {
		return err
	}
	var data [2]unix.CapUserData
	h := unix.CapUserHeader{Version: unix.LINUX_CAPABILITY_VERSION_3}
	if err := unix.Capset(&h, &data[0]); err != nil {
		return err
	}
	return syscall.Exec("/proc/self/exe", []string{"/.orbit/init", "__mountd", args[0]}, os.Environ())
}

func mountDaemonMain(args []string) error {
	if len(args) != 1 || !validMountID(args[0]) {
		return fmt.Errorf("invalid mount id")
	}
	if err := secureMountDaemon(); err != nil {
		return err
	}
	limit, err := strconv.ParseInt(os.Getenv("ORBIT_MOUNT_MEMORY_LIMIT"), 10, 64)
	if err != nil || limit <= 0 {
		return fmt.Errorf("invalid sandbox memory limit")
	}
	control := os.NewFile(3, "mount stream")
	c, err := net.FileConn(control)
	control.Close()
	if err != nil {
		return err
	}
	defer c.Close()
	record := os.NewFile(4, "mount record")
	defer record.Close()
	ready := os.NewFile(5, "tree ready")
	defer ready.Close()
	// The first byte says the daemon runs (its Go runtime has read mountinfo); ctl mounts only then.
	if _, err := ready.Write([]byte{0}); err != nil {
		return err
	}
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, unix.SIGTERM, unix.SIGINT)
	defer signal.Stop(sig)
	buf := make([]byte, 1)
	oob := make([]byte, unix.CmsgSpace(4))
	n, anc, flags, _, err := c.(*net.UnixConn).ReadMsgUnix(buf, oob)
	if err != nil {
		return err
	}
	fds := receivedFds(oob[:anc])
	if n != 1 || flags&unix.MSG_CTRUNC != 0 || len(fds) != 1 {
		closeFds(fds)
		return fmt.Errorf("missing FUSE descriptor")
	}
	if err := unix.SetNonblock(fds[0], true); err != nil {
		closeFds(fds)
		return err
	}
	dev := os.NewFile(uintptr(fds[0]), "worktree FUSE")
	defer dev.Close()
	m, err := readMountMsg(c)
	if err != nil {
		return err
	}
	received := time.Now()
	if m.Type != msgTypeOpen {
		return fmt.Errorf("the first mount message must be OPEN")
	}
	open := m.Body.(*openBody)
	if err := validateMountOpen(open); err != nil {
		return err
	}
	r, err := readRecord(record)
	if err != nil {
		return err
	}
	ln, err := net.Listen("unix", "@orbit-mount/"+args[0])
	if err != nil {
		return err
	}
	defer ln.Close()
	d := newMountDaemon(mountID(args[0]), *open, limit)
	if lost := os.NewFile(6, "mount lost"); lost != nil {
		if st, err := lost.Stat(); err == nil && st.Mode().IsRegular() {
			d.lostFile = lost
			defer lost.Close()
		}
	}
	if ledger := os.NewFile(7, "mount ledger"); ledger != nil {
		if st, err := ledger.Stat(); err == nil && st.Mode().IsRegular() {
			d.ledger = newMountLedger(ledger)
			defer ledger.Close()
		}
	}
	d.accessEnosys = mountAccessEnosys == "true"
	r.Memory.BudgetBytes = d.cache.treeBudget + d.cache.dataBudget + 20<<20
	save := func() {
		var mem runtime.MemStats
		runtime.ReadMemStats(&mem)
		r.Memory.HeldBytes = int64(mem.HeapAlloc + mem.StackInuse)
		_ = r.write(record)
	}
	save()
	d.start(c, received)
	go d.listen(ln)
	// The direct path's control socket (§6.13): a name already taken leaves the mount on the relay.
	if direct, err := net.Listen("unix", mountDirectSocket(args[0])); err == nil {
		defer direct.Close()
		go d.serveDirectControl(direct)
	} else {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: mount direct control:", err)
	}
	if stats := listenStats(); stats != nil {
		defer stats.Close()
		go d.serveStats(stats)
	}
	go d.serveFuse(dev)
	t := time.NewTicker(time.Second)
	defer t.Stop()
	tree := d.ready
	for {
		select {
		case <-t.C:
			save()
		case <-tree:
			_, _ = ready.Write([]byte{1})
			tree = nil
		case <-sig:
			d.terminate()
		case <-d.end:
			d.mu.Lock()
			for len(d.active) != 0 {
				d.cond.Wait()
			}
			st := d.stream
			d.mu.Unlock()
			if st != nil {
				<-st.done
			}
			return nil
		}
	}
}

func secureMountDaemon() error {
	if err := unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0); err != nil {
		return err
	}
	h := unix.CapUserHeader{Version: unix.LINUX_CAPABILITY_VERSION_3}
	var data [2]unix.CapUserData
	if err := unix.Capget(&h, &data[0]); err != nil {
		return err
	}
	nnp, err := unix.PrctlRetInt(unix.PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0)
	if err != nil || nnp != 1 || data != ([2]unix.CapUserData{}) {
		return fmt.Errorf("the mount daemon requires empty capabilities and no_new_privs")
	}
	for cap := uintptr(0); ; cap++ {
		bit, err := unix.PrctlRetInt(unix.PR_CAPBSET_READ, cap, 0, 0, 0)
		if err == unix.EINVAL {
			return nil
		}
		if err != nil {
			return err
		}
		if bit != 0 {
			return fmt.Errorf("the mount daemon requires an empty bounding set")
		}
	}
}
