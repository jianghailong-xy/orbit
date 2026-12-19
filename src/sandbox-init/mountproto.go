package main

// The sandbox worktree mount protocol v1: decoder and encoder for the byte-level contract of
// contracts/sandbox-mount/v1/README.md (plan docs/sandbox-worktree-mount-plan.md §6.3.1-§6.3.5, §6.3.8,
// §6.5, row P of §6.11). The daemon speaks this to the runner's file server; runner-go's mountfs
// package implements the same contract, and the golden vectors in contracts/sandbox-mount/v1 keep
// the two modules in step.

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"unicode/utf8"
)

// Message types (contract §3).
const (
	msgTypeOpen    = 1
	msgTypeReady   = 2
	msgTypeRequest = 3
	msgTypeReply   = 4
	msgTypeChange  = 5
	msgTypeTrust   = 6
	msgTypeMode    = 7
	msgTypeBarrier = 8
	msgTypeCancel  = 9
	msgTypeHello   = 10
	msgTypeProve   = 11
	msgTypeAccept  = 12
	msgTypeRefuse  = 13
	msgTypePing    = 14
	msgTypePong    = 15
	msgTypeEnd     = 16
	msgTypeDrain   = 17
)

// Operations (contract §4): nineteen, and nothing else.
const (
	opTree     = 1
	opLookup   = 2
	opGetattr  = 3
	opReadlink = 4
	opListdir  = 5
	opOpen     = 6
	opRead     = 7
	opBulkread = 8
	opWrite    = 9
	opCreate   = 10
	opMkdir    = 11
	opSymlink  = 12
	opUnlink   = 13
	opRmdir    = 14
	opRename   = 15
	opSetattr  = 16
	opFsync    = 17
	opFsyncdir = 18
	opStatfs   = 19
	// Write-behind batches (fuse-optimization plan W4, amendment 2026-12-10): only between a daemon
	// and a runner that both run write-behind, and only after the runner's DRAIN(0) said so.
	opBulkwrite  = 20
	opBulkunlink = 21
)

// Header flags (contract §2).
const (
	flagMore     = 0x01 // on a REPLY with chunks still to come
	flagPrefetch = 0x02 // on a READ or BULKREAD no process waits on
	flagSent     = 0x04 // the reserved bytes hold the runner's send clock (amendment 2026-12-18)
)

// sentAllowed says whether a message of this type may carry SENT: the types the runner's stream
// sends (contract §2, amendment 2026-12-18).
func sentAllowed(typ uint8) bool {
	switch typ {
	case msgTypeReply, msgTypeChange, msgTypeTrust, msgTypeMode, msgTypeBarrier, msgTypePong, msgTypeEnd, msgTypeDrain:
		return true
	}
	return false
}

// Protocol version (contract §2).
const mountProtoVersion = 1

// Sizes (contract §1, §2, §5).
const (
	mountHeaderSize  = 40
	maxMessage       = (1 << 20) + (1 << 16) // 1 MiB + 64 KiB
	maxFragmentData  = (1 << 20) - 1         // 1 MiB of payload, minus the flags byte
	maxReadSize      = 1 << 20
	maxPathParts     = 64
	maxBulkNames     = 256
	maxBulkWriteFile = 256 << 10 // one BULKWRITE file's data (W4)
	idTableWindow    = 128       // §6.4.2 of the plan (baseline v1)
	idTableWindowWB  = 2048      // W3 write-behind id window (amendment 2026-12-10)
	maxWaitingPings  = 16        // §4 of the plan
	errnoStale       = 116       // ESTALE
)

// Protocol error codes (contract §8).
const (
	protoBadVersion       = "BAD_VERSION"
	protoUnknownType      = "UNKNOWN_TYPE"
	protoUnknownOp        = "UNKNOWN_OP"
	protoMalformedPath    = "MALFORMED_PATH"
	protoMalformed        = "MALFORMED"
	protoIDBelowFloor     = "ID_BELOW_FLOOR"
	protoIDDigestMismatch = "ID_DIGEST_MISMATCH"
	protoIDWindowFull     = "ID_WINDOW_FULL"
	protoIDSkipped        = "ID_SKIPPED"
	protoSecondTree       = "SECOND_TREE"
	protoPingOverflow     = "PING_OVERFLOW"
)

// A protocolError is a violation of the contract that ends the mount (contract §8).
type protocolError struct {
	code string
	text string
}

func (e *protocolError) Error() string {
	return fmt.Sprintf("mount protocol error %s: %s", e.code, e.text)
}

func protoErr(code, format string, args ...any) *protocolError {
	return &protocolError{code: code, text: fmt.Sprintf(format, args...)}
}

// Entry and object types (contract §5.5, §5.6).
const (
	entryServed  = 1
	entryRefused = 2

	objTypeFile  = 1
	objTypeDir   = 2
	objTypeLink  = 3
	objTypeFIFO  = 4
	objTypeSock  = 5
	objTypeChar  = 6
	objTypeBlock = 7
)

// BULKREAD outcomes (contract §6.4).
const (
	bulkServed        = 0
	bulkChanged       = 1
	bulkTooLarge      = 2
	bulkNotServedFile = 3
	bulkPrefetchEmpty = 4
)

// SETATTR time kinds (contract §6.3).
const (
	timeNone  = 0
	timeValue = 1
	timeNow   = 2
)

// SETATTR valid mask bits (contract §6.3).
const (
	setattrSize  = 0x1
	setattrMode  = 0x2
	setattrAtime = 0x4
	setattrMtime = 0x8
)

// A mountPath is the path's components, never joined (contract §5.1); the root is the empty path.
type mountPath []string

type mountFileID struct {
	Dev, Ino uint64
	Btime    int64 // 0 when the file system gives no birth time
}

type mountGeneration struct {
	ID      mountFileID
	Size    uint64
	Mtime   int64
	Ctime   int64
	Settled bool
}

type mountAttrs struct {
	Mode  uint32
	Nlink uint32
	Size  uint64
	Mtime int64
	Atime int64
	Ctime int64
}

type mountProtoEntry struct {
	Kind   int
	Name   string
	Type   int
	Attrs  mountAttrs
	Gen    mountGeneration
	Target string // symlinks only
	Errno  uint32 // refused only
}

// A mountMessage is one decoded message: the header's fields plus the body, which is one of the
// *Body types below.
type mountMessage struct {
	Type  uint8
	Op    uint16
	Flags uint32
	ID    uint64
	Floor uint64
	Seq   uint64
	Sent  int64 // the runner's send clock in nanoseconds, under flagSent
	Body  any
}

type openBody struct {
	K        [32]byte
	Mode     uint8 // 1 read-write, 2 read-only
	Tk       uint32
	L        uint32
	MaxWrite uint32
	T1       int64
	LocalKey [16]byte
	Excludes []string
	Locals   []mountPath
}

type readyBody struct {
	T2, T3 int64
}

type bulkName struct {
	Name string
	Gen  mountGeneration
}

// requestBody holds every op's fields; the encoder and decoder use the ones the op defines
// (contract §6.3).
type requestBody struct {
	Path, Parent, ToParent      mountPath
	Name, ToName                string
	ID                          mountFileID
	Offset                      uint64
	Size                        uint32
	Data                        []byte
	Append, Truncate, Exclusive bool
	OpenTruncate                bool
	Mode                        uint32
	Target                      string
	Names                       []bulkName
	Flags                       uint32
	Valid                       uint32
	SetSize                     uint64
	SetMode                     uint32
	AtimeKind                   uint8
	Atime                       int64
	MtimeKind                   uint8
	Mtime                       int64
	Datasync                    bool
	Puts                        []bulkPut    // BULKWRITE
	Unlinks                     []bulkUnlink // BULKUNLINK
}

// A bulkPut is one file of a BULKWRITE (W4): a new file's CREATE, its data from offset 0 and the
// SETATTR the daemon folded into it, applied by the runner in that order with every check.
type bulkPut struct {
	Name                 string
	Mode                 uint32
	Exclusive, Truncate  bool
	Valid                uint32 // mode, atime and mtime bits only
	SetMode              uint32
	AtimeKind, MtimeKind uint8
	Atime, Mtime         int64
	Data                 []byte
}

// A bulkUnlink is one name of a BULKUNLINK (W4).
type bulkUnlink struct {
	Name string
	ID   mountFileID
}

// A bulkEntryResult is one entry's result in a BULKWRITE or BULKUNLINK reply: an errno, and for a
// written file the attributes and generation it was left with.
type bulkEntryResult struct {
	Errno uint32
	Attrs *mountAttrs
	Gen   *mountGeneration
}

type bulkResult struct {
	Name    string
	Outcome uint8
	Gen     mountGeneration
	Data    []byte
}

type statfsBody struct {
	Blocks, Bfree uint64
	Files, Ffree  uint64
	Namelen       uint32
}

// A pathEntry is one record of a TREE reply (contract §6.4, amended 2026-12-05): the entry named
// by its path from the root, with the entry's own name field empty. A flat list of named entries
// could not rebuild a hierarchy; the path is what the daemon places in its tree.
type pathEntry struct {
	Path   mountPath
	Kind   int
	Type   int
	Attrs  mountAttrs
	Gen    mountGeneration
	Target string
	Errno  uint32
}

type replyBody struct {
	Errno     uint32
	Entry     *mountProtoEntry  // LOOKUP; also ESTALE replies that carry what the runner saw
	Attrs     *mountAttrs       // GETATTR, OPEN, CREATE, MKDIR, SYMLINK, SETATTR
	Gen       *mountGeneration  // GETATTR, OPEN, READ, CREATE, SETATTR; READ: the generation read under
	Target    string            // READLINK
	Data      []byte            // READ
	Count     uint32            // WRITE
	GenBefore mountGeneration   // WRITE
	GenAfter  mountGeneration   // WRITE
	Tree      []pathEntry       // TREE chunks (path-carrying entries)
	Entries   []mountProtoEntry // LISTDIR chunks
	Bulk      []bulkResult      // BULKREAD
	Statfs    *statfsBody       // STATFS
	Results   []bulkEntryResult // BULKWRITE, BULKUNLINK: one per entry, in the request's order
}

type changeItem struct {
	Path       mountPath
	Kind       int // entryServed, entryRefused, or 3 (gone)
	MayChanged bool
	Type       int
	Attrs      mountAttrs
	Gen        mountGeneration
	Target     string
	Errno      uint32
}

type changeBody struct {
	Changes []changeItem
}

type trustBody struct {
	Path mountPath
	On   bool
}

type modeBody struct {
	Refused bool
}

type helloBody struct {
	MountID [16]byte
	Nr      [32]byte
	Clock   int64
}

type proveBody struct {
	Nd     [32]byte
	Macd   [32]byte
	NextID uint64
}

type acceptBody struct {
	Macr          [32]byte
	HighestIDSeen uint64
}

type refuseBody struct {
	Reason uint8
}

type pingBody struct {
	Clock int64
}

type endBody struct {
	Reason uint8
	Text   string
}

// ---- decode ----

type cursor struct {
	b   []byte
	off int
}

func (c *cursor) take(n int, what string) ([]byte, error) {
	if len(c.b)-c.off < n {
		return nil, protoErr(protoMalformed, "a %s runs past the end of the message", what)
	}
	p := c.b[c.off : c.off+n]
	c.off += n
	return p, nil
}

func (c *cursor) u8(what string) (uint8, error) {
	p, err := c.take(1, what)
	if err != nil {
		return 0, err
	}
	return p[0], nil
}

func (c *cursor) u16(what string) (uint16, error) {
	p, err := c.take(2, what)
	if err != nil {
		return 0, err
	}
	return binary.BigEndian.Uint16(p), nil
}

func (c *cursor) u32(what string) (uint32, error) {
	p, err := c.take(4, what)
	if err != nil {
		return 0, err
	}
	return binary.BigEndian.Uint32(p), nil
}

func (c *cursor) u64(what string) (uint64, error) {
	p, err := c.take(8, what)
	if err != nil {
		return 0, err
	}
	return binary.BigEndian.Uint64(p), nil
}

func (c *cursor) i64(what string) (int64, error) {
	v, err := c.u64(what)
	return int64(v), err
}

func (c *cursor) boolByte(what string) (bool, error) {
	v, err := c.u8(what)
	if err != nil {
		return false, err
	}
	if v > 1 {
		return false, protoErr(protoMalformed, "%s is %d, not 0 or 1", what, v)
	}
	return v == 1, nil
}

func (c *cursor) u8str(what string) (string, error) {
	n, err := c.u8(what + " length")
	if err != nil {
		return "", err
	}
	p, err := c.take(int(n), what)
	if err != nil {
		return "", err
	}
	return string(p), nil
}

func (c *cursor) u16str(what string) (string, error) {
	n, err := c.u16(what + " length")
	if err != nil {
		return "", err
	}
	p, err := c.take(int(n), what)
	if err != nil {
		return "", err
	}
	return string(p), nil
}

// checkComponent applies §3.3's lexical rules to one component (contract §5.1).
func checkComponent(s string) error {
	if !utf8.ValidString(s) || s == "" || s == "." || s == ".." {
		return protoErr(protoMalformedPath, "the component %q is not a name", s)
	}
	if bytes.IndexByte([]byte(s), '/') >= 0 || bytes.IndexByte([]byte(s), 0) >= 0 {
		return protoErr(protoMalformedPath, "the component %q holds a / or a NUL", s)
	}
	return nil
}

func (c *cursor) path() (mountPath, error) {
	n, err := c.u8("path count")
	if err != nil {
		return nil, err
	}
	if n > maxPathParts {
		return nil, protoErr(protoMalformed, "a path of %d components is over %d", n, maxPathParts)
	}
	p := make(mountPath, 0, n)
	for i := 0; i < int(n); i++ {
		s, err := c.u8str("path component")
		if err != nil {
			return nil, err
		}
		if err := checkComponent(s); err != nil {
			return nil, err
		}
		p = append(p, s)
	}
	return p, nil
}

func (c *cursor) fileid() (mountFileID, error) {
	var f mountFileID
	var err error
	if f.Dev, err = c.u64("file id device"); err != nil {
		return f, err
	}
	if f.Ino, err = c.u64("file id inode"); err != nil {
		return f, err
	}
	if f.Btime, err = c.i64("file id birth time"); err != nil {
		return f, err
	}
	return f, nil
}

func (c *cursor) generation() (mountGeneration, error) {
	var g mountGeneration
	var err error
	if g.ID, err = c.fileid(); err != nil {
		return g, err
	}
	if g.Size, err = c.u64("generation size"); err != nil {
		return g, err
	}
	if g.Mtime, err = c.i64("generation mtime"); err != nil {
		return g, err
	}
	if g.Ctime, err = c.i64("generation ctime"); err != nil {
		return g, err
	}
	s, err := c.u8("generation settled mark")
	if err != nil {
		return g, err
	}
	if s > 1 {
		return g, protoErr(protoMalformed, "the settled mark is %d, not 0 or 1", s)
	}
	g.Settled = s == 1
	return g, nil
}

func (c *cursor) attrs() (mountAttrs, error) {
	var a mountAttrs
	var err error
	if a.Mode, err = c.u32("attribute mode"); err != nil {
		return a, err
	}
	if a.Nlink, err = c.u32("attribute link count"); err != nil {
		return a, err
	}
	if a.Size, err = c.u64("attribute size"); err != nil {
		return a, err
	}
	if a.Mtime, err = c.i64("attribute mtime"); err != nil {
		return a, err
	}
	if a.Atime, err = c.i64("attribute atime"); err != nil {
		return a, err
	}
	if a.Ctime, err = c.i64("attribute ctime"); err != nil {
		return a, err
	}
	return a, nil
}

func (c *cursor) objType(what string) (int, error) {
	v, err := c.u8(what)
	if err != nil {
		return 0, err
	}
	if v < objTypeFile || v > objTypeBlock {
		return 0, protoErr(protoMalformed, "an object type of %d is unknown", v)
	}
	return int(v), nil
}

func (c *cursor) entry() (mountProtoEntry, error) {
	var e mountProtoEntry
	kind, err := c.u8("entry kind")
	if err != nil {
		return e, err
	}
	if kind != entryServed && kind != entryRefused {
		return e, protoErr(protoMalformed, "an entry kind of %d is unknown", kind)
	}
	e.Kind = int(kind)
	if e.Name, err = c.u8str("entry name"); err != nil {
		return e, err
	}
	if e.Type, err = c.objType("entry type"); err != nil {
		return e, err
	}
	if e.Kind == entryRefused {
		if e.Errno, err = c.u32("listed-refused errno"); err != nil {
			return e, err
		}
		return e, nil
	}
	if e.Attrs, err = c.attrs(); err != nil {
		return e, err
	}
	if e.Gen, err = c.generation(); err != nil {
		return e, err
	}
	if e.Type == objTypeLink {
		if e.Target, err = c.u16str("link target"); err != nil {
			return e, err
		}
	}
	return e, nil
}

func (c *cursor) entries() ([]mountProtoEntry, error) {
	n, err := c.u32("entry count")
	if err != nil {
		return nil, err
	}
	// Even the shortest refused entry occupies seven bytes. Bound allocation by the actual frame.
	if uint64(n) > uint64(len(c.b)-c.off)/7 {
		return nil, protoErr(protoMalformed, "entry count exceeds the reply length")
	}
	out := make([]mountProtoEntry, 0, n)
	for i := 0; i < int(n); i++ {
		e, err := c.entry()
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, nil
}

// decodeMountMessage parses one whole message (contract §2, §6); a protocol error ends the mount
// (contract §8).
func decodeMountMessage(wire []byte) (*mountMessage, error) {
	if len(wire) > maxMessage {
		return nil, protoErr(protoMalformed, "a message of %d bytes is over %d", len(wire), maxMessage)
	}
	c := &cursor{b: wire}
	typ, err := c.u8("type")
	if err != nil {
		return nil, err
	}
	version, err := c.u8("version")
	if err != nil {
		return nil, err
	}
	if version != mountProtoVersion {
		return nil, protoErr(protoBadVersion, "version %d, not %d", version, mountProtoVersion)
	}
	op, err := c.u16("op")
	if err != nil {
		return nil, err
	}
	if typ < msgTypeOpen || typ > msgTypeDrain {
		return nil, protoErr(protoUnknownType, "a type of %d is unknown", typ)
	}
	if typ == msgTypeRequest || typ == msgTypeReply {
		if op < opTree || op > opBulkunlink {
			return nil, protoErr(protoUnknownOp, "an op of %d is unknown", op)
		}
	} else if op != 0 {
		return nil, protoErr(protoMalformed, "an op of %d on a message that is not a request or reply", op)
	}
	flags, err := c.u32("flags")
	if err != nil {
		return nil, err
	}
	if flags&^(uint32(flagMore)|uint32(flagPrefetch)|uint32(flagSent)) != 0 {
		return nil, protoErr(protoMalformed, "unknown flag bits %#x", flags)
	}
	if flags&flagMore != 0 && typ != msgTypeReply {
		return nil, protoErr(protoMalformed, "MORE on a message that is not a reply")
	}
	if flags&flagPrefetch != 0 && !(typ == msgTypeRequest && (op == opRead || op == opBulkread)) {
		return nil, protoErr(protoMalformed, "PREFETCH on a message that is not a read or bulkread request")
	}
	if flags&flagSent != 0 && !sentAllowed(typ) {
		return nil, protoErr(protoMalformed, "SENT on a message of type %d, which the runner does not send", typ)
	}
	m := &mountMessage{Type: typ, Op: op, Flags: flags}
	if m.ID, err = c.u64("id"); err != nil {
		return nil, err
	}
	if m.Floor, err = c.u64("floor"); err != nil {
		return nil, err
	}
	if m.Seq, err = c.u64("seq"); err != nil {
		return nil, err
	}
	if flags&flagSent != 0 {
		if m.Sent, err = c.i64("send clock"); err != nil {
			return nil, err
		}
	} else {
		var res []byte
		if res, err = c.take(8, "reserved bytes"); err != nil {
			return nil, err
		}
		for _, v := range res {
			if v != 0 {
				return nil, protoErr(protoMalformed, "the reserved bytes are not zero")
			}
		}
	}

	var body any
	switch typ {
	case msgTypeOpen:
		body, err = decodeOpenBody(c)
	case msgTypeReady:
		body, err = decodeReadyBody(c)
	case msgTypeRequest:
		body, err = decodeRequestBody(c, op)
	case msgTypeReply:
		body, err = decodeReplyBody(c, op)
	case msgTypeChange:
		body, err = decodeChangeBody(c)
	case msgTypeTrust:
		body, err = decodeTrustBody(c)
	case msgTypeMode:
		var refused bool
		refused, err = c.boolByte("mode refused")
		body = &modeBody{Refused: refused}
	case msgTypeBarrier, msgTypeCancel, msgTypeDrain:
		body = &struct{}{}
	case msgTypeHello:
		body, err = decodeHelloBody(c)
	case msgTypeProve:
		body, err = decodeProveBody(c)
	case msgTypeAccept:
		body, err = decodeAcceptBody(c)
	case msgTypeRefuse:
		var reason uint8
		reason, err = c.u8("refuse reason")
		body = &refuseBody{Reason: reason}
	case msgTypePing, msgTypePong:
		var clock int64
		clock, err = c.i64("clock")
		body = &pingBody{Clock: clock}
	case msgTypeEnd:
		body, err = decodeEndBody(c)
	}
	if err != nil {
		return nil, err
	}
	m.Body = body
	if c.off != len(c.b) {
		return nil, protoErr(protoMalformed, "%d trailing bytes after the body", len(c.b)-c.off)
	}
	return m, nil
}

func decodeOpenBody(c *cursor) (*openBody, error) {
	b := &openBody{}
	k, err := c.take(32, "K")
	if err != nil {
		return nil, err
	}
	copy(b.K[:], k)
	if b.Mode, err = c.u8("mode"); err != nil {
		return nil, err
	}
	if b.Mode != 1 && b.Mode != 2 {
		return nil, protoErr(protoMalformed, "a mode of %d is unknown", b.Mode)
	}
	if b.Tk, err = c.u32("t_k"); err != nil {
		return nil, err
	}
	if b.L, err = c.u32("L"); err != nil {
		return nil, err
	}
	if b.MaxWrite, err = c.u32("max_write"); err != nil {
		return nil, err
	}
	if b.T1, err = c.i64("t1"); err != nil {
		return nil, err
	}
	key, err := c.take(16, "local key")
	if err != nil {
		return nil, err
	}
	copy(b.LocalKey[:], key)
	nEx, err := c.u8("exclude count")
	if err != nil {
		return nil, err
	}
	for i := 0; i < int(nEx); i++ {
		s, err := c.u16str("exclude pattern")
		if err != nil {
			return nil, err
		}
		b.Excludes = append(b.Excludes, s)
	}
	nLoc, err := c.u8("local count")
	if err != nil {
		return nil, err
	}
	if nLoc > 16 {
		return nil, protoErr(protoMalformed, "%d local directories is over 16", nLoc)
	}
	for i := 0; i < int(nLoc); i++ {
		p, err := c.path()
		if err != nil {
			return nil, err
		}
		b.Locals = append(b.Locals, p)
	}
	return b, nil
}

func decodeReadyBody(c *cursor) (*readyBody, error) {
	b := &readyBody{}
	var err error
	if b.T2, err = c.i64("t2"); err != nil {
		return nil, err
	}
	if b.T3, err = c.i64("t3"); err != nil {
		return nil, err
	}
	return b, nil
}

func decodeHelloBody(c *cursor) (*helloBody, error) {
	b := &helloBody{}
	id, err := c.take(16, "mount id")
	if err != nil {
		return nil, err
	}
	copy(b.MountID[:], id)
	nr, err := c.take(32, "runner nonce")
	if err != nil {
		return nil, err
	}
	copy(b.Nr[:], nr)
	if b.Clock, err = c.i64("clock"); err != nil {
		return nil, err
	}
	return b, nil
}

func decodeProveBody(c *cursor) (*proveBody, error) {
	b := &proveBody{}
	nd, err := c.take(32, "daemon nonce")
	if err != nil {
		return nil, err
	}
	copy(b.Nd[:], nd)
	mac, err := c.take(32, "MACd")
	if err != nil {
		return nil, err
	}
	copy(b.Macd[:], mac)
	if b.NextID, err = c.u64("next id"); err != nil {
		return nil, err
	}
	return b, nil
}

func decodeAcceptBody(c *cursor) (*acceptBody, error) {
	b := &acceptBody{}
	mac, err := c.take(32, "MACr")
	if err != nil {
		return nil, err
	}
	copy(b.Macr[:], mac)
	if b.HighestIDSeen, err = c.u64("highest id seen"); err != nil {
		return nil, err
	}
	return b, nil
}

func decodeEndBody(c *cursor) (*endBody, error) {
	b := &endBody{}
	var err error
	if b.Reason, err = c.u8("end reason"); err != nil {
		return nil, err
	}
	if b.Reason < 1 || b.Reason > 4 {
		return nil, protoErr(protoMalformed, "an end reason of %d is unknown", b.Reason)
	}
	if b.Text, err = c.u16str("end text"); err != nil {
		return nil, err
	}
	return b, nil
}

func decodeTrustBody(c *cursor) (*trustBody, error) {
	b := &trustBody{}
	var err error
	if b.Path, err = c.path(); err != nil {
		return nil, err
	}
	on, err := c.boolByte("trust state")
	if err != nil {
		return nil, err
	}
	b.On = on
	return b, nil
}

func decodeChangeBody(c *cursor) (*changeBody, error) {
	n, err := c.u32("change count")
	if err != nil {
		return nil, err
	}
	b := &changeBody{}
	for i := 0; i < int(n); i++ {
		var item changeItem
		if item.Path, err = c.path(); err != nil {
			return nil, err
		}
		kind, err := c.u8("change kind")
		if err != nil {
			return nil, err
		}
		if kind < entryServed || kind > 3 {
			return nil, protoErr(protoMalformed, "a change kind of %d is unknown", kind)
		}
		item.Kind = int(kind)
		if item.MayChanged, err = c.boolByte("may-have-changed mark"); err != nil {
			return nil, err
		}
		switch item.Kind {
		case entryServed:
			if item.Type, err = c.objType("change type"); err != nil {
				return nil, err
			}
			if item.Attrs, err = c.attrs(); err != nil {
				return nil, err
			}
			if item.Gen, err = c.generation(); err != nil {
				return nil, err
			}
			if item.Type == objTypeLink {
				if item.Target, err = c.u16str("link target"); err != nil {
					return nil, err
				}
			}
		case entryRefused:
			if item.Type, err = c.objType("change type"); err != nil {
				return nil, err
			}
			if item.Errno, err = c.u32("listed-refused errno"); err != nil {
				return nil, err
			}
		}
		b.Changes = append(b.Changes, item)
	}
	return b, nil
}

func decodeRequestBody(c *cursor, op uint16) (*requestBody, error) {
	b := &requestBody{}
	var err error
	switch op {
	case opTree, opStatfs:
		// empty bodies
	case opLookup:
		if b.Parent, err = c.path(); err != nil {
			return nil, err
		}
		if b.Name, err = c.u8str("name"); err != nil {
			return nil, err
		}
		if err = checkComponent(b.Name); err != nil {
			return nil, err
		}
	case opGetattr, opReadlink, opListdir:
		if b.Path, err = c.path(); err != nil {
			return nil, err
		}
		if b.ID, err = c.fileid(); err != nil {
			return nil, err
		}
	case opOpen:
		if b.Path, err = c.path(); err != nil {
			return nil, err
		}
		if b.ID, err = c.fileid(); err != nil {
			return nil, err
		}
		if b.OpenTruncate, err = c.boolByte("truncate"); err != nil {
			return nil, err
		}
	case opRead:
		if b.Path, err = c.path(); err != nil {
			return nil, err
		}
		if b.ID, err = c.fileid(); err != nil {
			return nil, err
		}
		if b.Offset, err = c.u64("offset"); err != nil {
			return nil, err
		}
		if b.Size, err = c.u32("size"); err != nil {
			return nil, err
		}
		if b.Size > maxReadSize {
			return nil, protoErr(protoMalformed, "a read of %d bytes is over %d", b.Size, maxReadSize)
		}
	case opBulkread:
		if b.Path, err = c.path(); err != nil {
			return nil, err
		}
		n, err := c.u16("bulkread count")
		if err != nil {
			return nil, err
		}
		if n > maxBulkNames {
			return nil, protoErr(protoMalformed, "a bulkread of %d names is over %d", n, maxBulkNames)
		}
		for i := 0; i < int(n); i++ {
			var bn bulkName
			if bn.Name, err = c.u8str("bulkread name"); err != nil {
				return nil, err
			}
			if err = checkComponent(bn.Name); err != nil {
				return nil, err
			}
			if bn.Gen, err = c.generation(); err != nil {
				return nil, err
			}
			b.Names = append(b.Names, bn)
		}
	case opWrite:
		if b.Path, err = c.path(); err != nil {
			return nil, err
		}
		if b.ID, err = c.fileid(); err != nil {
			return nil, err
		}
		if b.Offset, err = c.u64("offset"); err != nil {
			return nil, err
		}
		if b.Append, err = c.boolByte("append"); err != nil {
			return nil, err
		}
		b.Data = c.b[c.off:]
		c.off = len(c.b)
		if len(b.Data) > maxReadSize { // max_write is 1 MiB in v1
			return nil, protoErr(protoMalformed, "a write of %d bytes is over max_write", len(b.Data))
		}
	case opCreate:
		if b.Parent, err = c.path(); err != nil {
			return nil, err
		}
		if b.Name, err = c.u8str("name"); err != nil {
			return nil, err
		}
		if err = checkComponent(b.Name); err != nil {
			return nil, err
		}
		if b.Mode, err = c.u32("mode"); err != nil {
			return nil, err
		}
		if b.Exclusive, err = c.boolByte("exclusive"); err != nil {
			return nil, err
		}
		if b.Truncate, err = c.boolByte("truncate"); err != nil {
			return nil, err
		}
	case opMkdir:
		if b.Parent, err = c.path(); err != nil {
			return nil, err
		}
		if b.Name, err = c.u8str("name"); err != nil {
			return nil, err
		}
		if err = checkComponent(b.Name); err != nil {
			return nil, err
		}
		if b.Mode, err = c.u32("mode"); err != nil {
			return nil, err
		}
	case opSymlink:
		if b.Parent, err = c.path(); err != nil {
			return nil, err
		}
		if b.Name, err = c.u8str("name"); err != nil {
			return nil, err
		}
		if err = checkComponent(b.Name); err != nil {
			return nil, err
		}
		if b.Target, err = c.u16str("target"); err != nil {
			return nil, err
		}
	case opUnlink, opRmdir:
		if b.Parent, err = c.path(); err != nil {
			return nil, err
		}
		if b.Name, err = c.u8str("name"); err != nil {
			return nil, err
		}
		if err = checkComponent(b.Name); err != nil {
			return nil, err
		}
		if b.ID, err = c.fileid(); err != nil {
			return nil, err
		}
	case opRename:
		if b.Parent, err = c.path(); err != nil {
			return nil, err
		}
		if b.Name, err = c.u8str("name"); err != nil {
			return nil, err
		}
		if err = checkComponent(b.Name); err != nil {
			return nil, err
		}
		if b.ToParent, err = c.path(); err != nil {
			return nil, err
		}
		if b.ToName, err = c.u8str("name"); err != nil {
			return nil, err
		}
		if err = checkComponent(b.ToName); err != nil {
			return nil, err
		}
		if b.ID, err = c.fileid(); err != nil {
			return nil, err
		}
		if b.Flags, err = c.u32("rename flags"); err != nil {
			return nil, err
		}
	case opSetattr:
		if b.Path, err = c.path(); err != nil {
			return nil, err
		}
		if b.ID, err = c.fileid(); err != nil {
			return nil, err
		}
		if b.Valid, err = c.u32("valid mask"); err != nil {
			return nil, err
		}
		if b.Valid&^(uint32(setattrSize)|uint32(setattrMode)|uint32(setattrAtime)|uint32(setattrMtime)) != 0 {
			return nil, protoErr(protoMalformed, "unknown setattr valid bits %#x", b.Valid)
		}
		if b.SetSize, err = c.u64("size"); err != nil {
			return nil, err
		}
		if b.SetMode, err = c.u32("mode"); err != nil {
			return nil, err
		}
		if b.AtimeKind, err = timeKind(c, "atime"); err != nil {
			return nil, err
		}
		if b.Atime, err = c.i64("atime"); err != nil {
			return nil, err
		}
		if b.MtimeKind, err = timeKind(c, "mtime"); err != nil {
			return nil, err
		}
		if b.Mtime, err = c.i64("mtime"); err != nil {
			return nil, err
		}
	case opBulkwrite:
		if b.Path, err = c.path(); err != nil {
			return nil, err
		}
		n, err := bulkCount(c, "bulkwrite")
		if err != nil {
			return nil, err
		}
		for i := 0; i < n; i++ {
			var p bulkPut
			if p.Name, err = c.u8str("bulkwrite name"); err != nil {
				return nil, err
			}
			if err = checkComponent(p.Name); err != nil {
				return nil, err
			}
			if p.Mode, err = c.u32("mode"); err != nil {
				return nil, err
			}
			if p.Exclusive, err = c.boolByte("exclusive"); err != nil {
				return nil, err
			}
			if p.Truncate, err = c.boolByte("truncate"); err != nil {
				return nil, err
			}
			if p.Valid, err = c.u32("valid mask"); err != nil {
				return nil, err
			}
			if p.Valid&^(uint32(setattrMode)|uint32(setattrAtime)|uint32(setattrMtime)) != 0 {
				return nil, protoErr(protoMalformed, "unknown bulkwrite valid bits %#x", p.Valid)
			}
			if p.SetMode, err = c.u32("mode"); err != nil {
				return nil, err
			}
			if p.AtimeKind, err = timeKind(c, "atime"); err != nil {
				return nil, err
			}
			if p.Atime, err = c.i64("atime"); err != nil {
				return nil, err
			}
			if p.MtimeKind, err = timeKind(c, "mtime"); err != nil {
				return nil, err
			}
			if p.Mtime, err = c.i64("mtime"); err != nil {
				return nil, err
			}
			size, err := c.u32("bulkwrite data length")
			if err != nil {
				return nil, err
			}
			if size > maxBulkWriteFile {
				return nil, protoErr(protoMalformed, "a bulkwrite file of %d bytes is over %d", size, maxBulkWriteFile)
			}
			if p.Data, err = c.take(int(size), "bulkwrite data"); err != nil {
				return nil, err
			}
			b.Puts = append(b.Puts, p)
		}
	case opBulkunlink:
		if b.Path, err = c.path(); err != nil {
			return nil, err
		}
		n, err := bulkCount(c, "bulkunlink")
		if err != nil {
			return nil, err
		}
		for i := 0; i < n; i++ {
			var u bulkUnlink
			if u.Name, err = c.u8str("bulkunlink name"); err != nil {
				return nil, err
			}
			if err = checkComponent(u.Name); err != nil {
				return nil, err
			}
			if u.ID, err = c.fileid(); err != nil {
				return nil, err
			}
			b.Unlinks = append(b.Unlinks, u)
		}
	case opFsync, opFsyncdir:
		if b.Path, err = c.path(); err != nil {
			return nil, err
		}
		if b.ID, err = c.fileid(); err != nil {
			return nil, err
		}
		if b.Datasync, err = c.boolByte("datasync"); err != nil {
			return nil, err
		}
	}
	return b, nil
}

// bulkCount reads a BULKWRITE or BULKUNLINK count: 1 to 256 entries (W4).
func bulkCount(c *cursor, what string) (int, error) {
	n, err := c.u16(what + " count")
	if err != nil {
		return 0, err
	}
	if n == 0 || n > maxBulkNames {
		return 0, protoErr(protoMalformed, "a %s of %d entries is outside 1 to %d", what, n, maxBulkNames)
	}
	return int(n), nil
}

func timeKind(c *cursor, what string) (uint8, error) {
	v, err := c.u8(what + " kind")
	if err != nil {
		return 0, err
	}
	if v > timeNow {
		return 0, protoErr(protoMalformed, "a time kind of %d is unknown", v)
	}
	return v, nil
}

func decodeReplyBody(c *cursor, op uint16) (*replyBody, error) {
	b := &replyBody{}
	errno, err := c.u32("errno")
	if err != nil {
		return nil, err
	}
	b.Errno = errno
	if errno == errnoStale {
		switch op {
		case opGetattr, opOpen, opRead, opSetattr, opCreate:
			// ESTALE carries the entry the runner saw, so the daemon can refresh the node
			// (plan §6.3.7; contract §6.4).
			e, err := c.entry()
			if err != nil {
				return nil, err
			}
			b.Entry = &e
		}
		return b, nil
	}
	if errno != 0 {
		return b, nil
	}
	switch op {
	case opTree:
		var n uint32
		if n, err = c.u32("tree entry count"); err != nil {
			return nil, err
		}
		for i := 0; i < int(n); i++ {
			var pe pathEntry
			if pe.Path, err = c.path(); err != nil {
				return nil, err
			}
			e, err := c.entry()
			if err != nil {
				return nil, err
			}
			if e.Name != "" {
				return nil, protoErr(protoMalformed, "a tree entry carries a name %q beside its path", e.Name)
			}
			pe.Kind, pe.Type, pe.Attrs, pe.Gen, pe.Target, pe.Errno = e.Kind, e.Type, e.Attrs, e.Gen, e.Target, e.Errno
			b.Tree = append(b.Tree, pe)
		}
	case opListdir:
		if b.Entries, err = c.entries(); err != nil {
			return nil, err
		}
	case opLookup:
		e, err := c.entry()
		if err != nil {
			return nil, err
		}
		b.Entry = &e
	case opGetattr, opOpen, opCreate, opSetattr:
		a, err := c.attrs()
		if err != nil {
			return nil, err
		}
		g, err := c.generation()
		if err != nil {
			return nil, err
		}
		b.Attrs = &a
		b.Gen = &g
	case opReadlink:
		if b.Target, err = c.u16str("link target"); err != nil {
			return nil, err
		}
	case opRead:
		g, err := c.generation()
		if err != nil {
			return nil, err
		}
		b.Gen = &g
		b.Data = c.b[c.off:]
		c.off = len(c.b)
	case opBulkread:
		n, err := c.u16("bulkread count")
		if err != nil {
			return nil, err
		}
		if n > maxBulkNames {
			return nil, protoErr(protoMalformed, "a bulkread reply of %d names is over %d", n, maxBulkNames)
		}
		for i := 0; i < int(n); i++ {
			var r bulkResult
			if r.Name, err = c.u8str("bulkread name"); err != nil {
				return nil, err
			}
			if err = checkComponent(r.Name); err != nil {
				return nil, err
			}
			outcome, err := c.u8("bulkread outcome")
			if err != nil {
				return nil, err
			}
			if outcome > bulkPrefetchEmpty {
				return nil, protoErr(protoMalformed, "a bulkread outcome of %d is unknown", outcome)
			}
			r.Outcome = outcome
			if outcome == bulkServed {
				if r.Gen, err = c.generation(); err != nil {
					return nil, err
				}
				n, err := c.u32("bulkread data length")
				if err != nil {
					return nil, err
				}
				p, err := c.take(int(n), "bulkread data")
				if err != nil {
					return nil, err
				}
				r.Data = p
			}
			b.Bulk = append(b.Bulk, r)
		}
	case opWrite:
		if b.Count, err = c.u32("write count"); err != nil {
			return nil, err
		}
		if b.GenBefore, err = c.generation(); err != nil {
			return nil, err
		}
		if b.GenAfter, err = c.generation(); err != nil {
			return nil, err
		}
	case opMkdir, opSymlink:
		a, err := c.attrs()
		if err != nil {
			return nil, err
		}
		b.Attrs = &a
		// Contract amendment 2026-12-10: a runner told `mkdir-generation` adds the new object's
		// generation, so the daemon needs no LOOKUP for its id. An older runner sends attributes only.
		if c.off < len(c.b) {
			g, err := c.generation()
			if err != nil {
				return nil, err
			}
			b.Gen = &g
		}
	case opBulkwrite, opBulkunlink:
		n, err := bulkCount(c, "bulk reply")
		if err != nil {
			return nil, err
		}
		for i := 0; i < n; i++ {
			var r bulkEntryResult
			if r.Errno, err = c.u32("entry errno"); err != nil {
				return nil, err
			}
			if r.Errno == 0 && op == opBulkwrite {
				a, err := c.attrs()
				if err != nil {
					return nil, err
				}
				g, err := c.generation()
				if err != nil {
					return nil, err
				}
				r.Attrs, r.Gen = &a, &g
			}
			b.Results = append(b.Results, r)
		}
	case opUnlink, opRmdir, opRename, opFsync, opFsyncdir:
		// empty success bodies
	case opStatfs:
		s := &statfsBody{}
		if s.Blocks, err = c.u64("blocks"); err != nil {
			return nil, err
		}
		if s.Bfree, err = c.u64("free blocks"); err != nil {
			return nil, err
		}
		if s.Files, err = c.u64("files"); err != nil {
			return nil, err
		}
		if s.Ffree, err = c.u64("free files"); err != nil {
			return nil, err
		}
		if s.Namelen, err = c.u32("name limit"); err != nil {
			return nil, err
		}
		b.Statfs = s
	}
	return b, nil
}

// ---- encode ----

type writer struct {
	b []byte
}

func (w *writer) u8(v uint8)   { w.b = append(w.b, v) }
func (w *writer) u16(v uint16) { w.b = binary.BigEndian.AppendUint16(w.b, v) }
func (w *writer) u32(v uint32) { w.b = binary.BigEndian.AppendUint32(w.b, v) }
func (w *writer) u64(v uint64) { w.b = binary.BigEndian.AppendUint64(w.b, v) }
func (w *writer) i64(v int64)  { w.u64(uint64(v)) }
func (w *writer) raw(p []byte) { w.b = append(w.b, p...) }

func (w *writer) boolByte(v bool) {
	if v {
		w.u8(1)
	} else {
		w.u8(0)
	}
}

func (w *writer) u8str(s string)  { w.u8(uint8(len(s))); w.raw([]byte(s)) }
func (w *writer) u16str(s string) { w.u16(uint16(len(s))); w.raw([]byte(s)) }

func (w *writer) path(p mountPath) {
	w.u8(uint8(len(p)))
	for _, c := range p {
		w.u8str(c)
	}
}

func (w *writer) fileid(f mountFileID) { w.u64(f.Dev); w.u64(f.Ino); w.i64(f.Btime) }

func (w *writer) generation(g mountGeneration) {
	w.fileid(g.ID)
	w.u64(g.Size)
	w.i64(g.Mtime)
	w.i64(g.Ctime)
	w.boolByte(g.Settled)
}

func (w *writer) attrs(a mountAttrs) {
	w.u32(a.Mode)
	w.u32(a.Nlink)
	w.u64(a.Size)
	w.i64(a.Mtime)
	w.i64(a.Atime)
	w.i64(a.Ctime)
}

func (w *writer) entry(e mountProtoEntry) {
	w.u8(uint8(e.Kind))
	w.u8str(e.Name)
	w.u8(uint8(e.Type))
	if e.Kind == entryRefused {
		w.u32(e.Errno)
		return
	}
	w.attrs(e.Attrs)
	w.generation(e.Gen)
	if e.Type == objTypeLink {
		w.u16str(e.Target)
	}
}

// encodeMountMessage writes one message back to its wire form (contract §2, §6).
func encodeMountMessage(m *mountMessage) ([]byte, error) {
	w := &writer{}
	w.u8(m.Type)
	w.u8(mountProtoVersion)
	w.u16(m.Op)
	w.u32(m.Flags)
	w.u64(m.ID)
	w.u64(m.Floor)
	w.u64(m.Seq)
	if m.Flags&flagSent != 0 {
		w.i64(m.Sent)
	} else {
		w.raw(make([]byte, 8))
	}
	switch b := m.Body.(type) {
	case *openBody:
		w.raw(b.K[:])
		w.u8(b.Mode)
		w.u32(b.Tk)
		w.u32(b.L)
		w.u32(b.MaxWrite)
		w.i64(b.T1)
		w.raw(b.LocalKey[:])
		w.u8(uint8(len(b.Excludes)))
		for _, e := range b.Excludes {
			w.u16str(e)
		}
		w.u8(uint8(len(b.Locals)))
		for _, p := range b.Locals {
			w.path(p)
		}
	case *readyBody:
		w.i64(b.T2)
		w.i64(b.T3)
	case *requestBody:
		encodeRequestBody(w, m.Op, b)
	case *replyBody:
		if err := encodeReplyBody(w, m.Op, b); err != nil {
			return nil, err
		}
	case *changeBody:
		w.u32(uint32(len(b.Changes)))
		for _, item := range b.Changes {
			w.path(item.Path)
			w.u8(uint8(item.Kind))
			w.boolByte(item.MayChanged)
			switch item.Kind {
			case entryServed:
				w.u8(uint8(item.Type))
				w.attrs(item.Attrs)
				w.generation(item.Gen)
				if item.Type == objTypeLink {
					w.u16str(item.Target)
				}
			case entryRefused:
				w.u8(uint8(item.Type))
				w.u32(item.Errno)
			}
		}
	case *trustBody:
		w.path(b.Path)
		w.boolByte(b.On)
	case *modeBody:
		w.boolByte(b.Refused)
	case *helloBody:
		w.raw(b.MountID[:])
		w.raw(b.Nr[:])
		w.i64(b.Clock)
	case *proveBody:
		w.raw(b.Nd[:])
		w.raw(b.Macd[:])
		w.u64(b.NextID)
	case *acceptBody:
		w.raw(b.Macr[:])
		w.u64(b.HighestIDSeen)
	case *refuseBody:
		w.u8(b.Reason)
	case *pingBody:
		w.i64(b.Clock)
	case *endBody:
		w.u8(b.Reason)
		w.u16str(b.Text)
	case *struct{}:
		// BARRIER, CANCEL and DRAIN carry no body.
	default:
		return nil, fmt.Errorf("cannot encode a body of type %T", m.Body)
	}
	if len(w.b) > maxMessage {
		return nil, protoErr(protoMalformed, "an encoded message of %d bytes is over %d", len(w.b), maxMessage)
	}
	return w.b, nil
}

func encodeRequestBody(w *writer, op uint16, b *requestBody) {
	switch op {
	case opTree, opStatfs:
	case opLookup:
		w.path(b.Parent)
		w.u8str(b.Name)
	case opGetattr, opReadlink, opListdir:
		w.path(b.Path)
		w.fileid(b.ID)
	case opOpen:
		w.path(b.Path)
		w.fileid(b.ID)
		w.boolByte(b.OpenTruncate)
	case opRead:
		w.path(b.Path)
		w.fileid(b.ID)
		w.u64(b.Offset)
		w.u32(b.Size)
	case opBulkread:
		w.path(b.Path)
		w.u16(uint16(len(b.Names)))
		for _, n := range b.Names {
			w.u8str(n.Name)
			w.generation(n.Gen)
		}
	case opWrite:
		w.path(b.Path)
		w.fileid(b.ID)
		w.u64(b.Offset)
		w.boolByte(b.Append)
		w.raw(b.Data)
	case opCreate:
		w.path(b.Parent)
		w.u8str(b.Name)
		w.u32(b.Mode)
		w.boolByte(b.Exclusive)
		w.boolByte(b.Truncate)
	case opMkdir:
		w.path(b.Parent)
		w.u8str(b.Name)
		w.u32(b.Mode)
	case opSymlink:
		w.path(b.Parent)
		w.u8str(b.Name)
		w.u16str(b.Target)
	case opUnlink, opRmdir:
		w.path(b.Parent)
		w.u8str(b.Name)
		w.fileid(b.ID)
	case opRename:
		w.path(b.Parent)
		w.u8str(b.Name)
		w.path(b.ToParent)
		w.u8str(b.ToName)
		w.fileid(b.ID)
		w.u32(b.Flags)
	case opSetattr:
		w.path(b.Path)
		w.fileid(b.ID)
		w.u32(b.Valid)
		w.u64(b.SetSize)
		w.u32(b.SetMode)
		w.u8(b.AtimeKind)
		w.i64(b.Atime)
		w.u8(b.MtimeKind)
		w.i64(b.Mtime)
	case opBulkwrite:
		w.path(b.Path)
		w.u16(uint16(len(b.Puts)))
		for _, p := range b.Puts {
			w.u8str(p.Name)
			w.u32(p.Mode)
			w.boolByte(p.Exclusive)
			w.boolByte(p.Truncate)
			w.u32(p.Valid)
			w.u32(p.SetMode)
			w.u8(p.AtimeKind)
			w.i64(p.Atime)
			w.u8(p.MtimeKind)
			w.i64(p.Mtime)
			w.u32(uint32(len(p.Data)))
			w.raw(p.Data)
		}
	case opBulkunlink:
		w.path(b.Path)
		w.u16(uint16(len(b.Unlinks)))
		for _, u := range b.Unlinks {
			w.u8str(u.Name)
			w.fileid(u.ID)
		}
	case opFsync, opFsyncdir:
		w.path(b.Path)
		w.fileid(b.ID)
		w.boolByte(b.Datasync)
	}
}

func encodeReplyBody(w *writer, op uint16, b *replyBody) error {
	w.u32(b.Errno)
	if b.Errno == errnoStale {
		switch op {
		case opGetattr, opOpen, opRead, opSetattr, opCreate:
			if b.Entry == nil {
				return fmt.Errorf("an ESTALE reply of op %d carries no entry", op)
			}
			w.entry(*b.Entry)
		}
		return nil
	}
	if b.Errno != 0 {
		return nil
	}
	switch op {
	case opTree:
		w.u32(uint32(len(b.Tree)))
		for _, pe := range b.Tree {
			w.path(pe.Path)
			w.entry(mountProtoEntry{Kind: pe.Kind, Type: pe.Type, Attrs: pe.Attrs, Gen: pe.Gen, Target: pe.Target, Errno: pe.Errno})
		}
	case opListdir:
		w.u32(uint32(len(b.Entries)))
		for _, e := range b.Entries {
			w.entry(e)
		}
	case opLookup:
		if b.Entry == nil {
			return fmt.Errorf("a LOOKUP reply carries no entry")
		}
		w.entry(*b.Entry)
	case opGetattr, opOpen, opCreate, opSetattr:
		if b.Attrs == nil || b.Gen == nil {
			return fmt.Errorf("a reply of op %d lacks attributes or generation", op)
		}
		w.attrs(*b.Attrs)
		w.generation(*b.Gen)
	case opReadlink:
		w.u16str(b.Target)
	case opRead:
		if b.Gen == nil {
			return fmt.Errorf("a READ reply carries no generation")
		}
		w.generation(*b.Gen)
		w.raw(b.Data)
	case opBulkread:
		w.u16(uint16(len(b.Bulk)))
		for _, r := range b.Bulk {
			w.u8str(r.Name)
			w.u8(r.Outcome)
			if r.Outcome == bulkServed {
				w.generation(r.Gen)
				w.u32(uint32(len(r.Data)))
				w.raw(r.Data)
			}
		}
	case opWrite:
		w.u32(b.Count)
		w.generation(b.GenBefore)
		w.generation(b.GenAfter)
	case opMkdir, opSymlink:
		if b.Attrs == nil {
			return fmt.Errorf("a reply of op %d carries no attributes", op)
		}
		w.attrs(*b.Attrs)
		if b.Gen != nil {
			w.generation(*b.Gen)
		}
	case opBulkwrite, opBulkunlink:
		w.u16(uint16(len(b.Results)))
		for _, r := range b.Results {
			w.u32(r.Errno)
			if r.Errno == 0 && op == opBulkwrite {
				if r.Attrs == nil || r.Gen == nil {
					return fmt.Errorf("a BULKWRITE entry lacks attributes or generation")
				}
				w.attrs(*r.Attrs)
				w.generation(*r.Gen)
			}
		}
	case opUnlink, opRmdir, opRename, opFsync, opFsyncdir:
	case opStatfs:
		if b.Statfs == nil {
			return fmt.Errorf("a STATFS reply carries no body")
		}
		w.u64(b.Statfs.Blocks)
		w.u64(b.Statfs.Bfree)
		w.u64(b.Statfs.Files)
		w.u64(b.Statfs.Ffree)
		w.u32(b.Statfs.Namelen)
	}
	return nil
}

// ---- fragments (contract §1) ----

const fragmentFlagMore = 0x01

// splitMessage cuts a message into fragments: each at most 1 MiB of payload, MORE set on every
// fragment but the last.
func splitMessage(wire []byte) [][]byte {
	var out [][]byte
	for off := 0; off < len(wire); {
		n := maxFragmentData
		if len(wire)-off < n {
			n = len(wire) - off
		}
		f := make([]byte, 0, n+1)
		if off+n < len(wire) {
			f = append(f, fragmentFlagMore)
		} else {
			f = append(f, 0)
		}
		f = append(f, wire[off:off+n]...)
		out = append(out, f)
		off += n
	}
	return out
}

// joinFragments reassembles a message from its fragments (contract §1).
func joinFragments(frags [][]byte) ([]byte, error) {
	var out []byte
	for i, f := range frags {
		if len(f) == 0 {
			return nil, protoErr(protoMalformed, "an empty fragment")
		}
		more := f[0]&fragmentFlagMore != 0
		if f[0]&^fragmentFlagMore != 0 {
			return nil, protoErr(protoMalformed, "unknown fragment flag bits %#x", f[0])
		}
		if !more && i != len(frags)-1 {
			return nil, protoErr(protoMalformed, "a fragment without MORE before the last")
		}
		if more && i == len(frags)-1 {
			return nil, protoErr(protoMalformed, "a trailing MORE with nothing behind it")
		}
		out = append(out, f[1:]...)
		if len(out) > maxMessage {
			return nil, protoErr(protoMalformed, "a message of %d bytes is over %d", len(out), maxMessage)
		}
	}
	return out, nil
}

// ---- the id table's rules (plan §6.4.2; contract §8) ----

// checkMutatingID applies the runner's rules to the id of a mutating request. The table maps id to
// the request's SHA-256 digest. It returns true when the id is already in the table (a duplicate,
// to be answered from the stored reply), false when the id is new, and a protocol error otherwise.
func checkMutatingID(id, floor, highestSeen uint64, table map[uint64][32]byte, digest [32]byte) (duplicate bool, err error) {
	if id < floor {
		return false, protoErr(protoIDBelowFloor, "id %d is below the floor %d", id, floor)
	}
	if stored, ok := table[id]; ok {
		if stored != digest {
			return false, protoErr(protoIDDigestMismatch, "id %d again with another digest", id)
		}
		return true, nil
	}
	if id > highestSeen {
		if len(table) >= idTableWindow {
			return false, protoErr(protoIDWindowFull, "a new id while %d entries are held", len(table))
		}
		return false, nil
	}
	return false, protoErr(protoIDSkipped, "id %d was skipped and is not in the table", id)
}

// checkTreeAllowed enforces "one TREE per mount, of the root" (plan §4; contract §8).
func checkTreeAllowed(treeDone bool, path mountPath) error {
	if treeDone {
		return protoErr(protoSecondTree, "a second TREE")
	}
	if len(path) != 0 {
		return protoErr(protoSecondTree, "a TREE of a path that is not the root")
	}
	return nil
}

// checkPingsWaiting enforces the 16-waiting-PING bound of plan §4 (contract §8).
func checkPingsWaiting(waiting int) error {
	if waiting > maxWaitingPings {
		return protoErr(protoPingOverflow, "%d PINGs waiting is over %d", waiting, maxWaitingPings)
	}
	return nil
}

// ---- the handshake MACs (plan §6.5; contract §7) ----

const (
	macLabelDaemon = "orbit-mount/1 daemon"
	macLabelRunner = "orbit-mount/1 runner"
)

func hmacSHA256(k []byte, label string, mountID []byte, epoch uint64, a, b []byte) [32]byte {
	h := hmac.New(sha256.New, k)
	h.Write([]byte(label))
	h.Write(mountID)
	var e [8]byte
	binary.BigEndian.PutUint64(e[:], epoch)
	h.Write(e[:])
	h.Write(a)
	h.Write(b)
	var out [32]byte
	copy(out[:], h.Sum(nil))
	return out
}

// macDaemonProof is the PROVE message's MACd: HMAC(K, "orbit-mount/1 daemon" ‖ id ‖ e ‖ Nr ‖ Nd).
func macDaemonProof(k, mountID []byte, epoch uint64, nr, nd []byte) [32]byte {
	return hmacSHA256(k, macLabelDaemon, mountID, epoch, nr, nd)
}

// macRunnerProof is the ACCEPT message's MACr: HMAC(K, "orbit-mount/1 runner" ‖ id ‖ e ‖ Nd ‖ Nr).
func macRunnerProof(k, mountID []byte, epoch uint64, nr, nd []byte) [32]byte {
	return hmacSHA256(k, macLabelRunner, mountID, epoch, nd, nr)
}
