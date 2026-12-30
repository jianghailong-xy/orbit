package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"time"

	"orbit/mountfs"
)

const (
	mountCallOp   = "sandbox_mount_call"
	mountConfigOp = "sandbox_mount_configure"
	mountCheckOp  = "sandbox_mount_check"
	mountNotesOp  = "sandbox_mount_notes"
)

func mountMode(v any) (string, error) {
	if v == nil {
		return "", nil
	}
	mode, ok := v.(string)
	if !ok || (mode != mountRO && mode != mountRW) {
		return "", errors.New("mount must be read-only or read-write")
	}
	return mode, nil
}
func mountArgs(args map[string]any) (mountOptions, error) {
	mode, err := mountMode(args["mount"])
	if err != nil {
		return mountOptions{}, err
	}
	opts := mountOptions{Mode: mode}
	if v, ok := args["readOnly"]; ok {
		ro, ok := v.(bool)
		if !ok {
			return opts, errors.New("readOnly must be true or false")
		}
		opts.Mode = mountRW
		if ro {
			opts.Mode = mountRO
		}
	}
	for _, field := range []struct {
		key  string
		dest *[]string
	}{{"exclude", &opts.Exclude}, {"local", &opts.Local}} {
		if v, ok := args[field.key]; ok {
			raw, err := json.Marshal(v)
			if err != nil {
				return opts, err
			}
			if err := json.Unmarshal(raw, field.dest); err != nil {
				return opts, fmt.Errorf("%s must be a list of strings", field.key)
			}
		}
	}
	return opts, mountfs.ValidateOptions(opts.Exclude, opts.Local)
}
func mountSocketCall(op string, args map[string]any) (json.RawMessage, error) {
	return bgSocketCall(os.Getenv(envBgSocket), os.Getenv(envBgToken), op, args)
}
func (s *bgJobService) mountOperation(op string, args map[string]any) (any, error) {
	if op == mountNotesOp {
		notes := map[string]string{}
		s.host().mounts.Range(func(_, v any) bool {
			m := v.(*sessionMount)
			m.mu.Lock()
			if m.live == nil && m.record.EndReason != "" {
				notes[m.sandbox] = m.record.EndReason
			}
			m.mu.Unlock()
			return true
		})
		return notes, nil
	}
	if op != "sandbox_unmount" {
		if _, err := s.mountRoot(); err != nil {
			return nil, err
		}
	}
	opts, err := mountArgs(args)
	if err != nil {
		return nil, err
	}
	if op == mountCheckOp {
		return true, nil
	}
	m, err := s.mountSlot(getString(args, "id"))
	if err != nil {
		return nil, err
	}
	switch op {
	case mountConfigOp:
		if err := m.configure(opts); err != nil {
			return nil, err
		}
		return "The mount options are saved for this sandbox run.", nil
	case "sandbox_mount":
		if opts.Mode == "" {
			opts.Mode = mountRW
		}
		r, _, err := m.acquire(opts, true)
		return r, err
	case "sandbox_unmount":
		if m.svc.manager != nil {
			resumeStarts := m.interruptStart()
			defer resumeStarts()
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		id, notes, err := m.unmountLocked(true)
		if err != nil {
			return nil, err
		}
		result := map[string]any{"unmounted": id}
		if len(notes) > 0 {
			result["notes"] = notes
		}
		return result, nil
	}
	return nil, errors.New("Unknown mount operation.")
}

type mountDrainResponse struct {
	mountfs.DrainResult
	Notes []string `json:"notes,omitempty"`
}

// A per-call mount's holder, the pre-command barrier, and the post-command write-behind drain
// share this one exchange. EOF without a drain line releases only this caller (e.g. if the CLI
// was killed). A command on a standing mount is held whenever the slot exists, even while no
// mount serves it: a remount during the command is drained at its end too.
func (s *bgJobService) serveMountCall(conn net.Conn, args map[string]any) {
	_ = conn.SetDeadline(time.Time{})
	stop := context.AfterFunc(s.mountCtx, func() { conn.Close() })
	defer stop()
	opts, err := mountArgs(args)
	if err != nil {
		writeBgResponse(conn, bgSocketResponse{Error: err.Error()})
		return
	}
	id := getString(args, "id")
	var m *sessionMount
	var live *liveMount
	var result mountResult
	if opts.Mode == "" {
		if v, ok := s.host().mounts.Load(s.host().key(id)); ok {
			m = v.(*sessionMount)
		}
		if m == nil {
			writeBgResponse(conn, bgSocketResponse{OK: true})
			return
		}
	} else {
		m, err = s.mountSlot(id)
		if err != nil {
			writeBgResponse(conn, bgSocketResponse{Error: err.Error()})
			return
		}
		result, live, err = m.acquire(opts, false)
		if err != nil {
			writeBgResponse(conn, bgSocketResponse{Error: err.Error()})
			return
		}
		defer m.release(live)
	}
	cmd, done := m.beginCommand(live, getString(args, "command"))
	defer done()
	cursor := 0
	if len(cmd.lives) > 0 {
		live = cmd.lives[0]
		cursor = live.server.RefusalCursor()
		if !live.server.Barrier(s.mountCtx) {
			result.Notes = append(result.Notes, mountfs.BarrierNote)
		}
	}
	result.Holding = true
	writeBgResponse(conn, bgSocketResponse{OK: true, Result: result})

	line, err := bufio.NewReader(conn).ReadString('\n')
	if err != nil || strings.TrimSpace(line) != "drain" {
		return
	}
	dr := m.drainCommand(s.mountCtx, cmd, cursor)
	writeBgResponse(conn, bgSocketResponse{
		OK:     true,
		Result: mountDrainResponse{DrainResult: dr, Notes: mountfs.FormatDrainNotes(dr)},
	})
}

// commandMountHold holds a sandbox command's mount across its run and drains write-behind changes
// before the command's exit is reported.
type commandMountHold struct {
	conn    net.Conn
	holding bool
	closed  bool
}

func (h *commandMountHold) Close() error {
	if h == nil || h.closed {
		return nil
	}
	h.closed = true
	if h.conn != nil {
		return h.conn.Close()
	}
	return nil
}

// Drain asks the runner's job service to drain the mount's write-behind journal and prints any
// refused or unapplied change notes to notes. Returns lost=true when unapplied changes were lost
// or the mount ended before it could be drained.
func (h *commandMountHold) Drain(notes io.Writer) (lost bool, err error) {
	if h == nil || h.closed || h.conn == nil {
		return false, nil
	}
	defer h.Close()
	if !h.holding {
		return false, nil
	}
	_ = h.conn.SetDeadline(time.Time{})
	if _, err := h.conn.Write([]byte("drain\n")); err != nil {
		return false, err
	}
	var resp struct {
		OK     bool
		Error  string
		Result mountDrainResponse
	}
	if err := json.NewDecoder(h.conn).Decode(&resp); err != nil {
		return false, err
	}
	if !resp.OK {
		return false, errors.New(resp.Error)
	}
	for _, n := range resp.Result.Notes {
		fmt.Fprintln(notes, n)
	}
	return len(resp.Result.Lost) > 0 || (!resp.Result.Drained && resp.Result.LostUnknown), nil
}

// The command's shell runs in the sandbox. Only the local CLI receives the
// session socket and token.
func holdCommandMount(opts sandboxExecOptions, notes io.Writer) (*commandMountHold, error) {
	sock, token := os.Getenv(envBgSocket), os.Getenv(envBgToken)
	if sock == "" || token == "" {
		if opts.mount != "" {
			return nil, errors.New("Only a session with its runner's job service can mount its worktree.")
		}
		return nil, nil
	}
	timeout := bgSocketTimeout
	if opts.mount == "" {
		timeout = 3 * time.Second
	}
	deadline := time.Now().Add(timeout)
	conn, err := net.DialTimeout("unix", sock, timeout)
	if err != nil {
		if opts.mount == "" {
			fmt.Fprintln(notes, mountfs.BarrierNote)
			return nil, nil
		}
		return nil, err
	}
	args := map[string]any{"id": opts.id, "command": sandboxCommandLabel(opts)}
	if opts.mount != "" {
		args["mount"] = opts.mount
	} else {
		_ = conn.SetDeadline(deadline)
	}
	req := bgSocketRequest{V: bgSocketProtocolVersion, Token: token, Op: mountCallOp, Args: args}
	if err := json.NewEncoder(conn).Encode(req); err != nil {
		conn.Close()
		return nil, err
	}
	var resp struct {
		OK     bool
		Error  string
		Result mountResult
	}
	if err := json.NewDecoder(conn).Decode(&resp); err != nil {
		conn.Close()
		if opts.mount == "" {
			fmt.Fprintln(notes, mountfs.BarrierNote)
			return nil, nil
		}
		return nil, err
	}
	if !resp.OK {
		conn.Close()
		return nil, errors.New(resp.Error)
	}
	for _, n := range resp.Result.Notes {
		fmt.Fprintln(notes, n)
	}
	if !resp.Result.Holding {
		conn.Close()
		return nil, nil
	}
	_ = conn.SetDeadline(time.Time{})
	return &commandMountHold{conn: conn, holding: true}, nil
}

// sandboxCommandLabel is the command as a later notice about it names it.
func sandboxCommandLabel(opts sandboxExecOptions) string {
	if len(opts.argv) == 0 {
		return "orbit sandbox exec " + opts.id
	}
	return strings.Join(opts.argv, " ")
}
