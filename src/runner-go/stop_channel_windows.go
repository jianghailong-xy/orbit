//go:build windows

package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// The Windows stop channel. A runner the logon task started has no console anyone can send Ctrl-C to, and
// Windows has no SIGTERM to send it: ending the task kills the process. So the runner serves a named pipe
// for as long as it runs, and a stop request on it starts the same drain SIGTERM starts elsewhere (runLoop).
// `orbit unregister` and `orbit register` send it before they remove or replace the task, and keep the pipe
// open: it ends when the runner's process does, which is how they know the drain is over.
//
// The pipe is the account's alone (its DACL names only the account), refuses remote clients, and is named
// after the runner's home, so that a test runner in a temporary home never answers for the real one.

// runnerStopPipeName is the pipe the runner kept in home serves.
func runnerStopPipeName(home string) string {
	if abs, err := filepath.Abs(home); err == nil {
		home = abs
	}
	sum := sha256.Sum256([]byte(strings.ToLower(filepath.Clean(home))))
	return `\\.\pipe\orbit-runner-stop-` + hex.EncodeToString(sum[:12])
}

const runnerStopRequest, runnerStopAccepted = "stop", "stopping"

// listenForStopRequests serves home's stop pipe and calls stop for every stop request it reads. It returns
// what ends the serving; connections already accepted stay open until this process ends. A pipe it cannot
// create is logged, and the runner runs on without one.
func listenForStopRequests(home string, stop func()) func() {
	name := runnerStopPipeName(home)
	sa, err := accountOnlySecurity()
	if err != nil {
		logln("the stop pipe was not created, so `orbit unregister` cannot stop this runner gently:", err)
		return func() {}
	}
	l := &stopListener{name: name, sa: sa, stop: stop}
	first, err := l.instance(true)
	if err != nil {
		logln("the stop pipe was not created, so `orbit unregister` cannot stop this runner gently:", err)
		return func() {}
	}
	go l.serve(first)
	return l.close
}

type stopListener struct {
	name string
	sa   *windows.SecurityAttributes
	stop func()

	mu     sync.Mutex
	closed bool
}

// accepted holds every connection a stop request came in on until the process ends: the requester reads
// it to its end, and its end is this process's.
var accepted struct {
	sync.Mutex
	conns []*os.File
}

func (l *stopListener) instance(first bool) (windows.Handle, error) {
	flags := uint32(windows.PIPE_ACCESS_DUPLEX)
	if first {
		// A pipe of this name that already exists is not this runner's to serve.
		flags |= windows.FILE_FLAG_FIRST_PIPE_INSTANCE
	}
	name, err := windows.UTF16PtrFromString(l.name)
	if err != nil {
		return 0, err
	}
	return windows.CreateNamedPipe(name, flags,
		windows.PIPE_TYPE_BYTE|windows.PIPE_READMODE_BYTE|windows.PIPE_WAIT|windows.PIPE_REJECT_REMOTE_CLIENTS,
		windows.PIPE_UNLIMITED_INSTANCES, 512, 512, 0, l.sa)
}

func (l *stopListener) serve(h windows.Handle) {
	for {
		err := windows.ConnectNamedPipe(h, nil)
		if l.isClosed() {
			windows.CloseHandle(h)
			return
		}
		if err != nil && !errors.Is(err, windows.ERROR_PIPE_CONNECTED) {
			windows.CloseHandle(h)
		} else {
			go l.handle(os.NewFile(uintptr(h), l.name))
		}
		next, err := l.instance(false)
		if err != nil {
			logln("the stop pipe stopped taking requests:", err)
			return
		}
		h = next
	}
}

// handle reads one request: a stop is answered, acted on, and its connection kept; anything else is closed.
func (l *stopListener) handle(conn *os.File) {
	line, _ := bufio.NewReader(conn).ReadString('\n')
	if strings.TrimSpace(line) != runnerStopRequest {
		conn.Close()
		return
	}
	accepted.Lock()
	accepted.conns = append(accepted.conns, conn)
	accepted.Unlock()
	_, _ = conn.WriteString(runnerStopAccepted + "\n")
	logln("stop requested over the stop pipe; draining as on SIGTERM")
	l.stop()
}

func (l *stopListener) isClosed() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.closed
}

// close stops taking requests. The instance waiting for a client is woken by connecting to it.
func (l *stopListener) close() {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return
	}
	l.closed = true
	l.mu.Unlock()
	if f, err := os.OpenFile(l.name, os.O_RDWR, 0); err == nil {
		f.Close()
	}
}

// accountOnlySecurity gives the pipe a DACL that lets this account, and nobody else, open it.
func accountOnlySecurity() (*windows.SecurityAttributes, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, err
	}
	sd, err := windows.SecurityDescriptorFromString("D:P(A;;GA;;;" + user.User.Sid.String() + ")")
	if err != nil {
		return nil, err
	}
	return &windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd}, nil
}

// requestRunnerStop asks the runner kept in home to stop, and waits up to wait for its process to end.
// running says a runner took the request; accepted is called once it has, before the wait. stopped says
// its process ended within wait.
func requestRunnerStop(home string, accepted func(), wait time.Duration) (running, stopped bool) {
	name := runnerStopPipeName(home)
	var conn *os.File
	for deadline := time.Now().Add(5 * time.Second); ; {
		f, err := os.OpenFile(name, os.O_RDWR, 0)
		if err == nil {
			conn = f
			break
		}
		// Every instance is busy for the moment it takes the runner to make the next one.
		if !errors.Is(err, windows.ERROR_PIPE_BUSY) || time.Now().After(deadline) {
			return false, false
		}
		time.Sleep(50 * time.Millisecond)
	}
	defer conn.Close()
	if _, err := conn.WriteString(runnerStopRequest + "\n"); err != nil {
		return false, false
	}
	r := bufio.NewReader(conn)
	if line, err := r.ReadString('\n'); err != nil || strings.TrimSpace(line) != runnerStopAccepted {
		return false, false
	}
	if accepted != nil {
		accepted()
	}
	ended := make(chan struct{})
	go func() {
		// Nothing more is ever written: the read ends when the runner's process does.
		_, _ = r.ReadByte()
		close(ended)
	}()
	select {
	case <-ended:
		return true, true
	case <-time.After(wait):
		return true, false
	}
}
