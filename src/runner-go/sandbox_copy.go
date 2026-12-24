package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"regexp"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"

	"github.com/coder/websocket"

	"orbit/sandboxtar"
)

// `orbit sandbox cp` (docs/sandbox-design.md §7.2, §8): a tar over the exec WebSocket, `op=tar-in` or `op=tar-out`;
// the archive itself is package sandboxtar's.

// sandboxCopyArg reads one side of `cp`: "<id>:<path>" names the sandbox, with an id longer than a drive letter.
var sandboxCopyRemote = regexp.MustCompile(`^([A-Za-z0-9_-]{2,64}):(.*)$`)

func sandboxCopyArg(arg string) (id, p string, remote bool) {
	if m := sandboxCopyRemote.FindStringSubmatch(arg); m != nil {
		return m[1], m[2], true
	}
	return "", arg, false
}

// cmdSandboxCopyCLI is `orbit sandbox cp <from> <to>`, one side a sandbox's.
func cmdSandboxCopyCLI(args []string, errW io.Writer) error {
	if len(args) != 2 {
		return errors.New("orbit sandbox cp takes two paths: <path> <id>:<dir>, or <id>:<path> <dir>")
	}
	fromID, from, fromRemote := sandboxCopyArg(args[0])
	toID, to, toRemote := sandboxCopyArg(args[1])
	if fromRemote == toRemote {
		return errors.New("one side of orbit sandbox cp is a sandbox's, written <id>:<path>, and the other is a path here")
	}
	id, remotePath := fromID, from
	if toRemote {
		id, remotePath = toID, to
	}
	if !strings.HasPrefix(remotePath, "/") && !sandboxWindowsDrive.MatchString(remotePath) {
		return fmt.Errorf("%q: a path in the sandbox is absolute, as in %s:/work, POSIX absolute in a macOS sandbox, as in %s:/Users/orbit/work, or drive-absolute in a Windows sandbox, as in %s:C:/work", remotePath, id, id, id)
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	// Which of the two the path must be is the sandbox's kind's (docs/windows-sandbox-design.md §8), read before
	// anything here is read or written.
	kind, err := sandboxKindOf(t, strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID")), id)
	if err != nil {
		return err
	}
	if err := sandboxPathFor(kind, remotePath, id); err != nil {
		return err
	}
	c := newSandboxExecClient(t, id, nil, io.Discard, errW)
	if toRemote {
		return copyIntoSandbox(context.Background(), c, from, to)
	}
	return copyOutOfSandbox(context.Background(), c, from, to, sandboxtar.RulesFor(runtime.GOOS), sandboxtar.DefaultLimits)
}

// sandboxCopyControl is one control message of a copy's socket.
type sandboxCopyControl struct {
	Type    string `json:"type"`
	Code    *int   `json:"code"`
	Message string `json:"message"`
}

// copyIntoSandbox sends src as a tar into the sandbox's directory dir.
func copyIntoSandbox(ctx context.Context, c *sandboxExecClient, src, dir string) error {
	if _, err := os.Lstat(src); err != nil {
		return err
	}
	return streamIntoSandbox(ctx, c, dir, func(w io.Writer) error {
		return sandboxtar.Write(w, src, sandboxtar.MaxBytes, c.stderr)
	})
}

// streamIntoSandbox sends the tar that write produces into the sandbox's directory dir (op=tar-in), extracted there
// by the supervisor.
func streamIntoSandbox(ctx context.Context, c *sandboxExecClient, dir string, write func(io.Writer) error) error {
	conn, err := c.dial(ctx, url.Values{"v": {sandboxExecProtocol}, "op": {"tar-in"}, "path": {dir}}, nil)
	if err != nil {
		return errors.New(c.refusalMessage(ctx, err, false))
	}
	defer conn.CloseNow()
	cctx, cancel := context.WithCancel(ctx)
	defer cancel()
	sent := make(chan error, 1)
	// Set before the stream's end goes out: the sandbox answers a whole copy once it has read that end, and the
	// answer can be read here before the goroutine below has said it sent it.
	var wrote atomic.Bool
	go func() {
		err := write(&sandboxMessageWriter{ctx: cctx, conn: conn})
		if err == nil {
			wrote.Store(true)
			err = conn.Write(cctx, websocket.MessageBinary, []byte{sandboxKindStdin})
		}
		sent <- err
	}()
	end := make(chan error, 1)
	go func() { end <- readCopyEnd(cctx, conn, c.stderr, nil) }()
	select {
	case err := <-sent:
		if err != nil {
			if copyConnDead(err) {
				// The read side's error says more: the close's code and reason.
				if rerr := <-end; rerr != nil {
					return rerr
				}
				return lostCopyConnection(err)
			}
			return fmt.Errorf("the copy into the sandbox failed: %w", err)
		}
		return <-end
	case err := <-end:
		if err == nil && !wrote.Load() {
			err = errors.New("the sandbox ended the copy before it was all sent")
		}
		return err
	}
}

// copyConnectionLost is a copy that ended because its connection dropped before the sandbox answered the copy's
// exit: transient (a deploy's apiserver handover closes 1012, a gateway reload), so the seed starts the copy
// over. A refusal or a non-zero exit in the sandbox is a different error and is never retried.
type copyConnectionLost struct{ why error }

func (e *copyConnectionLost) Error() string { return e.why.Error() }
func (e *copyConnectionLost) Unwrap() error { return e.why }

// lostCopyConnection words a dropped copy connection for a person, keeping what the close said: a deploy's
// apiserver handover closes 1012 ("The apiserver is stopping: reattach"), which reads "the server restarted".
// A cancelled context is not a lost connection.
func lostCopyConnection(err error) error {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	var cerr websocket.CloseError
	if errors.As(err, &cerr) {
		reason := strings.TrimSpace(cerr.Reason)
		if cerr.Code == websocket.StatusServiceRestart {
			if reason == "" {
				reason = "the apiserver is stopping"
			}
			return &copyConnectionLost{fmt.Errorf("the server restarted during the copy (close %d: %s)", cerr.Code, reason)}
		}
		if reason != "" {
			return &copyConnectionLost{fmt.Errorf("the connection to the sandbox closed during the copy (close %d: %s)", cerr.Code, reason)}
		}
		return &copyConnectionLost{fmt.Errorf("the connection to the sandbox closed during the copy (close %d)", cerr.Code)}
	}
	return &copyConnectionLost{fmt.Errorf("connection to the sandbox lost during the copy: %w", err)}
}

// copyConnDead is whether a write's failure is the connection having dropped rather than the tar itself
// (a file that changed as it was read is the copy's own failure and is not retried).
func copyConnDead(err error) bool {
	var cerr websocket.CloseError
	return errors.As(err, &cerr) || errors.Is(err, net.ErrClosed) || errors.Is(err, io.EOF) ||
		errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, syscall.EPIPE) || errors.Is(err, syscall.ECONNRESET)
}

// sandboxMessageWriter writes stdin messages of at most 1 MiB.
type sandboxMessageWriter struct {
	ctx  context.Context
	conn *websocket.Conn
}

func (m *sandboxMessageWriter) Write(p []byte) (int, error) {
	written := 0
	for len(p) > 0 {
		n := min(len(p), 256<<10)
		if err := m.conn.Write(m.ctx, websocket.MessageBinary, append([]byte{sandboxKindStdin}, p[:n]...)); err != nil {
			return written, err
		}
		written += n
		p = p[n:]
	}
	return written, nil
}

// readCopyEnd reads a copy's socket to its end: stdout goes to out (a copy out's tar), stderr to errW, and the
// copy's exit or error ends it.
func readCopyEnd(ctx context.Context, conn *websocket.Conn, errW io.Writer, out io.Writer) error {
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return lostCopyConnection(err)
		}
		if len(data) == 0 {
			continue
		}
		switch data[0] {
		case sandboxKindStdout:
			if out != nil {
				if _, err := out.Write(data[1:]); err != nil {
					return err
				}
			}
		case sandboxKindStderr:
			_, _ = errW.Write(data[1:])
		case sandboxKindControl:
			var m sandboxCopyControl
			if json.Unmarshal(data[1:], &m) != nil {
				continue
			}
			switch m.Type {
			case "exit":
				if m.Code != nil && *m.Code != 0 {
					return fmt.Errorf("the copy failed in the sandbox (exit %d)", *m.Code)
				}
				return nil
			case "error":
				return errors.New(m.Message)
			}
		}
	}
}

// copyOutOfSandbox extracts the sandbox's path into the directory dir under rules.
func copyOutOfSandbox(ctx context.Context, c *sandboxExecClient, src, dir string, rules sandboxtar.Rules, limits sandboxtar.Limits) error {
	conn, err := c.dial(ctx, url.Values{"v": {sandboxExecProtocol}, "op": {"tar-out"}, "path": {src}}, nil)
	if err != nil {
		return errors.New(c.refusalMessage(ctx, err, false))
	}
	defer conn.CloseNow()
	pr, pw := io.Pipe()
	extracted := make(chan error, 1)
	go func() {
		err := sandboxtar.Extract(pr, dir, rules, limits)
		// Whatever the extraction did not read is drained, so the socket's reader never waits on it.
		pr.CloseWithError(errSandboxExtractDone)
		extracted <- err
	}()
	streamErr := readCopyEnd(ctx, conn, c.stderr, pw)
	pw.CloseWithError(streamErr)
	err = <-extracted
	if err != nil {
		return err
	}
	if streamErr != nil {
		return streamErr
	}
	return nil
}

var errSandboxExtractDone = errors.New("the extraction stopped reading")
