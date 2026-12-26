package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"io"
	"net"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/coder/websocket"
)

func androidID() string {
	var id [16]byte
	rand.Read(id[:])
	return hex.EncodeToString(id[:])
}

func cmdSandboxAndroid(action string, args []string, out, errW io.Writer) error {
	id, rest := peelLeadingID(args)
	if !sandboxIDPattern.MatchString(id) {
		return fmt.Errorf("orbit sandbox %s needs a sandbox ID", action)
	}
	fs := newCLIFlagSet("orbit sandbox " + action)
	var port int
	var path string
	if action == "adb" {
		fs.IntVar(&port, "port", 0, "local port")
	}
	if action == "screenshot" {
		fs.StringVar(&path, "out", "", "PNG destination")
	}
	if err := fs.Parse(rest); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	if flagWasSet(fs, "port") && (port < 1 || port > 65535) {
		return errors.New("port must be between 1 and 65535")
	}
	if action == "screenshot" && path == "" {
		return errors.New("screenshot needs --out PATH")
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	if action == "adb" {
		// Refused here, before any socket opens or adb is looked for (docs/windows-sandbox-design.md §8).
		if _, err := sandboxKindCheck(t, strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID")), id, "adb"); err != nil {
			return err
		}
	}
	c := newSandboxExecClient(t, id, nil, out, errW)
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()
	if action == "adb" {
		return serveAndroidADB(ctx, c, port)
	}
	q := url.Values{"op": {"emu-" + action}, "v": {"1"}}
	if action == "reset" {
		q.Set("id", androidID())
	}
	return retryAndroid(ctx, c, func(_ func()) (bool, error) { return captureOrReset(ctx, c, q, path) })
}

type deviceControl struct {
	Type        string
	ID          string
	Offset      *int64
	InputOffset *int64
	Code        json.RawMessage
	Message     string
}

func retryAndroid(ctx context.Context, c *sandboxExecClient, attempt func(connected func()) (bool, error)) error {
	var until time.Time
	for n := 0; ; n++ {
		again, err := attempt(func() { until = time.Time{}; n = 0 })
		if !again || ctx.Err() != nil {
			return err
		}
		if until.IsZero() {
			until = c.now().Add(c.window)
		}
		if !c.now().Before(until) {
			return fmt.Errorf("Android connection lost; in-flight work has unknown outcome: %w", err)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(c.backoff(n)):
		}
	}
}

func androidRetryable(err error) bool {
	var refusal *sandboxDialError
	if errors.As(err, &refusal) {
		return refusal.status == 503 || refusal.status == 502
	}
	switch websocket.CloseStatus(err) {
	case -1, 1006, 1011, 1012:
		return true
	}
	return false
}

func captureOrReset(ctx context.Context, c *sandboxExecClient, q url.Values, path string) (bool, error) {
	ws, err := c.dial(ctx, q, nil)
	if err != nil {
		return androidRetryable(err), err
	}
	defer ws.CloseNow()
	ws.SetReadLimit(1<<20 + 1)
	var file *os.File
	if path != "" {
		file, err = os.CreateTemp(filepath.Dir(path), ".orbit-screenshot-*")
		if err != nil {
			return false, err
		}
		defer os.Remove(file.Name())
		defer file.Close()
	}
	started := false
	var size int
	for {
		typ, b, err := ws.Read(ctx)
		if err != nil {
			return androidRetryable(err), err
		}
		if typ != websocket.MessageBinary || len(b) == 0 {
			return false, errors.New("invalid Android frame")
		}
		if b[0] == sandboxKindStdout && file != nil && started {
			size += len(b) - 1
			if size > 32<<20 {
				return false, errors.New("capture exceeds 32 MiB")
			}
			if _, err = file.Write(b[1:]); err != nil {
				return false, err
			}
			continue
		}
		var ctl deviceControl
		if b[0] != sandboxKindControl || json.Unmarshal(b[1:], &ctl) != nil {
			return false, errors.New("invalid Android control frame")
		}
		switch ctl.Type {
		case "error":
			return false, errors.New(ctl.Message)
		case "started":
			if started || ctl.ID != q.Get("id") {
				return false, errors.New("unexpected Android start")
			}
			started = true
		case "exit":
			if !started || string(ctl.Code) != "0" {
				return false, errors.New("Android operation failed")
			}
			if file == nil {
				return false, nil
			}
			if _, err = file.Seek(0, 0); err != nil {
				return false, err
			}
			cfg, err := png.DecodeConfig(file)
			if err != nil {
				return false, err
			}
			if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > (32<<20)/cfg.Height {
				return false, errors.New("invalid device display size")
			}
			if _, err = file.Seek(0, 0); err != nil {
				return false, err
			}
			if _, err = png.Decode(file); err != nil {
				return false, err
			}
			if err = file.Close(); err != nil {
				return false, err
			}
			if err = os.Rename(file.Name(), path); err == nil && ctl.Message != "" {
				fmt.Fprintln(c.stderr, ctl.Message) // a macOS desktop that may be incomplete in the picture
			}
			return false, err
		default:
			return false, errors.New("unexpected Android response")
		}
	}
}

func serveAndroidADB(ctx context.Context, c *sandboxExecClient, port int) error {
	adb, err := exec.LookPath("adb")
	if err != nil {
		return errors.New("install Android SDK platform-tools to use adb")
	}
	l, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		return err
	}
	defer l.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	serial := l.Addr().String()
	defer func() {
		clean, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = exec.CommandContext(clean, adb, "disconnect", serial).Run()
	}()
	acceptErr := make(chan error, 1)
	go func() {
		for {
			client, err := l.Accept()
			if err != nil {
				acceptErr <- err
				return
			}
			go func() {
				defer client.Close()
				if err := bridgeAndroid(ctx, c, client); err != nil && ctx.Err() == nil {
					fmt.Fprintln(c.stderr, err)
				}
			}()
		}
	}()
	setup, done := context.WithTimeout(ctx, 45*time.Second)
	defer done()
	if msg, err := exec.CommandContext(setup, adb, "connect", serial).CombinedOutput(); err != nil {
		return fmt.Errorf("adb connect: %w: %s", err, msg)
	}
	if msg, err := exec.CommandContext(setup, adb, "-s", serial, "get-state").CombinedOutput(); err != nil || strings.TrimSpace(string(msg)) != "device" {
		return fmt.Errorf("adb device %s is offline: %s", serial, msg)
	}
	fmt.Fprintln(c.stdout, serial)
	select {
	case <-ctx.Done():
		return nil
	case err := <-acceptErr:
		return err
	}
}

type androidChunk struct {
	data []byte
	err  error
}

func bridgeAndroid(ctx context.Context, c *sandboxExecClient, local net.Conn) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer context.AfterFunc(ctx, func() { local.Close() })()
	input := make(chan androidChunk)
	go func() {
		for {
			buf := make([]byte, 64<<10)
			n, err := local.Read(buf)
			select {
			case input <- androidChunk{buf[:n], err}:
			case <-ctx.Done():
				return
			}
			if err != nil {
				return
			}
		}
	}()
	id := androidID()
	var base, delivered int64
	var pending []byte
	var attached, eof bool
	return retryAndroid(ctx, c, func(connected func()) (bool, error) {
		q := url.Values{"v": {"1"}, "op": {"adb"}, "id": {id}}
		if attached {
			q.Set("resume", "1")
			q.Set("offset", strconv.FormatInt(delivered, 10))
		}
		peerCtx, endPeer := context.WithCancel(ctx)
		defer endPeer()
		heartbeat := time.AfterFunc(90*time.Second, endPeer)
		defer heartbeat.Stop()
		ws, err := c.dial(peerCtx, q, func() { heartbeat.Reset(90 * time.Second) })
		if err != nil {
			return androidRetryable(err), err
		}
		defer ws.CloseNow()
		ws.SetReadLimit(1<<20 + 1)
		typ, b, err := ws.Read(peerCtx)
		if err != nil {
			return androidRetryable(err), err
		}
		var start deviceControl
		if typ != websocket.MessageBinary || len(b) < 2 || b[0] != sandboxKindControl || json.Unmarshal(b[1:], &start) != nil {
			return false, errors.New("invalid ADB start")
		}
		if start.Type == "error" {
			return false, errors.New(start.Message)
		}
		if start.Type != "started" || start.ID != id || start.Offset == nil || *start.Offset != delivered || start.InputOffset == nil || *start.InputOffset < base || *start.InputOffset > base+int64(len(pending)) {
			return false, errors.New("ADB resume offset mismatch; in-flight work has unknown outcome")
		}
		connected()
		attached = true
		pending = pending[*start.InputOffset-base:]
		base = *start.InputOffset
		write := func(kind byte, data []byte) error {
			return ws.Write(peerCtx, websocket.MessageBinary, append([]byte{kind}, data...))
		}
		for at := 0; at < len(pending); at += 64 << 10 {
			if err := write(0, pending[at:min(at+64<<10, len(pending))]); err != nil {
				return androidRetryable(err), err
			}
		}
		if eof {
			if err := write(0, nil); err != nil {
				return androidRetryable(err), err
			}
		}
		incoming := make(chan androidChunk)
		peer, stop := context.WithCancel(peerCtx)
		defer stop()
		go func() {
			for {
				typ, b, err := ws.Read(peer)
				if typ != websocket.MessageBinary && err == nil {
					b = nil
				}
				select {
				case incoming <- androidChunk{b, err}:
				case <-peer.Done():
					return
				}
				if err != nil {
					return
				}
			}
		}()
		for {
			var read <-chan androidChunk
			if !eof && len(pending) <= (4<<20)-(64<<10) {
				read = input
			}
			select {
			case <-peerCtx.Done():
				return true, peerCtx.Err()
			case part := <-read:
				if len(part.data) > 0 {
					pending = append(pending, part.data...)
					if err := write(0, part.data); err != nil {
						return androidRetryable(err), err
					}
				}
				if part.err != nil {
					if !errors.Is(part.err, io.EOF) {
						return false, part.err
					}
					eof = true
					if err := write(0, nil); err != nil {
						return androidRetryable(err), err
					}
				}
			case part := <-incoming:
				if part.err != nil {
					return androidRetryable(part.err), part.err
				}
				b := part.data
				if len(b) == 0 {
					return false, errors.New("empty ADB frame")
				}
				if b[0] == sandboxKindStdout {
					n, err := local.Write(b[1:])
					delivered += int64(n)
					if err != nil {
						return false, err
					}
					ack, _ := json.Marshal(map[string]any{"type": "ack", "offset": delivered})
					if err := write(sandboxKindControl, ack); err != nil {
						return androidRetryable(err), err
					}
					continue
				}
				var ctl deviceControl
				if b[0] != sandboxKindControl || json.Unmarshal(b[1:], &ctl) != nil {
					return false, errors.New("invalid ADB control")
				}
				switch ctl.Type {
				case "error":
					return false, errors.New(ctl.Message)
				case "exit":
					if string(ctl.Code) != "0" {
						return false, errors.New("ADB connection failed")
					}
					return false, nil
				case "ack":
					if ctl.Offset == nil || *ctl.Offset < base || *ctl.Offset > base+int64(len(pending)) {
						return false, errors.New("invalid ADB input acknowledgement")
					}
					pending = pending[*ctl.Offset-base:]
					base = *ctl.Offset
				default:
					return false, errors.New("unexpected ADB control")
				}
			}
		}
	})
}
