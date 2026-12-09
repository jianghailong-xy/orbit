package agent

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"orbit/win-init/internal/mux"
	"orbit/win-init/internal/winpath"
	"orbit/win-init/internal/wire"
)

// The command store, as sandbox-init's (§7 "Command store"): records and offsets are the Linux ones, a command with
// no call attached for the unattached limit is killed (KILLED_UNATTACHED), and an ended command's files go after the
// retention.

const (
	outputDrainAfterExit = time.Second
	capNoticeRoom        = 256
)

var commandID = regexp.MustCompile(`^[0-9a-f]{16}$`)

// ValidID reports whether id is a command ID in the Linux format.
func ValidID(id string) bool { return commandID.MatchString(id) }

type command struct {
	id        string
	dir       string
	tty       bool
	startedAt time.Time

	mu         sync.Mutex
	proc       process // nil once ended
	out        *os.File
	size       int64
	dropped    int64
	capNoted   bool
	changed    chan struct{}
	attached   int
	detachedAt time.Time
	killing    string
	end        *wire.Ended
	endedAt    time.Time
}

type commandMeta struct {
	ID        string `json:"id"`
	Tty       bool   `json:"tty"`
	StartedAt string `json:"startedAt"`
}

type commandStatus struct {
	ID          string      `json:"id"`
	State       string      `json:"state"`
	Tty         bool        `json:"tty"`
	Attached    int         `json:"attached"`
	StartedAt   string      `json:"startedAt"`
	OutputBytes int64       `json:"outputBytes"`
	Exit        *wire.Ended `json:"exit,omitempty"`
}

func newCommandID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func (c *command) notifyLocked() {
	close(c.changed)
	c.changed = make(chan struct{})
}

func (c *command) appendRecord(kind byte, p []byte, limit int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.out == nil {
		return
	}
	if c.size+wire.RecordHeader+int64(len(p)) > limit-capNoticeRoom {
		c.dropped += int64(len(p))
		if !c.capNoted {
			c.capNoted = true
			c.writeLocked(wire.KindStderr, []byte(fmt.Sprintf("\norbit-win-agent: the output passed %d MiB; the rest is not kept\n", limit>>20)))
		}
		return
	}
	c.writeLocked(kind, p)
}

func (c *command) writeLocked(kind byte, p []byte) {
	buf := make([]byte, wire.RecordHeader+len(p))
	buf[0] = kind
	binary.BigEndian.PutUint32(buf[1:wire.RecordHeader], uint32(len(p)))
	copy(buf[wire.RecordHeader:], p)
	n, err := c.out.Write(buf)
	if err != nil {
		// A full disk: what was written of this record is cut off, so the file keeps whole records only.
		_ = c.out.Truncate(c.size)
		c.dropped += int64(len(p))
		return
	}
	c.size += int64(n)
	c.notifyLocked()
}

// recordEnd walks the records of an output file from the start up to limit and returns where the last whole one
// ends.
func recordEnd(f *os.File, limit int64) int64 {
	var off int64
	var h [wire.RecordHeader]byte
	for off+wire.RecordHeader <= limit {
		if _, err := f.ReadAt(h[:], off); err != nil {
			break
		}
		next := off + wire.RecordHeader + int64(binary.BigEndian.Uint32(h[1:]))
		if next > limit {
			break
		}
		off = next
	}
	return off
}

// mergeEnv applies the request's K=V entries over the agent's own environment, matching names the way the guest's
// operating system does.
func mergeEnv(base, extra []string) ([]string, error) {
	out := append([]string(nil), base...)
	for _, kv := range extra {
		k, _, ok := strings.Cut(kv, "=")
		if !ok || k == "" || strings.IndexByte(kv, 0) >= 0 {
			return nil, fmt.Errorf("an environment entry must be NAME=value: %q", kv)
		}
		replaced := false
		for i, old := range out {
			if ok, _, _ := strings.Cut(old, "="); envNameEqual(ok, k) {
				out[i], replaced = kv, true
			}
		}
		if !replaced {
			out = append(out, kv)
		}
	}
	return out, nil
}

// startCommand starts req's command and registers it. The caller attaches to it.
func (a *Agent) startCommand(req wire.Request) (*command, error) {
	argv, tty := req.Argv, req.Tty
	cwd := req.Cwd
	if len(argv) == 0 {
		// No command: an interactive shell in C:\work on a terminal.
		argv, tty = defaultShell(), true
		if cwd == "" {
			cwd = `C:\work`
			if _, err := os.Stat(a.fsPath(cwd)); err != nil {
				cwd = `C:\`
			}
		}
	}
	if cwd == "" {
		cwd = `C:\`
	}
	if err := winpath.Check(cwd); err != nil {
		return nil, err
	}
	env, err := mergeEnv(os.Environ(), req.Env)
	if err != nil {
		return nil, err
	}
	rows, cols := req.Rows, req.Cols
	if rows == 0 || cols == 0 {
		rows, cols = 24, 80
	}
	now := time.Now().UTC()
	c := &command{id: newCommandID(), tty: tty, startedAt: now, detachedAt: now, changed: make(chan struct{})}
	c.dir = filepath.Join(a.ExecRoot, c.id)
	if err := os.MkdirAll(a.ExecRoot, 0o700); err != nil {
		return nil, fmt.Errorf("the output directory: %w", err)
	}
	if err := os.Mkdir(c.dir, 0o700); err != nil {
		return nil, fmt.Errorf("the output directory: %w", err)
	}
	meta, _ := json.Marshal(commandMeta{ID: c.id, Tty: tty, StartedAt: now.Format(time.RFC3339Nano)})
	if err := os.WriteFile(filepath.Join(c.dir, "meta.json"), meta, 0o600); err != nil {
		os.RemoveAll(c.dir)
		return nil, fmt.Errorf("the output directory: %w", err)
	}
	out, err := os.OpenFile(filepath.Join(c.dir, "output"), os.O_WRONLY|os.O_CREATE|os.O_EXCL|os.O_APPEND, 0o600)
	if err != nil {
		os.RemoveAll(c.dir)
		return nil, fmt.Errorf("the output file: %w", err)
	}
	c.out = out
	p, err := startProcess(argv, a.fsPath(cwd), env, tty, rows, cols)
	if err != nil {
		out.Close()
		os.RemoveAll(c.dir)
		return nil, fmt.Errorf("starting the command: %w", err)
	}
	c.proc = p
	a.mu.Lock()
	a.commands[c.id] = c
	a.mu.Unlock()

	var pumps sync.WaitGroup
	for _, o := range p.outputs() {
		pumps.Add(1)
		go func(o output) {
			defer pumps.Done()
			buf := make([]byte, wire.MaxRecord)
			for {
				n, err := o.r.Read(buf)
				if n > 0 {
					c.appendRecord(o.kind, buf[:n], a.OutputCap)
				}
				if err != nil {
					return
				}
			}
		}(o)
	}
	go func() {
		st := p.wait()
		// Output still in the pipes is read; a process the command left behind holding them is not waited for.
		drained := make(chan struct{})
		go func() { pumps.Wait(); close(drained) }()
		select {
		case <-drained:
		case <-time.After(outputDrainAfterExit):
		}
		p.release()
		<-drained
		a.finish(c, st)
	}()
	return c, nil
}

// finish records how the command ended, in memory and in exit.json, and tells every attached call.
func (a *Agent) finish(c *command, st exitStatus) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now().UTC()
	e := &wire.Ended{At: now.Format(time.RFC3339Nano), Offset: c.size, Dropped: c.dropped, Killed: c.killing}
	if st.signal != 0 {
		e.Signal = st.signal
	} else {
		code := st.code
		e.Code = &code
	}
	c.out.Close()
	c.out = nil
	c.proc = nil
	c.end, c.endedAt = e, now
	b, _ := json.Marshal(e)
	_ = os.WriteFile(filepath.Join(c.dir, "exit.json"), b, 0o600)
	c.notifyLocked()
}

func (a *Agent) lookup(id string) *command {
	if !ValidID(id) {
		return nil
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.commands[id]
}

// attach streams c's output to s from offset, then its end, and passes the call's stdin and resizes to it. It returns
// when the command has ended and the call has everything, or when the call goes.
func (a *Agent) attach(s *mux.Stream, c *command, offset int64) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	f, err := os.Open(filepath.Join(c.dir, "output"))
	if err != nil {
		_ = s.Send(wire.Control{Error: "the command's output: " + err.Error()})
		return
	}
	defer f.Close()
	c.mu.Lock()
	size := c.size
	c.mu.Unlock()
	if offset < 0 || offset > size || recordEnd(f, offset) != offset {
		_ = s.Send(wire.Control{Error: fmt.Sprintf("offset %d is not the start of a record of command %s (its output is %d bytes)", offset, c.id, size)})
		return
	}
	c.mu.Lock()
	c.attached++
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		c.attached--
		if c.attached == 0 {
			c.detachedAt = time.Now()
		}
		c.mu.Unlock()
	}()
	if s.Send(wire.Control{Started: &wire.Started{ID: c.id, Offset: offset}}) != nil {
		return
	}
	go func() {
		for {
			ev, err := s.Recv(ctx)
			if err != nil {
				return
			}
			a.fromClient(c, ev)
		}
	}()
	closing := s.Closing()
	off := offset
	var h [wire.RecordHeader]byte
	for {
		c.mu.Lock()
		size, end, changed := c.size, c.end, c.changed
		c.mu.Unlock()
		for off < size {
			if _, err := f.ReadAt(h[:], off); err != nil {
				_ = s.Send(wire.Control{Error: "reading the command's output: " + err.Error()})
				return
			}
			n := int64(binary.BigEndian.Uint32(h[1:]))
			p := make([]byte, n)
			if _, err := f.ReadAt(p, off+wire.RecordHeader); err != nil {
				_ = s.Send(wire.Control{Error: "reading the command's output: " + err.Error()})
				return
			}
			if err := s.WriteRecord(ctx, h[0], p); err != nil {
				if errors.Is(err, mux.ErrClosed) {
					_ = s.Send(wire.Control{Closed: true})
				}
				return
			}
			off += wire.RecordHeader + n
		}
		if end != nil {
			_ = s.Send(wire.Control{Exit: end})
			return
		}
		select {
		case <-changed:
		case <-closing:
			_ = s.Send(wire.Control{Closed: true})
			return
		}
	}
}

// fromClient passes one thing a call sent to the command: stdin bytes, the end of stdin (an empty record), or a
// resize.
func (a *Agent) fromClient(c *command, ev mux.Event) {
	c.mu.Lock()
	p, tty := c.proc, c.tty
	c.mu.Unlock()
	if p == nil {
		return
	}
	switch ev.Kind {
	case wire.KindStdin:
		if len(ev.Data) == 0 {
			if !tty {
				p.closeStdin()
			}
			return
		}
		_ = p.writeStdin(ev.Data) // the command may have closed its stdin; that is its business
	case wire.KindControl:
		if r := ev.Control.Resize; r != nil && tty && r.Rows > 0 && r.Cols > 0 {
			_ = p.resize(r.Rows, r.Cols)
		}
	}
}

// kill ends c's whole process tree and waits until none of it is left.
func (a *Agent) kill(c *command, reason string) wire.Killed {
	c.mu.Lock()
	p := c.proc
	if p == nil {
		c.mu.Unlock()
		return wire.Killed{}
	}
	if c.killing == "" {
		c.killing = reason
	}
	c.mu.Unlock()
	return p.kill()
}

func (a *Agent) sweep(now time.Time) {
	a.mu.Lock()
	cmds := make([]*command, 0, len(a.commands))
	for _, c := range a.commands {
		cmds = append(cmds, c)
	}
	a.mu.Unlock()
	for _, c := range cmds {
		c.mu.Lock()
		unattached := c.end == nil && c.proc != nil && c.attached == 0 && c.killing == "" &&
			now.Sub(c.detachedAt) >= a.UnattachedLimit
		expired := c.end != nil && c.attached == 0 && now.Sub(c.endedAt) >= a.Retention
		c.mu.Unlock()
		switch {
		case unattached:
			a.Log.Printf("command %s: no call attached for %s: killing it (%s)", c.id, a.UnattachedLimit, wire.KilledUnattached)
			go a.kill(c, wire.KilledUnattached)
		case expired:
			a.mu.Lock()
			delete(a.commands, c.id)
			a.mu.Unlock()
			_ = os.RemoveAll(c.dir)
		}
	}
}

func (a *Agent) sweepLoop() {
	t := time.NewTicker(a.SweepEvery)
	defer t.Stop()
	for {
		select {
		case <-a.stop:
			return
		case now := <-t.C:
			a.sweep(now)
		}
	}
}

func (a *Agent) statuses() []commandStatus {
	a.mu.Lock()
	cmds := make([]*command, 0, len(a.commands))
	for _, c := range a.commands {
		cmds = append(cmds, c)
	}
	a.mu.Unlock()
	out := make([]commandStatus, 0, len(cmds))
	for _, c := range cmds {
		c.mu.Lock()
		st := commandStatus{ID: c.id, State: "running", Tty: c.tty, Attached: c.attached,
			StartedAt: c.startedAt.Format(time.RFC3339), OutputBytes: c.size, Exit: c.end}
		if c.end != nil {
			st.State = "ended"
		}
		c.mu.Unlock()
		out = append(out, st)
	}
	return out
}

// process is a started command, as the operating system runs it.
type process interface {
	outputs() []output
	writeStdin(p []byte) error
	closeStdin()
	resize(rows, cols uint16) error
	wait() exitStatus // blocks until the command's own process exits
	kill() wire.Killed
	release() // after the exit: closes what is left of the command's handles
}

type output struct {
	r    io.Reader
	kind byte
}

type exitStatus struct {
	code   int
	signal int // Linux only
}
