//go:build !windows

package ctl

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"syscall"
	"time"

	"orbit/vm-init/internal/posixpath"
	"orbit/vm-init/internal/winpath"
	"orbit/vm-init/internal/wire"
)

// PID 1's control socket (§6). Every ctl verb is one SEQPACKET connection to /scratch/run/control.sock (0600). The
// first packet is a wire.Request as JSON. After it every packet is one kind byte and its payload, as in sandbox-init:
// 0 stdin (an empty one ends it), 1 stdout, 2 stderr, and 3 a wire.Control as JSON.
//
// macOS has no SEQPACKET sockets, so orbit-mac-agent's socket is a stream one, wrapped in Stream.

const (
	MaxPacket  = wire.MaxOpenPayload // the request, or one kind byte and at most 64 KiB of data
	MaxScreen  = 32 << 20            // the largest screenshot
	stdinChunk = 32 << 10
	maxSafe    = 1<<53 - 1
)

var ErrOversized = errors.New("a control packet over the limit")

// Stream carries packets over a stream socket, each behind its length as a u32be: one Write is one packet.
type Stream struct{ net.Conn }

func (s *Stream) Write(p []byte) (int, error) {
	if len(p) == 0 || len(p) > MaxPacket {
		return 0, ErrOversized
	}
	b := make([]byte, 4+len(p))
	binary.BigEndian.PutUint32(b, uint32(len(p)))
	copy(b[4:], p)
	if _, err := s.Conn.Write(b); err != nil {
		return 0, err
	}
	return len(p), nil
}

// readPacket ends the connection's use at a length no packet has: where the next one starts is then unknown.
func (s *Stream) readPacket(buf []byte) ([]byte, error) {
	var h [4]byte
	if _, err := io.ReadFull(s.Conn, h[:]); err != nil {
		return nil, err
	}
	n := binary.BigEndian.Uint32(h[:])
	if n == 0 || n > MaxPacket {
		return nil, ErrOversized
	}
	if _, err := io.ReadFull(s.Conn, buf[:n]); err != nil {
		return nil, io.ErrUnexpectedEOF
	}
	return buf[:n], nil
}

// ReadPacket reads one packet into buf, which holds MaxPacket+1 bytes, from a SEQPACKET connection or a Stream. A
// packet that did not fit is an error, never a shorter one.
func ReadPacket(c net.Conn, buf []byte) ([]byte, error) {
	if s, ok := c.(*Stream); ok {
		return s.readPacket(buf)
	}
	n, _, flags, _, err := c.(*net.UnixConn).ReadMsgUnix(buf, nil)
	if err != nil {
		return nil, err
	}
	if flags&syscall.MSG_TRUNC != 0 || n > MaxPacket {
		return nil, ErrOversized
	}
	if n == 0 {
		return nil, io.EOF
	}
	return buf[:n], nil
}

func WritePacket(c net.Conn, kind byte, p []byte) error {
	b := make([]byte, 1+len(p))
	b[0] = kind
	copy(b[1:], p)
	_, err := c.Write(b)
	return err
}

// Encode is JSON without HTML escaping, so that a command's < > and & stay one byte each.
func Encode(v any) []byte {
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	_ = e.Encode(v)
	return bytes.TrimSuffix(b.Bytes(), []byte("\n"))
}

// CheckRequest is §4's argument rules for a Windows sandbox, checked again where they take effect.
func CheckRequest(r wire.Request) error {
	switch r.Op {
	case "status", "screenshot":
	case "reset":
		if !wire.ValidResetID(r.Reset) {
			return errors.New("A reset ID is 32 lowercase hex digits.")
		}
	case "run": // no argv is an interactive pwsh in C:\work on a ConPTY, which the agent starts
		if r.Cwd != "" {
			return winpath.Check(r.Cwd)
		}
	case "attach", "kill":
		return checkCommand(r)
	case "tar-in", "tar-out":
		return winpath.Check(r.Path)
	default:
		return fmt.Errorf("There is no operation %q.", r.Op)
	}
	return nil
}

func checkCommand(r wire.Request) error {
	if !wire.ValidID(r.ID) {
		return errors.New("A command ID is 16 lowercase hex digits.")
	}
	if r.Offset < 0 || r.Offset > maxSafe {
		return errors.New("An offset is a whole number of bytes.")
	}
	return nil
}

// CheckMacRequest is the same for orbit-mac-agent, whose paths are POSIX ones.
func CheckMacRequest(r wire.Request) error {
	switch r.Op {
	case "status":
	case "set-time":
		if _, err := time.Parse(time.RFC3339Nano, r.UTC); err != nil {
			return errors.New("A time is written as in 2026-12-22T08:00:00.5Z.")
		}
	case "check-network":
		if r.Network == nil {
			return errors.New("A network check needs its targets.")
		}
	case "run": // no argv is an interactive login shell in the work directory
		if r.Cwd != "" {
			return posixpath.Check(r.Cwd)
		}
	case "attach", "kill":
		return checkCommand(r)
	case "tar-in", "tar-out":
		return posixpath.Check(r.Path)
	default:
		return fmt.Errorf("There is no operation %q.", r.Op)
	}
	return nil
}
