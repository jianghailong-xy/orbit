//go:build !windows

package macvm

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// These tests run the driver against scripts in the place of Tart and the network filter.

type fakeTart struct {
	*Tart
	home string
}

// fakeRun is a VM: it ends on `tart stop`, by a file, unless the VM hangs.
const fakeTartScript = `#!/bin/sh
[ "$1" = --version ] && { echo VERSION; exit 0; }
echo "VERSION $*" >> "$TART_HOME/calls"
vm="$TART_HOME/vms/$2"
case "$1" in
run) echo $$ > "$vm/pid"; [ -e "$vm/refuse" ] && { echo 'Error: VZErrorDomain Code=12 "permission denied"'; exit 0; }
  until [ -e "$vm/stop" ]; do sleep 0.02; done; [ -e "$vm/hang" ] && sleep 600; exit 0 ;;
suspend) echo state > "$vm/state.vzvmsave"; touch "$vm/stop" ;;
stop) [ -e "$vm/pid" ] || { echo "VM \"$2\" is not running" >&2; exit 2; }; touch "$vm/stop" ;;
ip) echo 192.168.64.2 ;;
clone) echo "prune ${TART_NO_AUTO_PRUNE-on}" >> "$TART_HOME/calls"; mkdir -p "$TART_HOME/vms/$3"; at="$TART_HOME/cache/OCIs/$(echo "${2%@*}" | sed s/:/%3A/)"
  mkdir -p "$at/sha256:real"; [ "${2#*@}" = sha256:real ] || ln -s sha256:real "$at/${2#*@}" ;;
exec) shift; [ "$1" = -i ] && { interactive=1; shift; }; shift
  for a; do shift; [ "$a" = /usr/local/bin/orbit-mac-agent ] && a="$TART_HOME/agent"
    a=$(printf %s "$a" | sed "s#/usr/bin/osascript#$TART_HOME/osascript#; s#/usr/bin/stat#$TART_HOME/stat#; s#/usr/sbin/screencapture#$TART_HOME/screencapture#"); set -- "$@" "$a"; done
  [ -n "$interactive" ] || exec "$@" </dev/null
  # As Tart's guest agent: it passes stdin on, and a command that exits before the end of it fails, whatever its own code.
  at=$(mktemp -d "$TART_HOME/exec.XXXXXX"); mkfifo "$at/in"; exec 3<&0
  (cat <&3 && sleep 0.1 && : > "$at/ended") >"$at/in" 2>/dev/null &
  "$@" <"$at/in" 3<&-; code=$?
  [ -e "$at/ended" ] || { echo 'Error: unknown (2): close |1: file already closed' >&2; exit 1; }
  exit $code ;;
esac
`

// fakeAgentScript is orbit-mac-agent in the guest.
const fakeAgentScript = `#!/bin/sh
shift; case "$1" in
tar-in) cat; echo "err $1 $2" >&2; exit 7 ;;
run) head -c 5; printf partial >&2; exit 3 ;;
check-network) echo '{"ok":true}' ;;
screenshot) [ ! -e "$TART_HOME/screenshot-fails" ] || { echo 'capture could not create an image' >&2; echo 'the screenshot failed' >&2; exit 125; }
  echo 'it may be incomplete' >&2; printf '\211PNG\r\n\032\nrest' ;;
attach) sleep 600 ;;
status) [ ! -e "$TART_HOME/status-hangs" ] || { echo $$ >> "$TART_HOME/hung"; exec sleep 600; }
  echo '{"utc":"2026-12-25T00:00:00Z"}' ;;
esac
`

// These are macOS's own in a guest without a main display, once a test has written what awaitDesktop prints there. The restore was
// 5 s ago, or as long as a test has written.
const (
	fakeOsascript = `#!/bin/sh
case $5 in -*) echo 'illegal option' >&2; exit 2 ;; esac
echo "$5" > "$TART_HOME/left"; cat "$TART_HOME/no-main-display" 2>/dev/null; exit 0
`
	fakeStat          = "#!/bin/sh\necho $(($(date +%s) - $(cat \"$TART_HOME/restored-ago\" 2>/dev/null || echo 5)))\n"
	fakeScreencapture = `#!/bin/sh
[ "$1 $2 $3 $4 $5" = "-x -t png -D 1" ] || exit 9
[ ! -e "$TART_HOME/screenshot-fails" ] || { echo 'could not create image from display' >&2; exit 1; }
printf '\211PNG\r\n\032\nactive' > "$6"
`
)

const fakeFilterScript = `#!/bin/sh
shift; [ -e "$TART_HOME/filter-fails" ] && exit 99
"$@" & child=$!; wait $child; code=$?
echo "orbit-mac-netfilter: exit status $code" >&2; exit $code
`

func newFakeTart(t *testing.T) *fakeTart {
	home := t.TempDir()
	write := func(path, content string) string {
		path = filepath.Join(home, path)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		// A child that another test forks now would hold the script open for writing, and it could not run (ETXTBSY).
		syscall.ForkLock.RLock()
		err := os.WriteFile(path, []byte(content), 0o755)
		syscall.ForkLock.RUnlock()
		if err != nil {
			t.Fatal(err)
		}
		return path
	}
	for _, f := range []string{"config.json", "nvram.bin", "disk.img", "state.vzvmsave"} {
		write("vms/clean/"+f, "clean "+f)
	}
	bin := write("tart", strings.ReplaceAll(fakeTartScript, "VERSION", TartVersion))
	execBin := write("tart-exec", strings.ReplaceAll(fakeTartScript, "VERSION", TartExecVersion))
	filter := write("filter", fakeFilterScript)
	write("agent", fakeAgentScript)
	write("osascript", fakeOsascript)
	write("stat", fakeStat)
	write("screencapture", fakeScreencapture)
	if _, err := NewTart(context.Background(), execBin, execBin, filter, home); err == nil || !strings.Contains(err.Error(), "not the pinned 2.43.0") {
		t.Fatalf("another version was taken: %v", err)
	}
	d, err := NewTart(context.Background(), bin, execBin, filter, home)
	if err != nil {
		t.Fatal(err)
	}
	return &fakeTart{d, home}
}

func (f *fakeTart) calls() string {
	b, _ := os.ReadFile(filepath.Join(f.home, "calls"))
	return string(b)
}

func (f *fakeTart) mark(t *testing.T, name, file string) {
	if err := os.WriteFile(filepath.Join(f.home, "vms", name, file), nil, 0o600); err != nil {
		t.Fatal(err)
	}
}

func (f *fakeTart) start(t *testing.T, name string) Process {
	t.Helper()
	if err := f.Clone(context.Background(), "clean", name); err != nil {
		t.Fatal(err)
	}
	p, err := f.Run(name)
	if err != nil {
		t.Fatal(err)
	}
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		if b, _ := os.ReadFile(filepath.Join(f.home, "vms", name, "pid")); len(b) > 0 {
			return p
		}
		if time.Now().After(end) {
			t.Fatal("the VM did not start")
		}
	}
}

func TestTartListsAndPulls(t *testing.T) {
	t.Parallel()
	f, ctx := newFakeTart(t), context.Background()
	if err := f.Pull(ctx, "10.66.0.3:30500/orbit/dev", "sha256:real", "image", true); err != nil {
		t.Fatal(err)
	}
	if want := "2.43.0 clone 10.66.0.3:30500/orbit/dev@sha256:real image --insecure\nprune 1\n"; !strings.Contains(f.calls(), want) {
		t.Errorf("no %q in %q", want, f.calls())
	}
	// Tart files an answer with another digest under its own, and links the one that was asked for to it.
	if err := f.Pull(ctx, "10.66.0.3:30500/orbit/dev", "sha256:asked", "other", false); err == nil || !strings.Contains(err.Error(), "is not sha256:asked") {
		t.Errorf("another image was taken: %v", err)
	}
	names, err := f.List()
	if err != nil || strings.Join(names, " ") != "clean image" {
		t.Errorf("bundles %q, %v", names, err)
	}
	if !f.HasState("clean") || f.HasState("image") || f.HasState("none") || f.HasState("../vms/clean") {
		t.Error("which bundles have a state is wrong")
	}
	if err := f.Pull(ctx, "r", "sha256:real", "../x", false); err == nil {
		t.Error("a path was taken for a name")
	}
}

func TestTartLifetime(t *testing.T) {
	t.Parallel()
	f, ctx := newFakeTart(t), context.Background()
	f.start(t, "m1")
	if b, _ := os.ReadFile(filepath.Join(f.home, "vms/m1/state.vzvmsave")); string(b) != "clean state.vzvmsave" {
		t.Errorf("the clone's state is %q", b)
	}
	if ip, err := f.IP(ctx, "m1"); ip != "192.168.64.2" || err != nil {
		t.Errorf("ip %q, %v", ip, err)
	}
	if err := f.Delete(ctx, "m1"); err == nil {
		t.Error("a running VM was deleted")
	}
	if err := f.Stop(ctx, "m1"); err != nil {
		t.Fatal(err)
	}
	if err := f.Delete(ctx, "m1"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(f.home, "vms/m1")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the clone is still there: %v", err)
	}
	for _, want := range []string{
		"2.43.0 run m1 --no-graphics --suspendable --net-fd 3\n",
		"2.43.0 ip m1 --resolver agent\n",
		"2.43.0 stop m1 --timeout 5\n",
	} {
		if !strings.Contains(f.calls(), want) {
			t.Errorf("no %q in\n%s", want, f.calls())
		}
	}
	if strings.Contains(f.calls(), " set ") {
		t.Errorf("a clone of a saved state got another identity, which its state does not restore under:\n%s", f.calls())
	}
	if err := os.Remove(filepath.Join(f.home, "vms/clean/state.vzvmsave")); err != nil {
		t.Fatal(err)
	}
	if err := f.Clone(ctx, "clean", "m2"); err != nil {
		t.Fatal(err)
	}
	if want := "2.43.0 set m2 --random-mac --random-serial\n"; !strings.Contains(f.calls(), want) {
		t.Errorf("no %q in\n%s", want, f.calls())
	}
	// Neither is an error for a VM that is not there, as after a channel's restart.
	if err := errors.Join(f.Stop(ctx, "m1"), f.Delete(ctx, "m1")); err != nil {
		t.Error(err)
	}
}

func TestTartCloneFails(t *testing.T) {
	t.Parallel()
	f, ctx := newFakeTart(t), context.Background()
	if err := f.Clone(ctx, "none", "m1"); err == nil {
		t.Error("a missing bundle was cloned")
	}
	if _, err := os.Stat(filepath.Join(f.home, "vms/m1")); !errors.Is(err, os.ErrNotExist) {
		t.Error("a failed clone left its directory")
	}
	if err := os.Remove(filepath.Join(f.home, "vms/clean/state.vzvmsave")); err != nil {
		t.Fatal(err)
	}
	if err := f.Clone(ctx, "clean", "m1"); err != nil {
		t.Errorf("a bundle without a state: %v", err)
	}
	if err := f.Clone(ctx, "clean", "m1"); err == nil {
		t.Error("a clone replaced another")
	}
	for _, bad := range []string{"", "../clean", "a/b", "-rf", "A", strings.Repeat("a", 41)} {
		_, err := f.Run(bad)
		if err == nil || f.Clone(ctx, "clean", bad) == nil || f.Stop(ctx, bad) == nil || f.Delete(ctx, bad) == nil {
			t.Errorf("the name %q was taken", bad)
		}
	}
}

func TestTartSuspend(t *testing.T) {
	t.Parallel()
	f := newFakeTart(t)
	if err := os.Remove(filepath.Join(f.home, "vms/clean/state.vzvmsave")); err != nil {
		t.Fatal(err)
	}
	f.start(t, "m1")
	if err := f.Suspend(context.Background(), "m1"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Run("m1"); err != nil {
		t.Errorf("a suspended VM does not run again: %v", err)
	}
	_ = f.Stop(context.Background(), "m1")
}

func TestTartStopKillsWhatHangs(t *testing.T) {
	t.Parallel()
	f := newFakeTart(t)
	p := f.start(t, "m1")
	f.mark(t, "m1", "hang")
	if err := f.Stop(context.Background(), "m1"); err != nil {
		t.Fatal(err)
	}
	<-p.Done()
	if err := syscall.Kill(-p.(*tartProcess).cmd.Process.Pid, 0); err == nil {
		t.Error("a process of the VM is left")
	}
}

func TestTartProcessEnds(t *testing.T) {
	t.Parallel()
	f, ctx := newFakeTart(t), context.Background()
	// Tart exits 0 when a state does not restore.
	if err := f.Clone(ctx, "clean", "m1"); err != nil {
		t.Fatal(err)
	}
	f.mark(t, "m1", "refuse")
	p, err := f.Run("m1")
	if err != nil {
		t.Fatal(err)
	}
	<-p.Done()
	if got := p.Failure(); got.Reason != VMExit || !strings.Contains(got.Message, "exit status 0") || !strings.Contains(got.Message, "permission denied") {
		t.Errorf("a refused restore: %v", got)
	}
	// The filter is killed: Tart runs on until Stop ends it.
	p = f.start(t, "m2")
	pid := p.(*tartProcess).cmd.Process.Pid
	_ = syscall.Kill(pid, syscall.SIGKILL)
	<-p.Done()
	if got := p.Failure(); got.Reason != HelperExit {
		t.Errorf("a killed filter: %v", got)
	}
	if err := f.Stop(ctx, "m2"); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Kill(-pid, 0); err == nil {
		t.Error("Tart outlived its filter and Stop")
	}
	// The filter gives up.
	if err := os.WriteFile(filepath.Join(f.home, "filter-fails"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := f.Clone(ctx, "clean", "m3"); err != nil {
		t.Fatal(err)
	}
	if p, err = f.Run("m3"); err != nil {
		t.Fatal(err)
	}
	<-p.Done()
	if got := p.Failure(); got.Reason != HelperExit {
		t.Errorf("a failed filter: %v", got)
	}
}

func TestTartExec(t *testing.T) {
	t.Parallel()
	f, ctx := newFakeTart(t), context.Background()
	var out, errw bytes.Buffer
	code, err := f.Exec(ctx, "m1", []string{"tar-in", "/x"}, Stdio{In: strings.NewReader("input"), Out: &out, Err: &errw})
	if code != 7 || err != nil || out.String() != "input" || errw.String() != "err tar-in /x\n" {
		t.Errorf("code %d, %v, out %q, err %q", code, err, out.String(), errw.String())
	}
	cctx, cancel := context.WithCancelCause(ctx)
	time.AfterFunc(50*time.Millisecond, func() { cancel(Fenced{"SANDBOX_RESET"}) })
	if _, err := f.Exec(cctx, "m1", []string{"attach"}, Stdio{}); !errors.Is(err, Fenced{"SANDBOX_RESET"}) {
		t.Errorf("a call cut short: %v", err)
	}
	errw.Reset()
	if png, err := f.Screenshot(ctx, "m1", &errw); err != nil || !bytes.HasPrefix(png, pngMagic) || errw.String() != "it may be incomplete\n" {
		t.Errorf("screenshot %q, %v, err %q", png, err, errw.String())
	}
	if err := os.WriteFile(filepath.Join(f.home, "screenshot-fails"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Screenshot(ctx, "m1", nil); err == nil ||
		!strings.Contains(err.Error(), "capture could not create an image") || !strings.Contains(err.Error(), "exited 125") {
		t.Errorf("the capture's own error did not reach the client: %v", err)
	}
}

// The published image's agent cannot capture in a guest without a main display, so the driver does.
func TestTartScreenshotWithoutMainDisplay(t *testing.T) {
	t.Parallel()
	f, ctx := newFakeTart(t), context.Background()
	write := func(name, content string) {
		if err := os.WriteFile(filepath.Join(f.home, name), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range []struct {
		state, ago string // what awaitDesktop prints, and the seconds since the restore
		left       string // the seconds it may wait
		note       bool
	}{{"whole", "5", "15 14", false}, {"late", "5", "15 14", true}, {"whole", "3600", "0", false}, {"whole", "-3600", "0", false}} {
		write("no-main-display", c.state+"\n")
		write("restored-ago", c.ago)
		var errw bytes.Buffer
		png, err := f.Screenshot(ctx, "m1", &errw)
		if err != nil || !bytes.HasPrefix(png, pngMagic) || !bytes.HasSuffix(png, []byte("active")) {
			t.Errorf("%+v: %q, %v", c, png, err)
		}
		if strings.Contains(errw.String(), "may be incomplete") != c.note || !c.note && errw.Len() > 0 {
			t.Errorf("%+v: stderr %q", c, errw.String())
		}
		if b, _ := os.ReadFile(filepath.Join(f.home, "left")); !strings.Contains(c.left, strings.TrimSpace(string(b))) {
			t.Errorf("%+v: it may wait for %q s", c, b)
		}
	}
	write("no-main-display", "whole\n")
	write("screenshot-fails", "")
	if _, err := f.Screenshot(ctx, "m1", nil); err == nil || err.Error() != "the guest's screencapture exited 1: could not create image from display" {
		t.Errorf("the capture's own error did not reach the client: %v", err)
	}
}

// Tart's guest agent can fail a command that worked when it exits before the end of its stdin. So a call without input has
// no stdin, and one with input exits after its end.
func TestTartExecStdinEnd(t *testing.T) {
	t.Parallel()
	f, ctx := newFakeTart(t), context.Background()
	h := NewHost(f.Tart, "", Clean{}, f.home, nil)
	if _, _, err := h.status(ctx, "m1"); err != nil {
		t.Errorf("status: %v", err)
	}
	if want := "2.42.0 exec m1 /usr/local/bin/orbit-mac-agent ctl status\n"; !strings.Contains(f.calls(), want) {
		t.Errorf("no %q in %s", want, f.calls())
	}
	var ck struct{ OK bool }
	if err := h.ask(ctx, "m1", []byte("{}"), &ck, "check-network"); err != nil || !ck.OK {
		t.Errorf("a command that reads no input: %v, %+v", err, ck)
	}
	if want := "2.42.0 exec -i m1 "; !strings.Contains(f.calls(), want) {
		t.Errorf("no %q in %s", want, f.calls())
	}
	pr, pw := io.Pipe() // a client whose stdin never ends
	defer pw.Close()
	go func() { _, _ = pw.Write([]byte("hello")) }()
	for name, in := range map[string]io.Reader{"endless": pr, "long": strings.NewReader("hello" + strings.Repeat("x", 1<<20))} {
		var out, errw bytes.Buffer
		code, err := f.Exec(ctx, "m1", []string{"run", "--frames"}, Stdio{In: in, Out: &out, Err: &errw})
		if code != 3 || err != nil || out.String() != "hello" || errw.String() != "partial" {
			t.Errorf("%s stdin: code %d, %v, out %q, err %q", name, code, err, out.String(), errw.String())
		}
	}
}

// A status that runs into its limit, or whose machine ends, takes its process with it.
func TestTartHungStatus(t *testing.T) {
	t.Parallel()
	f := newFakeTart(t)
	if err := os.WriteFile(filepath.Join(f.home, "status-hangs"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	h := NewHost(f.Tart, "", Clean{}, f.home, log.New(io.Discard, "", 0))
	h.HeartbeatEvery, h.AnswerLimit, h.SilenceLimit = 20*time.Millisecond, 500*time.Millisecond, 1200*time.Millisecond
	p := f.start(t, "m1")
	m := &Machine{h: h, name: "m1"}
	if got := m.watchUntil(context.Background(), p); got == nil || got.Reason != AgentOffline {
		t.Fatalf("a silent guest: %v", got)
	}
	time.Sleep(300 * time.Millisecond) // the last one is killed as the watch ends
	b, _ := os.ReadFile(filepath.Join(f.home, "hung"))
	pids := strings.Fields(string(b))
	if len(pids) < 2 {
		t.Fatalf("%d statuses were asked", len(pids))
	}
	for _, s := range pids {
		if pid, _ := strconv.Atoi(s); syscall.Kill(pid, 0) == nil {
			t.Errorf("the status's process %s is left", s)
		}
	}
	if err := f.Stop(context.Background(), "m1"); err != nil {
		t.Error(err)
	}
}

func TestEndMark(t *testing.T) {
	const mark = "<end>"
	for _, tc := range []struct {
		in, want string
		ends     int
	}{{"", "", 0}, {"text", "text", 0}, {mark, "", 1}, {"text" + mark, "text", 1}, {"a<e<<end>", "a<e<", 1}, {"cut <en", "cut <en", 0}} {
		for size := 1; size <= len(tc.in)+1; size++ {
			var out bytes.Buffer
			ends := 0
			m := &endMark{w: &out, mark: []byte(mark), end: func() { ends++ }}
			for rest := []byte(tc.in); len(rest) > 0; rest = rest[min(size, len(rest)):] {
				if _, err := m.Write(rest[:min(size, len(rest))]); err != nil {
					t.Fatal(err)
				}
			}
			m.flush()
			if out.String() != tc.want || ends != tc.ends {
				t.Errorf("%q by %d: %q, ended %d times", tc.in, size, out.String(), ends)
			}
		}
	}
}

func TestLimited(t *testing.T) {
	l := limited{max: 4}
	if _, err := l.Write([]byte("1234")); err != nil {
		t.Fatal(err)
	}
	if _, err := l.Write([]byte("5")); !errors.Is(err, errTooLong) || string(l.b) != "1234" {
		t.Errorf("%q, %v", l.b, err)
	}
	tl := tail{max: 4}
	_, _ = tl.Write([]byte("123456"))
	_, _ = tl.Write([]byte("7"))
	if string(tl.b) != "4567" {
		t.Errorf("tail %q", tl.b)
	}
}
