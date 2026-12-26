//go:build !windows

package macvm

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"orbit/vm-init/internal/ctl"
)

// Tart is the VmDriver over two Tart releases. TartVersion runs the VMs. Its own `tart exec` loses a stdin of more than
// some 32 MB (openai/tart#1492), so TartExecVersion's client carries every exec; the two speak the same protocol to the
// guest. Both are pinned: another pair is a change to prove in the lab first (docs/macos-sandbox-research.md §5).
const (
	TartVersion     = "2.43.0"
	TartExecVersion = "2.42.0"
)

const (
	// AgentPath is where the guest image keeps orbit-mac-agent.
	AgentPath = "/usr/local/bin/orbit-mac-agent"

	stateFile   = "state.vzvmsave"
	helperExit  = 99 // orbit-mac-netfilter's own failure: exitFilter in src/mac-netfilter/main.go
	stopSeconds = 5
	execDrain   = 5 * time.Second
	logTail     = 4 << 10
)

type Tart struct {
	bin, execBin, filter string
	home                 string // TART_HOME: bundles are in its vms directory

	mu    sync.Mutex
	procs map[string]*tartProcess
}

// NewTart is a driver over the given binaries, once both Tart releases are the pinned ones.
func NewTart(ctx context.Context, bin, execBin, filter, home string) (*Tart, error) {
	for _, v := range [][2]string{{bin, TartVersion}, {execBin, TartExecVersion}} {
		path, want := v[0], v[1]
		out, err := exec.CommandContext(ctx, path, "--version").Output()
		if err != nil {
			return nil, fmt.Errorf("%s --version: %w", path, err)
		}
		if got := strings.TrimSpace(string(out)); got != want {
			return nil, fmt.Errorf("%s is Tart %s, not the pinned %s", path, got, want)
		}
	}
	return &Tart{bin: bin, execBin: execBin, filter: filter, home: home, procs: map[string]*tartProcess{}}, nil
}

var vmName = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)

func (t *Tart) dir(name string) (string, error) {
	if !vmName.MatchString(name) {
		return "", fmt.Errorf("%q is not a VM name", name)
	}
	return filepath.Join(t.home, "vms", name), nil
}

func (t *Tart) command(ctx context.Context, bin string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Env = append(os.Environ(), "TART_HOME="+t.home)
	return cmd
}

// tart runs one of the manager's own commands.
func (t *Tart) tart(ctx context.Context, args ...string) (string, error) {
	out, err := t.command(ctx, t.bin, args...).CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("tart %s: %w: %s", args[0], err, lastLine(out))
	}
	return strings.TrimSpace(string(out)), nil
}

func lastLine(b []byte) string {
	b = bytes.TrimSpace(b)
	return strings.ToValidUTF8(string(b[bytes.LastIndexByte(b, '\n')+1:]), "?")
}

// Clone is `cp -c` of the bundle's files, by clonefile(2) itself: where cp cannot clone it copies all 50 GB instead.
//
// A saved state restores only under the MAC address and machine identifier it was saved with, so its clones keep them:
// two VMs of one clean state are one machine to macOS. A clone with no state, as Bake makes, gets its own.
func (t *Tart) Clone(ctx context.Context, from, name string) (err error) {
	src, err := t.dir(from)
	if err != nil {
		return err
	}
	dst, err := t.dir(name)
	if err != nil {
		return err
	}
	if err := os.Mkdir(dst, 0o700); err != nil {
		return err
	}
	defer func() {
		if err != nil {
			os.RemoveAll(dst)
		}
	}()
	for _, f := range []string{"config.json", "nvram.bin", "disk.img"} {
		if err := cloneFile(filepath.Join(src, f), filepath.Join(dst, f)); err != nil {
			return fmt.Errorf("cloning %s: %w", f, err)
		}
	}
	err = cloneFile(filepath.Join(src, stateFile), filepath.Join(dst, stateFile))
	if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	_, err = t.tart(ctx, "set", name, "--random-mac", "--random-serial")
	return err
}

type tartProcess struct {
	cmd     *exec.Cmd
	log     tail // read once done is closed
	done    chan struct{}
	stopped bool // under Tart.mu: Stop or Suspend asked for the end
}

func (p *tartProcess) Done() <-chan struct{} { return p.done }

func (p *tartProcess) Failure() *Failure {
	ps := p.cmd.ProcessState
	if ws := ps.Sys().(syscall.WaitStatus); ws.Signaled() || ps.ExitCode() == helperExit {
		return failed(HelperExit, strings.TrimSpace(fmt.Sprintf("The VM's network filter ended (%s). %s", ps, clip(lastLine(p.log.b)))))
	}
	// What Tart said is what matters, not the filter's lines after it. Tart also exits 0 when a state would not restore.
	said := filterLine.ReplaceAll(p.log.b, nil)
	return failed(VMExit, strings.TrimSpace(fmt.Sprintf("The VM ended (%s). %s", ps, clip(lastLine(said)))))
}

var filterLine = regexp.MustCompile(`(?m)^orbit-mac-netfilter: .*\n?`)

// Run starts the VM as the child of its own network filter, in a process group of theirs.
func (t *Tart) Run(name string) (Process, error) {
	if _, err := t.dir(name); err != nil {
		return nil, err
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.procs[name] != nil {
		return nil, fmt.Errorf("%s is already running", name)
	}
	p := &tartProcess{log: tail{max: logTail}, done: make(chan struct{})}
	p.cmd = t.command(context.Background(), t.filter, "--", t.bin, "run", name, "--no-graphics", "--suspendable", "--net-fd", "3")
	p.cmd.Stdout, p.cmd.Stderr = &p.log, &p.log
	p.cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	p.cmd.WaitDelay = time.Second // a filter that was killed leaves its log open in Tart
	if err := p.cmd.Start(); err != nil {
		return nil, err
	}
	t.procs[name] = p
	go func() {
		_ = p.cmd.Wait()
		close(p.done)
	}()
	return p, nil
}

func (t *Tart) process(name string) *tartProcess {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.procs[name]
}

func (t *Tart) Suspend(ctx context.Context, name string) error {
	dir, err := t.dir(name)
	if err != nil {
		return err
	}
	if _, err := t.tart(ctx, "suspend", name); err != nil {
		return err
	}
	if p := t.process(name); p != nil {
		select {
		case <-p.done:
		case <-ctx.Done():
			return ctx.Err()
		}
		t.forget(name)
	}
	if _, err := os.Stat(filepath.Join(dir, stateFile)); err != nil {
		return errors.New("Tart saved no state")
	}
	return nil
}

func (t *Tart) forget(name string) {
	t.mu.Lock()
	delete(t.procs, name)
	t.mu.Unlock()
}

// Stop asks Tart, then kills whatever is left of the VM's process group: a VM whose filter died, or one that hangs. A VM
// this driver did not start (its channel restarted) is Tart's to stop, by the lock its process holds.
func (t *Tart) Stop(ctx context.Context, name string) error {
	if _, err := t.dir(name); err != nil {
		return err
	}
	p := t.process(name)
	if p == nil {
		_, err := t.tart(ctx, "stop", name, "--timeout", fmt.Sprint(stopSeconds))
		if err != nil && (strings.Contains(err.Error(), "is not running") || strings.Contains(err.Error(), "does not exist")) {
			return nil
		}
		return err
	}
	_, _ = t.tart(ctx, "stop", name, "--timeout", fmt.Sprint(stopSeconds)) // it fails for a VM that has ended
	group := -p.cmd.Process.Pid
	for end := time.Now().Add(2 * time.Second); syscall.Kill(group, 0) == nil && time.Now().Before(end); {
		time.Sleep(20 * time.Millisecond)
	}
	for end := time.Now().Add(10 * time.Second); syscall.Kill(group, syscall.SIGKILL) == nil; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			return fmt.Errorf("the processes of %s do not end", name)
		}
	}
	<-p.done
	t.forget(name)
	return nil
}

func (t *Tart) Delete(_ context.Context, name string) error {
	dir, err := t.dir(name)
	if err != nil {
		return err
	}
	if t.process(name) != nil {
		return fmt.Errorf("%s is running", name)
	}
	return os.RemoveAll(dir)
}

// List is the names of every bundle in Tart's home, whoever made it.
func (t *Tart) List() ([]string, error) {
	entries, err := os.ReadDir(filepath.Join(t.home, "vms"))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil // Tart makes the directory with its first VM
	}
	var names []string
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names, err
}

// HasState reports whether the bundle has a saved state in it.
func (t *Tart) HasState(name string) bool {
	dir, err := t.dir(name)
	if err != nil {
		return false
	}
	_, err = os.Stat(filepath.Join(dir, stateFile))
	return err == nil
}

// Pull fetches an image by its digest, sha256:<64 hex>, and makes the bundle name of it. Tart keeps what it fetched in
// its cache, whose blocks the bundle shares.
func (t *Tart) Pull(ctx context.Context, repository, digest, name string, insecure bool) error {
	if _, err := t.dir(name); err != nil {
		return err
	}
	args := []string{"clone", repository + "@" + digest, name}
	if insecure {
		args = append(args, "--insecure")
	}
	cmd := t.command(ctx, t.bin, args...)
	cmd.Env = append(cmd.Env, "TART_NO_AUTO_PRUNE=1") // or it makes room by deleting other images
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("tart clone: %w: %s", err, lastLine(out))
	}
	// Tart files what it fetched under the digest it computed. When a registry answered with something else, the digest
	// that was asked for is only a link to that. The colon before a registry's port is escaped in the directory's name.
	fi, err := os.Lstat(filepath.Join(t.home, "cache", "OCIs", strings.ReplaceAll(repository, ":", "%3A"), digest))
	if err == nil && !fi.IsDir() {
		err = fmt.Errorf("the registry's image is not %s", digest)
	}
	if err != nil {
		_ = t.Delete(ctx, name)
	}
	return err
}

// untilStdinEnds runs a command with input. Tart's guest agent (0.15.0) fails a command that exits before the agent has
// passed on the end of its stdin, whatever the command's own code. So this shell marks the command's end on stderr, where
// Exec sees it and ends stdin, and exits with the command's code only after that end has arrived.
const untilStdinEnds = `"$@"; code=$?; printf %s "$0" >&2; /bin/cat >/dev/null; exit $code`

// endMark passes on what is written to it without the mark, and calls end when that comes.
type endMark struct {
	w    io.Writer
	mark []byte
	end  func()
	held []byte // may be the mark's beginning
}

func (m *endMark) Write(p []byte) (int, error) {
	b := append(m.held, p...)
	if before, after, found := bytes.Cut(b, m.mark); found {
		m.end()
		b = append(before, after...)
	}
	keep := min(len(b), len(m.mark)-1)
	for !bytes.HasPrefix(m.mark, b[len(b)-keep:]) {
		keep--
	}
	m.held = bytes.Clone(b[len(b)-keep:])
	if len(b) > keep {
		if _, err := m.w.Write(b[:len(b)-keep]); err != nil {
			return 0, err
		}
	}
	return len(p), nil
}

func (m *endMark) flush() {
	if len(m.held) > 0 {
		_, _ = m.w.Write(m.held)
	}
}

func (t *Tart) Exec(ctx context.Context, name string, args []string, stdio Stdio) (int, error) {
	return t.exec(ctx, name, append([]string{AgentPath, "ctl"}, args...), stdio)
}

// exec runs any command of the driver's own in the guest.
func (t *Tart) exec(ctx context.Context, name string, args []string, stdio Stdio) (int, error) {
	if _, err := t.dir(name); err != nil {
		return 0, err
	}
	if stdio.In == nil {
		args = append([]string{"exec", name}, args...)
	} else {
		mark := "orbit-ended-" + rand.Text()
		args = append([]string{"exec", "-i", name, "/bin/sh", "-c", untilStdinEnds, mark}, args...)
		stderr := &endMark{w: stdio.Err, mark: []byte(mark)}
		if stdio.Err == nil {
			stderr.w = io.Discard
		}
		defer stderr.flush()
		stdio.Err = stderr
	}
	cmd := t.command(ctx, t.execBin, args...)
	cmd.Stdout, cmd.Stderr = stdio.Out, stdio.Err
	cmd.WaitDelay = execDrain
	if stdio.In != nil {
		// Not cmd.Stdin: Wait would wait for a reader that never ends, such as a live client's.
		in, err := cmd.StdinPipe()
		if err != nil {
			return 0, err
		}
		stdio.Err.(*endMark).end = func() { in.Close() }
		go func() {
			_, _ = io.Copy(in, stdio.In)
			in.Close()
		}()
	}
	err := cmd.Run()
	if ctx.Err() != nil {
		return 0, context.Cause(ctx)
	}
	var ee *exec.ExitError
	if errors.As(err, &ee) && ee.Exited() {
		return ee.ExitCode(), nil
	}
	return 0, err
}

var pngMagic = []byte("\x89PNG\r\n\x1a\n")

// screenshotScript runs in the guest, started by Tart's agent, which macOS allows to capture the screen. After some restores
// macOS has no main display, while the one display is active and drawn. The published image's orbit-mac-agent captures the main
// display and fails then, so here the script takes the first active one, which is what -D 1 means whatever its ID. It waits for
// the desktop as that agent does (desktop.go there), until 20 s after the restore, whose time is that of the agent's file.
// In any other guest, and when it cannot tell, the agent takes the picture. This can go once the image's agent captures so itself.
const screenshotScript = `file=~/.orbit-mac-agent/redrawing left=0
at=$(/usr/bin/stat -f %m "$file" 2>/dev/null) && left=$((at + 20 - $(/bin/date +%s)))
[ "$left" -ge 0 ] && [ "$left" -le 20 ] || left=0
case $(/usr/bin/osascript -l JavaScript -e "$1" "$left") in
whole) ;;
late) echo "orbit-mac-channel: the desktop may be incomplete in this screenshot: its wallpaper and Dock were not seen whole within 20 s of the sandbox starting" >&2 ;;
*) exec "$2" ctl screenshot ;;
esac
dir=$(/usr/bin/mktemp -d) || exit
trap '/bin/rm -rf "$dir"' EXIT
/usr/sbin/screencapture -x -t png -D 1 "$dir/screen.png" && /bin/cat "$dir/screen.png"`

// awaitDesktop prints nothing if the guest has a main display or no active one. Otherwise it waits for the Dock's windows on
// the active one, for at most the given seconds, and prints whole, or late if they did not come. With no seconds left there is
// no wait, as in the agent.
const awaitDesktop = `
ObjC.import('CoreGraphics'); ObjC.import('Foundation')
function run([left]) {
  const end = Date.now() + left * 1000, ids = Ref(), n = Ref()
  if ($.CGMainDisplayID() != 0 || $.CGGetActiveDisplayList(1, ids, n) != 0 || n[0] == 0) return ''
  while (Date.now() < end) {
    const size = $.CGDisplayBounds(ids[0]).size
    const dock = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll, 0))).filter(w => w.kCGWindowOwnerName == 'Dock')
    if (dock.every(w => w.kCGWindowBounds.Width == size.width && w.kCGWindowBounds.Height == size.height) &&
      dock.some(w => w.kCGWindowLayer < 0) && dock.some(w => w.kCGWindowLayer > 0)) return 'whole'
    delay(0.1)
  }
  return left > 0 ? 'late' : 'whole'
}`

func (t *Tart) Screenshot(ctx context.Context, name string, errw io.Writer) ([]byte, error) {
	out, said := limited{max: ctl.MaxScreen}, tail{max: logTail}
	code, err := t.exec(ctx, name, []string{"/bin/sh", "-c", screenshotScript, "screenshot", awaitDesktop, AgentPath}, Stdio{Out: &out, Err: &said})
	switch {
	case err != nil:
		return nil, err
	case code != 0:
		return nil, fmt.Errorf("the guest's screencapture exited %d: %s", code, clip(string(said.b)))
	case !bytes.HasPrefix(out.b, pngMagic):
		return nil, errors.New("the guest sent no PNG")
	}
	if errw != nil {
		_, _ = errw.Write(said.b)
	}
	return out.b, nil
}

// IP asks Tart's guest agent: the filter's network has no lease or ARP entry on the host.
func (t *Tart) IP(ctx context.Context, name string) (string, error) {
	if _, err := t.dir(name); err != nil {
		return "", err
	}
	return t.tart(ctx, "ip", name, "--resolver", "agent")
}

// clip is a guest's or a tool's text as a message carries it.
func clip(s string) string {
	const most = 500
	s = strings.ToValidUTF8(strings.TrimSpace(s), "?")
	if len(s) > most {
		s = strings.ToValidUTF8(s[:most], "") + "…"
	}
	return s
}
