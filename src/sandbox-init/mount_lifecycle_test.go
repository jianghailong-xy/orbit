package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func TestMountCtlContract(t *testing.T) {
	// Recognized subcommands refuse with their own words. Exit 2 without a frame is
	// reserved for an old image whose ctl does not recognize the operation.
	sys := &testMountSystem{}
	for _, tc := range []struct {
		op   string
		args []string
		wire []byte
	}{
		{"mount", []string{"bad"}, nil}, {"mount-attach", []string{"bad"}, nil},
		{"mount", []string{testMountID}, []byte{kindStdin, 0, 0, 0, 0}},
	} {
		var out, stderr bytes.Buffer
		rc := ctlMountCommand(tc.op, tc.args, bytes.NewReader(tc.wire), &out, &stderr, sys)
		k, p, err := readFrame(&out)
		var ctrl map[string]string
		if rc != exitRefused || err != nil || k != 3 || json.Unmarshal(p, &ctrl) != nil || ctrl["error"] == "" {
			t.Fatalf("%s: %d %d %q %v", tc.op, rc, k, p, err)
		}
	}
	var out, stderr bytes.Buffer
	if rc := ctlMountCommand("unmount", []string{"bad"}, nil, &out, &stderr, sys); rc != exitRefused || out.Len() != 0 || stderr.Len() == 0 {
		t.Fatal("unmount failure must use stderr and a nonzero exit")
	}
	o := testOpen()
	o.Mode = 1
	msg, _ := encodeMountMessage(&mountMessage{Type: msgTypeOpen, Body: &o})
	var in bytes.Buffer
	for _, p := range splitMessage(msg) {
		_ = writeFrame(&in, kindMount, p)
	}
	if rc := ctlMountCommand("mount", []string{testMountID, "--read-only"}, &in, &out, &stderr, sys); rc != exitRefused {
		t.Fatal("ctl accepted a read-write OPEN on a read-only mount")
	}
}

// noLostList is a daemon that left no final list of unapplied changes.
func noLostList() ([]unappliedEntry, bool) { return nil, false }

func TestMountCtlReframesAndEnds(t *testing.T) {
	r := newRig(t, testOpen())
	// A runner message whose payload looks like a supervisor frame is still kind 4. Exercise
	// a two-fragment 1 MiB WRITE without depending on the kernel's AF_UNIX packet size.
	daemon, relay := net.Pipe()
	api, ctl := net.Pipe()
	defer daemon.Close()
	defer api.Close()
	rc := make(chan int, 1)
	go func() {
		defer ctl.Close()
		rc <- relayMount(ctl, ctl, testMountID, "", &ctlMountStream{Conn: relay}, noLostList)
	}()
	data := bytes.Repeat([]byte{3, 0, 0, 0, 1, 'x'}, (1<<20)/6+1)[:1<<20]
	msg := &mountMessage{Type: msgTypeRequest, Op: opWrite, ID: 9, Body: &requestBody{Path: mountPath{"f"}, Data: data}}
	wire, _ := encodeMountMessage(msg)
	go writeMountWire(daemon, wire)
	got, err := readMountFrames(api)
	if err != nil || !bytes.Equal(got, wire) {
		t.Fatal("outbound message was not reframed intact", err)
	}
	go func() {
		for _, f := range splitMessage(wire) {
			_ = writeFrame(api, kindMount, f)
		}
	}()
	got, err = readMountWire(daemon)
	if err != nil || !bytes.Equal(got, wire) {
		t.Fatal("inbound fragments were not reassembled", err)
	}
	go writeFrame(api, kindControl, []byte(`{"mounted":{}}`))
	k, p, err := readFrame(api)
	if err != nil || k != 3 || !bytes.Contains(p, []byte("error")) {
		t.Fatalf("unexpected response to forged frame %d %q %v", k, p, err)
	}
	if <-rc != exitRefused {
		t.Fatal("invalid inbound kind was accepted")
	}
	var out, stderr bytes.Buffer
	// The daemon took no change it had not applied, and says so: a known, empty list.
	if code := ctlMountCommand("unmount", []string{testMountID}, nil, &out, &stderr, r.s); code != 0 || out.String() != "{\"unapplied\":[]}\n" {
		t.Fatalf("ctl unmount: %d %q %q", code, out.String(), stderr.String())
	}
	r.next(t, msgTypeEnd, 0)
	end := r.control(t, "end")["end"].(map[string]any)
	if end["reason"] != "unmounted" {
		t.Fatal(end)
	}
	if code := <-r.exit; code != 0 {
		t.Fatalf("ended mount exit %d", code)
	}
}

func TestMountLocalKeysTargetsAndDetach(t *testing.T) {
	base := t.TempDir()
	good := filepath.Join(base, "mnt", "worktree")
	f, err := emptyMountTarget(good)
	if err != nil {
		t.Fatal(err)
	}
	f.Close()
	if err := os.WriteFile(filepath.Join(good, "not-empty"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = emptyMountTarget(good); err == nil {
		t.Fatal("accepted nonempty target")
	}
	link := filepath.Join(base, "link")
	if err = os.Symlink(good, link); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{link, filepath.Join(link, "child"), filepath.Join(good, "not-empty")} {
		if _, err := emptyMountTarget(p); err == nil {
			t.Fatalf("accepted %s", p)
		}
	}
	for _, p := range []string{"/dev/null", link, filepath.Join(good, "not-empty")} {
		if _, err := openFuseDevice(p); err == nil {
			t.Fatalf("accepted %s as /dev/fuse", p)
		}
	}
	if !isFuseDevice(unix.Stat_t{Mode: unix.S_IFCHR, Rdev: unix.Mkdev(10, 229)}) {
		t.Fatal("rejected the FUSE device number")
	}
	var mounted []mountEntry
	var detached []string
	read := func() ([]mountEntry, error) { return slices.Clone(mounted), nil }
	detach := func(p string, flags int) error {
		if flags&unix.MNT_DETACH == 0 {
			t.Fatal("blocking unmount")
		}
		detached = append(detached, p)
		return nil
	}
	err = checkedMount(good, true, func() error { mounted = append(mounted, mountEntry{"/moved", "fuse"}); return nil }, read, detach)
	if err == nil || !slices.Equal(detached, []string{"/moved"}) {
		t.Fatal("swapped mount was not rolled back", detached)
	}
	o := testOpen()
	o.Locals = []mountPath{{"pkg", "modules"}}
	o2 := o
	copy(o2.LocalKey[:], "dec0123456789abc")
	bind := func(key string, wantExisting bool) func(string, string) error {
		return func(src, target string) error {
			if src != "/var/lib/orbit-mount/local/"+key+"/pkg/modules" || target != worktreeTarget+"/pkg/modules" {
				t.Fatalf("wrong local bind %s -> %s", src, target)
			}
			dir := filepath.Join(base, src)
			f, err := openMountDir(dir, true)
			if err != nil {
				return err
			}
			f.Close()
			marker := filepath.Join(dir, "tool")
			_, err = os.Stat(marker)
			if (err == nil) != wantExisting {
				t.Fatal("local directory did not retain worktree isolation")
			}
			return os.WriteFile(marker, []byte("local"), 0700)
		}
	}
	for _, x := range []struct {
		o      openBody
		exists bool
	}{{o, false}, {o, true}, {o2, false}} {
		if err := localDirs(&x.o, bind(string(x.o.LocalKey[:]), x.exists)); err != nil {
			t.Fatal(err)
		}
	}
	bad := o
	bad.LocalKey[0] = '/'
	if validateMountOpen(&bad) == nil {
		t.Fatal("accepted local key with slash")
	}
	bad = o
	bad.Locals = []mountPath{{"..", "outside"}}
	if validateMountOpen(&bad) == nil {
		t.Fatal("accepted parent path")
	}
	r := newRig(t, o, fixture("pkg", 2, unix.S_IFDIR|0755, 0))
	pkg := r.lookup(t, 1, "pkg")
	local := r.lookup(t, pkg, "modules")
	r.call(t, fLookup, local, []byte("tool\x00"), unix.ENOENT)
	r.call(t, fMkdir, local, append(words32(0755, 0), 'x', 0), unix.EBUSY)
	r.call(t, fUnlink, pkg, []byte("modules\x00"), unix.EBUSY)
	r.quiet(t)
	detached = nil
	mounted = []mountEntry{{worktreeTarget, "fuse"}, {worktreeTarget + "/pkg/modules", "ext4"}, {"/outside", "fuse"}}
	if err := detachFuse(mounted, worktreeTarget, detach); err != nil || !slices.Equal(detached, []string{worktreeTarget + "/pkg/modules", worktreeTarget}) {
		t.Fatalf("wrong detach order %v %v", detached, err)
	}
	// After SIGKILL the kernel cannot look up a local bind through its dead FUSE parent.
	// Lazy detach of that parent removes the entire subtree.
	stale := func(point string, flags int) error {
		if point == worktreeTarget+"/pkg/modules" {
			return unix.ENOTCONN
		}
		return detach(point, flags)
	}
	detached = nil
	if err := detachFuse(mounted, worktreeTarget, stale); err != nil || !slices.Equal(detached, []string{worktreeTarget}) {
		t.Fatalf("dead FUSE tree blocked the next mount: detached %v, err %v", detached, err)
	}
	if err := detachFuse(mounted, worktreeTarget, func(string, int) error { return unix.ENOTCONN }); !errors.Is(err, unix.ENOTCONN) {
		t.Fatal("lost the error detaching the FUSE parent", err)
	}
}

// gVisor unmounts a bind whose FUSE name, or the name of a directory above it, fails revalidation, even when the
// LOOKUP failed only because the walking thread was killed: a test runner's exiting processes took a top-level
// node_modules off the sandbox's disk mid-run, and in the lab a nested one through its parent. Those names are
// therefore never sent back for revalidation within a mount's life.
func TestMountLocalNamesAreNeverRevalidated(t *testing.T) {
	o := testOpen()
	o.Locals = []mountPath{{"node_modules"}, {"src", "web", "node_modules"}}
	r := newRig(t, o, fixture("src", 2, unix.S_IFDIR|0755, 0), fixture("src/web", 3, unix.S_IFDIR|0755, 0),
		fixture("package.json", 4, unix.S_IFREG|0644, 2))
	timeouts := func(parent uint64, name string) (entry, attr time.Duration) {
		t.Helper()
		b := r.call(t, fLookup, parent, append([]byte(name), 0), 0)
		entry = time.Duration(native.Uint64(b[16:]))*time.Second + time.Duration(native.Uint32(b[32:]))
		attr = time.Duration(native.Uint64(b[24:]))*time.Second + time.Duration(native.Uint32(b[36:]))
		return entry, attr
	}
	tk := time.Duration(o.Tk) * time.Millisecond
	src := r.lookup(t, 1, "src")
	web := r.lookup(t, src, "web")
	for _, c := range []struct {
		parent uint64
		name   string
	}{{1, "node_modules"}, {web, "node_modules"}, {1, "src"}, {src, "web"}} {
		if entry, attr := timeouts(c.parent, c.name); entry < 24*time.Hour || attr != tk {
			t.Fatalf("local %s: entry valid %v, attributes valid %v", c.name, entry, attr)
		}
	}
	for _, c := range []struct {
		parent uint64
		name   string
	}{{1, "package.json"}} {
		if entry, attr := timeouts(c.parent, c.name); entry != tk || attr != tk {
			t.Fatalf("%s: entry valid %v, attributes valid %v", c.name, entry, attr)
		}
	}
	// The freshness barrier waits out what the kernel may hold of a changed node's attributes, not its name.
	r.d.mu.Lock()
	until := r.d.cache.find(mountPath{"node_modules"}).kernelUntil
	r.d.mu.Unlock()
	if until.After(time.Now().Add(tk)) {
		t.Fatalf("a local name holds the barrier until %v", until)
	}
}

// The kernel keeps the name of a directory above a local directory for the whole mount, so the daemon keeps its node:
// whatever the runner does to that directory, the same node answers, emptied of what the runner no longer holds, and
// the sandbox may not move or remove it.
func TestMountLocalAncestorsKeepTheirPlace(t *testing.T) {
	o := testOpen()
	o.Locals = []mountPath{{"src", "web", "node_modules"}}
	src := fixture("src", 2, unix.S_IFDIR|0755, 0)
	web := fixture("src/web", 3, unix.S_IFDIR|0755, 0)
	r := newRig(t, o, src, web, fixture("src/web/a.txt", 4, unix.S_IFREG|0644, 1), fixture("other", 5, unix.S_IFDIR|0755, 0))
	srcIno := r.lookup(t, 1, "src")
	webIno := r.lookup(t, srcIno, "web")
	local := r.lookup(t, webIno, "node_modules")
	same := func(step string) {
		t.Helper()
		if r.lookup(t, 1, "src") != srcIno || r.lookup(t, srcIno, "web") != webIno || r.lookup(t, webIno, "node_modules") != local {
			t.Fatalf("%s: a kept name now names another node", step)
		}
		r.quiet(t)
	}
	same("start")
	// The runner's src/web is replaced by another directory: the node stays and forgets what the old one held.
	replaced := fixture("src/web", 6, unix.S_IFDIR|0755, 0)
	r.sendChange(t, changed(replaced, true))
	same("replaced")
	r.d.mu.Lock()
	n := r.d.cache.find(mountPath{"src", "web"})
	kept, emptied := n.Gen.ID == replaced.Gen.ID, n.children["a.txt"] == nil
	r.d.mu.Unlock()
	if !kept || !emptied {
		t.Fatalf("replaced src/web: new id %v, old contents dropped %v", kept, emptied)
	}
	// The runner's src goes, and then a file takes its name: the place of the local directory stays a directory.
	r.sendChange(t, changeItem{Kind: 3, Path: mountPath{"src"}})
	same("deleted")
	r.sendChange(t, changed(fixture("src", 7, unix.S_IFREG|0644, 1), true))
	same("replaced by a file")
	// The sandbox may not move or remove a directory that holds a local directory, nor put another in its place.
	r.call(t, fRename, 1, append(words64(1), []byte("src\x00moved\x00")...), unix.EBUSY)
	r.call(t, fRename, 1, append(words64(1), []byte("other\x00src\x00")...), unix.EBUSY)
	r.call(t, fRmdir, srcIno, []byte("web\x00"), unix.EBUSY)
	r.call(t, fUnlink, 1, []byte("src\x00"), unix.EBUSY)
	same("refused")
}

func TestMountControlSocketRefusesMountOps(t *testing.T) {
	_, addr := testSupervisor(t)
	for _, op := range []string{"mount", "mount-attach", "unmount"} {
		kind, _, c := dialTest(t, addr, ctlRequest{Op: op, ID: testMountID}).next()
		if kind != kindControl || c.Error != "unknown operation "+op {
			t.Fatalf("control socket accepted %s: %+v", op, c)
		}
	}
}

func TestMountDaemonProcessAndStatus(t *testing.T) {
	// A developer on a host with nonempty bounding bits and no SETPCAP cannot drop those
	// bits. CI runs this test with an empty bounding set, as does the unprivileged Cloud job.
	var caps [2]unix.CapUserData
	hdr := unix.CapUserHeader{Version: unix.LINUX_CAPABILITY_VERSION_3}
	if err := unix.Capget(&hdr, &caps[0]); err != nil {
		t.Fatal(err)
	}
	if caps[0].Effective&(1<<unix.CAP_SETPCAP) == 0 {
		for i := uintptr(0); ; i++ {
			bit, err := unix.PrctlRetInt(unix.PR_CAPBSET_READ, i, 0, 0, 0)
			if err == unix.EINVAL {
				break
			}
			if err != nil {
				t.Fatal(err)
			}
			if bit != 0 {
				if os.Getenv("ORBIT_MOUNT_REQUIRE_LAUNCH") != "" {
					t.Fatal("launch test needs an empty bounding set or SETPCAP")
				}
				t.Skip("start the test with an empty bounding set to verify the capability drop")
			}
		}
	}
	tmp := t.TempDir()
	s := newSupervisor(tmp, "", nil)
	s.state = "confined"
	s.mountInfo = filepath.Join(tmp, "mountinfo")
	dir, err := openRecords(tmp)
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	f, err := recordFile(dir, testMountID, unix.O_RDWR|unix.O_CREAT|unix.O_EXCL)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	pair := func(kind int) (*os.File, *os.File) {
		fds, err := unix.Socketpair(unix.AF_UNIX, kind|unix.SOCK_CLOEXEC|unix.SOCK_NONBLOCK, 0)
		if err != nil {
			t.Fatal(err)
		}
		a, b := os.NewFile(uintptr(fds[0]), "first"), os.NewFile(uintptr(fds[1]), "second")
		t.Cleanup(func() { a.Close(); b.Close() })
		return a, b
	}
	parent, child := pair(unix.SOCK_STREAM)
	dev, kernel := pair(unix.SOCK_SEQPACKET)
	ready, notify, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer ready.Close()
	defer notify.Close()
	exe, _ := os.Executable()
	cmd := exec.Command(exe, "__mount-launch", testMountID)
	cmd.Env = append(os.Environ(), "ORBIT_MOUNT_MEMORY_LIMIT=2147483648", "ORBIT_TEST_MOUNT_PROBE="+tmp)
	// A production launch (mount_system.go) always fills fds 6 and 7 with the lost-record and
	// ledger files. Left empty, the child's runtime can reuse those numbers for its own fds,
	// which the daemon's NewFile(6)/NewFile(7) wrappers then close when they are collected.
	null, err := os.Open(os.DevNull)
	if err != nil {
		t.Fatal(err)
	}
	defer null.Close()
	cmd.ExtraFiles = []*os.File{child, f, notify, null, null}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	var diagnostic bytes.Buffer
	cmd.Stderr = &diagnostic
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if cmd.ProcessState == nil {
			cmd.Process.Kill()
			cmd.Wait()
		}
	})
	child.Close()
	notify.Close()
	rec := mountRecord{mountStatus: mountStatus{ID: testMountID, Mode: "read-write", Since: time.Now().UTC()}, PID: cmd.Process.Pid}
	if err = rec.write(f); err != nil {
		t.Fatal(err)
	}
	initial, err := net.FileConn(parent)
	if err != nil {
		t.Fatal(err)
	}
	defer initial.Close()
	parent.Close()
	initial.SetDeadline(time.Now().Add(testWait))
	if _, _, err = initial.(*net.UnixConn).WriteMsgUnix([]byte{1}, unix.UnixRights(int(dev.Fd())), nil); err != nil {
		t.Fatal(err)
	}
	dev.Close()
	o := testOpen()
	if err = writeMountMsg(initial, &mountMessage{Type: msgTypeOpen, Body: &o}); err != nil {
		t.Fatal(err)
	}
	m, err := readMountMsg(initial)
	if err != nil || m.Type != msgTypeReady {
		cmd.Process.Kill()
		cmd.Wait()
		t.Fatalf("daemon READY: %v %s", err, diagnostic.String())
	}
	q, err := readMountMsg(initial)
	if err != nil || q.Op != opTree {
		t.Fatal("missing TREE", err)
	}
	root := fixture("", 1, unix.S_IFDIR|0755, 0)
	if err := writeMountMsg(initial, &mountMessage{Type: msgTypeReply, Op: q.Op, ID: q.ID, Body: &replyBody{Tree: []pathEntry{root}}}); err != nil {
		t.Fatal(err)
	}
	ready.SetReadDeadline(time.Now().Add(testWait))
	var done [2]byte
	if _, err = io.ReadFull(ready, done[:]); err != nil || done != [2]byte{0, 1} {
		t.Fatal("daemon running and tree notifications", done, err)
	}
	if !daemonAlive(rec.PID, rec.ID) {
		t.Fatal("wrong daemon identity")
	}
	sid, err := unix.Getsid(rec.PID)
	if err != nil || sid != rec.PID {
		t.Fatalf("daemon did not start its own session: %d %v", sid, err)
	}
	ln, err := net.ListenUnix("unixpacket", &net.UnixAddr{Name: fmt.Sprintf("@orbit-mount-status-%d", os.Getpid()), Net: "unixpacket"})
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go s.acceptLoop(ln)
	if err := os.WriteFile(s.mountInfo, []byte("123 1 0:1 / "+s.rootfs+worktreeTarget+" rw - fuse orbit-worktree rw\n"), 0600); err != nil {
		t.Fatal(err)
	}
	status := func() []mountStatus {
		var out, stderr bytes.Buffer
		if rc := ctlQuery(ln.Addr().String(), ctlRequest{Op: "status"}, &out, &stderr); rc != 0 {
			t.Fatalf("ctl status %d: %s", rc, stderr.String())
		}
		var v struct {
			Mounts  []mountStatus `json:"mounts"`
			Running int           `json:"commandsRunning"`
		}
		if err := json.Unmarshal(out.Bytes(), &v); err != nil || v.Running != 0 {
			t.Fatal("mount counted as a command", err, out.String())
		}
		return v.Mounts
	}
	initial.Close()
	got := status()
	if len(got) != 1 || got[0].State != "live" || got[0].Mode != "read-write" || got[0].Memory.BudgetBytes != 276<<20 || got[0].Memory.HeldBytes <= 0 {
		t.Fatalf("live status %+v", got)
	}
	// Losing the initial ctl left the credential-free process and FUSE fd alive. Reattach
	// to its actual abstract socket with the two labeled proofs, then ask ctl's stop path to end it.
	backend, err := dialMountDaemon(tmp, testMountID)
	if err != nil {
		t.Fatal(err)
	}
	defer backend.Close()
	backend.SetDeadline(time.Now().Add(testWait))
	id := mountID(testMountID)
	hello := &helloBody{MountID: id}
	if err = writeMountMsg(backend, &mountMessage{Type: msgTypeHello, ID: 2, Body: hello}); err != nil {
		t.Fatal(err)
	}
	m, err = readMountMsg(backend)
	if err != nil || m.Type != msgTypeProve {
		t.Fatal("missing reattach proof", err)
	}
	b := m.Body.(*proveBody)
	if b.Macd != macDaemonProof(o.K[:], id[:], 2, hello.Nr[:], b.Nd[:]) {
		t.Fatal("wrong daemon proof")
	}
	if err = writeMountMsg(backend, &mountMessage{Type: msgTypeAccept, ID: 2, Body: &acceptBody{Macr: macRunnerProof(o.K[:], id[:], 2, hello.Nr[:], b.Nd[:])}}); err != nil {
		t.Fatal(err)
	}
	init := make([]byte, 56)
	native.PutUint32(init, 56)
	native.PutUint32(init[4:], fInit)
	native.PutUint64(init[8:], 101)
	copy(init[40:], words32(7, 31, 1<<20, 0xffffffff))
	kernel.SetDeadline(time.Now().Add(testWait))
	if _, err = kernel.Write(init); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 256)
	n, err := kernel.Read(buf)
	if err != nil || n != 80 || native.Uint32(buf[36:]) != o.MaxWrite || native.Uint32(buf[28:]) != 1<<3|1<<5|1<<22 {
		t.Fatal("wrong kernel INIT", n, err)
	}
	if err = signalMountDaemon(rec); err != nil {
		t.Fatal(err)
	}
	if err = cmd.Wait(); err != nil {
		t.Fatalf("daemon exit: %v %s", err, diagnostic.String())
	}
	if mounts := status(); len(mounts) != 1 || mounts[0].State != "dead" {
		t.Fatalf("missing dead mount %+v", mounts)
	}
	if err = os.WriteFile(s.mountInfo, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if mounts := status(); len(mounts) != 0 {
		t.Fatal("absent mount remained", mounts)
	}
	if _, err = os.Stat(filepath.Join(dir.Name(), testMountID+".json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("stale mount record remained", err)
	}
}

func TestMountDaemonExitBeforeReady(t *testing.T) {
	// The launcher refuses an invalid id and exits before the daemon's first byte, as a
	// daemon that fails at start does. ctl must see that at once, not at its 30 s deadline.
	exe, _ := os.Executable()
	start := func(name string, args ...string) (func(), error) {
		ready, notify, err := os.Pipe()
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { ready.Close(); notify.Close() })
		cmd := exec.Command(name, args...)
		cmd.ExtraFiles = []*os.File{notify}
		type result struct {
			kill func()
			err  error
		}
		done := make(chan result, 1)
		go func() { kill, err := startMountDaemon(cmd, ready, notify, 30*time.Second); done <- result{kill, err} }()
		select {
		case r := <-done:
			return r.kill, r.err
		case <-time.After(5 * time.Second):
			t.Fatal("ctl still waits on a daemon that exited before it was ready")
		}
		return nil, nil
	}
	if _, err := start(exe, "__mount-launch", "bad"); err == nil || !strings.Contains(err.Error(), "did not start") {
		t.Fatal("a daemon that exited counted as started:", err)
	}
	// A process that writes its byte, as the daemon does, has started; kill ends it.
	kill, err := start("/bin/sh", "-c", `printf '\000' >&3; exec sleep 60`)
	if err != nil {
		t.Fatal("a daemon that wrote its byte did not start:", err)
	}
	kill()
}
