//go:build windows

package agent

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"

	"orbit/win-init/internal/mux"
	"orbit/win-init/internal/wire"
)

// The port's overlapped I/O, over a named pipe in place of the virtio-serial port: the agent serves a whole call
// through it, and closing it ends a read that is waiting.
func TestPortOverANamedPipe(t *testing.T) {
	name := fmt.Sprintf(`\\.\pipe\orbit-agent-test-%d`, time.Now().UnixNano())
	srv, err := windows.CreateNamedPipe(windows.StringToUTF16Ptr(name),
		windows.PIPE_ACCESS_DUPLEX|windows.FILE_FLAG_OVERLAPPED|windows.FILE_FLAG_FIRST_PIPE_INSTANCE,
		windows.PIPE_TYPE_BYTE|windows.PIPE_READMODE_BYTE|windows.PIPE_WAIT|windows.PIPE_REJECT_REMOTE_CLIENTS,
		1, 64<<10, 64<<10, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	guest, err := OpenPort(name)
	if err != nil {
		windows.CloseHandle(srv)
		t.Fatal(err)
	}
	ev, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(ev)
	ov := &windows.Overlapped{HEvent: ev}
	if err := windows.ConnectNamedPipe(srv, ov); err != nil && !errors.Is(err, windows.ERROR_PIPE_CONNECTED) {
		t.Fatalf("connecting the pipe: %v", err)
	}
	host, err := newPort(srv)
	if err != nil {
		t.Fatal(err)
	}
	defer host.Close()

	root := t.TempDir()
	a := New("win2025-dev", "test", filepath.Join(root, "exec"))
	if err := a.Start(); err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	served := make(chan error, 1)
	go func() { served <- a.Serve(guest) }()
	h := &harness{t: t, a: a, c: mux.New(host, mux.Opener), root: root}
	if m := h.control(); m.Hello == nil {
		t.Fatalf("the first message is %+v", m)
	}
	r := h.do(helperRun("print"))
	if r.text(wire.KindStdout) != "out\n" || exitCode(r.exit) != 3 {
		t.Fatalf("run got %+v", r)
	}
	out := h.do(wire.Request{Op: "tar-out", Path: filepath.Dir(os.Args[0])})
	if exitCode(out.exit) != 0 || len(out.text(wire.KindStdout)) < 1<<20 {
		t.Fatalf("tar-out of the test binary's directory: exit %+v, %d bytes", out.exit, len(out.text(wire.KindStdout)))
	}

	start := time.Now()
	guest.Close() // the agent's reader is waiting in ReadFile
	select {
	case err := <-served:
		if !errors.Is(err, os.ErrClosed) {
			t.Fatalf("Serve ended with %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("closing the port left its reader waiting")
	}
	t.Logf("the port closed in %v", time.Since(start))
}

func TestFindExecutable(t *testing.T) {
	env := os.Environ()
	p, err := findExecutable("cmd", `C:\`, env)
	if err != nil || !strings.EqualFold(filepath.Base(p), "cmd.exe") {
		t.Fatalf("cmd resolved to %q (%v)", p, err)
	}
	if _, err := findExecutable("orbit-no-such-program", `C:\`, env); err == nil {
		t.Fatal("a missing program was found")
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "x.cmd"), []byte("@echo off\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if p, err := findExecutable(`.\x`, dir, env); err != nil || filepath.Base(p) != "x.cmd" {
		t.Fatalf(`.\x resolved to %q (%v)`, p, err)
	}
}

func TestBatchFileThroughCmd(t *testing.T) {
	h := newHarness(t, nil)
	r := h.do(wire.Request{Op: "run", Argv: []string{"cmd", "/c", "echo", "hello"}})
	if strings.TrimSpace(r.text(wire.KindStdout)) != "hello" || exitCode(r.exit) != 0 {
		t.Fatalf("cmd /c echo got %+v", r)
	}
}

func TestReparsePointsAreSeen(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "target")
	if err := os.Mkdir(target, 0o755); err != nil {
		t.Fatal(err)
	}
	makeReparsePoint(t, filepath.Join(dir, "junction"), target)
	for name, want := range map[string]bool{"junction": true, "target": false} {
		fi, err := os.Lstat(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if got := isReparsePoint(fi); got != want {
			t.Errorf("%s: isReparsePoint %v, want %v", name, got, want)
		}
	}
}

func TestSystemCalls(t *testing.T) {
	d, err := diskFree(`C:\`)
	if err != nil || d.TotalBytes == 0 || d.FreeBytes == 0 || d.UsedBytes == 0 {
		t.Fatalf("df of C: got %+v (%v)", d, err)
	}
	if err := setSystemTime(time.Now()); err != nil {
		if errors.Is(err, windows.ERROR_PRIVILEGE_NOT_HELD) {
			t.Logf("setting the clock needs an elevated token: %v", err)
		} else {
			t.Fatalf("setting the clock to now: %v", err)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	// A CI machine is neither a Secure Boot guest nor an evaluation: these only have to answer.
	t.Logf("secure boot: %+v", secureBoot(ctx))
	ev := evaluation(ctx)
	t.Logf("evaluation: %+v", ev)
	if ev.OK && ev.DaysLeft == nil {
		t.Fatal("an evaluation answer without the days left")
	}
}
