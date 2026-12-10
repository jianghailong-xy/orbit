package main

import (
	"context"
	"crypto/ed25519"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"sync"
	"time"

	"github.com/coder/websocket"
	"orbit/mountfs"
)

// The direct path (plan §6.13): a Cloud runner carries its mount's stream over TLS straight to the
// sandbox's daemon, and keeps the relay as its fallback. Going direct is a reattach on another
// transport and so is falling back, so the file server's id table, floor and resends carry every
// request across both (§6.4, §6.5). The apiserver grants the path (op=mount-direct) and, while the
// stream is direct, that grant's socket holds the mount's row.
//
// Who does what: directLoop (one goroutine) asks for grants and dials; the run loop alone attaches a
// stream, claims the row with it and falls back. A claim waits for the apiserver's answer before the
// run loop does anything else, so a claim is never processed after a later relay attach.

// directFirstWait is the wait before trying again after a failure or a loss. Tests shorten it; the
// direct-path lab (sandbox_mount_lab_test.go) puts directRetryWait back.
var directFirstWait = directRetryWait

const (
	directRetryWait  = 10 * time.Second
	directDialBudget = 5 * time.Second // the new NetworkPolicy reaches the node meanwhile (0.17-1.7 s measured)
	directDialEvery  = 200 * time.Millisecond
	directMaxWait    = 5 * time.Minute
	directSteady     = 10 * time.Minute // a direct stream that lasted this long resets the wait
	directMaxTries   = 3                // attempts in a row that never reached ACCEPT
	directHandoff    = 2 * time.Second  // a run loop busy reattaching gets no stale connection
	directClaimWait  = 5 * time.Second
)

// directControl is a granted op=mount-direct socket: kind 3 only, never a mount message.
type directControl struct {
	conn *websocket.Conn
	wmu  sync.Mutex
	held chan struct{} // the apiserver's answer to a claim: the row is this socket's
	done chan struct{} // closed when the socket is gone
	mu   sync.Mutex
	end  *mountEnd // what the apiserver said ended the mount or this socket's hold, if it did
}

func (g *directControl) read(ctx context.Context) {
	defer close(g.done)
	for {
		typ, p, err := g.conn.Read(ctx)
		if err != nil {
			return
		}
		if typ != websocket.MessageBinary || len(p) < 2 || p[0] != sandboxKindControl {
			continue
		}
		var c struct{ Type, Reason, Message string }
		if json.Unmarshal(p[1:], &c) != nil {
			continue
		}
		switch c.Type {
		case "direct-held":
			select {
			case g.held <- struct{}{}:
			default:
			}
		case "end":
			g.mu.Lock()
			g.end = &mountEnd{reason: c.Reason, message: c.Message}
			g.mu.Unlock()
		}
	}
}

func (g *directControl) send(v any) error {
	p, _ := json.Marshal(v)
	g.wmu.Lock()
	defer g.wmu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	return g.conn.Write(ctx, websocket.MessageBinary, append([]byte{sandboxKindControl}, p...))
}

// claim asks the apiserver to hold the mount's row with this socket, and waits for its answer.
func (g *directControl) claim() error {
	if err := g.send(map[string]string{"type": "direct-attached"}); err != nil {
		return err
	}
	t := time.NewTimer(directClaimWait)
	defer t.Stop()
	select {
	case <-g.held:
		return nil
	case <-g.done:
		return errors.New("the apiserver did not let the direct path hold the mount")
	case <-t.C:
		return errors.New("the apiserver did not answer the direct path's claim")
	}
}

// ended is the end the apiserver said on this socket, unless it was only that a newer attach took
// the mount's row: that one is this runner's own fallback.
func (g *directControl) ended() *mountEnd {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.end == nil || g.end.reason == "superseded" {
		return nil
	}
	return g.end
}

func (g *directControl) close() { g.conn.CloseNow() }

// directRefused is a grant the apiserver refused in its own words.
type directRefused struct{ code, message string }

func (e *directRefused) Error() string { return e.message }

// directFinal is a grant refusal no later attempt changes: the path is off, unavailable for this
// runner or this sandbox's image (an error with a code), or the mount or sandbox is gone.
func directFinal(err error) bool {
	var refused *directRefused
	var end *mountEnd
	var dial *sandboxDialError
	switch {
	case errors.As(err, &refused), errors.As(err, &end):
		return true
	case errors.As(err, &dial):
		return dial.status >= 400 && dial.status < 500 && dial.status != 408 && dial.status != 429
	}
	return false
}

// grant opens op=mount-direct and reads the apiserver's answer: the daemon's address, or why not.
// attempt bounds the asking; the granted socket lives until ctx ends.
func (c *mountClient) grant(ctx, attempt context.Context) (*directControl, string, error) {
	q := url.Values{"v": {sandboxExecProtocol}, "op": {"mount-direct"}, "id": {c.id}}
	ws, err := c.exec.dial(attempt, q, nil)
	if err != nil {
		return nil, "", err
	}
	ws.SetReadLimit(1 << 16)
	rctx, cancel := context.WithTimeout(attempt, 30*time.Second)
	defer cancel()
	for {
		typ, p, err := ws.Read(rctx)
		if err != nil {
			ws.CloseNow()
			return nil, "", err
		}
		if typ != websocket.MessageBinary || len(p) < 2 || p[0] != sandboxKindControl {
			continue
		}
		var a struct {
			Type, Address, Code, Message, Reason string
			Port                                 int
		}
		if json.Unmarshal(p[1:], &a) != nil {
			continue
		}
		switch a.Type {
		case "direct":
			ip := net.ParseIP(a.Address)
			if ip == nil || a.Port <= 0 || a.Port > 65535 {
				ws.CloseNow()
				return nil, "", &directRefused{code: "BAD_GRANT", message: fmt.Sprintf("The apiserver granted an invalid address %q:%d.", a.Address, a.Port)}
			}
			g := &directControl{conn: ws, held: make(chan struct{}, 1), done: make(chan struct{})}
			go g.read(ctx)
			return g, net.JoinHostPort(ip.String(), strconv.Itoa(a.Port)), nil
		case "error":
			ws.CloseNow()
			if a.Code == "" {
				// The apiserver failed to ask the daemon, or to record a claim: an ordinary failed attempt.
				return nil, "", errors.New(a.Message)
			}
			return nil, "", &directRefused{code: a.Code, message: a.Message}
		case "end":
			ws.CloseNow()
			return nil, "", &mountEnd{reason: a.Reason, message: a.Message}
		}
	}
}

// dialDirect connects to the daemon and finishes TLS, retrying while the NetworkPolicy reaches the
// node. A daemon that cannot show the mount's key fails here, before any mount message: it is a
// failed attempt, never one of the mount's bad proofs.
func (c *mountClient) dialDirect(ctx context.Context, addr string, cfg *tls.Config) (net.Conn, error) {
	dial := c.directDial
	if dial == nil {
		d := &net.Dialer{Timeout: time.Second, KeepAliveConfig: net.KeepAliveConfig{Enable: true, Idle: 2 * time.Second, Interval: time.Second, Count: 3},
			Control: directSocketOptions}
		dial = func(ctx context.Context, addr string) (net.Conn, error) { return d.DialContext(ctx, "tcp", addr) }
	}
	dctx, cancel := context.WithTimeout(ctx, directDialBudget)
	defer cancel()
	var raw net.Conn
	for {
		var err error
		if raw, err = dial(dctx, addr); err == nil {
			break
		}
		if waitMount(dctx, directDialEvery) != nil {
			return nil, fmt.Errorf("the sandbox's direct port did not answer within %s: %w", directDialBudget, err)
		}
	}
	conn := tls.Client(raw, cfg)
	if err := conn.HandshakeContext(dctx); err != nil {
		raw.Close()
		return nil, err
	}
	return conn, nil
}

// directStream is a direct connection on offer to the run loop, and, once attached, the mount's stream.
type directStream struct {
	link   *mountfs.DirectLink
	result chan error    // the run loop's answer to the offer: the attach's error
	lost   chan struct{} // closed by the run loop once the stream no longer carries the mount
	mu     sync.Mutex
	ctl    *directControl // the socket that holds, or is to hold, the mount's row
}

func (d *directStream) control() *directControl {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.ctl
}

func (d *directStream) setControl(g *directControl) {
	d.mu.Lock()
	old := d.ctl
	d.ctl = g
	d.mu.Unlock()
	if old != nil && old != g {
		old.close()
	}
}

// claim holds the mount's row with the stream's control socket. A refused or unanswered claim
// closes it: directLoop then asks for another grant, and the run loop claims again.
func (d *directStream) claim() {
	if g := d.control(); g != nil && g.claim() != nil {
		g.close()
	}
}

func (d *directStream) lostError() error { return nil }

func (d *directStream) report(unwatched int) error {
	g := d.control()
	if g == nil {
		return errors.New("the direct path has no control socket")
	}
	return g.send(map[string]any{"type": "mount-report", "unwatched": unwatched})
}

// ended is what the stream's control socket said ended the mount, if it said so.
func (d *directStream) ended() *mountEnd {
	if g := d.control(); g != nil {
		return g.ended()
	}
	return nil
}

// directRegrant is a new control socket for the stream on direct now, whose old one was lost.
type directRegrant struct {
	stream *directStream
	ctl    *directControl
	taken  chan bool
}

// directLoop asks for the direct path and offers each connection to the run loop; while one carries
// the mount, it keeps a control socket granted for it. It returns when ctx ends, when a grant is
// refused for good, or after directMaxTries attempts in a row that never reached ACCEPT.
func (c *mountClient) directLoop(ctx context.Context, streams chan<- *directStream, regrants chan<- *directRegrant) {
	daemon, runner := mountfs.DirectKeys(c.key[:], c.mountID[:])
	cfg, err := mountfs.DirectTLS(runner, daemon.Public().(ed25519.PublicKey))
	if err != nil {
		logln("[mount] the direct path is not used: " + err.Error())
		return
	}
	var wait time.Duration
	backoff := func() {
		if wait == 0 {
			wait = directFirstWait
		} else {
			wait = min(2*wait, directMaxWait)
		}
	}
	failures := 0
	fail := func(why error) bool {
		failures++
		logln(fmt.Sprintf("[mount] %s: the direct path failed (%d of %d): %v", c.id, failures, directMaxTries, why))
		backoff()
		return failures < directMaxTries
	}
	for {
		if wait > 0 && waitMount(ctx, wait) != nil {
			return
		}
		g, addr, err := c.grant(ctx, ctx)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			if directFinal(err) {
				logln(fmt.Sprintf("[mount] %s: the direct path is not granted: %v", c.id, err))
				return
			}
			if !fail(err) {
				return
			}
			continue
		}
		conn, err := c.dialDirect(ctx, addr, cfg)
		if err != nil {
			g.close()
			if ctx.Err() != nil || !fail(err) {
				return
			}
			continue
		}
		ds := &directStream{link: mountfs.NewDirectLink(conn), result: make(chan error, 1), lost: make(chan struct{}), ctl: g}
		t := time.NewTimer(directHandoff)
		select {
		case streams <- ds:
			t.Stop()
		case <-t.C: // the run loop is reattaching: try again later, not a failure
			ds.link.Close()
			g.close()
			backoff()
			continue
		case <-ctx.Done():
			t.Stop()
			ds.link.Close()
			g.close()
			return
		}
		if err := <-ds.result; err != nil {
			ds.link.Close()
			g.close()
			if ctx.Err() != nil || errors.Is(err, mountfs.ErrEnded) || !fail(err) {
				return
			}
			continue
		}
		failures = 0
		since := time.Now()
		logln(fmt.Sprintf("[mount] %s: the stream is direct (%s)", c.id, addr))
		c.holdDirect(ctx, ds, regrants)
		if ctx.Err() != nil {
			return
		}
		if time.Since(since) >= directSteady {
			wait = 0
		}
		backoff()
		logln(fmt.Sprintf("[mount] %s: the direct stream was lost after %s; trying it again in %s", c.id, time.Since(since).Round(time.Millisecond), wait))
	}
}

// holdDirect keeps a granted control socket for the stream until the run loop gives the stream up:
// a socket lost under a direct stream (an apiserver deploy) does not touch the stream, and a new
// grant is offered to the run loop to claim the row again.
func (c *mountClient) holdDirect(ctx context.Context, ds *directStream, regrants chan<- *directRegrant) {
	defer func() {
		if g := ds.control(); g != nil {
			g.close()
		}
	}()
	for {
		g := ds.control()
		since := time.Now()
		select {
		case <-ds.lost:
			return
		case <-ctx.Done():
			return
		case <-g.done:
		}
		if g.ended() != nil {
			// The mount is over: the stream ends with it.
			select {
			case <-ds.lost:
			case <-ctx.Done():
			}
			return
		}
		if time.Since(since) < directClaimWait && waitMount(ctx, time.Second) != nil {
			return // a socket refused at once is not asked for again in a hot loop
		}
		err := retryMount(ctx, time.Now, waitMount, func(d time.Duration) time.Duration { return d }, func(attempt context.Context) error {
			select {
			case <-ds.lost:
				return mountfs.ErrEnded
			default:
			}
			ng, _, err := c.grant(ctx, attempt)
			if err != nil {
				if directFinal(err) {
					return &mountEnd{reason: "direct", message: err.Error()}
				}
				return err
			}
			r := &directRegrant{stream: ds, ctl: ng, taken: make(chan bool, 1)}
			select {
			case regrants <- r:
			case <-ds.lost:
				ng.close()
				return mountfs.ErrEnded
			case <-attempt.Done():
				ng.close()
				return attempt.Err()
			}
			if !<-r.taken {
				return mountfs.ErrEnded
			}
			return nil
		})
		if err != nil {
			// No socket holds the row now; the stream still serves the mount until it is lost.
			select {
			case <-ds.lost:
			case <-ctx.Done():
			}
			return
		}
	}
}
