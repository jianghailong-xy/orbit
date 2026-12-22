//go:build !windows

package ctl

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"syscall"

	"orbit/vm-init/internal/winpath"
	"orbit/vm-init/internal/wire"
)

// PID 1's control socket (§6). Every ctl verb is one SEQPACKET connection to /scratch/run/control.sock (0600). The
// first packet is a wire.Request as JSON. After it every packet is one kind byte and its payload, as in sandbox-init:
// 0 stdin (an empty one ends it), 1 stdout, 2 stderr, and 3 a wire.Control as JSON.

const (
	MaxPacket  = wire.MaxOpenPayload // the request, or one kind byte and at most 64 KiB of data
	MaxScreen  = 32 << 20            // the largest screenshot
	stdinChunk = 32 << 10
	maxSafe    = 1<<53 - 1
)

var ErrOversized = errors.New("a control packet over the limit")

// ReadPacket reads one packet into buf, which holds MaxPacket+1 bytes. A packet that did not fit is an error, never
// a shorter one.
func ReadPacket(c *net.UnixConn, buf []byte) ([]byte, error) {
	n, _, flags, _, err := c.ReadMsgUnix(buf, nil)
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

func WritePacket(c *net.UnixConn, kind byte, p []byte) error {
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

// CheckRequest is §4's argument rules, checked again where they take effect.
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
		if !wire.ValidID(r.ID) {
			return errors.New("A command ID is 16 lowercase hex digits.")
		}
		if r.Offset < 0 || r.Offset > maxSafe {
			return errors.New("An offset is a whole number of bytes.")
		}
	case "tar-in", "tar-out":
		return winpath.Check(r.Path)
	default:
		return fmt.Errorf("There is no operation %q.", r.Op)
	}
	return nil
}
