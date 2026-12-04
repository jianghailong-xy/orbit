// b1bfs is spike B1b's throwaway FUSE daemon (not product code): a loopback filesystem over a backend directory
// whose every request first waits -latency, standing in for a round trip over the exec relay. It counts the
// requests it gets (by opcode, with write sizes and flags), can stall its backend, and can send the kernel
// invalidation notices, all driven through a control file outside the mount.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/hanwen/go-fuse/v2/fs"
	"github.com/hanwen/go-fuse/v2/fuse"
	"golang.org/x/sys/unix"
)

type stats struct {
	mu          sync.Mutex
	Ops         map[string]int64 `json:"ops"`
	WriteSizes  map[string]int64 `json:"writeSizes"`  // bytes -> count
	WriteFlags  map[string]int64 `json:"writeFlags"`  // WriteIn.WriteFlags -> count (1 = WRITE_CACHE, from writeback)
	RenameFlags map[string]int64 `json:"renameFlags"` // RenameIn.Flags -> count
	Interrupted map[string]int64 `json:"interrupted"` // requests whose cancel channel closed while we waited
	Fallocate   map[string]int64 `json:"fallocateModes"`
	SetattrMask map[string]int64 `json:"setattrValid"`
}

func newStats() *stats {
	return &stats{Ops: map[string]int64{}, WriteSizes: map[string]int64{}, WriteFlags: map[string]int64{},
		RenameFlags: map[string]int64{}, Interrupted: map[string]int64{}, Fallocate: map[string]int64{}, SetattrMask: map[string]int64{}}
}

func (s *stats) add(m map[string]int64, k string) { s.mu.Lock(); m[k]++; s.mu.Unlock() }

// gate is the stalled backend: while closed, every request waits for it to open (or for its interrupt).
type gate struct {
	mu sync.Mutex
	ch chan struct{} // nil: open
}

func (g *gate) stall() {
	g.mu.Lock()
	if g.ch == nil {
		g.ch = make(chan struct{})
	}
	g.mu.Unlock()
}

func (g *gate) open() {
	g.mu.Lock()
	if g.ch != nil {
		close(g.ch)
		g.ch = nil
	}
	g.mu.Unlock()
}

type slowFS struct {
	fuse.RawFileSystem
	writesOnly bool // the stall holds only WRITE, FLUSH and FSYNC
	lat      time.Duration
	st       *stats
	g        *gate
	directIO bool
	server   *fuse.Server
}

// wait is the injected round trip: count the request, wait out a stall, then the latency; an interrupt ends it.
func (f *slowFS) wait(cancel <-chan struct{}, op string) fuse.Status {
	f.st.add(f.st.Ops, op)
	f.g.mu.Lock()
	ch := f.g.ch
	f.g.mu.Unlock()
	if f.writesOnly && op != "WRITE" && op != "FLUSH" && op != "FSYNC" {
		ch = nil
	}
	if ch != nil {
		select {
		case <-ch:
		case <-cancel:
			f.st.add(f.st.Interrupted, op)
			return fuse.EINTR
		}
	}
	if f.lat > 0 {
		t := time.NewTimer(f.lat)
		select {
		case <-t.C:
		case <-cancel:
			t.Stop()
			f.st.add(f.st.Interrupted, op)
			return fuse.EINTR
		}
	}
	return fuse.OK
}

func (f *slowFS) Init(s *fuse.Server) { f.server = s; f.RawFileSystem.Init(s) }

func (f *slowFS) Lookup(c <-chan struct{}, h *fuse.InHeader, name string, out *fuse.EntryOut) fuse.Status {
	if s := f.wait(c, "LOOKUP"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Lookup(c, h, name, out)
}
func (f *slowFS) GetAttr(c <-chan struct{}, in *fuse.GetAttrIn, out *fuse.AttrOut) fuse.Status {
	if s := f.wait(c, "GETATTR"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.GetAttr(c, in, out)
}
func (f *slowFS) SetAttr(c <-chan struct{}, in *fuse.SetAttrIn, out *fuse.AttrOut) fuse.Status {
	f.st.add(f.st.SetattrMask, setattrString(in.Valid))
	if s := f.wait(c, "SETATTR"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.SetAttr(c, in, out)
}
func (f *slowFS) Mknod(c <-chan struct{}, in *fuse.MknodIn, name string, out *fuse.EntryOut) fuse.Status {
	if s := f.wait(c, "MKNOD"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Mknod(c, in, name, out)
}
func (f *slowFS) Mkdir(c <-chan struct{}, in *fuse.MkdirIn, name string, out *fuse.EntryOut) fuse.Status {
	if s := f.wait(c, "MKDIR"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Mkdir(c, in, name, out)
}
func (f *slowFS) Unlink(c <-chan struct{}, h *fuse.InHeader, name string) fuse.Status {
	if s := f.wait(c, "UNLINK"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Unlink(c, h, name)
}
func (f *slowFS) Rmdir(c <-chan struct{}, h *fuse.InHeader, name string) fuse.Status {
	if s := f.wait(c, "RMDIR"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Rmdir(c, h, name)
}
func (f *slowFS) Rename(c <-chan struct{}, in *fuse.RenameIn, o, n string) fuse.Status {
	f.st.add(f.st.RenameFlags, fmt.Sprint(in.Flags))
	if s := f.wait(c, "RENAME"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Rename(c, in, o, n)
}
func (f *slowFS) Link(c <-chan struct{}, in *fuse.LinkIn, name string, out *fuse.EntryOut) fuse.Status {
	if s := f.wait(c, "LINK"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Link(c, in, name, out)
}
func (f *slowFS) Symlink(c <-chan struct{}, h *fuse.InHeader, to, name string, out *fuse.EntryOut) fuse.Status {
	if s := f.wait(c, "SYMLINK"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Symlink(c, h, to, name, out)
}
func (f *slowFS) Readlink(c <-chan struct{}, h *fuse.InHeader) ([]byte, fuse.Status) {
	if s := f.wait(c, "READLINK"); !s.Ok() {
		return nil, s
	}
	return f.RawFileSystem.Readlink(c, h)
}
func (f *slowFS) Access(c <-chan struct{}, in *fuse.AccessIn) fuse.Status {
	if s := f.wait(c, "ACCESS"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Access(c, in)
}
func (f *slowFS) GetXAttr(c <-chan struct{}, h *fuse.InHeader, a string, d []byte) (uint32, fuse.Status) {
	if s := f.wait(c, "GETXATTR"); !s.Ok() {
		return 0, s
	}
	return f.RawFileSystem.GetXAttr(c, h, a, d)
}
func (f *slowFS) ListXAttr(c <-chan struct{}, h *fuse.InHeader, d []byte) (uint32, fuse.Status) {
	if s := f.wait(c, "LISTXATTR"); !s.Ok() {
		return 0, s
	}
	return f.RawFileSystem.ListXAttr(c, h, d)
}
func (f *slowFS) SetXAttr(c <-chan struct{}, in *fuse.SetXAttrIn, a string, d []byte) fuse.Status {
	if s := f.wait(c, "SETXATTR"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.SetXAttr(c, in, a, d)
}
func (f *slowFS) Create(c <-chan struct{}, in *fuse.CreateIn, name string, out *fuse.CreateOut) fuse.Status {
	f.st.add(f.st.Ops, fmt.Sprintf("CREATE flags=%#o", in.Flags&(unix.O_EXCL|unix.O_TRUNC|unix.O_APPEND)))
	if s := f.wait(c, "CREATE"); !s.Ok() {
		return s
	}
	s := f.RawFileSystem.Create(c, in, name, out)
	if f.directIO {
		out.OpenFlags |= fuse.FOPEN_DIRECT_IO
	}
	return s
}
func (f *slowFS) Open(c <-chan struct{}, in *fuse.OpenIn, out *fuse.OpenOut) fuse.Status {
	if in.Flags&unix.O_APPEND != 0 {
		f.st.add(f.st.Ops, "OPEN O_APPEND")
	}
	if s := f.wait(c, "OPEN"); !s.Ok() {
		return s
	}
	s := f.RawFileSystem.Open(c, in, out)
	if f.directIO {
		out.OpenFlags |= fuse.FOPEN_DIRECT_IO
	}
	return s
}
func (f *slowFS) Read(c <-chan struct{}, in *fuse.ReadIn, buf []byte) (fuse.ReadResult, fuse.Status) {
	if s := f.wait(c, "READ"); !s.Ok() {
		return nil, s
	}
	return f.RawFileSystem.Read(c, in, buf)
}
func (f *slowFS) Lseek(c <-chan struct{}, in *fuse.LseekIn, out *fuse.LseekOut) fuse.Status {
	if s := f.wait(c, "LSEEK"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Lseek(c, in, out)
}
func (f *slowFS) Release(c <-chan struct{}, in *fuse.ReleaseIn) {
	f.wait(c, "RELEASE")
	f.RawFileSystem.Release(c, in)
}
func (f *slowFS) Write(c <-chan struct{}, in *fuse.WriteIn, data []byte) (uint32, fuse.Status) {
	f.st.add(f.st.WriteSizes, fmt.Sprint(len(data)))
	f.st.add(f.st.WriteFlags, fmt.Sprint(in.WriteFlags))
	if s := f.wait(c, "WRITE"); !s.Ok() {
		return 0, s
	}
	return f.RawFileSystem.Write(c, in, data)
}
// go-fuse sends every WRITE to Writev first (fuse/opcode.go doWrite); Write is only its fallback.
func (f *slowFS) Writev(c <-chan struct{}, in *fuse.WriteIn, data [][]byte) (uint32, fuse.Status) {
	n := 0
	for _, d := range data {
		n += len(d)
	}
	f.st.add(f.st.WriteSizes, fmt.Sprint(n))
	f.st.add(f.st.WriteFlags, fmt.Sprint(in.WriteFlags))
	if s := f.wait(c, "WRITE"); !s.Ok() {
		return 0, s
	}
	if w, s := f.RawFileSystem.Writev(c, in, data); s != fuse.ENOSYS {
		return w, s
	}
	buf := make([]byte, 0, n)
	for _, d := range data {
		buf = append(buf, d...)
	}
	return f.RawFileSystem.Write(c, in, buf)
}
func (f *slowFS) Tmpfile(c <-chan struct{}, in *fuse.CreateIn, out *fuse.CreateOut) fuse.Status {
	if s := f.wait(c, "TMPFILE"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Tmpfile(c, in, out)
}
func (f *slowFS) RemoveXAttr(c <-chan struct{}, h *fuse.InHeader, a string) fuse.Status {
	if s := f.wait(c, "REMOVEXATTR"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.RemoveXAttr(c, h, a)
}
func (f *slowFS) Ioctl(c <-chan struct{}, in *fuse.IoctlIn, ib []byte, out *fuse.IoctlOut, ob []byte) fuse.Status {
	if s := f.wait(c, "IOCTL"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Ioctl(c, in, ib, out, ob)
}
func (f *slowFS) GetLk(c <-chan struct{}, in *fuse.LkIn, out *fuse.LkOut) fuse.Status {
	if s := f.wait(c, "GETLK"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.GetLk(c, in, out)
}
func (f *slowFS) SetLk(c <-chan struct{}, in *fuse.LkIn) fuse.Status {
	if s := f.wait(c, "SETLK"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.SetLk(c, in)
}
func (f *slowFS) SetLkw(c <-chan struct{}, in *fuse.LkIn) fuse.Status {
	if s := f.wait(c, "SETLKW"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.SetLkw(c, in)
}
func (f *slowFS) CopyFileRange(c <-chan struct{}, in *fuse.CopyFileRangeIn) (uint32, fuse.Status) {
	if s := f.wait(c, "COPY_FILE_RANGE"); !s.Ok() {
		return 0, s
	}
	return f.RawFileSystem.CopyFileRange(c, in)
}
func (f *slowFS) Flush(c <-chan struct{}, in *fuse.FlushIn) fuse.Status {
	if s := f.wait(c, "FLUSH"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Flush(c, in)
}
func (f *slowFS) Fsync(c <-chan struct{}, in *fuse.FsyncIn) fuse.Status {
	if s := f.wait(c, "FSYNC"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Fsync(c, in)
}
func (f *slowFS) Fallocate(c <-chan struct{}, in *fuse.FallocateIn) fuse.Status {
	f.st.add(f.st.Fallocate, fmt.Sprint(in.Mode))
	if s := f.wait(c, "FALLOCATE"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Fallocate(c, in)
}
func (f *slowFS) OpenDir(c <-chan struct{}, in *fuse.OpenIn, out *fuse.OpenOut) fuse.Status {
	if s := f.wait(c, "OPENDIR"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.OpenDir(c, in, out)
}
func (f *slowFS) ReadDir(c <-chan struct{}, in *fuse.ReadIn, out *fuse.DirEntryList) fuse.Status {
	if s := f.wait(c, "READDIR"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.ReadDir(c, in, out)
}
func (f *slowFS) ReadDirPlus(c <-chan struct{}, in *fuse.ReadIn, out *fuse.DirEntryList) fuse.Status {
	if s := f.wait(c, "READDIRPLUS"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.ReadDirPlus(c, in, out)
}
func (f *slowFS) ReleaseDir(in *fuse.ReleaseIn) {
	f.wait(nil, "RELEASEDIR")
	f.RawFileSystem.ReleaseDir(in)
}
func (f *slowFS) FsyncDir(c <-chan struct{}, in *fuse.FsyncIn) fuse.Status {
	if s := f.wait(c, "FSYNCDIR"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.FsyncDir(c, in)
}
func (f *slowFS) StatFs(c <-chan struct{}, h *fuse.InHeader, out *fuse.StatfsOut) fuse.Status {
	if s := f.wait(c, "STATFS"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.StatFs(c, h, out)
}
func (f *slowFS) Statx(c <-chan struct{}, in *fuse.StatxIn, out *fuse.StatxOut) fuse.Status {
	if s := f.wait(c, "STATX"); !s.Ok() {
		return s
	}
	return f.RawFileSystem.Statx(c, in, out)
}

func setattrString(v uint32) string {
	names := []struct {
		bit  uint32
		name string
	}{{fuse.FATTR_MODE, "mode"}, {fuse.FATTR_UID, "uid"}, {fuse.FATTR_GID, "gid"}, {fuse.FATTR_SIZE, "size"},
		{fuse.FATTR_ATIME, "atime"}, {fuse.FATTR_MTIME, "mtime"}, {fuse.FATTR_FH, "fh"}, {fuse.FATTR_ATIME_NOW, "atime_now"},
		{fuse.FATTR_MTIME_NOW, "mtime_now"}, {fuse.FATTR_LOCKOWNER, "lockowner"}, {fuse.FATTR_CTIME, "ctime"}}
	var out []string
	for _, n := range names {
		if v&n.bit != 0 {
			out = append(out, n.name)
		}
	}
	return strings.Join(out, "|")
}

// inodeAt walks a path below the root through the inodes the kernel knows.
func inodeAt(root *fs.Inode, p string) *fs.Inode {
	n := root
	for _, c := range strings.Split(strings.Trim(p, "/"), "/") {
		if c == "" {
			continue
		}
		if n = n.GetChild(c); n == nil {
			return nil
		}
	}
	return n
}

func main() {
	backend := flag.String("backend", "", "backend directory")
	mnt := flag.String("mount", "", "mount point")
	lat := flag.Duration("latency", 0, "injected wait per request")
	ttl := flag.Duration("ttl", time.Second, "entry and attribute timeout")
	maxWrite := flag.Int("max-write", 128<<10, "max_write offered at INIT")
	writeback := flag.Bool("writeback", false, "ask for FUSE_WRITEBACK_CACHE at INIT")
	directIO := flag.Bool("direct-io", false, "FOPEN_DIRECT_IO on every open and create")
	debug := flag.Bool("debug", false, "go-fuse request log")
	ctl := flag.String("ctl", "", "control file: stall | unstall | stats | reset | inval-inode PATH | inval-entry DIR NAME")
	statsPath := flag.String("stats", "", "where stats are written as JSON")
	daemon := flag.Bool("daemon", false, "detach (setsid, log to -log) and return once mounted")
	logPath := flag.String("log", "", "log file with -daemon")
	nodump := flag.Bool("nodump", false, "PR_SET_DUMPABLE 0, as the supervisor does for itself")
	pidfile := flag.String("pidfile", "", "write this daemon's pid here once mounted")
	flag.Parse()

	if *daemon {
		args := []string{}
		for _, a := range os.Args[1:] {
			if a != "-daemon" && a != "--daemon" {
				args = append(args, a)
			}
		}
		lf, err := os.OpenFile(*logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
		if err != nil {
			log.Fatal(err)
		}
		cmd := exec.Command(os.Args[0], args...)
		cmd.Stdout, cmd.Stderr = lf, lf
		cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
		if err := cmd.Start(); err != nil {
			log.Fatal(err)
		}
		for i := 0; i < 100; i++ {
			b, _ := os.ReadFile(*logPath)
			if strings.Contains(string(b), fmt.Sprintf("pid %d mounted", cmd.Process.Pid)) {
				fmt.Printf("b1bfs pid %d mounted on %s\n", cmd.Process.Pid, *mnt)
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
		log.Fatalf("b1bfs pid %d did not mount; see %s", cmd.Process.Pid, *logPath)
	}
	if *nodump {
		_ = unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0)
	}

	rootNode, err := fs.NewLoopbackRoot(*backend)
	if err != nil {
		log.Fatal(err)
	}
	neg := *ttl
	raw := fs.NewNodeFS(rootNode, &fs.Options{EntryTimeout: ttl, AttrTimeout: ttl, NegativeTimeout: &neg})
	st := newStats()
	sfs := &slowFS{RawFileSystem: raw, lat: *lat, st: st, g: &gate{}, directIO: *directIO}
	var extra uint64
	if *writeback {
		extra |= fuse.CAP_WRITEBACK_CACHE
	}
	server, err := fuse.NewServer(sfs, *mnt, &fuse.MountOptions{
		DirectMount: true, DirectMountStrict: true, AllowOther: true, FsName: "b1bfs", Name: "b1bfs",
		MaxWrite: *maxWrite, MaxBackground: 64, ExtraCapabilities: extra, Debug: *debug,
	})
	if err != nil {
		log.Fatalf("mount: %v", err)
	}
	go server.Serve()
	if err := server.WaitMount(); err != nil {
		log.Fatalf("wait mount: %v", err)
	}
	k := server.KernelSettings()
	log.Printf("pid %d mounted %s on %s latency=%s max-write=%d writeback=%v direct-io=%v", os.Getpid(), *backend, *mnt, *lat, *maxWrite, *writeback, *directIO)
	log.Printf("kernel INIT: %v", k)
	if *pidfile != "" {
		_ = os.WriteFile(*pidfile, []byte(fmt.Sprint(os.Getpid())), 0o644)
	}

	writeStats := func() {
		st.mu.Lock()
		b, _ := json.MarshalIndent(st, "", " ")
		st.mu.Unlock()
		if *statsPath != "" {
			_ = os.WriteFile(*statsPath, b, 0o644)
		}
		keys := make([]string, 0, len(st.Ops))
		for k := range st.Ops {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		log.Printf("stats: %s", b)
	}
	root := rootNode.EmbeddedInode()
	if *ctl != "" {
		go func() {
			// The control file is append-only: each poll handles the complete lines past what it has read.
			var off int
			for range time.Tick(100 * time.Millisecond) {
				all, err := os.ReadFile(*ctl)
				if err != nil || len(all) <= off {
					continue
				}
				end := strings.LastIndexByte(string(all[off:]), '\n')
				if end < 0 {
					continue
				}
				b := all[off : off+end+1]
				off += end + 1
				for _, line := range strings.Split(strings.TrimSpace(string(b)), "\n") {
					f := strings.Fields(line)
					switch {
					case len(f) == 1 && f[0] == "stall-writes":
						sfs.writesOnly = true
						sfs.g.stall()
						log.Printf("ctl: backend stalled for WRITE, FLUSH and FSYNC")
					case len(f) == 1 && f[0] == "stall":
						sfs.writesOnly = false
						sfs.g.stall()
						log.Printf("ctl: backend stalled")
					case len(f) == 1 && f[0] == "unstall":
						sfs.g.open()
						log.Printf("ctl: backend open")
					case len(f) == 1 && f[0] == "stats":
						writeStats()
					case len(f) == 1 && f[0] == "reset":
						n := newStats()
						st.mu.Lock()
						st.Ops, st.WriteSizes, st.WriteFlags, st.RenameFlags = n.Ops, n.WriteSizes, n.WriteFlags, n.RenameFlags
						st.Interrupted, st.Fallocate, st.SetattrMask = n.Interrupted, n.Fallocate, n.SetattrMask
						st.mu.Unlock()
						log.Printf("ctl: stats reset")
					case len(f) == 2 && f[0] == "inval-inode":
						n := inodeAt(root, f[1])
						if n == nil {
							log.Printf("ctl: inval-inode %s: the kernel holds no inode for it", f[1])
							continue
						}
						log.Printf("ctl: FUSE_NOTIFY_INVAL_INODE %s -> %v", f[1], n.NotifyContent(0, 0))
					case len(f) == 3 && f[0] == "inval-entry":
						n := inodeAt(root, f[1])
						if n == nil {
							log.Printf("ctl: inval-entry %s: the kernel holds no inode for it", f[1])
							continue
						}
						log.Printf("ctl: FUSE_NOTIFY_INVAL_ENTRY %s/%s -> %v", f[1], f[2], n.NotifyEntry(f[2]))
					case len(f) == 2 && f[0] == "raw-inval-inode":
						// By FUSE node id, past go-fuse's own inode tree: the kernel's answer to the notice itself.
						var id uint64
						fmt.Sscan(f[1], &id)
						log.Printf("ctl: raw FUSE_NOTIFY_INVAL_INODE node %d -> %v", id, sfs.server.InodeNotify(id, 0, 0))
					case len(f) == 3 && f[0] == "raw-inval-entry":
						var id uint64
						fmt.Sscan(f[1], &id)
						log.Printf("ctl: raw FUSE_NOTIFY_INVAL_ENTRY node %d name %s -> %v", id, f[2], sfs.server.EntryNotify(id, f[2]))
					case len(f) == 3 && f[0] == "raw-delete":
						var id uint64
						fmt.Sscan(f[1], &id)
						log.Printf("ctl: raw FUSE_NOTIFY_DELETE parent %d name %s -> %v", id, f[2], sfs.server.DeleteNotify(id, 0, f[2]))
					default:
						log.Printf("ctl: unknown %q", line)
					}
				}
			}
		}()
	}
	// SIGUSR1 writes the stats, SIGUSR2 resets them: signals, unlike the control file, cannot be lost to a race.
	usr := make(chan os.Signal, 4)
	signal.Notify(usr, syscall.SIGUSR1, syscall.SIGUSR2)
	go func() {
		for sig := range usr {
			if sig == syscall.SIGUSR2 {
				n := newStats()
				st.mu.Lock()
				st.Ops, st.WriteSizes, st.WriteFlags, st.RenameFlags = n.Ops, n.WriteSizes, n.WriteFlags, n.RenameFlags
				st.Interrupted, st.Fallocate, st.SetattrMask = n.Interrupted, n.Fallocate, n.SetattrMask
				st.mu.Unlock()
				log.Printf("stats reset")
				continue
			}
			writeStats()
		}
	}()
	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, syscall.SIGTERM, syscall.SIGINT)
	go func() {
		<-sigs
		writeStats()
		// Unmount can block on a mount that is already detached or busy; never outlive the signal by more than 2 s.
		go func() { _ = server.Unmount() }()
		time.Sleep(2 * time.Second)
		log.Printf("pid %d: exiting on signal", os.Getpid())
		os.Exit(0)
	}()
	server.Wait()
	writeStats()
	log.Printf("pid %d: unmounted %s", os.Getpid(), filepath.Clean(*mnt))
}
