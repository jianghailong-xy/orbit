package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"regexp"
	"runtime"
	"strings"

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
	if !strings.HasPrefix(remotePath, "/") {
		return fmt.Errorf("%q: a path in the sandbox is absolute, as in %s:/work", remotePath, id)
	}
	t, err := cliTransport()
	if err != nil {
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
	go func() {
		err := write(&sandboxMessageWriter{ctx: cctx, conn: conn})
		if err == nil {
			err = conn.Write(cctx, websocket.MessageBinary, []byte{sandboxKindStdin})
		}
		sent <- err
	}()
	end := make(chan error, 1)
	go func() { end <- readCopyEnd(cctx, conn, c.stderr, nil) }()
	select {
	case err := <-sent:
		if err != nil {
			return fmt.Errorf("the copy into the sandbox failed: %w", err)
		}
		return <-end
	case err := <-end:
		if err == nil {
			err = errors.New("the sandbox ended the copy before it was all sent")
		}
		return err
	}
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
			return errors.New("connection to the sandbox lost during the copy")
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
