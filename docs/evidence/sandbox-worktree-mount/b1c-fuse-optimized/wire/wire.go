// Package wire is spike B1c's throwaway protocol between the mount daemon (b1cfs, in the sandbox) and the runner
// stand-in (b1crunner, on the lab VM). It follows the mount plan's section 6.3 in shape only: a fixed header, binary
// bodies, paths as components, frames of at most 1 MiB with a MORE flag. Not product code.
package wire

import (
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"sync"
)

// Message types.
const (
	TRequest uint8 = iota + 1
	TReply
	TChange
	TTrust
	TBarrier
	TPing
	TPong
	TDrain // spike only: the runner's control asks the daemon to report once its write-behind queue is empty
	TEnd
)

// Operations (plan section 6.3.5).
const (
	OpTree uint16 = iota + 1
	OpLookup
	OpGetattr
	OpListdir
	OpOpenTrunc
	OpRead
	OpBulkRead
	OpWrite
	OpCreate
	OpMkdir
	OpSymlink
	OpUnlink
	OpRmdir
	OpRename
	OpSetattr
	OpFsync
	OpFsyncDir
	OpStatfs
)

var OpNames = map[uint16]string{OpTree: "TREE", OpLookup: "LOOKUP", OpGetattr: "GETATTR", OpListdir: "LISTDIR",
	OpOpenTrunc: "OPEN(O_TRUNC)", OpRead: "READ", OpBulkRead: "BULKREAD", OpWrite: "WRITE", OpCreate: "CREATE",
	OpMkdir: "MKDIR", OpSymlink: "SYMLINK", OpUnlink: "UNLINK", OpRmdir: "RMDIR", OpRename: "RENAME",
	OpSetattr: "SETATTR", OpFsync: "FSYNC", OpFsyncDir: "FSYNCDIR", OpStatfs: "STATFS"}

// Mutating says whether the runner's id table keeps the reply and applies the request in order (section 6.4.2).
func Mutating(op uint16) bool {
	switch op {
	case OpOpenTrunc, OpWrite, OpCreate, OpMkdir, OpSymlink, OpUnlink, OpRmdir, OpRename, OpSetattr:
		return true
	}
	return false
}

// Flags.
const (
	FMore     uint32 = 1 << 0 // REPLY: more chunks of this reply follow
	FAppend   uint32 = 1 << 1 // WRITE: the handle was opened with O_APPEND
	FExcl     uint32 = 1 << 2 // CREATE: O_EXCL
	FTrunc    uint32 = 1 << 3 // CREATE: O_TRUNC
	FDatasync uint32 = 1 << 4 // FSYNC
	FOff      uint32 = 1 << 5 // TRUST: the runner cannot vouch for the subtree
)

const (
	HeaderSize = 32
	MaxFrame   = 1 << 20 // the relay's MAX_FRAME: a message over it travels as fragments
	frameMore  = 1
)

// Msg is one message. Body is the op's or type's own binary body.
type Msg struct {
	Type  uint8
	Op    uint16
	Flags uint32
	ID    uint64
	Floor uint64
	Seq   uint64
	Body  []byte
	Data  []byte // written after Body without a copy (a WRITE's bytes); on receipt everything is in Body
}

// Attr is what the runner returns for an object. (Ino, Dev) is its file id; (Ino, Size, Mtime, Ctime) its generation.
type Attr struct {
	Mode  uint32
	Nlink uint32
	Size  uint64
	Mtime int64
	Ctime int64
	Ino   uint64
	Dev   uint64
}

func (a Attr) SameGen(b Attr) bool {
	return a.Ino == b.Ino && a.Dev == b.Dev && a.Size == b.Size && a.Mtime == b.Mtime && a.Ctime == b.Ctime
}

// Writer sends messages on one ordered stream. Messages queue in memory, bounded by bytes, and one goroutine writes
// them, flushing whenever the queue runs empty, so pipelined small messages share writes.
type Writer struct {
	mu      sync.Mutex
	cond    *sync.Cond
	q       []*Msg
	qBytes  int
	maxQ    int
	err     error
	Sent    uint64 // bytes written, frames included
	SentMsg uint64
}

func NewWriter(w io.Writer, maxQueueBytes int) *Writer {
	wr := &Writer{maxQ: maxQueueBytes}
	wr.cond = sync.NewCond(&wr.mu)
	go wr.loop(bufio.NewWriterSize(w, 256<<10))
	return wr
}

// Send queues m. It blocks while the queue holds more than its bound, so a flood waits at its source.
func (w *Writer) Send(m *Msg) error {
	n := HeaderSize + len(m.Body) + len(m.Data)
	w.mu.Lock()
	for w.err == nil && w.qBytes > 0 && w.qBytes+n > w.maxQ {
		w.cond.Wait()
	}
	if w.err != nil {
		w.mu.Unlock()
		return w.err
	}
	w.q = append(w.q, m)
	w.qBytes += n
	w.cond.Broadcast()
	w.mu.Unlock()
	return nil
}

func (w *Writer) loop(bw *bufio.Writer) {
	var hdr [HeaderSize]byte
	var fh [5]byte
	for {
		w.mu.Lock()
		for len(w.q) == 0 && w.err == nil {
			w.mu.Unlock()
			if err := bw.Flush(); err != nil {
				w.fail(err)
				return
			}
			w.mu.Lock()
			for len(w.q) == 0 && w.err == nil {
				w.cond.Wait()
			}
		}
		if w.err != nil {
			w.mu.Unlock()
			return
		}
		m := w.q[0]
		w.q = w.q[1:]
		w.mu.Unlock()

		hdr[0], hdr[1] = m.Type, 1
		binary.BigEndian.PutUint16(hdr[2:], m.Op)
		binary.BigEndian.PutUint32(hdr[4:], m.Flags)
		binary.BigEndian.PutUint64(hdr[8:], m.ID)
		binary.BigEndian.PutUint64(hdr[16:], m.Floor)
		binary.BigEndian.PutUint64(hdr[24:], m.Seq)
		parts := [][]byte{hdr[:], m.Body, m.Data}
		total := HeaderSize + len(m.Body) + len(m.Data)
		// Fragments of at most MaxFrame, each with a u32 length and a flags byte.
		left := total
		pi, po := 0, 0
		var err error
		for left > 0 && err == nil {
			fl := left
			if fl > MaxFrame {
				fl = MaxFrame
			}
			binary.BigEndian.PutUint32(fh[:], uint32(fl))
			fh[4] = 0
			if left > fl {
				fh[4] = frameMore
			}
			_, err = bw.Write(fh[:])
			need := fl
			for need > 0 && err == nil {
				for po == len(parts[pi]) {
					pi, po = pi+1, 0
				}
				c := len(parts[pi]) - po
				if c > need {
					c = need
				}
				_, err = bw.Write(parts[pi][po : po+c])
				po += c
				need -= c
			}
			left -= fl
			w.Sent += uint64(fl + 5)
		}
		w.SentMsg++
		w.mu.Lock()
		w.qBytes -= total
		w.cond.Broadcast()
		w.mu.Unlock()
		if err != nil {
			w.fail(err)
			return
		}
	}
}

func (w *Writer) fail(err error) {
	w.mu.Lock()
	if w.err == nil {
		w.err = err
	}
	w.cond.Broadcast()
	w.mu.Unlock()
}

// Reader reads messages, putting fragments together.
type Reader struct {
	r        *bufio.Reader
	Received uint64
}

func NewReader(r io.Reader) *Reader { return &Reader{r: bufio.NewReaderSize(r, 256<<10)} }

func (r *Reader) Read() (*Msg, error) {
	var fh [5]byte
	var buf []byte
	for {
		if _, err := io.ReadFull(r.r, fh[:]); err != nil {
			return nil, err
		}
		n := int(binary.BigEndian.Uint32(fh[:]))
		if n > MaxFrame {
			return nil, fmt.Errorf("frame of %d bytes", n)
		}
		off := len(buf)
		if cap(buf)-off < n {
			nb := make([]byte, off, off+n+64<<10)
			copy(nb, buf)
			buf = nb
		}
		buf = buf[:off+n]
		if _, err := io.ReadFull(r.r, buf[off:]); err != nil {
			return nil, err
		}
		r.Received += uint64(n + 5)
		if fh[4]&frameMore == 0 {
			break
		}
	}
	if len(buf) < HeaderSize {
		return nil, errors.New("short message")
	}
	m := &Msg{Type: buf[0], Op: binary.BigEndian.Uint16(buf[2:]), Flags: binary.BigEndian.Uint32(buf[4:]),
		ID: binary.BigEndian.Uint64(buf[8:]), Floor: binary.BigEndian.Uint64(buf[16:]), Seq: binary.BigEndian.Uint64(buf[24:]),
		Body: buf[HeaderSize:]}
	if buf[1] != 1 {
		return nil, fmt.Errorf("version %d", buf[1])
	}
	return m, nil
}

// Enc appends a body.
type Enc struct{ B []byte }

func (e *Enc) U8(v uint8)   { e.B = append(e.B, v) }
func (e *Enc) U32(v uint32) { e.B = binary.BigEndian.AppendUint32(e.B, v) }
func (e *Enc) U64(v uint64) { e.B = binary.BigEndian.AppendUint64(e.B, v) }
func (e *Enc) Uv(v uint64)  { e.B = binary.AppendUvarint(e.B, v) }
func (e *Enc) Str(s string) { e.Uv(uint64(len(s))); e.B = append(e.B, s...) }
func (e *Enc) Bytes(b []byte) {
	e.Uv(uint64(len(b)))
	e.B = append(e.B, b...)
}

// Path writes a path as its components: a count, then each as a length and its bytes (section 6.3.2).
func (e *Enc) Path(p []string) {
	e.U8(uint8(len(p)))
	for _, c := range p {
		e.U8(uint8(len(c)))
		e.B = append(e.B, c...)
	}
}
func (e *Enc) Attr(a *Attr) {
	e.U32(a.Mode)
	e.Uv(uint64(a.Nlink))
	e.Uv(a.Size)
	e.U64(uint64(a.Mtime))
	e.U64(uint64(a.Ctime))
	e.Uv(a.Ino)
	e.Uv(a.Dev)
}

// Dec reads a body; Err is set once it runs short and every read after that returns zero.
type Dec struct {
	B   []byte
	Err error
}

func (d *Dec) short() { d.Err = errors.New("short body"); d.B = nil }
func (d *Dec) U8() uint8 {
	if len(d.B) < 1 {
		d.short()
		return 0
	}
	v := d.B[0]
	d.B = d.B[1:]
	return v
}
func (d *Dec) U32() uint32 {
	if len(d.B) < 4 {
		d.short()
		return 0
	}
	v := binary.BigEndian.Uint32(d.B)
	d.B = d.B[4:]
	return v
}
func (d *Dec) U64() uint64 {
	if len(d.B) < 8 {
		d.short()
		return 0
	}
	v := binary.BigEndian.Uint64(d.B)
	d.B = d.B[8:]
	return v
}
func (d *Dec) Uv() uint64 {
	v, n := binary.Uvarint(d.B)
	if n <= 0 {
		d.short()
		return 0
	}
	d.B = d.B[n:]
	return v
}
func (d *Dec) Bytes() []byte {
	n := int(d.Uv())
	if n > len(d.B) {
		d.short()
		return nil
	}
	v := d.B[:n]
	d.B = d.B[n:]
	return v
}
func (d *Dec) Str() string { return string(d.Bytes()) }
func (d *Dec) Path() []string {
	n := int(d.U8())
	p := make([]string, 0, n)
	for i := 0; i < n; i++ {
		l := int(d.U8())
		if l > len(d.B) {
			d.short()
			return nil
		}
		p = append(p, string(d.B[:l]))
		d.B = d.B[l:]
	}
	return p
}
func (d *Dec) Attr() (a Attr) {
	a.Mode = d.U32()
	a.Nlink = uint32(d.Uv())
	a.Size = d.Uv()
	a.Mtime = int64(d.U64())
	a.Ctime = int64(d.U64())
	a.Ino = d.Uv()
	a.Dev = d.Uv()
	return
}
func (d *Dec) Rest() []byte { b := d.B; d.B = nil; return b }
