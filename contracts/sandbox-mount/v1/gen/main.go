// Command genvectors regenerates contracts/sandbox-mount/v1/vectors.json, the golden vectors of the
// sandbox worktree mount protocol v1 (see README.md in this directory). It is a third, independent
// encoder of the contract; TestMountProtocolVectors in src/sandbox-init and in src/runner-go/mountfs
// verifies those modules' decoders and encoders against the bytes written here.
package main

import (
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// ---- byte builder (big-endian throughout, README §0) ----

type buf struct{ b []byte }

func (w *buf) u8(v uint8)      { w.b = append(w.b, v) }
func (w *buf) u16(v uint16)    { w.b = append(w.b, byte(v>>8), byte(v)) }
func (w *buf) u32(v uint32)    { w.b = append(w.b, byte(v>>24), byte(v>>16), byte(v>>8), byte(v)) }
func (w *buf) u64(v uint64)    { for s := 7; s >= 0; s-- { w.b = append(w.b, byte(v>>uint(s*8))) } }
func (w *buf) i64(v int64)     { w.u64(uint64(v)) }
func (w *buf) raw(p []byte)    { w.b = append(w.b, p...) }

func (w *buf) u8str(s string)  { w.u8(uint8(len(s))); w.raw([]byte(s)) }
func (w *buf) u16str(s string) { w.u16(uint16(len(s))); w.raw([]byte(s)) }

func (w *buf) path(comps []string) {
	w.u8(uint8(len(comps)))
	for _, c := range comps {
		w.u8str(c)
	}
}

type fileID struct {
	dev, ino uint64
	btime    int64
}

func (w *buf) fileid(f fileID) { w.u64(f.dev); w.u64(f.ino); w.i64(f.btime) }

type generation struct {
	id            fileID
	size          uint64
	mtime, ctime  int64
	settled       bool
}

func (w *buf) gen(g generation) {
	w.fileid(g.id)
	w.u64(g.size)
	w.i64(g.mtime)
	w.i64(g.ctime)
	if g.settled {
		w.u8(1)
	} else {
		w.u8(0)
	}
}

type attrs struct {
	mode          uint32
	nlink         uint32
	size          uint64
	mtime, atime, ctime int64
}

func (w *buf) attrs(a attrs) {
	w.u32(a.mode)
	w.u32(a.nlink)
	w.u64(a.size)
	w.i64(a.mtime)
	w.i64(a.atime)
	w.i64(a.ctime)
}

const (
	entryServed  = 1
	entryRefused = 2

	typeFile  = 1
	typeDir   = 2
	typeLink  = 3
	typeFIFO  = 4
	typeSock  = 5
	typeChar  = 6
	typeBlock = 7
)

type entry struct {
	kind   int
	name   string
	typ    int
	attrs  attrs
	gen    generation
	target string // symlinks only
	errno  uint32 // refused only
}

func (w *buf) entry(e entry) {
	w.u8(uint8(e.kind))
	w.u8str(e.name)
	w.u8(uint8(e.typ))
	switch e.kind {
	case entryServed:
		w.attrs(e.attrs)
		w.gen(e.gen)
		if e.typ == typeLink {
			w.u16str(e.target)
		}
	case entryRefused:
		w.u32(e.errno)
	}
}

// ---- header (README §2) ----

const (
	typeOpen    = 1
	typeReady   = 2
	typeRequest = 3
	typeReply   = 4
	typeChange  = 5
	typeTrust   = 6
	typeMode    = 7
	typeBarrier = 8
	typeCancel  = 9
	typeHello   = 10
	typeProve   = 11
	typeAccept  = 12
	typeRefuse  = 13
	typePing    = 14
	typePong    = 15
	typeEnd     = 16
	typeDrain   = 17
)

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
	opBulkwrite  = 20
	opBulkunlink = 21
)

const (
	flagMore     = 0x01
	flagPrefetch = 0x02
	flagSent     = 0x04 // the reserved bytes hold the runner's send clock (README, amendment 2026-12-18)
)

var opNames = map[int]string{
	opTree: "TREE", opLookup: "LOOKUP", opGetattr: "GETATTR", opReadlink: "READLINK",
	opListdir: "LISTDIR", opOpen: "OPEN", opRead: "READ", opBulkread: "BULKREAD",
	opWrite: "WRITE", opCreate: "CREATE", opMkdir: "MKDIR", opSymlink: "SYMLINK",
	opUnlink: "UNLINK", opRmdir: "RMDIR", opRename: "RENAME", opSetattr: "SETATTR",
	opFsync: "FSYNC", opFsyncdir: "FSYNCDIR", opStatfs: "STATFS",
	opBulkwrite: "BULKWRITE", opBulkunlink: "BULKUNLINK",
}

var typeNames = map[int]string{
	typeOpen: "OPEN", typeReady: "READY", typeRequest: "REQUEST", typeReply: "REPLY",
	typeChange: "CHANGE", typeTrust: "TRUST", typeMode: "MODE", typeBarrier: "BARRIER",
	typeCancel: "CANCEL", typeHello: "HELLO", typeProve: "PROVE", typeAccept: "ACCEPT",
	typeRefuse: "REFUSE", typePing: "PING", typePong: "PONG", typeEnd: "END", typeDrain: "DRAIN",
}

func msg(typ, op int, flags uint32, id, floor, seq uint64, body *buf) []byte {
	return sentMsg(typ, op, flags, id, floor, seq, 0, body)
}

// sentMsg is msg with the reserved bytes given: the runner's send clock under SENT.
func sentMsg(typ, op int, flags uint32, id, floor, seq uint64, sent int64, body *buf) []byte {
	h := &buf{}
	h.u8(uint8(typ))
	h.u8(1) // version
	h.u16(uint16(op))
	h.u32(flags)
	h.u64(id)
	h.u64(floor)
	h.u64(seq)
	h.i64(sent) // reserved: zero, or the send clock under SENT
	h.raw(body.b)
	return h.b
}

// ---- fragments (README §1) ----

const fragDataMax = (1 << 20) - 1 // 1 MiB of payload, minus the flags byte

func fragments(wire []byte) [][]byte {
	var out [][]byte
	for off := 0; off < len(wire); {
		n := fragDataMax
		if len(wire)-off < n {
			n = len(wire) - off
		}
		f := make([]byte, 0, n+1)
		if off+n < len(wire) {
			f = append(f, flagMore)
		} else {
			f = append(f, 0)
		}
		f = append(f, wire[off:off+n]...)
		out = append(out, f)
		off += n
	}
	return out
}

// ---- vector file ----

type headerVec struct {
	Type  string   `json:"type"`
	Op    string   `json:"op,omitempty"`
	Flags []string `json:"flags"`
	ID    uint64   `json:"id"`
	Floor uint64   `json:"floor"`
	Seq   uint64   `json:"seq"`
	Sent  int64    `json:"sent,omitempty"` // the send clock, under SENT
}

type expectVec struct {
	EntryKinds     []string `json:"entryKinds,omitempty"`
	Settled        *bool    `json:"settled,omitempty"`
	Truncate       *bool    `json:"truncate,omitempty"`
	Exclusive      *bool    `json:"exclusive,omitempty"`
	LeftOutReasons []string `json:"leftOutReasons,omitempty"`
	EstaleEntry    *bool    `json:"estaleEntry,omitempty"`
	DataBytes      int      `json:"dataBytes,omitempty"`
}

type messageVec struct {
	Name      string     `json:"name"`
	Note      string     `json:"note"`
	Wire      []byte     `json:"wire"`
	Fragments [][]byte   `json:"fragments,omitempty"`
	Header    headerVec  `json:"header"`
	Expect    *expectVec `json:"expect,omitempty"`
}

type idTableScenario struct {
	Floor           uint64 `json:"floor"`
	HighestSeen     uint64 `json:"highestSeen"`
	Table           []struct {
		ID     uint64 `json:"id"`
		Digest string `json:"digest"`
	} `json:"table"`
	IncomingID     uint64 `json:"incomingId"`
	IncomingDigest string `json:"incomingDigest"`
}

type errorVec struct {
	Name     string            `json:"name"`
	Code     string            `json:"code"`
	Wire     []byte            `json:"wire,omitempty"`
	Scenario *idTableScenario  `json:"scenario,omitempty"`
	Extra    map[string]any    `json:"extra,omitempty"`
}

type macVec struct {
	Name    string `json:"name"`
	K       string `json:"k"`
	MountID string `json:"mountId"`
	Epoch   uint64 `json:"epoch"`
	Nr      string `json:"nr"`
	Nd      string `json:"nd"`
	Macd    string `json:"macd"`
	Macr    string `json:"macr"`
}

// tlsKeyVec is the direct transport's key derivation (README §11): each seed, and the Ed25519
// public key it makes.
type tlsKeyVec struct {
	Name         string `json:"name"`
	K            string `json:"k"`
	MountID      string `json:"mountId"`
	DaemonSeed   string `json:"daemonSeed"`
	DaemonPublic string `json:"daemonPublic"`
	RunnerSeed   string `json:"runnerSeed"`
	RunnerPublic string `json:"runnerPublic"`
}

type vectorFile struct {
	Version        int          `json:"version"`
	Messages       []messageVec `json:"messages"`
	ProtocolErrors []errorVec   `json:"protocolErrors"`
	MACVectors     []macVec     `json:"macVectors"`
	TLSKeyVectors  []tlsKeyVec  `json:"tlsKeyVectors"`
}

func flagNames(flags uint32) []string {
	var out []string
	if flags&flagMore != 0 {
		out = append(out, "MORE")
	}
	if flags&flagPrefetch != 0 {
		out = append(out, "PREFETCH")
	}
	if flags&flagSent != 0 {
		out = append(out, "SENT")
	}
	return out
}

func hdr(typ, op int, flags uint32, id, floor, seq uint64) headerVec {
	return headerVec{Type: typeNames[typ], Op: opNames[op], Flags: flagNames(flags), ID: id, Floor: floor, Seq: seq}
}

func boolp(v bool) *bool { return &v }

// Fixed values, so the vectors are reproducible.
func bytes32(start byte) []byte { b := make([]byte, 32); for i := range b { b[i] = start + byte(i) }; return b }

var (
	vecK       = bytes32(0x00)
	vecMountID = bytes32(0x10)[:16]
	vecNr      = bytes32(0x40)
	vecNd      = bytes32(0x60)
)

func digestOf(s string) string { sum := sha256.Sum256([]byte(s)); return hex.EncodeToString(sum[:]) }

func settledGen(dev, ino, size uint64) generation {
	return generation{id: fileID{dev: dev, ino: ino, btime: 1700000000_000000000},
		size: size, mtime: 1700000100_000000000, ctime: 1700000100_000000000, settled: true}
}

func unsettledGen(dev, ino, size uint64) generation {
	g := settledGen(dev, ino, size)
	g.settled = false
	return g
}

func fileAttrs(mode, nlink uint32, size uint64) attrs {
	return attrs{mode: mode, nlink: nlink, size: size,
		mtime: 1700000100_000000000, atime: 1700000200_000000000, ctime: 1700000100_000000000}
}

func main() {
	vf := vectorFile{Version: 1}
	add := func(name, note string, typ, op int, flags uint32, id, floor, seq uint64, body *buf, ex *expectVec) {
		wire := msg(typ, op, flags, id, floor, seq, body)
		v := messageVec{Name: name, Note: note, Wire: wire, Header: hdr(typ, op, flags, id, floor, seq), Expect: ex}
		if len(wire) > fragDataMax {
			v.Fragments = fragments(wire)
		}
		vf.Messages = append(vf.Messages, v)
	}
	// Every REPLY body opens with errno u32 (README §6.4); addReply writes it.
	addReply := func(name, note string, errno uint32, op int, flags uint32, id uint64, body *buf, ex *expectVec) {
		b := &buf{}
		b.u32(errno)
		b.raw(body.b)
		add(name, note, typeReply, op, flags, id, 0, 0, b, ex)
	}

	fidA := fileID{dev: 0x801, ino: 1001, btime: 1700000000_000000000}
	fidB := fileID{dev: 0x801, ino: 1002, btime: 1700000001_000000000}
	fidNoBirth := fileID{dev: 0x801, ino: 1003, btime: 0} // a file system with no birth time (README §5.2)

	// OPEN (README §6.1): K, mode, t_k, L, max_write, t1, the local key, excludes and locals.
	b := &buf{}
	b.raw(vecK)
	b.u8(1)                  // read-write
	b.u32(1000)              // t_k, ms
	b.u32(60)                // L, s
	b.u32(1 << 20)           // max_write
	b.i64(1700000300_000000000) // t1
	b.raw([]byte("0123456789abcdef"))
	b.u8(2)
	b.u16str("node_modules/")
	b.u16str("target/")
	b.u8(1)
	b.path([]string{"vendor"})
	add("open", "OPEN with the local key, the exclude list and one local directory (README §6.1).",
		typeOpen, 0, 0, 0, 0, 0, b, nil)

	// READY
	b = &buf{}
	b.i64(1700000300_010000000)
	b.i64(1700000300_020000000)
	add("ready", "READY with the daemon's clock at receipt (t2) and at sending (t3).",
		typeReady, 0, 0, 0, 5, 3, b, nil)

	// REQUEST TREE
	add("request-tree", "REQUEST TREE: empty body, the root, once per mount (README §4).",
		typeRequest, opTree, 0, 1, 1, 0, &buf{}, nil)

	// REPLY TREE, two chunks (MORE): each record is the entry's path from the root, then the entry
	// with its name empty (contract §6.4, amended 2026-12-05: a flat list of named entries could not
	// rebuild a hierarchy). Chunk 1: a served directory, a served file under it under a settled
	// generation, a listed-refused FIFO (EACCES, E29); chunk 2: a served symlink with its target.
	treeEntry := func(c *buf, path []string, e entry) {
		c.path(path)
		e.name = ""
		c.entry(e)
	}
	chunk1 := &buf{}
	chunk1.u32(3)
	treeEntry(chunk1, []string{"pkg"}, entry{kind: entryServed, typ: typeDir,
		attrs: fileAttrs(0o40755, 3, 4096), gen: settledGen(0x801, 900, 4096)})
	treeEntry(chunk1, []string{"pkg", "main.go"}, entry{kind: entryServed, typ: typeFile,
		attrs: fileAttrs(0o100644, 1, 1234), gen: settledGen(0x801, 901, 1234)})
	treeEntry(chunk1, []string{"fifo"}, entry{kind: entryRefused, typ: typeFIFO, errno: 13})
	addReply("reply-tree-chunk-1", "REPLY TREE, chunk 1 of 2 (MORE): path-carrying records — a served directory, a served file under it under a settled generation, a listed-refused FIFO (EACCES, E29).", 0, opTree, flagMore, 1, chunk1, &expectVec{EntryKinds: []string{"served", "listed-refused"}, Settled: boolp(true)})
	chunk2 := &buf{}
	chunk2.u32(1)
	treeEntry(chunk2, []string{"link"}, entry{kind: entryServed, typ: typeLink, target: "pkg/main.go",
		attrs: fileAttrs(0o120777, 1, 11), gen: settledGen(0x801, 902, 11)})
	addReply("reply-tree-chunk-2", "REPLY TREE, final chunk (no MORE): a served symlink with its target.", 0, opTree, 0, 1, chunk2, &expectVec{EntryKinds: []string{"served"}})

	// REQUEST LOOKUP
	b = &buf{}
	b.path([]string{"pkg"})
	b.u8str("main.go")
	add("request-lookup", "REQUEST LOOKUP: parent path and name.",
		typeRequest, opLookup, 0, 2, 2, 0, b, nil)

	// REPLY LOOKUP: a served file under an unsettled generation.
	b = &buf{}
	b.entry(entry{kind: entryServed, name: "main.go", typ: typeFile,
		attrs: fileAttrs(0o100644, 1, 1234), gen: unsettledGen(0x801, 901, 1234)})
	addReply("reply-lookup", "REPLY LOOKUP: a served file entry under an unsettled generation (README §5.3).", 0, opLookup, 0, 2, b, &expectVec{EntryKinds: []string{"served"}, Settled: boolp(false)})

	// REQUEST / REPLY GETATTR
	b = &buf{}
	b.path([]string{"pkg", "main.go"})
	b.fileid(fidA)
	add("request-getattr", "REQUEST GETATTR: path with the expected file id.",
		typeRequest, opGetattr, 0, 3, 3, 0, b, nil)
	b = &buf{}
	b.attrs(fileAttrs(0o100644, 1, 1234))
	b.gen(settledGen(0x801, 1001, 1234))
	addReply("reply-getattr", "REPLY GETATTR: attributes and generation.", 0, opGetattr, 0, 3, b, nil)

	// REQUEST / REPLY READLINK
	b = &buf{}
	b.path([]string{"link"})
	b.fileid(fidB)
	add("request-readlink", "REQUEST READLINK: path with the expected file id.",
		typeRequest, opReadlink, 0, 4, 4, 0, b, nil)
	b = &buf{}
	b.u16str("pkg/main.go")
	addReply("reply-readlink", "REPLY READLINK: the target's bytes.", 0, opReadlink, 0, 4, b, nil)

	// REQUEST / REPLY LISTDIR (chunked, MORE)
	b = &buf{}
	b.path([]string{"pkg"})
	b.fileid(fileID{dev: 0x801, ino: 900, btime: 1700000000_000000000})
	add("request-listdir", "REQUEST LISTDIR: the directory's path with its expected file id.",
		typeRequest, opListdir, 0, 5, 5, 0, b, nil)
	lc1 := &buf{}
	lc1.u32(2)
	lc1.entry(entry{kind: entryServed, name: "main.go", typ: typeFile,
		attrs: fileAttrs(0o100644, 1, 1234), gen: settledGen(0x801, 901, 1234)})
	lc1.entry(entry{kind: entryRefused, name: "icloud.bin", typ: typeFile, errno: 13})
	addReply("reply-listdir-chunk-1", "REPLY LISTDIR, chunk 1 of 2 (MORE): a served file and a listed-refused dataless file (EACCES, E24).", 0, opListdir, flagMore, 5, lc1, &expectVec{EntryKinds: []string{"served", "listed-refused"}})
	lc2 := &buf{}
	lc2.u32(1)
	lc2.entry(entry{kind: entryServed, name: "util.go", typ: typeFile,
		attrs: fileAttrs(0o100644, 1, 567), gen: settledGen(0x801, 903, 567)})
	addReply("reply-listdir-chunk-2", "REPLY LISTDIR, final chunk (no MORE).", 0, opListdir, 0, 5, lc2, nil)

	// REQUEST OPEN with truncate; REPLY OPEN
	b = &buf{}
	b.path([]string{"pkg", "main.go"})
	b.fileid(fidA)
	b.u8(1) // truncate (the kernel's O_TRUNC, README §6.3)
	add("request-open-truncate", "REQUEST OPEN with truncate set (the kernel's O_TRUNC).",
		typeRequest, opOpen, 0, 6, 6, 0, b, nil)
	b = &buf{}
	b.attrs(fileAttrs(0o100644, 1, 0))
	b.gen(settledGen(0x801, 1001, 0))
	addReply("reply-open", "REPLY OPEN: attributes and generation after the truncate.", 0, opOpen, 0, 6, b, nil)

	// REQUEST / REPLY READ
	b = &buf{}
	b.path([]string{"pkg", "main.go"})
	b.fileid(fidA)
	b.u64(4096)
	b.u32(65536)
	add("request-read", "REQUEST READ: offset and size.",
		typeRequest, opRead, 0, 7, 7, 0, b, nil)
	b = &buf{}
	b.gen(settledGen(0x801, 1001, 70000))
	data := make([]byte, 65536)
	for i := range data {
		data[i] = byte(i % 251)
	}
	b.raw(data)
	addReply("reply-read", "REPLY READ: the generation the bytes were read under, then the bytes.", 0, opRead, 0, 7, b, &expectVec{DataBytes: 65536, Settled: boolp(true)})

	// REQUEST BULKREAD: three names, each with the generation the daemon expects.
	b = &buf{}
	b.path([]string{"pkg"})
	b.u16(3)
	b.u8str("main.go")
	b.gen(settledGen(0x801, 901, 1234))
	b.u8str("util.go")
	b.gen(settledGen(0x801, 903, 567))
	b.u8str("big.bin")
	b.gen(unsettledGen(0x801, 904, 1<<20))
	add("request-bulkread", "REQUEST BULKREAD: a directory and names, each with the generation the daemon expects; the first is the file a process waits on.",
		typeRequest, opBulkread, 0, 8, 8, 0, b, nil)

	// REQUEST BULKREAD marked PREFETCH: no process waits on any of it.
	b = &buf{}
	b.path([]string{"pkg"})
	b.u16(2)
	b.u8str("a.go")
	b.gen(settledGen(0x801, 905, 100))
	b.u8str("b.go")
	b.gen(settledGen(0x801, 906, 200))
	add("request-bulkread-prefetch", "REQUEST BULKREAD with PREFETCH set: no process waits on it (README §2).",
		typeRequest, opBulkread, flagPrefetch, 9, 9, 0, b, nil)

	// REPLY BULKREAD: one served file, and one name left out for each of the four reasons (README §6.4).
	b = &buf{}
	b.u16(5)
	b.u8str("main.go")
	b.u8(0) // served
	b.gen(settledGen(0x801, 901, 1234))
	b.u32(1234)
	payload := make([]byte, 1234)
	for i := range payload {
		payload[i] = byte(i % 251)
	}
	b.raw(payload)
	b.u8str("util.go")
	b.u8(1) // changed or vanished
	b.u8str("big.bin")
	b.u8(2) // over 256 KiB
	b.u8str("fifo")
	b.u8(3) // not a regular file the mount serves
	b.u8str("later.go")
	b.u8(4) // the prefetch bucket is empty
	addReply("reply-bulkread-left-out", "REPLY BULKREAD: one served file, and one name left out for each reason: changed or vanished, over 256 KiB, not a served regular file, the prefetch bucket empty.", 0, opBulkread, 0, 8, b, &expectVec{LeftOutReasons: []string{"CHANGED", "TOO_LARGE", "NOT_SERVED_FILE", "PREFETCH_EMPTY"}})

	// REQUEST WRITE (small, append); REPLY WRITE
	b = &buf{}
	b.path([]string{"log.txt"})
	b.fileid(fidB)
	b.u64(128)
	b.u8(1) // append: written at the end of the runner's file whatever the offset says (README §6.3)
	wdata := make([]byte, 4096)
	for i := range wdata {
		wdata[i] = byte(i % 251)
	}
	b.raw(wdata)
	add("request-write-append", "REQUEST WRITE: offset, the append mark and 4 KiB of data.",
		typeRequest, opWrite, 0, 10, 10, 0, b, &expectVec{DataBytes: 4096})
	b = &buf{}
	b.u32(4096)
	b.gen(unsettledGen(0x801, 1002, 128))
	b.gen(unsettledGen(0x801, 1002, 4224))
	addReply("reply-write", "REPLY WRITE: the count, the generation before and the generation after.", 0, opWrite, 0, 10, b, nil)

	// REQUEST WRITE of 1 MiB: longer than one fragment, so it travels as two (README §1).
	b = &buf{}
	b.path([]string{"out.bin"})
	b.fileid(fidNoBirth)
	b.u64(0)
	b.u8(0)
	big := make([]byte, 1<<20)
	for i := range big {
		big[i] = byte(i % 251)
	}
	b.raw(big)
	add("request-write-1mib", "REQUEST WRITE of 1 MiB: the message is over one fragment's 1 MiB - 1 of data and travels as two fragments (README §1).",
		typeRequest, opWrite, 0, 11, 11, 0, b, &expectVec{DataBytes: 1 << 20})

	// REQUEST CREATE with truncate; REQUEST CREATE with exclusive.
	b = &buf{}
	b.path([]string{"pkg"})
	b.u8str("new.go")
	b.u32(0o100644)
	b.u8(0) // exclusive
	b.u8(1) // truncate (README §6.3)
	add("request-create-truncate", "REQUEST CREATE with truncate set, from the kernel's O_TRUNC (README §6.3).",
		typeRequest, opCreate, 0, 12, 12, 0, b, &expectVec{Truncate: boolp(true), Exclusive: boolp(false)})
	b = &buf{}
	b.path([]string{"pkg"})
	b.u8str("only-once.go")
	b.u32(0o100644)
	b.u8(1) // exclusive
	b.u8(0) // truncate
	add("request-create-exclusive", "REQUEST CREATE with exclusive set: an existing name is EEXIST, nothing truncated.",
		typeRequest, opCreate, 0, 13, 13, 0, b, &expectVec{Truncate: boolp(false), Exclusive: boolp(true)})

	// REPLY CREATE
	b = &buf{}
	b.attrs(fileAttrs(0o100644, 1, 0))
	b.gen(unsettledGen(0x801, 1007, 0))
	addReply("reply-create", "REPLY CREATE: attributes and the (unsettled) generation of the new file.", 0, opCreate, 0, 12, b, &expectVec{Settled: boolp(false)})

	// REQUEST / REPLY MKDIR
	b = &buf{}
	b.path([]string{"pkg"})
	b.u8str("sub")
	b.u32(0o40755)
	add("request-mkdir", "REQUEST MKDIR: parent, name, mode.",
		typeRequest, opMkdir, 0, 14, 14, 0, b, nil)
	b = &buf{}
	b.attrs(fileAttrs(0o40755, 2, 4096))
	addReply("reply-mkdir", "REPLY MKDIR: attributes.", 0, opMkdir, 0, 14, b, nil)
	b = &buf{}
	b.attrs(fileAttrs(0o40755, 2, 4096))
	b.gen(unsettledGen(0x801, 1008, 4096))
	addReply("reply-mkdir-generation", "REPLY MKDIR to a daemon that announced mkdir-generation (README, amendment 2026-12-10): attributes and the new directory's (unsettled) generation.", 0, opMkdir, 0, 14, b, &expectVec{Settled: boolp(false)})

	// REQUEST / REPLY SYMLINK
	b = &buf{}
	b.path([]string{"pkg"})
	b.u8str("alias")
	b.u16str("main.go")
	add("request-symlink", "REQUEST SYMLINK: parent, name, target.",
		typeRequest, opSymlink, 0, 15, 15, 0, b, nil)
	b = &buf{}
	b.attrs(fileAttrs(0o120777, 1, 7))
	addReply("reply-symlink", "REPLY SYMLINK: attributes.", 0, opSymlink, 0, 15, b, nil)
	b = &buf{}
	b.attrs(fileAttrs(0o120777, 1, 7))
	b.gen(unsettledGen(0x801, 1009, 7))
	addReply("reply-symlink-generation", "REPLY SYMLINK to a daemon that announced mkdir-generation (README, amendment 2026-12-10): attributes and the new link's (unsettled) generation.", 0, opSymlink, 0, 15, b, &expectVec{Settled: boolp(false)})

	// REQUEST / REPLY UNLINK
	b = &buf{}
	b.path([]string{"pkg"})
	b.u8str("old.go")
	b.fileid(fidA)
	add("request-unlink", "REQUEST UNLINK: parent, name, the target's expected file id.",
		typeRequest, opUnlink, 0, 16, 16, 0, b, nil)
	addReply("reply-unlink", "REPLY UNLINK: empty success body.", 0, opUnlink, 0, 16, &buf{}, nil)

	// REQUEST / REPLY BULKWRITE (W4 amendment 2026-12-10): two new files of one directory, the second
	// with a folded SETATTR (a mode and a literal mtime); the reply refuses the first.
	b = &buf{}
	b.path([]string{"pkg"})
	b.u16(2)
	b.u8str("a.txt")
	b.u32(0o100644)
	b.u8(0) // exclusive
	b.u8(1) // truncate
	b.u32(0)
	b.u32(0)
	b.u8(0)
	b.i64(0)
	b.u8(0)
	b.i64(0)
	b.u32(5)
	b.raw([]byte("hello"))
	b.u8str("b.sh")
	b.u32(0o100644)
	b.u8(1) // exclusive
	b.u8(0)
	b.u32(0x2 | 0x8) // mode | mtime
	b.u32(0o755)
	b.u8(0)
	b.i64(0)
	b.u8(1) // mtime: a time
	b.i64(1700000500_000000000)
	b.u32(0)
	add("request-bulkwrite", "REQUEST BULKWRITE: a directory and up to 256 new files, each with CREATE's mode and flags, a folded SETATTR (valid mask of mode, atime and mtime) and its data from offset 0 (README, amendment W4).",
		typeRequest, opBulkwrite, 0, 22, 22, 0, b, &expectVec{DataBytes: 5})
	b = &buf{}
	b.u16(2)
	b.u32(13) // EACCES
	b.u32(0)
	b.attrs(fileAttrs(0o100755, 1, 0))
	b.gen(unsettledGen(0x801, 1010, 0))
	addReply("reply-bulkwrite", "REPLY BULKWRITE: one result per file in the request's order: an errno, and for a written file its attributes and generation.", 0, opBulkwrite, 0, 22, b, &expectVec{Settled: boolp(false)})

	// REQUEST / REPLY BULKUNLINK (W4 amendment 2026-12-10)
	b = &buf{}
	b.path([]string{"pkg"})
	b.u16(2)
	b.u8str("old.go")
	b.fileid(fidA)
	b.u8str("older.go")
	b.fileid(fidB)
	add("request-bulkunlink", "REQUEST BULKUNLINK: a directory and up to 256 names, each with the target's expected file id (README, amendment W4).",
		typeRequest, opBulkunlink, 0, 23, 23, 0, b, nil)
	b = &buf{}
	b.u16(2)
	b.u32(0)
	b.u32(2) // ENOENT
	addReply("reply-bulkunlink", "REPLY BULKUNLINK: one errno per name in the request's order.", 0, opBulkunlink, 0, 23, b, nil)

	// REQUEST / REPLY RMDIR
	b = &buf{}
	b.path([]string{"pkg"})
	b.u8str("sub")
	b.fileid(fileID{dev: 0x801, ino: 1008, btime: 1700000002_000000000})
	add("request-rmdir", "REQUEST RMDIR: parent, name, the target's expected file id.",
		typeRequest, opRmdir, 0, 17, 17, 0, b, nil)
	addReply("reply-rmdir", "REPLY RMDIR: empty success body.", 0, opRmdir, 0, 17, &buf{}, nil)

	// REQUEST / REPLY RENAME
	b = &buf{}
	b.path([]string{"pkg"})
	b.u8str("main.go")
	b.path([]string{"pkg", "cmd"})
	b.u8str("main.go")
	b.fileid(fidA)
	b.u32(0) // flags as gVisor sends them (README §6.3)
	add("request-rename", "REQUEST RENAME: from-parent and name, to-parent and name, the source's expected file id, flags.",
		typeRequest, opRename, 0, 18, 18, 0, b, nil)
	addReply("reply-rename", "REPLY RENAME: empty success body.", 0, opRename, 0, 18, &buf{}, nil)

	// REQUEST SETATTR: size and a literal mtime and "now" atime; REPLY SETATTR.
	b = &buf{}
	b.path([]string{"pkg", "main.go"})
	b.fileid(fidA)
	b.u32(0x1 | 0x4 | 0x8) // size | atime | mtime
	b.u64(4096)            // size
	b.u32(0)               // mode
	b.u8(2)                // atime: now
	b.i64(0)
	b.u8(1) // mtime: a time
	b.i64(1700000400_000000000)
	add("request-setattr", "REQUEST SETATTR: the valid mask, a size, an atime of \"now\" and a literal mtime.",
		typeRequest, opSetattr, 0, 19, 19, 0, b, nil)
	b = &buf{}
	b.attrs(attrs{mode: 0o100644, nlink: 1, size: 4096,
		mtime: 1700000400_000000000, atime: 1700000400_500000000, ctime: 1700000400_500000000})
	b.gen(generation{id: fidA, size: 4096, mtime: 1700000400_000000000, ctime: 1700000400_500000000, settled: false})
	addReply("reply-setattr", "REPLY SETATTR: attributes and generation.", 0, opSetattr, 0, 19, b, nil)

	// REQUEST / REPLY FSYNC
	b = &buf{}
	b.path([]string{"out.bin"})
	b.fileid(fidNoBirth)
	b.u8(1) // datasync
	add("request-fsync", "REQUEST FSYNC with datasync set.",
		typeRequest, opFsync, 0, 20, 20, 0, b, nil)
	addReply("reply-fsync", "REPLY FSYNC: empty success body.", 0, opFsync, 0, 20, &buf{}, nil)

	// REQUEST / REPLY FSYNCDIR
	b = &buf{}
	b.path([]string{"pkg"})
	b.fileid(fileID{dev: 0x801, ino: 900, btime: 1700000000_000000000})
	b.u8(0)
	add("request-fsyncdir", "REQUEST FSYNCDIR.",
		typeRequest, opFsyncdir, 0, 21, 21, 0, b, nil)
	addReply("reply-fsyncdir", "REPLY FSYNCDIR: empty success body.", 0, opFsyncdir, 0, 21, &buf{}, nil)

	// REQUEST / REPLY STATFS
	add("request-statfs", "REQUEST STATFS: empty body.",
		typeRequest, opStatfs, 0, 22, 22, 0, &buf{}, nil)
	b = &buf{}
	b.u64(1 << 30) // blocks
	b.u64(1 << 28) // free blocks
	b.u64(1 << 20) // files
	b.u64(1 << 19) // free files
	b.u32(255)     // name limit
	addReply("reply-statfs", "REPLY STATFS: blocks, free blocks, files, free files, name limit.", 0, opStatfs, 0, 22, b, nil)

	// An ESTALE reply carrying the entry the runner saw (README §6.4).
	b = &buf{}
	b.u8(entryServed)
	b.u8(0) // name: empty (the path names it)
	b.u8(typeFile)
	b.attrs(fileAttrs(0o100644, 1, 9000))
	b.gen(settledGen(0x801, 2001, 9000))
	addReply("reply-getattr-estale", "REPLY GETATTR of ESTALE, carrying the entry the runner saw so the daemon can refresh the node (README §6.4).",
		116, opGetattr, 0, 23, b, &expectVec{EstaleEntry: boolp(true)})

	// CHANGE: a served entry with "contents may have changed", a listed-refused entry, a gone path.
	b = &buf{}
	b.u32(3)
	b.path([]string{"pkg", "main.go"})
	b.u8(entryServed)
	b.u8(1) // may have changed
	b.u8(typeFile)
	b.attrs(fileAttrs(0o100644, 1, 1500))
	b.gen(unsettledGen(0x801, 901, 1500))
	b.path([]string{"fifo"})
	b.u8(entryRefused)
	b.u8(0)
	b.u8(typeFIFO)
	b.u32(13) // EACCES
	b.path([]string{"pkg", "old.go"})
	b.u8(3) // gone
	b.u8(1)
	add("change", "CHANGE: a served entry with \"contents may have changed\" set, a listed-refused entry with its errno, and a gone path (README §6.5).",
		typeChange, 0, 0, 0, 0, 42, b,
		&expectVec{EntryKinds: []string{"served", "listed-refused"}})

	// TRUST off and on.
	b = &buf{}
	b.path([]string{"pkg"})
	b.u8(0) // off
	add("trust-off", "TRUST of a subtree, off: the runner can no longer vouch for it (README §6.6).",
		typeTrust, 0, 0, 0, 0, 43, b, nil)
	b = &buf{}
	b.path([]string{"pkg"})
	b.u8(1) // on
	add("trust-on", "TRUST of a subtree, on again after the rescan.",
		typeTrust, 0, 0, 0, 0, 44, b, nil)

	// MODE refusing writes and allowing them again.
	b = &buf{}
	b.u8(1)
	add("mode-refused", "MODE: the runner's mode gate refuses writes now (README §6.7).",
		typeMode, 0, 0, 0, 0, 45, b, nil)
	b = &buf{}
	b.u8(0)
	add("mode-allowed", "MODE: writes are allowed again.",
		typeMode, 0, 0, 0, 0, 46, b, nil)

	// BARRIER (the same id both ways).
	add("barrier", "BARRIER with id 7: empty body; the daemon answers with the same id (README §3).",
		typeBarrier, 0, 0, 7, 0, 0, &buf{}, nil)

	// DRAIN (write-behind amendment 2026-12-10: empty body, id 0 enables, nonzero drains).
	add("drain", "DRAIN with id 3: empty body; the daemon answers with the same id once drained.",
		typeDrain, 0, 0, 3, 0, 0, &buf{}, nil)

	// CANCEL
	add("cancel", "CANCEL of request 19 (README §6.4.4 of the plan).",
		typeCancel, 0, 0, 19, 19, 46, &buf{}, nil)

	// HELLO, PROVE, ACCEPT, REFUSE (README §6.8–§6.11, §7).
	b = &buf{}
	b.raw(vecMountID)
	b.raw(vecNr)
	b.i64(1700000500_000000000)
	add("hello", "HELLO at attach epoch 2: the mount id, the runner's nonce and clock.",
		typeHello, 0, 0, 2, 0, 0, b, nil)

	macd := hmacSum(vecK, "orbit-mount/1 daemon", vecMountID, uint64(2), vecNr, vecNd)
	b = &buf{}
	b.raw(vecNd)
	b.raw(macd)
	b.u64(24) // next id
	add("prove", "PROVE at epoch 2: the daemon's nonce, MACd (README §7), the next request id; floor and seq in the header.",
		typeProve, 0, 0, 2, 23, 46, b, nil)

	macr := hmacSum(vecK, "orbit-mount/1 runner", vecMountID, uint64(2), vecNd, vecNr)
	b = &buf{}
	b.raw(macr)
	b.u64(23) // highest id seen
	add("accept", "ACCEPT at epoch 2: MACr (README §7) and the highest request id the runner has seen.",
		typeAccept, 0, 0, 2, 0, 0, b, nil)

	b = &buf{}
	b.u8(1) // bad proof
	add("refuse", "REFUSE at epoch 2: a bad proof. After three the runner ends the mount.",
		typeRefuse, 0, 0, 2, 0, 0, b, nil)

	// PING and PONG.
	b = &buf{}
	b.i64(1700000600_000000000)
	add("ping", "PING with the daemon's clock; floor and seq in the header (README §6.12).",
		typePing, 0, 0, 0, 23, 46, b, nil)
	b = &buf{}
	b.i64(1700000600_000000000)
	add("pong", "PONG echoing the PING's clock after a drain of the runner's watcher.",
		typePong, 0, 0, 0, 0, 0, b, nil)

	// END.
	b = &buf{}
	b.u8(1) // unmount
	b.u16str("the session asked for the unmount")
	add("end-unmount", "END with reason unmount and its text (README §6.14).",
		typeEnd, 0, 0, 0, 0, 0, b, nil)

	// SENT (README, amendment 2026-12-18): the runner's send clock in the reserved bytes, on what its
	// stream sends to a daemon that named send-clock.
	addSent := func(name, note string, typ, op int, flags uint32, id, seq uint64, sent int64, body *buf, ex *expectVec) {
		flags |= flagSent
		wire := sentMsg(typ, op, flags, id, 0, seq, sent, body)
		h := hdr(typ, op, flags, id, 0, seq)
		h.Sent = sent
		vf.Messages = append(vf.Messages, messageVec{Name: name, Note: note, Wire: wire, Header: h, Expect: ex})
	}
	b = &buf{}
	b.u32(0) // errno
	b.u16(1)
	b.u8str("main.go")
	b.u8(0) // served
	b.gen(settledGen(0x801, 901, 1234))
	b.u32(1234)
	b.raw(payload)
	addSent("reply-bulkread-sent", "REPLY BULKREAD chunk (MORE) with SENT: the reserved bytes hold the runner's send clock, nanoseconds on a monotonic clock of the runner's (README, amendment 2026-12-18).",
		typeReply, opBulkread, flagMore, 8, 0, 86_400_123_456_789, b, nil)
	b = &buf{}
	b.i64(1700000600_000000000)
	addSent("pong-sent", "PONG with SENT: the echoed PING clock in the body, the runner's send clock in the header.",
		typePong, 0, 0, 0, 0, 86_400_223_456_789, b, nil)
	b = &buf{}
	b.u32(1)
	b.path([]string{"pkg", "old.go"})
	b.u8(3) // gone
	b.u8(1)
	addSent("change-sent", "CHANGE with SENT: its number in seq, the runner's send clock in the reserved bytes.",
		typeChange, 0, 0, 0, 44, 86_400_323_456_789, b, nil)

	// ---- protocol errors (README §8) ----
	addErr := func(name, code string, wire []byte) {
		vf.ProtocolErrors = append(vf.ProtocolErrors, errorVec{Name: name, Code: code, Wire: wire})
	}

	// BAD_VERSION: version 2.
	bad := msg(typePing, 0, 0, 0, 0, 0, &buf{})
	bad[1] = 2
	addErr("bad-version", "BAD_VERSION", bad)

	// UNKNOWN_TYPE: type 99.
	unk := msg(typePing, 0, 0, 0, 0, 0, &buf{})
	unk[0] = 99
	addErr("unknown-type", "UNKNOWN_TYPE", unk)

	// UNKNOWN_OP: a REQUEST with op 22 — how a hostile daemon's LINK arrives (README §4).
	addErr("unknown-op-link", "UNKNOWN_OP", msg(typeRequest, 22, 0, 30, 30, 46, &buf{}))

	// MALFORMED_PATH: a component "..".
	b = &buf{}
	b.path([]string{"pkg", ".."})
	b.fileid(fidA)
	addErr("malformed-path-dotdot", "MALFORMED_PATH", msg(typeRequest, opGetattr, 0, 31, 31, 46, b))

	// MALFORMED: a path count of 65, over the 64-component cap (a field out of range).
	b = &buf{}
	b.u8(65)
	for i := 0; i < 65; i++ {
		b.u8str(fmt.Sprintf("d%02d", i))
	}
	b.fileid(fidA)
	addErr("malformed-path-count", "MALFORMED", msg(typeRequest, opGetattr, 0, 32, 32, 46, b))

	// MALFORMED: a BULKUNLINK of no names (a batch carries 1 to 256 entries, W4).
	b = &buf{}
	b.path([]string{"pkg"})
	b.u16(0)
	addErr("malformed-bulk-empty", "MALFORMED", msg(typeRequest, opBulkunlink, 0, 33, 33, 46, b))

	// MALFORMED: a BULKWRITE file over 256 KiB (W4).
	b = &buf{}
	b.path([]string{"pkg"})
	b.u16(1)
	b.u8str("big.bin")
	b.u32(0o100644)
	b.u8(0)
	b.u8(0)
	b.u32(0)
	b.u32(0)
	b.u8(0)
	b.i64(0)
	b.u8(0)
	b.i64(0)
	b.u32(256<<10 + 1)
	b.raw(make([]byte, 256<<10+1))
	addErr("malformed-bulkwrite-file", "MALFORMED", msg(typeRequest, opBulkwrite, 0, 34, 34, 46, b))

	// MALFORMED: SENT on a PING, a type only the daemon sends (amendment 2026-12-18).
	b = &buf{}
	b.i64(1700000600_000000000)
	addErr("malformed-sent-on-ping", "MALFORMED", sentMsg(typePing, 0, flagSent, 0, 23, 46, 86_400_423_456_789, b))

	// MALFORMED: nonzero reserved bytes without SENT.
	b = &buf{}
	b.i64(1700000600_000000000)
	addErr("malformed-reserved", "MALFORMED", sentMsg(typePong, 0, 0, 0, 0, 0, 86_400_523_456_789, b))

	// Id-table scenarios (README §8, plan §6.4.2).
	scen := func(name, code string, floor, highest uint64, tableN int, incoming uint64, sameDigest bool) {
		s := &idTableScenario{Floor: floor, HighestSeen: highest, IncomingID: incoming}
		for i := 0; i < tableN; i++ {
			s.Table = append(s.Table, struct {
				ID     uint64 `json:"id"`
				Digest string `json:"digest"`
			}{ID: floor + uint64(i), Digest: digestOf(fmt.Sprintf("request-%d", floor+uint64(i)))})
		}
		if sameDigest {
			s.IncomingDigest = digestOf(fmt.Sprintf("request-%d", incoming))
		} else {
			s.IncomingDigest = digestOf("a different request body")
		}
		vf.ProtocolErrors = append(vf.ProtocolErrors, errorVec{Name: name, Code: code, Scenario: s})
	}

	// ID_BELOW_FLOOR: floor is 10, the mutating id 7 is below it.
	scen("id-below-floor", "ID_BELOW_FLOOR", 10, 20, 3, 7, true)
	// ID_DIGEST_MISMATCH: id 12 is in the table with another digest.
	scen("id-digest-mismatch", "ID_DIGEST_MISMATCH", 10, 20, 8, 12, false)
	// ID_WINDOW_FULL: 128 entries are held and id 140 is new.
	scen("id-window-full", "ID_WINDOW_FULL", 10, 137, 128, 140, true)
	// ID_SKIPPED: floor 10, highest 20, id 15 is not in the table.
	skip := &idTableScenario{Floor: 10, HighestSeen: 20, IncomingID: 15, IncomingDigest: digestOf("request-15")}
	for _, id := range []uint64{10, 11, 12, 13, 14, 16, 17} {
		skip.Table = append(skip.Table, struct {
			ID     uint64 `json:"id"`
			Digest string `json:"digest"`
		}{ID: id, Digest: digestOf(fmt.Sprintf("request-%d", id))})
	}
	vf.ProtocolErrors = append(vf.ProtocolErrors, errorVec{Name: "id-skipped", Code: "ID_SKIPPED", Scenario: skip})

	// SECOND_TREE: a TREE was already served for this mount (plan §4).
	vf.ProtocolErrors = append(vf.ProtocolErrors, errorVec{Name: "second-tree", Code: "SECOND_TREE",
		Extra: map[string]any{"kind": "tree", "treeDone": true}})

	// PING_OVERFLOW: 17 PINGs waiting on the runner (plan §4).
	vf.ProtocolErrors = append(vf.ProtocolErrors, errorVec{Name: "ping-overflow", Code: "PING_OVERFLOW",
		Extra: map[string]any{"kind": "pings", "waiting": 17}})

	// ---- MAC vectors (README §7) ----
	for _, epoch := range []uint64{2, 7} {
		vf.MACVectors = append(vf.MACVectors, macVec{
			Name:    fmt.Sprintf("attach-epoch-%d", epoch),
			K:       hex.EncodeToString(vecK),
			MountID: hex.EncodeToString(vecMountID),
			Epoch:   epoch,
			Nr:      hex.EncodeToString(vecNr),
			Nd:      hex.EncodeToString(vecNd),
			Macd:    hex.EncodeToString(hmacSum(vecK, "orbit-mount/1 daemon", vecMountID, epoch, vecNr, vecNd)),
			Macr:    hex.EncodeToString(hmacSum(vecK, "orbit-mount/1 runner", vecMountID, epoch, vecNd, vecNr)),
		})
	}

	// ---- The direct transport's keys (README §11) ----
	for i, k := range [][]byte{vecK, bytes32(0xa0)} {
		ds, rs := keySeed(k, "orbit-mount/1 tls daemon", vecMountID), keySeed(k, "orbit-mount/1 tls runner", vecMountID)
		vf.TLSKeyVectors = append(vf.TLSKeyVectors, tlsKeyVec{
			Name:         fmt.Sprintf("tls-keys-%d", i+1),
			K:            hex.EncodeToString(k),
			MountID:      hex.EncodeToString(vecMountID),
			DaemonSeed:   hex.EncodeToString(ds),
			DaemonPublic: hex.EncodeToString(ed25519.NewKeyFromSeed(ds).Public().(ed25519.PublicKey)),
			RunnerSeed:   hex.EncodeToString(rs),
			RunnerPublic: hex.EncodeToString(ed25519.NewKeyFromSeed(rs).Public().(ed25519.PublicKey)),
		})
	}

	out, err := json.MarshalIndent(vf, "", "  ")
	if err != nil {
		panic(err)
	}
	path := filepath.Join("..", "vectors.json")
	if len(os.Args) > 1 {
		path = os.Args[1]
	}
	if err := os.WriteFile(path, append(out, '\n'), 0o644); err != nil {
		panic(err)
	}
	fmt.Printf("wrote %s: %d messages, %d protocol errors, %d MAC vectors, %d TLS key vectors\n",
		path, len(vf.Messages), len(vf.ProtocolErrors), len(vf.MACVectors), len(vf.TLSKeyVectors))
}

// keySeed computes HMAC-SHA256(K, label ‖ id), the seed of one end's Ed25519 key (README §11).
func keySeed(k []byte, label string, id []byte) []byte {
	h := hmac.New(sha256.New, k)
	h.Write([]byte(label))
	h.Write(id)
	return h.Sum(nil)
}

// hmacSum computes HMAC-SHA256(K, label ‖ id ‖ epoch ‖ a ‖ b) with the epoch as a big-endian u64
// (README §7).
func hmacSum(k []byte, label string, id []byte, epoch uint64, a, b []byte) []byte {
	h := hmac.New(sha256.New, k)
	h.Write([]byte(label))
	h.Write(id)
	var e [8]byte
	for s := 7; s >= 0; s-- {
		e[7-s] = byte(epoch >> uint(s*8))
	}
	h.Write(e[:])
	h.Write(a)
	h.Write(b)
	return h.Sum(nil)
}
