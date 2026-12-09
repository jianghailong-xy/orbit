package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/url"
	"sync"
	"time"

	"github.com/coder/websocket"
	"orbit/mountfs"
)

const sandboxKindMount = 4

// A control message ending a mount is different from the loss of its relay.
type mountEnd struct{ reason, message string }

func (e *mountEnd) Error() string {
	if e.message != "" {
		return e.message
	}
	return "The mount ended (" + e.reason + ")."
}
func requestedMountEnd(err error) bool {
	var end *mountEnd
	return errors.As(err, &end) && (end.reason == "unmounted" || end.reason == "superseded" || end.reason == "SANDBOX_STOPPED")
}

type mountLink struct {
	ctx     context.Context
	conn    *websocket.Conn
	mounted func(features []string)
	mu      sync.Mutex
	failure error
}

func (l *mountLink) ReadFragment() ([]byte, error) {
	var diagnostic string
	for {
		typ, p, err := l.conn.Read(l.ctx)
		if err != nil {
			if websocket.CloseStatus(err) == websocket.StatusNormalClosure {
				err = &mountEnd{reason: "closed", message: diagnostic}
			}
			return nil, l.remember(err)
		}
		if typ != websocket.MessageBinary || len(p) == 0 {
			return nil, l.remember(&mountEnd{reason: "protocol", message: "The mount relay sent an invalid WebSocket message."})
		}
		switch p[0] {
		case sandboxKindMount:
			return p[1:], nil
		case sandboxKindControl:
			var c struct {
				Type, Reason, Message, Code string
				Features                    []string
			}
			if json.Unmarshal(p[1:], &c) != nil {
				return nil, l.remember(&mountEnd{reason: "protocol", message: "The mount relay sent an invalid control message."})
			}
			switch c.Type {
			case "mounted":
				l.mounted(c.Features)
			case "end":
				return nil, l.remember(&mountEnd{reason: c.Reason, message: c.Message})
			case "error":
				diagnostic = c.Message // A 1011 on attach retries even after an error.
			}
		default:
			return nil, l.remember(&mountEnd{reason: "protocol", message: "The mount relay sent a non-mount frame."})
		}
	}
}
func (l *mountLink) remember(err error) error {
	l.mu.Lock()
	if l.failure == nil {
		l.failure = err
	}
	l.mu.Unlock()
	return err
}
func (l *mountLink) lostError() error { l.mu.Lock(); defer l.mu.Unlock(); return l.failure }
func (l *mountLink) WriteFragment(p []byte) error {
	return l.conn.Write(l.ctx, websocket.MessageBinary, append([]byte{sandboxKindMount}, p...))
}
func (l *mountLink) Close() error { return l.conn.CloseNow() }
func (l *mountLink) report(unwatched int) error {
	p, _ := json.Marshal(map[string]any{"type": "mount-report", "unwatched": unwatched})
	ctx, cancel := context.WithTimeout(l.ctx, time.Second)
	defer cancel()
	return l.conn.Write(ctx, websocket.MessageBinary, append([]byte{sandboxKindControl}, p...))
}

func mountRetryable(err error) bool {
	var httpErr *sandboxDialError
	if errors.As(err, &httpErr) {
		return httpErr.status == 408 || httpErr.status == 429 || httpErr.status >= 500 && httpErr.status < 600
	}
	var end *mountEnd
	var protocol *mountfs.ProtocolError
	return !errors.As(err, &end) && !errors.As(err, &protocol) && !errors.Is(err, mountfs.ErrEnded)
}
func waitMount(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// The deadline includes time in an HTTP upgrade and in HELLO/PROVE. A new
// connection alone never resets L. Only a completed handshake does.
func retryMount(ctx context.Context, now func() time.Time, wait func(context.Context, time.Duration) error, jitter func(time.Duration) time.Duration, attach func(context.Context) error) error {
	start := now()
	delay := 100 * time.Millisecond
	for {
		left := mountfs.ReattachLimit - now().Sub(start)
		if left <= 0 {
			return &mountEnd{reason: "timeout", message: "The mount could not reattach within 60 s."}
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		attempt, cancel := context.WithTimeout(ctx, left)
		err := attach(attempt)
		cancel()
		if err == nil || !mountRetryable(err) {
			return err
		}
		left = mountfs.ReattachLimit - now().Sub(start)
		if err := wait(ctx, min(max(left, 0), jitter(delay))); err != nil {
			return err
		}
		delay = min(2*delay, time.Second)
	}
}

type mountClient struct {
	exec      *sandboxExecClient
	server    *mountfs.Server
	id, mode  string
	ready     chan struct{}
	readyOnce sync.Once
}

func (c *mountClient) connect(ctx, attempt context.Context, reattach bool) (*mountLink, <-chan struct{}, error) {
	op := "mount"
	q := url.Values{"v": {sandboxExecProtocol}, "id": {c.id}}
	if reattach {
		op = "mount-attach"
	} else {
		q.Set("mode", c.mode)
	}
	q.Set("op", op)
	ws, err := c.exec.dial(attempt, q, nil)
	if err != nil {
		return nil, nil, err
	}
	ws.SetReadLimit(mountfs.MaxFragmentData + 2)
	l := &mountLink{ctx: ctx, conn: ws, mounted: func(features []string) {
		c.server.PeerFeatures(features)
		c.readyOnce.Do(func() { close(c.ready) })
	}}
	stop := context.AfterFunc(attempt, func() { l.Close() })
	var lost <-chan struct{}
	if reattach {
		lost, err = c.server.Attach(l)
	} else {
		lost, err = c.server.Open(l)
	}
	if !stop() && err == nil {
		err = attempt.Err()
	}
	if err != nil {
		l.Close()
	} else if reattach {
		// ctl mount-attach sends no `mounted`, and ctl mount's can be lost with its relay. The handshake
		// reached the daemon that holds K, which ctl leaves running only once its mount and binds are in place.
		l.mounted(nil)
	}
	return l, lost, err
}

func (c *mountClient) run(ctx context.Context) error {
	link, lost, err := c.connect(ctx, ctx, false)
	if err != nil && (link == nil || !mountRetryable(err)) {
		return err
	}
	tree := c.server.TreeDone()
	// Refresh the unwatched count as directories appear and disappear.
	reports := time.NewTicker(time.Second)
	defer reports.Stop()
	lastReport := -1
	for {
		if err == nil {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-c.server.Done():
				reason, why := c.server.Ended()
				if reason == mountfs.EndUnmount {
					return &mountEnd{"unmounted", why}
				}
				return &mountEnd{"ended", why}
			case <-tree:
				tree = nil
			case <-reports.C:
			case <-lost:
				err = link.lostError()
				if err == nil {
					err = io.ErrUnexpectedEOF
				}
			}
			if err == nil {
				if tree == nil {
					n, _, _ := c.server.Unwatched()
					if n != lastReport {
						if link.report(n) == nil {
							lastReport = n
						}
					}
				}
				continue
			}
		}
		if !mountRetryable(err) {
			return err
		}
		err = retryMount(ctx, time.Now, waitMount, func(d time.Duration) time.Duration {
			return min(time.Second, time.Duration(float64(d)*(0.8+rand.Float64()*0.4)))
		}, func(attempt context.Context) error {
			select {
			case <-c.server.Done():
				return mountfs.ErrEnded
			default:
			}
			var e error
			link, lost, e = c.connect(ctx, attempt, true)
			if e == nil {
				lastReport = -1
			}
			return e
		})
		if err != nil {
			return err
		}
	}
}
func newMountClient(c *sandboxExecClient, s *mountfs.Server, cfg mountfs.Config) *mountClient {
	mode := "read-write"
	if cfg.ReadOnly {
		mode = "read-only"
	}
	return &mountClient{exec: c, server: s, id: hex.EncodeToString(cfg.MountID[:]), mode: mode, ready: make(chan struct{})}
}

// Any session or the owner can unmount. Cleanup and recovery always name their
// own mount id so a late teardown cannot end its replacement.
func unmountSandbox(ctx context.Context, c *sandboxExecClient, id string) (string, error) {
	q := url.Values{"v": {sandboxExecProtocol}, "op": {"unmount"}}
	if id != "" {
		q.Set("id", id)
	}
	conn, err := c.dial(ctx, q, nil)
	if err != nil {
		return "", err
	}
	defer conn.CloseNow()
	for {
		typ, p, err := conn.Read(ctx)
		if err != nil {
			return "", err
		}
		if typ != websocket.MessageBinary || len(p) < 2 || p[0] != sandboxKindControl {
			continue
		}
		var ctl struct{ Type, ID, Message string }
		if err := json.Unmarshal(p[1:], &ctl); err != nil {
			return "", err
		}
		switch ctl.Type {
		case "unmounted":
			return ctl.ID, nil
		case "error":
			return "", fmt.Errorf("unmount: %s", ctl.Message)
		}
	}
}
