// Package qmp is a small client for QEMU's machine protocol over its Unix socket: commands with replies matched by
// id, and the asynchronous events (GUEST_PANICKED, SHUTDOWN, MIGRATION…) on a channel.
package qmp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strconv"
	"sync"
	"time"
)

// Event is one asynchronous QMP event.
type Event struct {
	Name string          `json:"event"`
	Data json.RawMessage `json:"data,omitempty"`
}

// Error is QEMU's answer to a command that failed.
type Error struct {
	Class string `json:"class"`
	Desc  string `json:"desc"`
}

func (e *Error) Error() string { return e.Class + ": " + e.Desc }

type reply struct {
	Return json.RawMessage `json:"return"`
	Error  *Error          `json:"error"`
	Event  string          `json:"event"`
	Data   json.RawMessage `json:"data"`
	ID     string          `json:"id"`
}

// Client is one QMP connection.
type Client struct {
	conn    net.Conn
	wmu     sync.Mutex
	mu      sync.Mutex
	next    uint64
	pending map[string]chan reply
	events  chan Event
	done    chan struct{}
	err     error
}

const eventBacklog = 256

// Dial connects to path, reads QEMU's greeting and leaves capability negotiation, ready for commands.
func Dial(ctx context.Context, path string) (*Client, error) {
	var d net.Dialer
	conn, err := d.DialContext(ctx, "unix", path)
	if err != nil {
		return nil, err
	}
	if dl, ok := ctx.Deadline(); ok {
		_ = conn.SetReadDeadline(dl)
	}
	r := bufio.NewReaderSize(conn, 64<<10)
	var greeting struct {
		QMP json.RawMessage `json:"QMP"`
	}
	line, err := r.ReadBytes('\n')
	if err == nil {
		err = json.Unmarshal(line, &greeting)
	}
	if err != nil || greeting.QMP == nil {
		conn.Close()
		return nil, fmt.Errorf("no QMP greeting: %v", err)
	}
	_ = conn.SetReadDeadline(time.Time{})
	c := &Client{conn: conn, pending: map[string]chan reply{}, events: make(chan Event, eventBacklog), done: make(chan struct{})}
	go c.read(r)
	if err := c.Execute(ctx, "qmp_capabilities", nil, nil); err != nil {
		c.Close()
		return nil, err
	}
	return c, nil
}

func (c *Client) read(r *bufio.Reader) {
	dec := json.NewDecoder(r)
	for {
		var m reply
		if err := dec.Decode(&m); err != nil {
			c.fail(err)
			return
		}
		if m.Event != "" {
			select {
			case c.events <- Event{Name: m.Event, Data: m.Data}:
			default: // nobody reads events fast enough; the newest are dropped, never the replies
			}
			continue
		}
		c.mu.Lock()
		ch := c.pending[m.ID]
		delete(c.pending, m.ID)
		c.mu.Unlock()
		if ch != nil {
			ch <- m
		}
	}
}

func (c *Client) fail(err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.err != nil {
		return
	}
	c.err = err
	close(c.done)
	c.conn.Close()
}

// Events delivers QEMU's events in order. A slow reader loses the newest ones once eventBacklog are waiting.
func (c *Client) Events() <-chan Event { return c.events }

// Done is closed when the connection ends, as it does when QEMU exits.
func (c *Client) Done() <-chan struct{} { return c.done }

// Close ends the connection.
func (c *Client) Close() { c.fail(errors.New("closed")) }

// Execute runs cmd with args and decodes its return value into out (which may be nil).
func (c *Client) Execute(ctx context.Context, cmd string, args, out any) error {
	c.mu.Lock()
	if c.err != nil {
		err := c.err
		c.mu.Unlock()
		return fmt.Errorf("QMP %s: the connection ended: %w", cmd, err)
	}
	c.next++
	id := strconv.FormatUint(c.next, 10)
	ch := make(chan reply, 1)
	c.pending[id] = ch
	c.mu.Unlock()
	msg := map[string]any{"execute": cmd, "id": id}
	if args != nil {
		msg["arguments"] = args
	}
	b, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	c.wmu.Lock()
	_, err = c.conn.Write(append(b, '\n'))
	c.wmu.Unlock()
	if err != nil {
		c.fail(err)
		return fmt.Errorf("QMP %s: %w", cmd, err)
	}
	var m reply
	select {
	case m = <-ch:
	case <-c.done:
		// QEMU answers "quit" and hangs up, so the reply can be waiting beside the end: it wins.
		select {
		case m = <-ch:
		default:
			return fmt.Errorf("QMP %s: the connection ended", cmd)
		}
	case <-ctx.Done():
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
		return fmt.Errorf("QMP %s: %w", cmd, ctx.Err())
	}
	if m.Error != nil {
		return fmt.Errorf("QMP %s: %w", cmd, m.Error)
	}
	if out != nil && len(m.Return) > 0 {
		return json.Unmarshal(m.Return, out)
	}
	return nil
}
