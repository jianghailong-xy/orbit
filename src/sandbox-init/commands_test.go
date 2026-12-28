package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// The command tests run a supervisor in this process. As root they go through the real command helper (chroot
// into /, CAP_SYS_ADMIN dropped, no_new_privs), so this test binary also is the helper; as another user they run
// commands directly. Either way commands need sh and the usual tools at their usual paths.

func TestMain(m *testing.M) {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "__mount-launch", "__mountd":
			if os.Args[1] == "__mountd" {
				if err := secureMountDaemon(); err != nil {
					fmt.Fprintln(os.Stderr, err)
					os.Exit(1)
				}
				if dir := os.Getenv("ORBIT_TEST_MOUNT_PROBE"); dir != "" {
					if err := unix.Mount("none", dir, "tmpfs", 0, ""); err != unix.EPERM {
						if err == nil {
							_ = unix.Unmount(dir, unix.MNT_DETACH)
						}
						fmt.Fprintln(os.Stderr, "daemon mount probe:", err)
						os.Exit(1)
					}
				}
			}
			main()
			os.Exit(0)
		case "service-extract":
			os.Exit(serviceCopyMain(os.Args[1], os.Args[2:]))
		case execHelperArg:
			os.Exit(execHelperMain(os.Args[2:]))
		case tarInArg, tarOutArg:
			os.Exit(tarHelperMain(os.Args[1], os.Args[2:]))
		case "__try-mount":
			os.Exit(tryMountMain(os.Args[2]))
		case "__seccomp-probe", "__seccomp-probe-x32", "__seccomp-probe-work", "__seccomp-doors":
			os.Exit(seccompProbeMain(os.Args[1], os.Args[2:]))
		case "__service-test":
			os.Exit(serviceTestHelperMain(os.Args[2:]))
		}
	}
	os.Exit(m.Run())
}

// tryMountMain is a command that tries to mount, as an agent's command would, and says what happened.
func tryMountMain(dir string) int {
	failed := 0
	if err := unix.Mount("orbit-t5", dir, "tmpfs", 0, ""); err != nil {
		fmt.Printf("mount tmpfs: %v\n", err)
		failed++
	} else {
		fmt.Println("mount tmpfs: mounted")
		_ = unix.Unmount(dir, unix.MNT_DETACH)
	}
	if err := unix.Mount("/", dir, "", unix.MS_BIND, ""); err != nil {
		fmt.Printf("bind mount: %v\n", err)
		failed++
	} else {
		fmt.Println("bind mount: mounted")
		_ = unix.Unmount(dir, unix.MNT_DETACH)
	}
	if err := unix.Unshare(unix.CLONE_NEWNS); err != nil {
		fmt.Printf("unshare mount namespace: %v\n", err)
		failed++
	} else {
		fmt.Println("unshare mount namespace: done")
	}
	if failed == 3 {
		return 0
	}
	return 1
}

var testSockets int

// testSupervisor starts a supervisor, confined, on a socket of its own, with a reaper as PID 1 would have.
// configure runs before anything else can read the supervisor.
func testSupervisor(t *testing.T, configure ...func(*supervisor)) (*supervisor, string) {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	s := newSupervisor(t.TempDir(), exe, nil)
	s.state = "confined"
	if os.Geteuid() == 0 {
		s.rootfs = "/"
	} else {
		s.direct = true
	}
	for _, f := range configure {
		f(s)
	}
	testSockets++
	addr := fmt.Sprintf("@orbit-sandbox-init-test-%d-%d", os.Getpid(), testSockets)
	ln, err := net.ListenUnix("unixpacket", &net.UnixAddr{Name: addr, Net: "unixpacket"})
	if err != nil {
		t.Fatal(err)
	}
	go s.acceptLoop(ln)
	sigs := make(chan os.Signal, 16)
	signal.Notify(sigs, unix.SIGCHLD)
	stop := make(chan struct{})
	go func() {
		tick := time.NewTicker(50 * time.Millisecond)
		defer tick.Stop()
		for {
			select {
			case <-sigs:
				s.reap()
			case <-tick.C:
				s.reap()
			case <-stop:
				return
			}
		}
	}()
	t.Cleanup(func() {
		if s.ingress != nil {
			s.ingress.close()
		}
		if s.service != nil {
			s.service.close()
		}
		ln.Close()
		for _, c := range s.commands {
			s.kill(c, killedByCtl)
		}
		time.Sleep(100 * time.Millisecond)
		close(stop)
		signal.Stop(sigs)
	})
	return s, addr
}

type testClient struct {
	t *testing.T
	c *net.UnixConn
}

func dialTest(t *testing.T, addr string, req ctlRequest) *testClient {
	t.Helper()
	c, err := dialSupervisor(addr)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(req)
	if _, err := c.Write(b); err != nil {
		t.Fatal(err)
	}
	tc := &testClient{t: t, c: c}
	t.Cleanup(func() { c.Close() })
	return tc
}

// next reads one packet: its kind and bytes, or the control message.
func (tc *testClient) next() (byte, []byte, control) {
	tc.t.Helper()
	buf := make([]byte, maxRequest)
	_ = tc.c.SetReadDeadline(time.Now().Add(20 * time.Second))
	n, err := tc.c.Read(buf)
	if err != nil || n == 0 {
		tc.t.Fatalf("reading from the supervisor: n=%d %v", n, err)
	}
	var m control
	if buf[0] == kindControl {
		if err := json.Unmarshal(buf[1:n], &m); err != nil {
			tc.t.Fatal(err)
		}
	}
	return buf[0], append([]byte(nil), buf[1:n]...), m
}

func (tc *testClient) started() started {
	tc.t.Helper()
	kind, p, m := tc.next()
	if kind != kindControl || m.Started == nil {
		tc.t.Fatalf("expected started, got kind %d %q", kind, p)
	}
	return *m.Started
}

// collect reads until the command ends, returning its stdout and stderr and how it ended.
func (tc *testClient) collect() (string, string, *ended) {
	tc.t.Helper()
	var out, errb strings.Builder
	for {
		kind, p, m := tc.next()
		switch kind {
		case kindStdout:
			out.Write(p)
		case kindStderr:
			errb.Write(p)
		case kindControl:
			if m.Error != "" {
				tc.t.Fatalf("error: %s", m.Error)
			}
			if m.Exit != nil {
				return out.String(), errb.String(), m.Exit
			}
		}
	}
}

// readUntil reads output until it holds want, and returns where in the output file the client then is.
func (tc *testClient) readUntil(want string, from int64) (string, int64) {
	tc.t.Helper()
	var out strings.Builder
	off := from
	for !strings.Contains(out.String(), want) {
		kind, p, m := tc.next()
		switch kind {
		case kindStdout, kindStderr:
			out.Write(p)
			off += frameHeader + int64(len(p))
		case kindControl:
			if m.Exit != nil || m.Error != "" {
				tc.t.Fatalf("ended before %q: %+v (output %q)", want, m, out.String())
			}
		}
	}
	return out.String(), off
}

func (tc *testClient) send(kind byte, p []byte) {
	tc.t.Helper()
	if _, err := tc.c.Write(append([]byte{kind}, p...)); err != nil {
		tc.t.Fatal(err)
	}
}

func runRaw(t *testing.T, addr string, req ctlRequest, stdin string) (int, string, string) {
	t.Helper()
	var out, errb bytes.Buffer
	code := ctlSession(addr, req, false, strings.NewReader(stdin), &out, &errb, nil)
	return code, out.String(), errb.String()
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func commandState(s *supervisor, id string) (commandStatus, bool) {
	for _, st := range s.commandStatuses() {
		if st.ID == id {
			return st, true
		}
	}
	return commandStatus{}, false
}

// alive says whether pid is a live process (not gone, not a zombie).
func alive(pid int) bool {
	b, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return false
	}
	i := bytes.LastIndexByte(b, ')')
	return i >= 0 && len(b) > i+2 && b[i+2] != 'Z' && b[i+2] != 'X'
}

func TestRunGivesOutputExitCodeAndEnvironment(t *testing.T) {
	_, addr := testSupervisor(t)
	code, out, errs := runRaw(t, addr, ctlRequest{Op: "run", Argv: []string{"sh", "-c", "echo out; echo err >&2; cat; exit 7"}}, "from stdin\n")
	if code != 7 || out != "out\nfrom stdin\n" || errs != "err\n" {
		t.Errorf("code %d, stdout %q, stderr %q", code, out, errs)
	}
	dir := t.TempDir()
	code, out, _ = runRaw(t, addr, ctlRequest{Op: "run", Cwd: dir, Env: []string{"HOME=/elsewhere", "T5=yes"},
		Argv: []string{"sh", "-c", `echo "$HOME $T5 $(pwd)"`}}, "")
	if code != 0 || out != "/root yes "+dir+"\n" {
		t.Errorf("code %d, stdout %q", code, out)
	}
	code, _, errs = runRaw(t, addr, ctlRequest{Op: "run", Argv: []string{"sh", "-c", "kill -TERM $$"}}, "")
	if code != 128+15 {
		t.Errorf("a command ended by SIGTERM: code %d (%s)", code, errs)
	}
	code, _, errs = runRaw(t, addr, ctlRequest{Op: "run", Cwd: "relative", Argv: []string{"true"}}, "")
	if code != exitRefused || !strings.Contains(errs, "absolute") {
		t.Errorf("a relative working directory: code %d, %q", code, errs)
	}
}

func TestRunIsRefusedUntilTheNetworkIsConfined(t *testing.T) {
	s, addr := testSupervisor(t, func(s *supervisor) { s.state = "proving" })
	code, _, errs := runRaw(t, addr, ctlRequest{Op: "run", Argv: []string{"true"}}, "")
	if code != exitRefused || !strings.Contains(errs, "not yet confined") {
		t.Errorf("code %d, %q", code, errs)
	}
	if ents, _ := os.ReadDir(s.execRoot); len(ents) != 0 {
		t.Errorf("a refused command left files: %v", ents)
	}
}

// A client leaves mid-command; another attaches from the offset the first had reached and gets the rest, and only
// the rest, with stdin reaching the command; a third attaches after the end from 0 and gets everything.
func TestReattachReplaysFromAnOffset(t *testing.T) {
	s, addr := testSupervisor(t)
	first := dialTest(t, addr, ctlRequest{Op: "run", Argv: []string{"sh", "-c", `echo first; read line; echo "second $line"; echo third >&2`}})
	st := first.started()
	if st.Offset != 0 || st.ID == "" {
		t.Fatalf("started %+v", st)
	}
	_, offset := first.readUntil("first\n", 0)
	first.c.Close()
	waitFor(t, "the first client to detach", func() bool { c, _ := commandState(s, st.ID); return c.Attached == 0 })
	if c, _ := commandState(s, st.ID); c.State != "running" {
		t.Fatalf("the command did not outlive its client: %+v", c)
	}

	second := dialTest(t, addr, ctlRequest{Op: "attach", ID: st.ID, Offset: offset})
	if got := second.started(); got.ID != st.ID || got.Offset != offset {
		t.Fatalf("attach started %+v", got)
	}
	second.send(kindStdin, []byte("again\n"))
	out, errs, end := second.collect()
	if out != "second again\n" || errs != "third\n" || end.Code == nil || *end.Code != 0 {
		t.Fatalf("after the offset: stdout %q, stderr %q, end %+v", out, errs, end)
	}

	third := dialTest(t, addr, ctlRequest{Op: "attach", ID: st.ID, Offset: 0})
	third.started()
	out, errs, end2 := third.collect()
	if out != "first\nsecond again\n" || errs != "third\n" || end2.Offset != end.Offset {
		t.Fatalf("from 0: stdout %q, stderr %q, end %+v", out, errs, end2)
	}

	// The frames a --frames client writes are the output file's records from the offset on, byte for byte.
	var frames bytes.Buffer
	code := ctlSession(addr, ctlRequest{Op: "attach", ID: st.ID, Offset: offset}, true, blockingReader{}, &frames, io.Discard, nil)
	if code != 0 {
		t.Fatalf("frames attach: code %d", code)
	}
	file, err := os.ReadFile(filepath.Join(s.execRoot, st.ID, "output"))
	if err != nil {
		t.Fatal(err)
	}
	var data bytes.Buffer
	for r := bytes.NewReader(frames.Bytes()); ; {
		kind, p, err := readFrame(r)
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if kind != kindControl {
			_ = writeFrame(&data, kind, p)
		}
	}
	if !bytes.Equal(data.Bytes(), file[offset:]) || int64(len(file)) != end.Offset {
		t.Errorf("frames %q, file from %d %q (end offset %d)", data.Bytes(), offset, file[offset:], end.Offset)
	}

	bad := dialTest(t, addr, ctlRequest{Op: "attach", ID: st.ID, Offset: offset - 2})
	if _, _, m := bad.next(); !strings.Contains(m.Error, "not the start of a record") {
		t.Errorf("an offset inside a record: %+v", m)
	}
	unknown := dialTest(t, addr, ctlRequest{Op: "attach", ID: "nope"})
	if _, _, m := unknown.next(); !strings.Contains(m.Error, "no command") {
		t.Errorf("an unknown command: %+v", m)
	}
}

// blockingReader is a frames client's stdin that stays open.
type blockingReader struct{}

func (blockingReader) Read([]byte) (int, error) { select {} }

// A --frames client whose stdin ends is gone: ctl detaches and the command keeps running.
func TestFramesClientGoneLeavesTheCommandRunning(t *testing.T) {
	s, addr := testSupervisor(t)
	var in bytes.Buffer
	_ = writeFrame(&in, kindStdin, []byte("ignored\n"))
	code := ctlSession(addr, ctlRequest{Op: "run", Argv: []string{"sleep", "30"}}, true, &in, io.Discard, io.Discard, nil)
	if code != exitLost {
		t.Fatalf("code %d", code)
	}
	cmds := s.commandStatuses()
	if len(cmds) != 1 {
		t.Fatalf("commands %+v", cmds)
	}
	waitFor(t, "the detach", func() bool { c, _ := commandState(s, cmds[0].ID); return c.Attached == 0 })
	if c, _ := commandState(s, cmds[0].ID); c.State != "running" {
		t.Errorf("%+v", c)
	}
}

// ctl kill kills the command's process group and what it started in a group or session of its own; nothing of it
// is left, and the attached client is told.
func TestKillLeavesNoProcessOfTheGroup(t *testing.T) {
	s, addr := testSupervisor(t)
	tc := dialTest(t, addr, ctlRequest{Op: "run", Argv: []string{"sh", "-c",
		`sleep 300 & echo $!; setsid sleep 300 & echo $!; (sleep 300; true) & echo $!; sleep 300`}})
	st := tc.started()
	out, _ := tc.readUntil("\n", 0)
	for strings.Count(out, "\n") < 3 {
		more, _ := tc.readUntil("\n", 0)
		out += more
	}
	var pids []int
	for _, f := range strings.Fields(out) {
		pid, err := strconv.Atoi(f)
		if err != nil {
			t.Fatalf("output %q", out)
		}
		pids = append(pids, pid)
	}
	c, _ := commandState(s, st.ID)
	pgid := c.Pid
	pids = append(pids, pgid)
	// sh, the three it started in the background and at least its own last sleep, which may not have started yet
	// (busybox and dash differ on the subshell's sleep).
	var before []int
	for deadline := time.Now().Add(10 * time.Second); len(before) < 5 && time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		before = groupAndDescendants(pgid)
	}
	if len(before) < 5 {
		t.Fatalf("before the kill, group and descendants %v (pids %v)", before, pids)
	}

	var kout, kerr bytes.Buffer
	if code := ctlQuery(addr, ctlRequest{Op: "kill", ID: st.ID}, &kout, &kerr); code != 0 {
		t.Fatalf("kill: code %d %s %s", code, kout.String(), kerr.String())
	}
	var k killed
	if err := json.Unmarshal(kout.Bytes(), &k); err != nil || k.Left != 0 || k.Processes < 5 {
		t.Fatalf("kill answered %s", kout.String())
	}
	if left := groupAndDescendants(pgid); len(left) != 0 {
		t.Errorf("processes left: %v", left)
	}
	for _, pid := range pids {
		if alive(pid) {
			t.Errorf("pid %d is still alive", pid)
		}
	}
	for _, p := range listProcs() {
		if p.pgid == pgid && !p.zombie {
			t.Errorf("process %d of the group is still there", p.pid)
		}
	}
	_, _, end := tc.collect()
	if end.Signal != 9 || end.Killed != killedByCtl {
		t.Errorf("end %+v", end)
	}
	code, _, _ := runRaw(t, addr, ctlRequest{Op: "attach", ID: st.ID}, "")
	if code != 128+9 {
		t.Errorf("attach after the kill: code %d", code)
	}
}

// A command cannot mount, bind-mount or make a mount namespace: CAP_SYS_ADMIN is out of its bounding set, though
// the supervisor that started it holds it. Needs root with CAP_SYS_ADMIN (the merge check's host, the lab Pod).
func TestCommandCannotMount(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("needs root: the command helper gives up CAP_SYS_ADMIN, which only root holds here")
	}
	control := t.TempDir()
	if err := unix.Mount("orbit-t5", control, "tmpfs", 0, ""); err != nil {
		t.Skipf("this process cannot mount either (%v), so the test would prove nothing", err)
	}
	_ = unix.Unmount(control, unix.MNT_DETACH)

	_, addr := testSupervisor(t)
	exe, _ := os.Executable()
	dir := t.TempDir()
	code, out, errs := runRaw(t, addr, ctlRequest{Op: "run", Argv: []string{exe, "__try-mount", dir}}, "")
	t.Logf("the command says:\n%s%s", out, errs)
	if code != 0 || strings.Count(out, "operation not permitted") != 3 {
		t.Errorf("code %d: a command could mount", code)
	}
	code, out, _ = runRaw(t, addr, ctlRequest{Op: "run", Argv: []string{"grep", "-E", "^(CapBnd|CapInh|CapAmb|NoNewPrivs)", "/proc/self/status"}}, "")
	t.Logf("the command's capabilities:\n%s", out)
	var bnd uint64
	for _, line := range strings.Split(out, "\n") {
		if f := strings.Fields(line); len(f) == 2 && f[0] == "CapBnd:" {
			bnd, _ = strconv.ParseUint(f[1], 16, 64)
		}
	}
	if code != 0 || bnd == 0 || bnd&(1<<unix.CAP_SYS_ADMIN) != 0 || !strings.Contains(out, "NoNewPrivs:\t1") {
		t.Errorf("CapBnd %x, status %q", bnd, out)
	}
}

// With no client attached for the limit (here shortened from 10 minutes), a command is killed, all of it, and
// recorded KILLED_UNATTACHED; a later attach reports it and exits 255. A command with a client is left alone, and a
// client that comes back within the limit saves it.
func TestUnattachedCommandIsKilled(t *testing.T) {
	s, addr := testSupervisor(t, func(s *supervisor) {
		s.unattachedLimit = 400 * time.Millisecond
		s.sweepEvery = 50 * time.Millisecond
	})
	stop := make(chan struct{})
	defer close(stop)
	go s.sweepLoop(stop)

	gone := dialTest(t, addr, ctlRequest{Op: "run", Argv: []string{"sh", "-c", "sleep 300 & sleep 300"}})
	goneID := gone.started().ID
	saved := dialTest(t, addr, ctlRequest{Op: "run", Argv: []string{"sh", "-c", "sleep 1.5; echo done"}})
	savedID := saved.started().ID
	kept := dialTest(t, addr, ctlRequest{Op: "run", Argv: []string{"sh", "-c", "sleep 1.5; echo done"}})
	kept.started()
	c, _ := commandState(s, goneID)
	pgid := c.Pid
	detached := time.Now()
	gone.c.Close()
	saved.c.Close()
	time.Sleep(150 * time.Millisecond)
	back := dialTest(t, addr, ctlRequest{Op: "attach", ID: savedID})
	back.started()

	waitFor(t, "the unattached command to end", func() bool { c, _ := commandState(s, goneID); return c.State == "ended" })
	took := time.Since(detached)
	c, _ = commandState(s, goneID)
	if c.Exit.Killed != killedUnattached || c.Exit.Signal != 9 {
		t.Fatalf("end %+v", c.Exit)
	}
	if took < s.unattachedLimit {
		t.Errorf("killed %v after its client left, before the limit", took)
	}
	if left := groupAndDescendants(pgid); len(left) != 0 {
		t.Errorf("processes left: %v", left)
	}
	b, _ := os.ReadFile(filepath.Join(s.execRoot, goneID, "exit.json"))
	if !strings.Contains(string(b), killedUnattached) {
		t.Errorf("exit.json %s", b)
	}
	code, _, errs := runRaw(t, addr, ctlRequest{Op: "attach", ID: goneID}, "")
	if code != exitLost || !strings.Contains(errs, "killed after 10 minutes without a client") {
		t.Errorf("reattach: code %d, %q", code, errs)
	}

	for name, tc := range map[string]*testClient{"attached throughout": kept, "reattached in time": back} {
		out, _, end := tc.collect()
		if out != "done\n" || end.Code == nil || *end.Code != 0 || end.Killed != "" {
			t.Errorf("%s: stdout %q, end %+v", name, out, end)
		}
	}
}

func TestTarRoundTrip(t *testing.T) {
	src := filepath.Join(t.TempDir(), "tree")
	makeTree(t, src)
	var archive bytes.Buffer
	if err := tarOut(&archive, src); err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(t.TempDir(), "into", "here")
	if err := tarIn(&archive, dst); err != nil {
		t.Fatal(err)
	}
	compareTrees(t, src, filepath.Join(dst, "tree"))

	// Through the supervisor and the command helper, with the archive passed as the caller's own stdout and stdin.
	if os.Geteuid() != 0 {
		t.Log("not root: the supervisor's tar-in and tar-out (which need the command helper) are not run")
		return
	}
	_, addr := testSupervisor(t)
	file := filepath.Join(t.TempDir(), "archive.tar")
	f, err := os.Create(file)
	if err != nil {
		t.Fatal(err)
	}
	if code := ctlWithTestFds(t, addr, ctlRequest{Op: "tar-out", Path: src}, nil, f); code != 0 {
		t.Fatalf("tar-out: code %d", code)
	}
	f.Close()
	f, _ = os.Open(file)
	defer f.Close()
	dst2 := filepath.Join(t.TempDir(), "via-ctl")
	if code := ctlWithTestFds(t, addr, ctlRequest{Op: "tar-in", Path: dst2}, f, nil); code != 0 {
		t.Fatalf("tar-in: code %d", code)
	}
	compareTrees(t, src, filepath.Join(dst2, "tree"))
}

func ctlWithTestFds(t *testing.T, addr string, req ctlRequest, stdin, stdout *os.File) int {
	t.Helper()
	null, _ := os.OpenFile(os.DevNull, os.O_RDWR, 0)
	defer null.Close()
	if stdin == nil {
		stdin = null
	}
	if stdout == nil {
		stdout = null
	}
	c, err := dialSupervisor(addr)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	b, _ := json.Marshal(req)
	if _, _, err := c.WriteMsgUnix(b, unix.UnixRights(int(stdin.Fd()), int(stdout.Fd()), int(os.Stderr.Fd())), nil); err != nil {
		t.Fatal(err)
	}
	m, err := readControl(c)
	if err != nil || m.Exit == nil {
		t.Fatalf("%s: %+v %v", req.Op, m, err)
	}
	return exitCode(m.Exit, true, io.Discard)
}

var treeTime = time.Date(2025, 3, 4, 5, 6, 7, 0, time.UTC)

func makeTree(t *testing.T, root string) {
	t.Helper()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.MkdirAll(filepath.Join(root, "dir", "deeper"), 0o755))
	must(os.Mkdir(filepath.Join(root, "empty"), 0o700))
	must(os.WriteFile(filepath.Join(root, "file"), []byte("content\n"), 0o640))
	must(os.WriteFile(filepath.Join(root, "dir", "run.sh"), []byte("#!/bin/sh\necho hi\n"), 0o755))
	must(os.WriteFile(filepath.Join(root, "dir", "deeper", "big"), bytes.Repeat([]byte("0123456789"), 100000), 0o600))
	must(os.WriteFile(filepath.Join(root, "dir", "setuid"), []byte("x"), 0o644))
	must(os.Chmod(filepath.Join(root, "dir", "setuid"), 0o4755))
	long := filepath.Join(root, "dir", strings.Repeat("n", 120), strings.Repeat("m", 120))
	must(os.MkdirAll(filepath.Dir(long), 0o755))
	must(os.WriteFile(long, []byte("a long name"), 0o644))
	must(os.Link(filepath.Join(root, "file"), filepath.Join(root, "dir", "hardlink")))
	must(os.Symlink("../file", filepath.Join(root, "dir", "relative-link")))
	must(os.Symlink("/nowhere/at/all", filepath.Join(root, "dangling-link")))
	must(unix.Mkfifo(filepath.Join(root, "fifo"), 0o620))
	must(filepath.Walk(root, func(p string, fi os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		ts := unix.NsecToTimespec(treeTime.UnixNano())
		return unix.UtimesNanoAt(unix.AT_FDCWD, p, []unix.Timespec{ts, ts}, unix.AT_SYMLINK_NOFOLLOW)
	}))
}

// compareTrees checks that b is a copy of a: the same names, types, modes, contents, link targets, modification
// times, hard links, and (as root) owners.
func compareTrees(t *testing.T, a, b string) {
	t.Helper()
	inodes := map[uint64]uint64{}
	n := 0
	err := filepath.Walk(a, func(p string, fa os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		n++
		rel, _ := filepath.Rel(a, p)
		q := filepath.Join(b, rel)
		fb, err := os.Lstat(q)
		if err != nil {
			t.Errorf("%s: missing in the copy", rel)
			return nil
		}
		if fa.Mode() != fb.Mode() {
			t.Errorf("%s: mode %v, copy %v", rel, fa.Mode(), fb.Mode())
		}
		if !fa.ModTime().Equal(fb.ModTime()) {
			t.Errorf("%s: mtime %v, copy %v", rel, fa.ModTime(), fb.ModTime())
		}
		sa, sb := fa.Sys().(*syscall.Stat_t), fb.Sys().(*syscall.Stat_t)
		if sa.Uid != sb.Uid || sa.Gid != sb.Gid {
			t.Errorf("%s: owner %d:%d, copy %d:%d", rel, sa.Uid, sa.Gid, sb.Uid, sb.Gid)
		}
		switch {
		case fa.Mode()&os.ModeSymlink != 0:
			la, _ := os.Readlink(p)
			lb, _ := os.Readlink(q)
			if la != lb {
				t.Errorf("%s: link %q, copy %q", rel, la, lb)
			}
		case fa.Mode().IsRegular():
			ca, _ := os.ReadFile(p)
			cb, _ := os.ReadFile(q)
			if !bytes.Equal(ca, cb) {
				t.Errorf("%s: content differs", rel)
			}
			if first, ok := inodes[sa.Ino]; ok && first != sb.Ino {
				t.Errorf("%s: a hard link in the source is not one in the copy", rel)
			}
			inodes[sa.Ino] = sb.Ino
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	m := 0
	_ = filepath.Walk(b, func(string, os.FileInfo, error) error { m++; return nil })
	if m != n {
		t.Errorf("the copy has %d entries, the source %d", m, n)
	}
}

func TestTarInRefusesEntriesOutsideThePath(t *testing.T) {
	for _, name := range []string{"../escape", "/absolute", "a/../../escape"} {
		var archive bytes.Buffer
		tw := newTestTar(&archive, name)
		tw.Close()
		dst := filepath.Join(t.TempDir(), "dst")
		if err := tarIn(&archive, dst); err == nil || !strings.Contains(err.Error(), "refused") {
			t.Errorf("%q: %v", name, err)
		}
		if _, err := os.Lstat(filepath.Join(filepath.Dir(dst), "escape")); err == nil {
			t.Errorf("%q was written outside", name)
		}
	}
}

func TestPtySizing(t *testing.T) {
	_, addr := testSupervisor(t)
	tc := dialTest(t, addr, ctlRequest{Op: "run", Tty: true, Rows: 33, Cols: 101,
		Argv: []string{"sh", "-c", `test -t 0 && echo "is a tty"; stty size; read x; stty size`}})
	tc.started()
	out, off := tc.readUntil("33 101", 0)
	if !strings.Contains(out, "is a tty") {
		t.Errorf("not a terminal: %q", out)
	}
	tc.send(kindControl, mustJSON(control{Resize: &size{Rows: 50, Cols: 160}}))
	tc.send(kindStdin, []byte("\n"))
	tc.readUntil("50 160", off)
	_, _, end := tc.collect()
	if end.Code == nil || *end.Code != 0 {
		t.Errorf("end %+v", end)
	}

	// The default size, and the raw client.
	code, out, _ := runRaw(t, addr, ctlRequest{Op: "run", Tty: true, Argv: []string{"stty", "size"}}, "")
	if code != 0 || strings.TrimSpace(out) != "24 80" {
		t.Errorf("default size: code %d, %q", code, out)
	}
}

func TestOutputIsCapped(t *testing.T) {
	s, addr := testSupervisor(t, func(s *supervisor) { s.outputCap = 1 << 20 })
	code, out, errs := runRaw(t, addr, ctlRequest{Op: "run", Argv: []string{"sh", "-c", "head -c 3000000 /dev/zero | tr '\\0' x; echo after"}}, "")
	if code != 0 {
		t.Fatalf("code %d", code)
	}
	if len(out) >= 1<<20 || len(out) < 1<<19 || !strings.Contains(errs, "the rest is not kept") {
		t.Errorf("stdout %d bytes, stderr %q", len(out), errs)
	}
	cmds := s.commandStatuses()
	fi, err := os.Stat(filepath.Join(s.execRoot, cmds[0].ID, "output"))
	if err != nil || fi.Size() > s.outputCap || cmds[0].Exit.Dropped == 0 {
		t.Errorf("file %v %v, end %+v", fi.Size(), err, cmds[0].Exit)
	}
}

// An ended command's files are deleted after the retention; a running one's never are.
func TestEndedCommandsAreDeletedAfterTheRetention(t *testing.T) {
	s, addr := testSupervisor(t, func(s *supervisor) { s.unattachedLimit = 1000 * time.Hour })
	runRaw(t, addr, ctlRequest{Op: "run", Argv: []string{"true"}}, "")
	tc := dialTest(t, addr, ctlRequest{Op: "run", Argv: []string{"sleep", "30"}})
	runningID := tc.started().ID
	tc.c.Close()
	var endedID string
	for _, c := range s.commandStatuses() {
		if c.State == "ended" {
			endedID = c.ID
		}
	}
	s.sweep(time.Now().Add(s.retention - time.Minute))
	if _, err := os.Stat(filepath.Join(s.execRoot, endedID)); err != nil {
		t.Fatalf("deleted before the retention: %v", err)
	}
	s.sweep(time.Now().Add(s.retention + time.Minute))
	if _, err := os.Stat(filepath.Join(s.execRoot, endedID)); !os.IsNotExist(err) {
		t.Errorf("not deleted after the retention: %v", err)
	}
	if _, ok := commandState(s, endedID); ok {
		t.Error("still listed")
	}
	if _, err := os.Stat(filepath.Join(s.execRoot, runningID)); err != nil {
		t.Errorf("a running command's files were deleted: %v", err)
	}
}

// After a stop and a wake, the commands of the earlier run can still be attached to; one that had not ended is
// reported as ended by the stop, and a record cut off by the stop is dropped.
func TestCommandsOfAnEarlierRunAreKept(t *testing.T) {
	s, addr := testSupervisor(t)
	dir := filepath.Join(s.execRoot, "0123456789abcdef")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	meta, _ := json.Marshal(commandMeta{ID: "0123456789abcdef", StartedAt: time.Now().Format(time.RFC3339Nano)})
	_ = os.WriteFile(filepath.Join(dir, "meta.json"), meta, 0o600)
	var out bytes.Buffer
	_ = writeFrame(&out, kindStdout, []byte("before the stop\n"))
	whole := out.Len()
	out.Write([]byte{kindStdout, 0, 0, 0, 100, 'c', 'u', 't'})
	_ = os.WriteFile(filepath.Join(dir, "output"), out.Bytes(), 0o600)
	s.loadCommands()
	code, stdout, errs := runRaw(t, addr, ctlRequest{Op: "attach", ID: "0123456789abcdef"}, "")
	if code != exitLost || stdout != "before the stop\n" || !strings.Contains(errs, "the sandbox stopped") {
		t.Errorf("code %d, stdout %q, stderr %q", code, stdout, errs)
	}
	if fi, _ := os.Stat(filepath.Join(dir, "output")); fi.Size() != int64(whole) {
		t.Errorf("output %d bytes, want %d", fi.Size(), whole)
	}
}

func TestStatusAndDf(t *testing.T) {
	_, addr := testSupervisor(t)
	runRaw(t, addr, ctlRequest{Op: "run", Argv: []string{"true"}}, "")
	var out bytes.Buffer
	if code := ctlQuery(addr, ctlRequest{Op: "status"}, &out, io.Discard); code != 0 {
		t.Fatalf("status: %d", code)
	}
	var st status
	if err := json.Unmarshal(out.Bytes(), &st); err != nil || len(st.Commands) != 1 || st.Commands[0].State != "ended" {
		t.Errorf("status %s", out.String())
	}
	if st.Disk == nil || st.Disk.TotalBytes == 0 || st.Disk.UsedBytes > st.Disk.TotalBytes {
		t.Errorf("status reports no volume used/total bytes: %s", out.String())
	}
	out.Reset()
	if code := ctlQuery(addr, ctlRequest{Op: "df"}, &out, io.Discard); code != 0 {
		t.Fatalf("df: %d", code)
	}
	var d df
	if err := json.Unmarshal(out.Bytes(), &d); err != nil || d.TotalBytes == 0 || d.FreeBytes > d.TotalBytes {
		t.Errorf("df %s", out.String())
	}
}

func TestSessionArgs(t *testing.T) {
	req, frames, ok := parseSessionArgs("run", []string{"--cwd", "/work", "--env", "A=1", "--tty", "--rows", "30", "--cols", "90", "--frames", "--", "bash", "-l"})
	if !ok || !frames || req.Cwd != "/work" || req.Env[0] != "A=1" || !req.Tty || req.Rows != 30 || req.Cols != 90 || strings.Join(req.Argv, " ") != "bash -l" {
		t.Errorf("%+v %v %v", req, frames, ok)
	}
	req, _, ok = parseSessionArgs("attach", []string{"--frames", "abc", "1234"})
	if !ok || req.ID != "abc" || req.Offset != 1234 {
		t.Errorf("%+v %v", req, ok)
	}
	for _, bad := range [][]string{{"--rows", "30", "--", "sh"}, {"--"}, {"sh"}} {
		if _, _, ok := parseSessionArgs("run", bad); ok {
			t.Errorf("run %q accepted", bad)
		}
	}
}

func mustJSON(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}

func newTestTar(w io.Writer, name string) interface{ Close() error } {
	// A one-entry archive written by hand, so that any name can be put in it.
	var hdr [512]byte
	copy(hdr[0:100], name)
	copy(hdr[100:108], "0000644\x00")
	copy(hdr[108:116], "0000000\x00")
	copy(hdr[116:124], "0000000\x00")
	copy(hdr[124:136], "00000000000\x00")
	copy(hdr[136:148], "00000000000\x00")
	hdr[156] = '0'
	copy(hdr[257:265], "ustar\x0000")
	copy(hdr[148:156], "        ")
	sum := 0
	for _, b := range hdr {
		sum += int(b)
	}
	copy(hdr[148:156], fmt.Sprintf("%06o\x00 ", sum))
	_, _ = w.Write(hdr[:])
	return closer{w}
}

type closer struct{ w io.Writer }

func (c closer) Close() error {
	_, err := c.w.Write(make([]byte, 1024))
	return err
}
