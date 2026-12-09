package main

import (
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// PID 1's commands (§2, §4.3 step 3, §8). A command outlives the ctl call that started it: its output goes to a
// file of records under /.orbit/vol/orbit/exec/<id>/ (outside the sandbox's root), any number of clients attach to
// it from an offset, and its end is kept for a later attach. A command with no client attached for the unattached
// limit is killed and recorded KILLED_UNATTACHED; an ended command's files are deleted after the retention.

const (
	defaultOutputCap       = 256 << 20
	defaultUnattachedLimit = 10 * time.Minute
	defaultRetention       = 24 * time.Hour
	defaultSweepEvery      = 5 * time.Second
	outputDrainAfterExit   = time.Second // how long output is still read after the command's process exits
	killWait               = 10 * time.Second
	capNoticeRoom          = 256
)

type command struct {
	id        string
	dir       string
	tty       bool
	startedAt time.Time

	mu         sync.Mutex
	pid        int      // the command's process, its process group; 0 once ended
	out        *os.File // the output file, open for appending until the command ends
	size       int64
	dropped    int64
	capNoted   bool
	changed    chan struct{} // closed and replaced whenever size or end changes
	attached   int
	detachedAt time.Time
	killing    string   // why the supervisor is killing it
	stdin      *os.File // the stdin pipe's write end, or the pty's master
	end        *ended
	endedAt    time.Time
}

type commandMeta struct {
	ID        string `json:"id"`
	Tty       bool   `json:"tty"`
	StartedAt string `json:"startedAt"`
}

// commandStatus is one command in ctl status.
type commandStatus struct {
	ID          string `json:"id"`
	State       string `json:"state"` // running, ended
	Pid         int    `json:"pid,omitempty"`
	Tty         bool   `json:"tty"`
	Attached    int    `json:"attached"`
	StartedAt   string `json:"startedAt"`
	OutputBytes int64  `json:"outputBytes"`
	Exit        *ended `json:"exit,omitempty"`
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

// appendRecord adds one record of output, within the cap: what does not fit is dropped and counted, and a notice
// saying so is written once, in room kept for it.
func (c *command) appendRecord(kind byte, p []byte, limit int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.out == nil {
		return
	}
	if c.size+frameHeader+int64(len(p)) > limit-capNoticeRoom {
		c.dropped += int64(len(p))
		if !c.capNoted {
			c.capNoted = true
			c.writeLocked(kindStderr, []byte(fmt.Sprintf("\norbit-sandbox-init: the output passed %d MiB; the rest is not kept\n", limit>>20)))
		}
		return
	}
	c.writeLocked(kind, p)
}

func (c *command) writeLocked(kind byte, p []byte) {
	buf := make([]byte, frameHeader+len(p))
	buf[0] = kind
	binary.BigEndian.PutUint32(buf[1:frameHeader], uint32(len(p)))
	copy(buf[frameHeader:], p)
	n, err := c.out.Write(buf)
	if err != nil {
		// A full volume (ENOSPC): what was written of this record is cut off, so the file keeps whole records only.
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
	var h [frameHeader]byte
	for off+frameHeader <= limit {
		if _, err := f.ReadAt(h[:], off); err != nil {
			break
		}
		next := off + frameHeader + int64(binary.BigEndian.Uint32(h[1:]))
		if next > limit {
			break
		}
		off = next
	}
	return off
}

// startCommand starts req's command in the sandbox and registers it. The caller attaches to it.
func (s *supervisor) startCommand(req ctlRequest) (*command, error) {
	if len(req.Argv) == 0 {
		return nil, errors.New("run needs a command")
	}
	cwd := req.Cwd
	if cwd == "" {
		cwd = "/"
	}
	if !filepath.IsAbs(cwd) {
		return nil, errors.New("the working directory must be an absolute path")
	}
	if err := s.acceptingCommands(); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	c := &command{id: newCommandID(), tty: req.Tty, startedAt: now, detachedAt: now, changed: make(chan struct{})}
	c.dir = filepath.Join(s.execRoot, c.id)
	if err := os.MkdirAll(s.execRoot, 0o700); err != nil {
		return nil, fmt.Errorf("the output directory: %w", err)
	}
	if err := os.Mkdir(c.dir, 0o700); err != nil {
		return nil, fmt.Errorf("the output directory: %w", err)
	}
	meta, _ := json.Marshal(commandMeta{ID: c.id, Tty: c.tty, StartedAt: now.Format(time.RFC3339Nano)})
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

	// The command's side of its stdio, closed here once it has started; the supervisor's side, read by the pumps.
	var child []*os.File
	var readers []*os.File
	var kinds []byte
	fail := func(err error) (*command, error) {
		for _, f := range append(child, readers...) {
			f.Close()
		}
		if c.stdin != nil {
			c.stdin.Close()
		}
		out.Close()
		os.RemoveAll(c.dir)
		return nil, err
	}
	if req.Tty {
		master, slave, err := openPty()
		if err != nil {
			return fail(fmt.Errorf("allocating a terminal: %w", err))
		}
		rows, cols := req.Rows, req.Cols
		if rows == 0 || cols == 0 {
			rows, cols = 24, 80
		}
		_ = setWinsize(master, rows, cols)
		c.stdin = master
		child = []*os.File{slave, slave, slave}
		readers, kinds = []*os.File{master}, []byte{kindStdout}
	} else {
		inR, inW, err := os.Pipe()
		if err != nil {
			return fail(err)
		}
		c.stdin = inW
		child = append(child, inR)
		for _, kind := range []byte{kindStdout, kindStderr} {
			r, w, err := os.Pipe()
			if err != nil {
				return fail(err)
			}
			child = append(child, w)
			readers, kinds = append(readers, r), append(kinds, kind)
		}
	}

	path, argv, dir := s.exe, append([]string{"orbit-sandbox-init", execHelperArg, s.rootfs, cwd, "--"}, req.Argv...), ""
	if s.direct {
		path, argv, dir = "/usr/bin/env", append([]string{"env", "--"}, req.Argv...), cwd
	}
	sys := &syscall.SysProcAttr{Setpgid: true}
	if req.Tty {
		sys = &syscall.SysProcAttr{Setsid: true, Setctty: true, Ctty: 0}
	}
	done := make(chan unix.WaitStatus, 1)
	s.mu.Lock()
	// Under the lock, so the reaper cannot collect this pid before it is in the table.
	pid, err := syscall.ForkExec(path, argv, &syscall.ProcAttr{
		Dir:   dir,
		Env:   commandEnv(req.Env),
		Files: []uintptr{child[0].Fd(), child[1].Fd(), child[2].Fd()},
		Sys:   sys,
	})
	if err != nil {
		s.mu.Unlock()
		return fail(fmt.Errorf("starting the command: %w", err))
	}
	c.pid = pid
	s.running[pid] = done
	s.commands[c.id] = c
	s.mu.Unlock()
	seen := map[*os.File]bool{}
	for _, f := range child {
		if !seen[f] {
			seen[f] = true
			f.Close()
		}
	}

	var pumps sync.WaitGroup
	for i, r := range readers {
		pumps.Add(1)
		go func(r *os.File, kind byte) {
			defer pumps.Done()
			buf := make([]byte, maxChunk)
			for {
				n, err := r.Read(buf)
				if n > 0 {
					c.appendRecord(kind, buf[:n], s.outputCap)
				}
				if err != nil {
					return
				}
			}
		}(r, kinds[i])
	}
	go func() {
		ws := <-done
		// Output still in the pipes is read; a process the command left behind holding them is not waited for.
		drained := make(chan struct{})
		go func() { pumps.Wait(); close(drained) }()
		select {
		case <-drained:
		case <-time.After(outputDrainAfterExit):
		}
		if req.Tty {
			c.mu.Lock()
			c.stdin = nil // the master is the reader below, closed with it
			c.mu.Unlock()
		}
		for _, r := range readers {
			r.Close()
		}
		<-drained
		s.finish(c, ws)
	}()
	return c, nil
}

func (s *supervisor) acceptingCommands() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch s.state {
	case "proving":
		return errors.New("the sandbox's network is not yet confined")
	case "stopping":
		return errors.New("the sandbox is stopping")
	}
	return nil
}

// finish records how the command ended, in memory and in exit.json, and tells every attached client.
func (s *supervisor) finish(c *command, ws unix.WaitStatus) {
	stopping := s.isStopping()
	c.mu.Lock()
	now := time.Now().UTC()
	e := &ended{At: now.Format(time.RFC3339Nano), Offset: c.size, Dropped: c.dropped}
	switch {
	case ws.Exited():
		code := ws.ExitStatus()
		e.Code = &code
	case ws.Signaled():
		e.Signal = int(ws.Signal())
		e.Killed = c.killing
	}
	if stopping && e.Killed == "" && e.Signal != 0 {
		e.Killed = killedSandboxStop
	}
	c.out.Close()
	c.out = nil
	if c.stdin != nil {
		c.stdin.Close()
		c.stdin = nil
	}
	c.pid = 0
	c.end, c.endedAt = e, now
	b, _ := json.Marshal(e)
	_ = os.WriteFile(filepath.Join(c.dir, "exit.json"), b, 0o600)
	c.notifyLocked()
	c.mu.Unlock()
}

func (s *supervisor) isStopping() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state == "stopping"
}

func (s *supervisor) lookup(id string) *command {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.commands[id]
}

// attach streams c's output to conn from offset, then its end, and passes the client's stdin and resizes to it.
// It returns when the command has ended and the client has everything, or when the client goes.
func (s *supervisor) attach(conn *net.UnixConn, c *command, offset int64) {
	f, err := os.Open(filepath.Join(c.dir, "output"))
	if err != nil {
		send(conn, control{Error: "the command's output: " + err.Error()})
		return
	}
	defer f.Close()
	c.mu.Lock()
	size := c.size
	c.mu.Unlock()
	if offset < 0 || offset > size || recordEnd(f, offset) != offset {
		send(conn, control{Error: fmt.Sprintf("offset %d is not the start of a record of command %s (its output is %d bytes)", offset, c.id, size)})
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
	if !sendPacket(conn, controlPacket(control{Started: &started{ID: c.id, Offset: offset}})) {
		return
	}

	gone := make(chan struct{})
	go func() {
		defer close(gone)
		buf := make([]byte, maxRequest)
		for {
			n, err := conn.Read(buf)
			if err != nil || n == 0 {
				return
			}
			s.fromClient(c, buf[0], buf[1:n])
		}
	}()

	off := offset
	var h [frameHeader]byte
	for {
		c.mu.Lock()
		size, end, changed := c.size, c.end, c.changed
		c.mu.Unlock()
		for off < size {
			if _, err := f.ReadAt(h[:], off); err != nil {
				send(conn, control{Error: "reading the command's output: " + err.Error()})
				return
			}
			n := int64(binary.BigEndian.Uint32(h[1:]))
			p := make([]byte, 1+n)
			p[0] = h[0]
			if _, err := f.ReadAt(p[1:], off+frameHeader); err != nil {
				send(conn, control{Error: "reading the command's output: " + err.Error()})
				return
			}
			if !sendPacket(conn, p) {
				return
			}
			off += frameHeader + n
		}
		if end != nil {
			// The client hangs up first. Closing with a packet of its still unread (its stdin's end, say) would
			// reset the connection, and the client would lose the exit queued for it.
			if sendPacket(conn, controlPacket(control{Exit: end})) {
				select {
				case <-gone:
				case <-time.After(5 * time.Second):
				}
			}
			return
		}
		select {
		case <-changed:
		case <-gone:
			return
		}
	}
}

func sendPacket(conn *net.UnixConn, p []byte) bool {
	_, err := conn.Write(p)
	return err == nil
}

// fromClient handles one packet a client sent after its request: stdin, or a resize.
func (s *supervisor) fromClient(c *command, kind byte, p []byte) {
	c.mu.Lock()
	in, tty := c.stdin, c.tty
	c.mu.Unlock()
	switch kind {
	case kindStdin:
		if in == nil {
			return
		}
		if len(p) == 0 {
			if !tty {
				c.mu.Lock()
				if c.stdin != nil {
					c.stdin.Close()
					c.stdin = nil
				}
				c.mu.Unlock()
			}
			return
		}
		_, _ = in.Write(p) // the command may have closed its stdin; that is its business
	case kindControl:
		var m control
		if json.Unmarshal(p, &m) == nil && m.Resize != nil && tty && in != nil {
			_ = setWinsize(in, m.Resize.Rows, m.Resize.Cols)
		}
	}
}

// kill kills c's process group and every process descended from it, and waits until none is left.
func (s *supervisor) kill(c *command, reason string) killed {
	c.mu.Lock()
	pgid := c.pid
	if pgid == 0 {
		c.mu.Unlock()
		return killed{}
	}
	if c.killing == "" {
		c.killing = reason
	}
	c.mu.Unlock()
	var k killed
	deadline := time.Now().Add(killWait)
	for {
		targets := groupAndDescendants(pgid)
		if k.Processes == 0 {
			k.Processes = len(targets)
		}
		if len(targets) == 0 {
			return k
		}
		if time.Now().After(deadline) {
			k.Left = len(targets)
			return k
		}
		_ = unix.Kill(-pgid, unix.SIGKILL)
		for _, pid := range targets {
			_ = unix.Kill(pid, unix.SIGKILL)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

type procInfo struct {
	pid, ppid, pgid int
	zombie          bool
}

func listProcs() []procInfo {
	ents, err := os.ReadDir("/proc")
	if err != nil {
		return nil
	}
	var out []procInfo
	for _, e := range ents {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		b, err := os.ReadFile("/proc/" + e.Name() + "/stat")
		if err != nil {
			continue
		}
		// pid (comm) state ppid pgrp ...; comm may hold spaces and parentheses.
		i := strings.LastIndexByte(string(b), ')')
		if i < 0 {
			continue
		}
		f := strings.Fields(string(b[i+1:]))
		if len(f) < 3 {
			continue
		}
		ppid, _ := strconv.Atoi(f[1])
		pgid, _ := strconv.Atoi(f[2])
		out = append(out, procInfo{pid: pid, ppid: ppid, pgid: pgid, zombie: f[0] == "Z" || f[0] == "X"})
	}
	return out
}

// groupAndDescendants lists the live processes of process group pgid and every live process descended from one of
// them (a child that moved to a group or session of its own), never this process or PID 1.
func groupAndDescendants(pgid int) []int {
	procs := listProcs()
	self := os.Getpid()
	in := map[int]bool{}
	for _, p := range procs {
		if p.pgid == pgid && !p.zombie && p.pid != self && p.pid != 1 {
			in[p.pid] = true
		}
	}
	for grew := true; grew; {
		grew = false
		for _, p := range procs {
			if !in[p.pid] && in[p.ppid] && !p.zombie && p.pid != self && p.pid != 1 {
				in[p.pid] = true
				grew = true
			}
		}
	}
	out := make([]int, 0, len(in))
	for pid := range in {
		out = append(out, pid)
	}
	return out
}

// sweep kills each command that has had no client for the unattached limit, and deletes the files of each command
// that ended more than the retention ago.
func (s *supervisor) sweep(now time.Time) {
	s.mu.Lock()
	cmds := make([]*command, 0, len(s.commands))
	for _, c := range s.commands {
		cmds = append(cmds, c)
	}
	s.mu.Unlock()
	for _, c := range cmds {
		c.mu.Lock()
		unattached := c.end == nil && c.pid != 0 && c.attached == 0 && c.killing == "" &&
			now.Sub(c.detachedAt) >= s.unattachedLimit
		expired := c.end != nil && c.attached == 0 && now.Sub(c.endedAt) >= s.retention
		c.mu.Unlock()
		switch {
		case unattached:
			logf("command %s: no client attached for %s: killing it (%s)", c.id, s.unattachedLimit, killedUnattached)
			go s.kill(c, killedUnattached)
		case expired:
			s.mu.Lock()
			delete(s.commands, c.id)
			s.mu.Unlock()
			if err := os.RemoveAll(c.dir); err != nil {
				logf("command %s: deleting its files: %v", c.id, err)
			}
		}
	}
}

func (s *supervisor) sweepLoop(stop <-chan struct{}) {
	t := time.NewTicker(s.sweepEvery)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case now := <-t.C:
			s.sweep(now)
		}
	}
}

// loadCommands reads the commands of earlier runs of this sandbox (before a stop and a wake) back into the table,
// so they can still be attached to and are deleted on time. One that has no recorded end ran when the sandbox
// stopped.
func (s *supervisor) loadCommands() {
	ents, err := os.ReadDir(s.execRoot)
	if err != nil {
		return
	}
	now := time.Now().UTC()
	for _, e := range ents {
		dir := filepath.Join(s.execRoot, e.Name())
		var meta commandMeta
		b, err := os.ReadFile(filepath.Join(dir, "meta.json"))
		if err != nil || json.Unmarshal(b, &meta) != nil || meta.ID != e.Name() {
			continue
		}
		c := &command{id: meta.ID, dir: dir, tty: meta.Tty, changed: make(chan struct{})}
		c.startedAt, _ = time.Parse(time.RFC3339Nano, meta.StartedAt)
		if f, err := os.OpenFile(filepath.Join(dir, "output"), os.O_RDWR, 0); err == nil {
			if st, err := f.Stat(); err == nil {
				c.size = recordEnd(f, st.Size())
				if c.size != st.Size() {
					_ = f.Truncate(c.size)
				}
			}
			f.Close()
		}
		var end ended
		if b, err := os.ReadFile(filepath.Join(dir, "exit.json")); err == nil && json.Unmarshal(b, &end) == nil {
			c.end = &end
			c.endedAt, _ = time.Parse(time.RFC3339Nano, end.At)
		} else {
			c.end = &ended{Killed: killedSandboxStop, At: now.Format(time.RFC3339Nano), Offset: c.size}
			c.endedAt = now
			b, _ := json.Marshal(c.end)
			_ = os.WriteFile(filepath.Join(dir, "exit.json"), b, 0o600)
		}
		s.mu.Lock()
		s.commands[c.id] = c
		s.mu.Unlock()
	}
}

func (s *supervisor) commandStatuses() []commandStatus {
	s.mu.Lock()
	cmds := make([]*command, 0, len(s.commands))
	for _, c := range s.commands {
		cmds = append(cmds, c)
	}
	s.mu.Unlock()
	out := make([]commandStatus, 0, len(cmds))
	for _, c := range cmds {
		c.mu.Lock()
		st := commandStatus{ID: c.id, State: "running", Pid: c.pid, Tty: c.tty, Attached: c.attached,
			StartedAt: c.startedAt.Format(time.RFC3339), OutputBytes: c.size, Exit: c.end}
		if c.end != nil {
			st.State = "ended"
		}
		c.mu.Unlock()
		out = append(out, st)
	}
	return out
}

// statDf is ctl df: the sandbox volume's space and inodes.
func statDf(path string) (*df, error) {
	var st unix.Statfs_t
	if err := unix.Statfs(path, &st); err != nil {
		return nil, err
	}
	bs := uint64(st.Bsize)
	return &df{
		Path:        path,
		TotalBytes:  st.Blocks * bs,
		UsedBytes:   (st.Blocks - st.Bfree) * bs,
		FreeBytes:   st.Bavail * bs,
		TotalInodes: st.Files,
		FreeInodes:  st.Ffree,
	}, nil
}
