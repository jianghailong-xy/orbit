// Package wire holds the two framings of a Windows sandbox (docs/windows-sandbox-design.md §7) and the JSON
// messages they carry.
//
// Records are the Linux sandbox's format, unchanged: kind:u8 | length:u32be | payload. They are what a client of
// `ctl run --frames` and `ctl attach --frames` reads and writes, and what the agent keeps in a command's output file,
// so an offset is a byte position in that file and always the start of a record.
//
// Frames are the agent channel's format on the virtio-serial port: stream:u32be | kind:u8 | length:u32be | payload.
// Stream 0 is the agent's control channel; every other stream is one ctl call that PID 1 opened.
package wire

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

const (
	KindStdin   byte = 0
	KindStdout  byte = 1
	KindStderr  byte = 2
	KindControl byte = 3

	RecordHeader   = 5        // kind, length
	MaxRecord      = 32 << 10 // the largest record of output the agent writes
	MaxClientFrame = 1 << 20  // the largest record a client may send
	MaxRunRequest  = 64 << 10 // the run request record

	FrameHeader       = 9 // stream, kind, length
	MaxDataPayload    = 64 << 10
	MaxControlPayload = 16 << 10  // what PID 1 takes from the guest
	MaxOpenPayload    = 80 << 10  // what the agent takes from PID 1: an open carries a run request of up to MaxRunRequest
	InitialCredit     = 256 << 10 // each direction of each stream starts with this much data credit
	MaxStreams        = 32        // open streams at once, counted by PID 1
)

// End reasons of a command, as in sandbox-init, plus the reset's.
const (
	KilledByCtl       = "KILLED"
	KilledUnattached  = "KILLED_UNATTACHED"
	KilledSandboxStop = "SANDBOX_STOPPED"
	KilledReset       = "SANDBOX_RESET"
)

// ValidID reports whether id is a command ID in the Linux format: 16 lowercase hex digits.
func ValidID(id string) bool { return lowerHex(id, 16) }

// ValidResetID reports whether r is a reset ID: 32 lowercase hex digits.
func ValidResetID(r string) bool { return lowerHex(r, 32) }

func lowerHex(s string, n int) bool {
	if len(s) != n {
		return false
	}
	for i := 0; i < len(s); i++ {
		if c := s[i]; !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

// WriteRecord writes one record in a single Write.
func WriteRecord(w io.Writer, kind byte, p []byte) error {
	buf := make([]byte, RecordHeader+len(p))
	buf[0] = kind
	binary.BigEndian.PutUint32(buf[1:RecordHeader], uint32(len(p)))
	copy(buf[RecordHeader:], p)
	_, err := w.Write(buf)
	return err
}

// ReadRecord reads one record of at most max bytes. io.EOF means the stream ended between records.
func ReadRecord(r io.Reader, max int) (byte, []byte, error) {
	var h [RecordHeader]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		if errors.Is(err, io.ErrUnexpectedEOF) {
			return 0, nil, errors.New("a record was cut short")
		}
		return 0, nil, err
	}
	n := binary.BigEndian.Uint32(h[1:])
	if n > uint32(max) {
		return 0, nil, fmt.Errorf("a record of %d bytes is over the limit of %d", n, max)
	}
	p := make([]byte, n)
	if _, err := io.ReadFull(r, p); err != nil {
		return 0, nil, errors.New("a record was cut short")
	}
	return h[0], p, nil
}

// Frame is one frame of the agent channel.
type Frame struct {
	Stream  uint32
	Kind    byte
	Payload []byte
}

// AppendFrame appends f's bytes to b.
func AppendFrame(b []byte, f Frame) []byte {
	var h [FrameHeader]byte
	binary.BigEndian.PutUint32(h[0:4], f.Stream)
	h[4] = f.Kind
	binary.BigEndian.PutUint32(h[5:9], uint32(len(f.Payload)))
	return append(append(b, h[:]...), f.Payload...)
}

// FrameError is a frame that breaks the channel's rules: what PID 1 ends the machine for (AGENT_PROTOCOL).
type FrameError struct{ Msg string }

func (e *FrameError) Error() string { return e.Msg }

// ReadFrame reads one frame and checks its kind and size, with control payloads of at most maxControl. io.EOF means
// the channel ended between frames.
func ReadFrame(r io.Reader, maxControl int) (Frame, error) {
	var h [FrameHeader]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		if errors.Is(err, io.ErrUnexpectedEOF) {
			return Frame{}, &FrameError{"a frame header was cut short"}
		}
		return Frame{}, err
	}
	f := Frame{Stream: binary.BigEndian.Uint32(h[0:4]), Kind: h[4]}
	n := binary.BigEndian.Uint32(h[5:9])
	switch {
	case f.Kind > KindControl:
		return Frame{}, &FrameError{fmt.Sprintf("a frame of unknown kind %d", f.Kind)}
	case f.Kind == KindControl && int64(n) > int64(maxControl):
		return Frame{}, &FrameError{fmt.Sprintf("a control frame of %d bytes is over the limit of %d", n, maxControl)}
	case f.Kind != KindControl && n > MaxDataPayload:
		return Frame{}, &FrameError{fmt.Sprintf("a data frame of %d bytes is over the limit of %d", n, MaxDataPayload)}
	}
	f.Payload = make([]byte, n)
	if _, err := io.ReadFull(r, f.Payload); err != nil {
		if errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF) {
			return Frame{}, &FrameError{"a frame was cut short"}
		}
		return Frame{}, err
	}
	return f, nil
}

// Request is a ctl call: the first packet a ctl process sends PID 1, and the `open` PID 1 sends the agent. Its
// fields are sandbox-init's ctlRequest, plus the reset ID, which never reaches the agent.
type Request struct {
	Op     string   `json:"op"`
	Argv   []string `json:"argv,omitempty"`
	Cwd    string   `json:"cwd,omitempty"`
	Env    []string `json:"env,omitempty"`
	Tty    bool     `json:"tty,omitempty"`
	Rows   uint16   `json:"rows,omitempty"`
	Cols   uint16   `json:"cols,omitempty"`
	ID     string   `json:"id,omitempty"`
	Offset int64    `json:"offset,omitempty"`
	Path   string   `json:"path,omitempty"`
	Reset  string   `json:"reset,omitempty"`

	// orbit-mac-agent's own: set-time's clock and check-network's targets.
	UTC     string        `json:"utc,omitempty"`
	Network *NetworkCheck `json:"network,omitempty"`
}

// RunRequest is the first record of `ctl run --frames`: the command, which never appears in the Kubernetes argv.
type RunRequest struct {
	Argv []string `json:"argv"`
	Cwd  string   `json:"cwd,omitempty"`
	Env  []string `json:"env,omitempty"`
	Tty  bool     `json:"tty,omitempty"`
	Rows uint16   `json:"rows,omitempty"`
	Cols uint16   `json:"cols,omitempty"`
}

// Control is a kind 3 message of a ctl call, on the control socket and on an agent stream.
type Control struct {
	Started *Started        `json:"started,omitempty"`
	Exit    *Ended          `json:"exit,omitempty"`
	Error   string          `json:"error,omitempty"`
	Resize  *Size           `json:"resize,omitempty"`
	Kill    *Killed         `json:"kill,omitempty"`
	Status  json.RawMessage `json:"status,omitempty"`

	// The agent channel's own: PID 1 opens a stream, either side grants credit, PID 1 closes a stream it no longer
	// reads, and the agent confirms that nothing more comes on it.
	Open   *Request `json:"open,omitempty"`
	Credit int64    `json:"credit,omitempty"`
	Close  bool     `json:"close,omitempty"`
	Closed bool     `json:"closed,omitempty"`
}

// Final reports whether m ends its stream: nothing follows it from the side that sent it.
func (m Control) Final() bool {
	return m.Exit != nil || m.Error != "" || m.Kill != nil || len(m.Status) > 0 || m.Closed
}

type Started struct {
	ID     string `json:"id"`
	Offset int64  `json:"offset"`
}

// Ended is how a command ended, in sandbox-init's shape.
type Ended struct {
	Code    *int   `json:"code,omitempty"`
	Signal  int    `json:"signal,omitempty"`
	Killed  string `json:"killed,omitempty"`
	At      string `json:"at"`
	Offset  int64  `json:"offset"`
	Dropped int64  `json:"droppedBytes,omitempty"`
}

type Size struct {
	Rows uint16 `json:"rows"`
	Cols uint16 `json:"cols"`
}

type Killed struct {
	Processes int `json:"processes"`
	Left      int `json:"left"`
}

// Agent is a message on stream 0. PID 1 sends hello, ping and the calls (set-time, post-restore, check, df), each
// call with a number; the agent sends hello, pong and one reply per call, carrying the call's number.
type Agent struct {
	Hello       *Hello       `json:"hello,omitempty"`
	Ping        *Ping        `json:"ping,omitempty"`
	Pong        *Pong        `json:"pong,omitempty"`
	Call        uint64       `json:"call,omitempty"`
	Reply       uint64       `json:"reply,omitempty"`
	SetTime     *SetTime     `json:"set-time,omitempty"`
	PostRestore *PostRestore `json:"post-restore,omitempty"`
	Check       *Check       `json:"check,omitempty"`
	Df          *Df          `json:"df,omitempty"`
	Error       string       `json:"error,omitempty"`
}

// Hello is what the agent says on connect and when PID 1 greets it. PID 1's own hello carries only proto.
type Hello struct {
	Proto        int    `json:"proto"`
	Profile      string `json:"profile,omitempty"`
	AgentVersion string `json:"agentVersion,omitempty"`
	// Session is PID 1's nonce for this connection, which the agent's reply carries back. An agent hello with
	// another session, or none, after the first is an agent that started again.
	Session string `json:"session,omitempty"`
}

const Proto = 1

type Ping struct {
	Seq int64 `json:"seq"`
}

type Pong struct {
	Seq int64  `json:"seq"`
	UTC string `json:"utc"` // the guest's clock when it answered
}

type SetTime struct {
	UTC string `json:"utc"`
}

type PostRestore struct {
	Detail string `json:"detail,omitempty"`
}

// Check asks the guest for one of the readiness checks and is answered with Name, OK and Detail. Breach marks a
// network check that reached something it must not; DaysLeft is the evaluation check's figure.
type Check struct {
	Name     string        `json:"name"`
	OK       bool          `json:"ok"`
	Detail   string        `json:"detail,omitempty"`
	Breach   bool          `json:"breach,omitempty"`
	DaysLeft *float64      `json:"daysLeft,omitempty"`
	Network  *NetworkCheck `json:"network,omitempty"`
}

// The checks a guest runs.
const (
	CheckNetwork    = "network"
	CheckSecureBoot = "secure-boot"
	CheckEvaluation = "evaluation"
)

// NetworkCheck is §5 check 5's parameters. Every Blocked TCP endpoint and every BlockedUDP DNS endpoint must give no
// connection and no data; every Resolver must answer a query for PublicHost, the guest's own resolver must resolve
// it, and PublicURL must answer 2xx.
type NetworkCheck struct {
	Blocked    []string `json:"blocked"`
	BlockedUDP []string `json:"blockedUdp"`
	Resolvers  []string `json:"resolvers"`
	PublicHost string   `json:"publicHost"`
	PublicURL  string   `json:"publicUrl"`
	TimeoutMs  int      `json:"timeoutMs"`
}

type Df struct {
	Path       string `json:"path"`
	TotalBytes uint64 `json:"totalBytes"`
	UsedBytes  uint64 `json:"usedBytes"`
	FreeBytes  uint64 `json:"freeBytes"`
}
