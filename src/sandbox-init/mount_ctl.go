package main

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/sys/unix"
)

const kindMount byte = 4

func validateMountOpen(o *openBody) error {
	if o.Mode != 1 && o.Mode != 2 || o.L != 60 || o.Tk > 1000 || o.MaxWrite == 0 || o.MaxWrite > maxReadSize {
		return fmt.Errorf("invalid worktree mount parameters")
	}
	if _, err := hex.DecodeString(string(o.LocalKey[:])); err != nil {
		return fmt.Errorf("the local key must be 16 hexadecimal digits")
	}
	if len(o.Excludes) > 64 || len(o.Locals) > 16 {
		return fmt.Errorf("too many mount exclusions or local directories")
	}
	for _, p := range o.Locals {
		if len(p) == 0 || len(p) > maxPathParts {
			return fmt.Errorf("a local directory must be below the worktree root")
		}
		for _, name := range p {
			if len(name) > 255 || !utf8.ValidString(name) || checkComponent(name) != nil {
				return fmt.Errorf("invalid local directory component")
			}
		}
	}
	return nil
}

func readMountFrames(r io.Reader) ([]byte, error) {
	var b []byte
	for {
		kind, f, err := readFrame(r)
		if err != nil {
			return nil, err
		}
		if kind != kindMount || len(f) < 2 || f[0]&^fragmentFlagMore != 0 || len(b)+len(f)-1 > maxMessage {
			return nil, fmt.Errorf("invalid worktree mount frame")
		}
		b = append(b, f[1:]...)
		if f[0] == 0 {
			if len(b) < mountHeaderSize {
				return nil, fmt.Errorf("mount message has no header")
			}
			return b, nil
		}
	}
}

// mountFeatures are the additions to contract v1 this daemon reads, announced in `mounted` and in a
// reattach's `attached` for the runner, which uses one only when it is named here. "mkdir-generation":
// a MKDIR or SYMLINK reply may carry the new object's generation after its attributes. "write-behind":
// W3 bounded journal with pipelined mutations and DRAIN. "send-clock": the runner's messages may
// carry SENT and its send clock, which the stream's rate is measured by (amendment 2026-12-18).
var mountFeatures = []string{"mkdir-generation", "write-behind", "send-clock"}

func mountControl(w io.Writer, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return writeFrame(w, kindControl, b)
}

type ctlMountStream struct {
	net.Conn
	bound  <-chan error
	loaded <-chan struct{}
	finish func(bool)
}

type mountCtlOps interface {
	start(string, *openBody, []byte) (*ctlMountStream, error)
	attach(string) (net.Conn, error)
	// unmount and lost also return the journal entries a write-behind daemon left unapplied, and
	// whether its list is final (lostRecord): an unknown list is never reported as empty.
	unmount(string) ([]unappliedEntry, bool, error)
	lost(string) ([]unappliedEntry, bool)
	// direct asks the daemon for its direct listener's port, opening it first (plan §6.13).
	direct(string) (int, error)
}

var errMountGone = errors.New("the mount is gone")

func ctlMountCommand(op string, args []string, in io.Reader, out, stderr io.Writer, system mountCtlOps) int {
	fail := func(err error) int {
		if op == "unmount" {
			fmt.Fprintln(stderr, "orbit-sandbox-init: "+err.Error())
		} else {
			_ = mountControl(out, map[string]string{"error": err.Error()})
		}
		return exitRefused
	}
	id := ""
	if len(args) > 0 {
		id = args[0]
	}
	if op == "unmount" {
		if len(args) > 1 || id != "" && !validMountID(id) {
			return fail(fmt.Errorf("invalid mount id"))
		}
		unapplied, known, err := system.unmount(id)
		if err != nil {
			return fail(err)
		}
		if known {
			b, _ := json.Marshal(map[string]any{"unapplied": unappliedList(unapplied)})
			_, _ = out.Write(append(b, '\n'))
		}
		return 0
	}
	if !validMountID(id) {
		return fail(fmt.Errorf("the mount id must be 32 lowercase hexadecimal digits"))
	}
	switch op {
	case "mount-direct":
		if len(args) != 1 {
			return fail(fmt.Errorf("usage: ctl mount-direct ID"))
		}
		port, err := system.direct(id)
		if err != nil {
			return fail(err)
		}
		if err := mountControl(out, map[string]any{"direct": map[string]int{"port": port}}); err != nil {
			return exitLost
		}
		return 0
	case "mount-attach":
		if len(args) != 1 {
			return fail(fmt.Errorf("usage: ctl mount-attach ID"))
		}
		c, err := system.attach(id)
		if errors.Is(err, errMountGone) {
			_ = mountControl(out, map[string]any{"end": endControl("lost", err.Error(), func() ([]unappliedEntry, bool) { return system.lost(id) })})
			return 0
		}
		if err != nil {
			return fail(err)
		}
		// Only ctl mount says `mounted`, once the tree is in. A mount whose first relay was lost before
		// that learns the features here, and the apiserver adds its direct offer, as to `mounted`.
		if mountControl(out, map[string]any{"attached": map[string]any{"id": id, "features": mountFeatures}}) != nil {
			c.Close()
			return exitLost
		}
		return relayMount(in, out, id, "", &ctlMountStream{Conn: c}, func() ([]unappliedEntry, bool) { return system.lost(id) })
	case "mount":
		ro := len(args) == 2 && args[1] == "--read-only"
		if len(args) != 1 && !ro {
			return fail(fmt.Errorf("usage: ctl mount ID [--read-only]"))
		}
		wire, err := readMountFrames(in)
		if err != nil {
			return fail(err)
		}
		if wire[0] != msgTypeOpen {
			return fail(fmt.Errorf("the first mount message must be OPEN"))
		}
		m, err := decodeMountMessage(wire)
		if err != nil {
			return fail(err)
		}
		o := m.Body.(*openBody)
		if err := validateMountOpen(o); err != nil {
			return fail(err)
		}
		if ro != (o.Mode == 2) {
			return fail(fmt.Errorf("the OPEN mode does not match the requested mount mode"))
		}
		st, err := system.start(id, o, wire)
		if err != nil {
			return fail(err)
		}
		return relayMount(in, out, id, mountMode(o.Mode), st, func() ([]unappliedEntry, bool) { return system.lost(id) })
	}
	return fail(fmt.Errorf("unknown mount operation"))
}

// endControl is the `end` control for a mount that is over. A write-behind daemon's list of the
// changes it had not applied (W3) goes with it when the daemon left a final one, so the runner can
// name them in the result of the command that made them.
func endControl(reason, message string, lost func() ([]unappliedEntry, bool)) map[string]any {
	end := map[string]any{"reason": reason, "message": message}
	if unapplied, known := lost(); known {
		end["message"] = formatEndWithUnapplied(message, unapplied)
		end["unapplied"] = unappliedList(unapplied)
	}
	return end
}

func relayMount(in io.Reader, out io.Writer, id, mode string, st *ctlMountStream, lost func() ([]unappliedEntry, bool)) int {
	defer st.Close()
	finished := false
	defer func() {
		if !finished && st.finish != nil {
			st.finish(false)
		}
	}()
	input := make(chan error, 1)
	go func() {
		for {
			b, err := readMountFrames(in)
			if err == nil {
				err = writeMountWire(st.Conn, b)
			}
			if err != nil {
				input <- err
				return
			}
		}
	}()
	type packet struct {
		b   []byte
		err error
	}
	output := make(chan packet)
	done := make(chan struct{})
	defer close(done)
	go func() {
		for {
			b, err := readMountWire(st.Conn)
			select {
			case output <- packet{b, err}:
			case <-done:
				return
			}
			if err != nil {
				return
			}
		}
	}()
	timer := time.NewTimer(30 * time.Second)
	defer timer.Stop()
	var timeout <-chan time.Time
	bound, loaded := st.bound, st.loaded
	mounted := mode == ""
	if !mounted {
		timeout = timer.C
	}
	for {
		if !mounted && bound == nil && loaded == nil {
			said := map[string]any{"id": id, "mode": mode, "features": mountFeatures}
			if mountControl(out, map[string]any{"mounted": said}) != nil {
				return exitLost
			}
			mounted = true
		}
		select {
		case err := <-input:
			if !errors.Is(err, io.EOF) && !errors.Is(err, net.ErrClosed) {
				_ = mountControl(out, map[string]string{"error": err.Error()})
				return exitRefused
			}
			return exitLost
		case p := <-output:
			if p.err != nil {
				if !mounted && !finished {
					_ = mountControl(out, map[string]string{"error": "The worktree daemon stopped during mount setup."})
					return exitRefused
				}
				return exitLost
			}
			for _, f := range splitMessage(p.b) {
				if writeFrame(out, kindMount, f) != nil {
					return exitLost
				}
			}
			if p.b[0] == msgTypeEnd {
				m, err := decodeMountMessage(p.b)
				if err != nil {
					return exitLost
				}
				end := m.Body.(*endBody)
				reason := "lost"
				switch end.Reason {
				case 1:
					reason = "unmounted"
				case 3:
					reason = "protocol"
				case 4:
					reason = "runner_gone"
				}
				// The daemon wrote its final list before it sent END (endLocked), and its END
				// text already names those paths.
				control := endControl(reason, end.Text, lost)
				control["message"] = end.Text
				_ = mountControl(out, map[string]any{"end": control})
				return 0
			}
		case err := <-bound:
			if err != nil {
				_ = mountControl(out, map[string]string{"error": err.Error()})
				return exitRefused
			}
			bound = nil
			st.finish(true)
			finished = true
		case <-loaded:
			loaded = nil
		case <-timeout:
			loaded = nil
			timeout = nil
		}
	}
}

// Open every component relative to the already-open parent. Pin source and target until after
// mount(2): a rename cannot substitute a symlink between the check and the bind.
func openMountDir(path string, create bool) (*os.File, error) {
	fd, err := unix.Open("/", unix.O_PATH|unix.O_CLOEXEC|unix.O_DIRECTORY, 0)
	if err != nil {
		return nil, err
	}
	for _, name := range strings.Split(strings.TrimPrefix(path, "/"), "/") {
		if checkComponent(name) != nil {
			unix.Close(fd)
			return nil, fmt.Errorf("invalid mount directory %s", path)
		}
		flags := unix.O_DIRECTORY | unix.O_NOFOLLOW | unix.O_RDONLY | unix.O_CLOEXEC
		// A lookup through the worktree's FUSE mount can be interrupted (the Go runtime's own preemption signal
		// does it), and one interrupted walk must not fail the whole mount.
		next, err := openatRetry(fd, name, flags)
		if err == unix.ENOENT && create {
			if err = mkdiratRetry(fd, name); err == nil || err == unix.EEXIST {
				next, err = openatRetry(fd, name, flags)
			}
		}
		unix.Close(fd)
		if err != nil {
			return nil, fmt.Errorf("opening directory %s: %w", path, err)
		}
		fd = next
	}
	return os.NewFile(uintptr(fd), path), nil
}

func openatRetry(dir int, name string, flags int) (int, error) {
	for {
		fd, err := unix.Openat(dir, name, flags, 0)
		if err != unix.EINTR {
			return fd, err
		}
	}
}

func mkdiratRetry(dir int, name string) error {
	for {
		if err := unix.Mkdirat(dir, name, 0755); err != unix.EINTR {
			return err
		}
	}
}

func emptyMountTarget(path string) (*os.File, error) {
	f, err := openMountDir(path, true)
	if err != nil {
		return nil, err
	}
	_, err = f.Readdirnames(1)
	if err != io.EOF {
		f.Close()
		if err == nil {
			return nil, fmt.Errorf("the mount target %s is not empty", path)
		}
		return nil, err
	}
	return f, nil
}

func fdPath(f *os.File) string { return fmt.Sprintf("/proc/self/fd/%d", f.Fd()) }

// Check the change to mountinfo, and detach the mount at its actual location on a target swap.
func checkedMount(target string, fuse bool, perform func() error, read func() ([]mountEntry, error), detach func(string, int) error) error {
	before, err := read()
	if err != nil {
		return err
	}
	if err = perform(); err != nil {
		return err
	}
	after, err := read()
	if err != nil {
		_ = detach(target, unix.MNT_DETACH)
		return err
	}
	counts := make(map[mountEntry]int, len(before))
	for _, e := range before {
		counts[e]++
	}
	var added []mountEntry
	for _, e := range after {
		if counts[e] > 0 {
			counts[e]--
			continue
		}
		added = append(added, e)
	}
	for _, e := range added {
		if e.point == target && (!fuse || isFuse(e.fstype)) {
			return nil
		}
	}
	for _, e := range added {
		_ = detach(e.point, unix.MNT_DETACH|unix.UMOUNT_NOFOLLOW)
	}
	return fmt.Errorf("the mount target %s moved during setup", target)
}

func procMounts() ([]mountEntry, error) { return readMounts("/proc/self/mountinfo") }

func localDirs(o *openBody, bind func(string, string) error) error {
	paths := slices.Clone(o.Locals)
	slices.SortFunc(paths, func(a, b mountPath) int { return len(a) - len(b) })
	for _, p := range paths {
		suffix := strings.Join(p, "/")
		if err := bind("/var/lib/orbit-mount/local/"+string(o.LocalKey[:])+"/"+suffix, worktreeTarget+"/"+suffix); err != nil {
			return err
		}
	}
	return nil
}

func bindLocal(source, target string) error {
	src, err := openMountDir(source, true)
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := openMountDir(target, false)
	if err != nil {
		return err
	}
	defer dst.Close()
	return checkedMount(target, false, func() error { return unix.Mount(fdPath(src), fdPath(dst), "", unix.MS_BIND, "") }, procMounts, unix.Unmount)
}
