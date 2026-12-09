package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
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
		s.mounts.Range(func(k, v any) bool {
			m := v.(*sessionMount)
			m.mu.Lock()
			if m.live == nil && m.record.EndReason != "" {
				notes[k.(string)] = m.record.EndReason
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
		m.mu.Lock()
		defer m.mu.Unlock()
		id, err := m.unmountLocked(true)
		return map[string]string{"unmounted": id}, err
	}
	return nil, errors.New("Unknown mount operation.")
}

// A per-call mount's holder and the pre-command barrier share this one
// exchange. EOF releases only this caller, even if the CLI was killed.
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
	if opts.Mode == "" {
		if v, ok := s.mounts.Load(id); ok {
			m := v.(*sessionMount)
			live := m.serving.Load()
			if live != nil && !live.server.Barrier(s.mountCtx) {
				writeBgResponse(conn, bgSocketResponse{OK: true, Result: mountResult{Notes: []string{mountfs.BarrierNote}}})
				return
			}
		}
		writeBgResponse(conn, bgSocketResponse{OK: true})
		return
	}
	m, err := s.mountSlot(id)
	if err != nil {
		writeBgResponse(conn, bgSocketResponse{Error: err.Error()})
		return
	}
	result, live, err := m.acquire(opts, false)
	if err != nil {
		writeBgResponse(conn, bgSocketResponse{Error: err.Error()})
		return
	}
	defer m.release(live)
	if !live.server.Barrier(s.mountCtx) {
		result.Notes = append(result.Notes, mountfs.BarrierNote)
	}
	writeBgResponse(conn, bgSocketResponse{OK: true, Result: result})
	var eof [1]byte
	_, _ = conn.Read(eof[:])
}

// The command's shell runs in the sandbox. Only the local CLI receives the
// session socket and token.
func holdCommandMount(opts sandboxExecOptions, notes io.Writer) (io.Closer, error) {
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
	args := map[string]any{"id": opts.id}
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
	return conn, nil
}
