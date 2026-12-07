package main

import (
	"context"
	"crypto/rsa"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"sync"
	"time"

	"orbit/emu-init/internal/adbwire"
)

const (
	maxRecord = 1 << 20
	window    = 4 << 20
	retention = 10 * time.Minute
	maxOffset = 1<<53 - 1
	lost      = "ANDROID_ADB_TRANSPORT_LOST"
)

func record(w io.Writer, kind byte, data []byte) error {
	var h [5]byte
	h[0] = kind
	binary.BigEndian.PutUint32(h[1:], uint32(len(data)))
	if _, err := w.Write(h[:]); err != nil {
		return err
	}
	if len(data) == 0 {
		return nil
	}
	_, err := w.Write(data)
	return err
}
func control(w io.Writer, object any) error {
	b, err := json.Marshal(object)
	if err != nil {
		return err
	}
	return record(w, 3, b)
}
func readRecord(r io.Reader) (byte, []byte, error) {
	var h [5]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return 0, nil, err
	}
	n := binary.BigEndian.Uint32(h[1:])
	if n > maxRecord {
		return 0, nil, errors.New("oversized control socket record")
	}
	b := make([]byte, n)
	_, err := io.ReadFull(r, b)
	return h[0], b, err
}

// One device transport survives the loss of a pods/exec attachment. All byte
// counts are runner-visible. The two bounded queues carry no AUTH traffic.
type tunnel struct {
	mu                            sync.Mutex
	changed                       chan struct{}
	id                            string
	in, out                       []byte
	received, base, sent, offered uint64
	inputClosed, ended, retired   bool
	code                          string
	peer                          net.Conn
	expires                       *time.Timer
	cancel                        context.CancelFunc
	forget                        func(*tunnel)
}

func newTunnel(parent context.Context, id string, key *rsa.PrivateKey, forget func(*tunnel)) *tunnel {
	ctx, cancel := context.WithCancel(parent)
	t := &tunnel{id: id, changed: make(chan struct{}), cancel: cancel, forget: forget}
	go func() {
		err := adbwire.Relay(ctx, t, key)
		if err != nil {
			t.finish(lost)
		} else {
			t.finish("")
		}
	}()
	return t
}
func (t *tunnel) notify() { close(t.changed); t.changed = make(chan struct{}) }
func (t *tunnel) wait()   { ch := t.changed; t.mu.Unlock(); <-ch; t.mu.Lock() }
func (t *tunnel) Read(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for !t.ended && len(t.in) == 0 && !t.inputClosed {
		t.wait()
	}
	if t.ended || len(t.in) == 0 {
		return 0, io.EOF
	}
	n := copy(p, t.in)
	t.in = t.in[n:]
	t.notify()
	return n, nil
}
func (t *tunnel) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	written := 0
	for len(p) > 0 {
		for !t.ended && len(t.out) >= window {
			t.wait()
		}
		if t.ended {
			return written, io.ErrClosedPipe
		}
		n := min(len(p), window-len(t.out))
		t.out = append(t.out, p[:n]...)
		p = p[n:]
		written += n
		t.notify()
	}
	return written, nil
}

// Close releases a relay reader after device EOF without discarding its output.
func (t *tunnel) Close() error {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.inputClosed = true
	t.notify()
	return nil
}
func (t *tunnel) finish(code string) {
	t.mu.Lock()
	if !t.ended {
		t.code = code
		t.ended = true
		t.notify()
	}
	t.mu.Unlock()
	t.cancel()
}
func (t *tunnel) release(offset uint64) {
	t.out = t.out[offset-t.base:]
	t.base = offset
	t.notify()
}
func (t *tunnel) attach(c net.Conn, offset uint64, opening bool) (uint64, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.retired || offset < t.base || offset > t.sent || (opening && (t.received != 0 || t.sent != 0)) {
		return 0, errors.New(lost)
	}
	if t.expires != nil {
		t.expires.Stop()
		t.expires = nil
	}
	if t.peer != nil {
		t.peer.Close()
	}
	t.peer = c
	t.offered = offset
	t.release(offset)
	return t.received, nil
}
func (t *tunnel) detach(c net.Conn, complete bool) {
	t.mu.Lock()
	if t.peer != c {
		t.mu.Unlock()
		return
	}
	t.peer = nil
	t.notify()
	if complete && t.base == t.sent {
		t.retired = true
		t.mu.Unlock()
		t.forget(t)
		return
	}
	// A callback already scheduled when Stop races a resume must not expire
	// the new attachment, or its later independent reconnect window.
	var timer *time.Timer
	timer = time.AfterFunc(retention, func() {
		t.mu.Lock()
		if t.expires != timer || t.peer != nil {
			t.mu.Unlock()
			return
		}
		t.code = lost
		t.ended = true
		t.retired = true
		t.expires = nil
		t.notify()
		t.mu.Unlock()
		t.cancel()
		t.forget(t)
	})
	t.expires = timer
	t.mu.Unlock()
}

func (t *tunnel) input(c net.Conn, r io.Reader) {
	for {
		kind, data, err := readRecord(r)
		if err != nil {
			if !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
				var netErr net.Error
				if !errors.As(err, &netErr) {
					t.protocolError(c)
				}
			}
			return
		}
		t.mu.Lock()
		if t.peer != c {
			t.mu.Unlock()
			return
		}
		switch kind {
		case 0:
			for t.peer == c && !t.ended && len(t.in)+len(data) > window {
				t.wait()
			}
			if t.peer != c || t.ended {
				t.mu.Unlock()
				return
			}
			if t.inputClosed {
				t.mu.Unlock()
				t.protocolError(c)
				return
			}
			if len(data) == 0 {
				t.inputClosed = true
			}
			t.in = append(t.in, data...)
			t.received += uint64(len(data))
			t.notify()
		case 3:
			var ack struct {
				Type   string  `json:"type"`
				Offset *uint64 `json:"offset"`
			}
			if json.Unmarshal(data, &ack) != nil || ack.Type != "ack" || ack.Offset == nil || *ack.Offset < t.base || *ack.Offset > t.offered {
				t.mu.Unlock()
				t.protocolError(c)
				return
			}
			t.release(*ack.Offset)
		default:
			t.mu.Unlock()
			t.protocolError(c)
			return
		}
		t.mu.Unlock()
	}
}
func (t *tunnel) protocolError(c net.Conn) {
	t.mu.Lock()
	if t.peer == c && !t.ended {
		t.ended = true
		t.code = lost
		t.notify()
		t.cancel()
	}
	t.mu.Unlock()
}

func (t *tunnel) stream(c net.Conn, r io.Reader, offset, inputOffset uint64) {
	complete := false
	defer func() { t.detach(c, complete) }()
	if control(c, map[string]any{"type": "started", "id": t.id, "offset": offset, "inputOffset": inputOffset}) != nil {
		return
	}
	readDone := make(chan struct{})
	go func() {
		t.input(c, r)
		close(readDone)
		t.mu.Lock()
		t.notify()
		t.mu.Unlock()
	}()
	for {
		t.mu.Lock()
		if t.peer != c {
			t.mu.Unlock()
			return
		}
		changed := t.changed
		var data []byte
		var reply map[string]any
		terminal := false
		switch {
		case t.ended && t.code != "":
			reply = map[string]any{"type": "error", "code": t.code, "message": "The Android device transport ended."}
			terminal = true
		case t.received != inputOffset:
			inputOffset = t.received
			reply = map[string]any{"type": "ack", "offset": inputOffset}
		case offset < t.base+uint64(len(t.out)):
			start := offset - t.base
			data = append([]byte(nil), t.out[start:min(start+64<<10, uint64(len(t.out)))]...)
			offset += uint64(len(data))
			t.sent = max(t.sent, offset)
			t.offered = offset
		case t.ended:
			reply = map[string]any{"type": "exit", "code": 0}
			terminal = true
		}
		t.mu.Unlock()
		var err error
		c.SetWriteDeadline(time.Now().Add(90 * time.Second))
		switch {
		case reply != nil:
			err = control(c, reply)
		case data != nil:
			err = record(c, 1, data)
		default:
			select {
			case <-changed:
				continue
			case <-readDone:
				t.mu.Lock()
				closed := t.inputClosed
				t.mu.Unlock()
				if !closed {
					return
				}
				readDone = nil
				continue
			}
		}
		if err != nil {
			return
		}
		if terminal {
			complete = true
			return
		}
	}
}

func validID(id string) bool {
	if len(id) != 32 {
		return false
	}
	for _, c := range id {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}
func tunnelRequest(args []string) (opening bool, id string, offset uint64, err error) {
	if len(args) != 4 || (args[1] != "open" && args[1] != "resume") || !validID(args[2]) {
		err = errors.New("invalid adb attachment")
		return
	}
	if len(args[3]) == 0 || len(args[3]) > 16 {
		err = errors.New("invalid ADB offset")
		return
	}
	for _, c := range args[3] {
		if c < '0' || c > '9' {
			err = errors.New("invalid ADB offset")
			return
		}
		offset = offset*10 + uint64(c-'0')
	}
	if offset > maxOffset || (args[1] == "open" && args[3] != "0") {
		err = fmt.Errorf("invalid ADB offset")
		return
	}
	return args[1] == "open", args[2], offset, nil
}
