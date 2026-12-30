package main

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

// The control socket and the frames a client sees (§8).
//
// A ctl call opens one connection to PID 1's abstract unix socket (SOCK_SEQPACKET) and sends one JSON ctlRequest.
// After that, every packet in either direction starts with a kind byte:
//
//	kindStdin   client -> PID 1   bytes for the command's stdin; an empty one closes it (no effect on a tty)
//	kindStdout  PID 1 -> client   one record of the command's output
//	kindStderr  PID 1 -> client   one record of the command's output
//	kindControl both ways         a JSON control message: resize from the client; started, exit, error from PID 1
//
// A command's output is kept in /.orbit/vol/orbit/exec/<id>/output as a sequence of records, each one byte of kind,
// four bytes of length (big-endian) and the bytes. An offset is a byte position in that file, always at the start of
// a record; a client that has written records up to offset N reattaches with N and gets the next record after them.
//
// `ctl run --frames` and `ctl attach --frames` (what the apiserver runs) use the same records on their own stdin
// and stdout: data records exactly as stored in the output file, so a client's offset is the start offset plus
// 5+length of every stdout and stderr frame it has written, and control frames, which count for nothing.

const (
	kindStdin   byte = 0
	kindStdout  byte = 1
	kindStderr  byte = 2
	kindControl byte = 3

	frameHeader = 5
	maxChunk    = 32 << 10 // the largest record the supervisor writes
	maxFrame    = 1 << 20  // the largest frame a client may send
)

// ctlRequest is the first packet of every call.
type ctlRequest struct {
	Op          string              `json:"op"` // run, attach, kill, status, tar-in, tar-out, df, expose, unexpose, configure-service, service-logs
	Argv        []string            `json:"argv,omitempty"`
	Cwd         string              `json:"cwd,omitempty"`
	Env         []string            `json:"env,omitempty"`
	Tty         bool                `json:"tty,omitempty"`
	Rows        uint16              `json:"rows,omitempty"`
	Cols        uint16              `json:"cols,omitempty"`
	ID          string              `json:"id,omitempty"`          // attach, kill
	Offset      int64               `json:"offset,omitempty"`      // attach
	Path        string              `json:"path,omitempty"`        // tar-in, tar-out
	Port        int                 `json:"port,omitempty"`        // expose, unexpose
	EdgeKey     string              `json:"edgeKey,omitempty"`     // expose, configure-service
	Release     string              `json:"release,omitempty"`     // unexpose (optional active-release guard)
	ServiceLogs *serviceLogsRequest `json:"serviceLogs,omitempty"` // service-logs
}

// control is a kindControl message. PID 1 sends started once, then the output, then exit (or error); a client sends
// resize.
type control struct {
	Started          *started                `json:"started,omitempty"`
	Exit             *ended                  `json:"exit,omitempty"`
	Error            string                  `json:"error,omitempty"`
	Resize           *size                   `json:"resize,omitempty"`
	Status           *status                 `json:"status,omitempty"`           // the reply to status
	Df               *df                     `json:"df,omitempty"`               // the reply to df
	Kill             *killed                 `json:"kill,omitempty"`             // the reply to kill
	Expose           *exposeResult           `json:"expose,omitempty"`           // the reply to expose
	Unexpose         *unexposeResult         `json:"unexpose,omitempty"`         // the reply to unexpose
	ConfigureService *configureServiceResult `json:"configureService,omitempty"` // the reply to configure-service
	ServiceLogs      *serviceLogsResult      `json:"serviceLogs,omitempty"`      // the reply to service-logs
}

type started struct {
	ID     string `json:"id"`
	Offset int64  `json:"offset"` // where this client's output starts
}

// ended is how a command ended. Exactly one of Code and Signal is set, or neither when the supervisor stopped
// before it could see the end; Killed says who killed it: KILLED (ctl kill), KILLED_UNATTACHED (no client for the
// unattached limit), SANDBOX_STOPPED (the sandbox stopped while it ran).
type ended struct {
	Code    *int   `json:"code,omitempty"`
	Signal  int    `json:"signal,omitempty"`
	Killed  string `json:"killed,omitempty"`
	At      string `json:"at"`
	Offset  int64  `json:"offset"` // the end of the output
	Dropped int64  `json:"droppedBytes,omitempty"`
}

type size struct {
	Rows uint16 `json:"rows"`
	Cols uint16 `json:"cols"`
}

type killed struct {
	Processes int `json:"processes"` // how many were signalled
	Left      int `json:"left"`      // how many were still there when the supervisor stopped waiting
}

type df struct {
	Path        string `json:"path"`
	TotalBytes  uint64 `json:"totalBytes"`
	UsedBytes   uint64 `json:"usedBytes"`
	FreeBytes   uint64 `json:"freeBytes"`
	TotalInodes uint64 `json:"totalInodes"`
	FreeInodes  uint64 `json:"freeInodes"`
}

const (
	killedByCtl       = "KILLED"
	killedUnattached  = "KILLED_UNATTACHED"
	killedSandboxStop = "SANDBOX_STOPPED"
)

func controlPacket(c control) []byte {
	b, _ := json.Marshal(c)
	return append([]byte{kindControl}, b...)
}

// writeFrame writes one frame: kind, length, bytes.
func writeFrame(w io.Writer, kind byte, p []byte) error {
	buf := make([]byte, frameHeader+len(p))
	buf[0] = kind
	binary.BigEndian.PutUint32(buf[1:frameHeader], uint32(len(p)))
	copy(buf[frameHeader:], p)
	_, err := w.Write(buf)
	return err
}

// readFrame reads one frame. io.EOF means the stream ended between frames.
func readFrame(r io.Reader) (byte, []byte, error) {
	var h [frameHeader]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		if errors.Is(err, io.ErrUnexpectedEOF) {
			return 0, nil, fmt.Errorf("a frame was cut short")
		}
		return 0, nil, err
	}
	n := binary.BigEndian.Uint32(h[1:])
	if n > maxFrame {
		return 0, nil, fmt.Errorf("a frame of %d bytes is over the limit of %d", n, maxFrame)
	}
	p := make([]byte, n)
	if _, err := io.ReadFull(r, p); err != nil {
		return 0, nil, fmt.Errorf("a frame was cut short")
	}
	return h[0], p, nil
}
