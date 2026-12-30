package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"net/url"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/coder/websocket"
	"orbit/mountfs"
)

const sandboxKindMount = 4

// A control message ending a mount is different from the loss of its relay. unapplied is the list a
// write-behind daemon left of the changes it had not applied (plan W3): nil when none came with the
// end, empty when it applied them all.
type mountEnd struct {
	reason, message string
	unapplied       []mountfs.UnappliedEntry
}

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

// Mount errors can contain peer text, filesystem paths, or commands. Log only
// locally assigned codes and error classes.
func mountErrorClass(err error) string {
	var dial *sandboxDialError
	var end *mountEnd
	var protocol *mountfs.ProtocolError
	var refused *directRefused
	var errno syscall.Errno
	var timeout net.Error
	switch {
	case errors.As(err, &dial):
		switch dial.code {
		case "SANDBOX_MOUNT_DIRECT_OFF", "SANDBOX_MOUNT_DIRECT_UNAVAILABLE", "SANDBOX_MOUNT_ENDED":
			return fmt.Sprintf("HTTP %d %s", dial.status, dial.code)
		}
		return fmt.Sprintf("HTTP %d", dial.status)
	case errors.As(err, &refused):
		if refused.code == "SANDBOX_MOUNT_DIRECT_UNSUPPORTED" {
			return refused.code
		}
		return "direct grant error"
	case errors.As(err, &end):
		switch end.reason {
		case "closed", "lost", "timeout", "ended", "protocol", "unmounted", "superseded", "SANDBOX_STOPPED":
			return end.reason
		default:
			return "relay ended"
		}
	case errors.As(err, &protocol):
		// ProtocolError.Code is assigned by the local decoder. Its Text
		// can include a component supplied by the peer.
		return "protocol " + protocol.Code
	case websocket.CloseStatus(err) != -1:
		return fmt.Sprintf("WebSocket close %d", websocket.CloseStatus(err))
	case errors.Is(err, context.Canceled):
		return "canceled"
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &timeout) && timeout.Timeout():
		return "timeout"
	case errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF):
		return "EOF"
	case errors.As(err, &errno):
		return errno.Error()
	default:
		return fmt.Sprintf("%T", err)
	}
}

// The file server's other log arguments are counters, timings and mount IDs.
func mountLogf(format string, args ...any) {
	for i, arg := range args {
		if err, ok := arg.(error); ok {
			args[i] = mountErrorClass(err)
		}
	}
	logln(fmt.Sprintf(format, args...))
}

type mountLink struct {
	ctx      context.Context
	conn     *websocket.Conn
	features func(features []string) // the daemon's additions to contract v1, from `mounted` or `attached`
	mounted  func()
	offered  func() // the apiserver offered the direct path (plan §6.13), in `mounted` or `attached`
	mu       sync.Mutex
	failure  error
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
				Direct                      bool
				Unapplied                   []mountfs.UnappliedEntry
			}
			if json.Unmarshal(p[1:], &c) != nil {
				return nil, l.remember(&mountEnd{reason: "protocol", message: "The mount relay sent an invalid control message."})
			}
			switch c.Type {
			case "mounted", "attached":
				// `attached` is a reattach's (ctl mount-attach): what `mounted` says, which a mount whose
				// first relay was lost during the tree load never heard. The handshake, not it, is ready.
				if c.Direct && l.offered != nil {
					l.offered()
				}
				l.features(c.Features)
				if c.Type == "mounted" {
					l.mounted()
				}
			case "end":
				return nil, l.remember(&mountEnd{reason: c.Reason, message: c.Message, unapplied: c.Unapplied})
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
func (l *mountLink) report(report mountReport) error {
	p, _ := json.Marshal(report)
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

// mountReattachLimit is the runner's L: tests that cut a link shorten it.
var mountReattachLimit = mountfs.ReattachLimit

// The deadline includes time in an HTTP upgrade and in HELLO/PROVE. A new
// connection alone never resets L. Only a completed handshake does.
func retryMount(ctx context.Context, now func() time.Time, wait func(context.Context, time.Duration) error, jitter func(time.Duration) time.Duration, attach func(context.Context) error) error {
	start := now()
	delay := 100 * time.Millisecond
	for {
		left := mountReattachLimit - now().Sub(start)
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
		left = mountReattachLimit - now().Sub(start)
		if err := wait(ctx, min(max(left, 0), jitter(delay))); err != nil {
			return err
		}
		delay = min(2*delay, time.Second)
	}
}

type mountClient struct {
	exec           *sandboxExecClient
	server         *mountfs.Server
	id, mode       string
	ready          chan struct{}
	readyOnce      sync.Once
	key            [32]byte // K and the mount id: the direct path's TLS keys come from them (contract §11)
	mountID        [16]byte
	offered        atomic.Bool
	previewReports bool
	reportInfo     atomic.Pointer[mountReportInfo]
	reportNow      chan struct{}
	// directDial opens the TCP connection of the direct path; nil is a net.Dialer. Tests replace it.
	directDial func(ctx context.Context, addr string) (net.Conn, error)
}

// mountTransport is the link that carries the mount's stream now: the relay's or the direct one.
type mountTransport interface {
	lostError() error
	report(mountReport) error
}

type mountReport struct {
	Type       string `json:"type"`
	Unwatched  int    `json:"unwatched"`
	Standing   *bool  `json:"standing,omitempty"`
	FilesForMs *int64 `json:"filesForMs,omitempty"`
	WaitSince  string `json:"waitSince,omitempty"`
}

type mountReportInfo struct {
	standing  bool
	waitSince string
}

// Only run writes to the current control socket. A promotion or another heartbeat
// asking for the files schedules a fresh report on whichever socket is current.
func (c *mountClient) requestReport(standing bool, waitSince string) {
	if !c.previewReports {
		return
	}
	c.reportInfo.Store(&mountReportInfo{standing: standing, waitSince: waitSince})
	select {
	case c.reportNow <- struct{}{}:
	default:
	}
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
	l := &mountLink{ctx: ctx, conn: ws, features: c.server.PeerFeatures, mounted: func() {
		c.readyOnce.Do(func() { close(c.ready) })
	}, offered: func() { c.offered.Store(true) }}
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
		l.mounted()
	}
	return l, lost, err
}

func (c *mountClient) run(ctx context.Context) error {
	link, lost, err := c.connect(ctx, ctx, false)
	if err != nil && (link == nil || !mountRetryable(err)) {
		return err
	}
	tree := c.server.TreeDone()
	ready := c.ready
	var filesSince time.Time
	// Refresh the unwatched count as directories appear and disappear.
	reports := time.NewTicker(time.Second)
	defer reports.Stop()
	lastReport := -1
	var lastInfo *mountReportInfo
	var cur mountTransport = link
	// The direct path (plan §6.13), once the tree is in and the apiserver offered it: directLoop
	// offers streams and new control sockets; only this loop attaches, claims and falls back.
	var direct, lastDirect *directStream
	var streams chan *directStream
	var regrants chan *directRegrant
	dctx, stopDirect := context.WithCancel(ctx)
	defer stopDirect()
	for {
		if err == nil {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-c.server.Done():
				reason, why := c.server.Ended()
				end := &mountEnd{reason: "ended", message: why}
				if reason == mountfs.EndUnmount {
					end.reason = "unmounted"
				}
				if c.server.WriteBehind() {
					// ctl's `end`, after the daemon's END, carries the list of the changes the daemon had
					// not applied: the stream goes once the reader has it, or after 2 s (Server.end).
					select {
					case <-lost:
					case <-ctx.Done():
					}
					var said *mountEnd
					if errors.As(cur.lostError(), &said) {
						end.unapplied = said.unapplied
					}
				}
				return end
			case <-tree:
				tree = nil
			case <-ready:
				ready = nil
			case <-c.reportNow:
			case <-reports.C:
			case ds := <-streams:
				// Going direct is a reattach: the server detaches the relay's link once the
				// handshake has passed, and resends what the daemon has not applied.
				l, e := c.server.Attach(ds.link)
				if e == nil {
					direct, lastDirect, cur, lost, lastReport = ds, ds, ds, l, -1
					ds.claim()
				}
				ds.result <- e
			case r := <-regrants:
				if r.stream == direct && direct != nil {
					direct.setControl(r.ctl)
					direct.claim()
					lastReport = -1
					r.taken <- true
				} else {
					r.ctl.close()
					r.taken <- false
				}
			case <-lost:
				if direct != nil {
					close(direct.lost) // directLoop stops claiming before the relay is asked
					direct = nil
				}
				err = cur.lostError()
				if err == nil {
					err = io.ErrUnexpectedEOF
				}
			}
			if err == nil {
				if tree == nil && ready == nil {
					if filesSince.IsZero() {
						filesSince = time.Now()
					}
					if streams == nil && c.offered.Load() {
						streams, regrants = make(chan *directStream), make(chan *directRegrant)
						go c.directLoop(dctx, streams, regrants)
					}
					n, _, _ := c.server.Unwatched()
					info := c.reportInfo.Load()
					if n != lastReport || info != lastInfo {
						report := mountReport{Type: "mount-report", Unwatched: n}
						if c.previewReports {
							if info == nil {
								continue // the service has not committed the standing state yet
							}
							age := time.Since(filesSince).Milliseconds()
							report.Standing, report.FilesForMs, report.WaitSince = &info.standing, &age, info.waitSince
						}
						if cur.report(report) == nil {
							lastReport, lastInfo = n, info
						}
					}
				}
				continue
			}
		}
		if lastDirect != nil {
			// The direct stream's control socket may have said why it went: the sandbox stopped, or the
			// mount was unmounted.
			if end := lastDirect.ended(); end != nil {
				return end
			}
		}
		if !mountRetryable(err) {
			return err
		}
		cause, since := mountErrorClass(err), time.Now()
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
			if lastDirect != nil {
				if end := lastDirect.ended(); end != nil {
					return end
				}
			}
			mountLogf("[mount] %s: the stream was lost (%s); relay reattach ended after %s: %v", c.id, cause,
				time.Since(since).Round(time.Millisecond), err)
			return err
		}
		mountLogf("[mount] %s: the stream was lost (%s); attached again through the relay after %s", c.id, cause,
			time.Since(since).Round(time.Millisecond))
		cur = link
	}
}
func newMountClient(c *sandboxExecClient, s *mountfs.Server, cfg mountfs.Config) *mountClient {
	mode := "read-write"
	if cfg.ReadOnly {
		mode = "read-only"
	}
	return &mountClient{exec: c, server: s, id: hex.EncodeToString(cfg.MountID[:]), mode: mode, ready: make(chan struct{}),
		key: cfg.K, mountID: cfg.MountID, reportNow: make(chan struct{}, 1)}
}

// Any session or the owner can unmount. Cleanup and recovery always name their
// own mount id so a late teardown cannot end its replacement. The entries are the list a
// write-behind daemon left of the changes it had not applied: nil when ctl had none to give.
func unmountSandbox(ctx context.Context, c *sandboxExecClient, id string) (string, []mountfs.UnappliedEntry, error) {
	q := url.Values{"v": {sandboxExecProtocol}, "op": {"unmount"}}
	if id != "" {
		q.Set("id", id)
	}
	conn, err := c.dial(ctx, q, nil)
	if err != nil {
		return "", nil, err
	}
	defer conn.CloseNow()
	for {
		typ, p, err := conn.Read(ctx)
		if err != nil {
			return "", nil, err
		}
		if typ != websocket.MessageBinary || len(p) < 2 || p[0] != sandboxKindControl {
			continue
		}
		var ctl struct {
			Type, ID, Message string
			Unapplied         []mountfs.UnappliedEntry
		}
		if err := json.Unmarshal(p[1:], &ctl); err != nil {
			return "", nil, err
		}
		switch ctl.Type {
		case "unmounted":
			return ctl.ID, ctl.Unapplied, nil
		case "error":
			return "", nil, fmt.Errorf("unmount: %s", ctl.Message)
		}
	}
}
