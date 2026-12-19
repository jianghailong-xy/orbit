package main

import (
	"bytes"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// TestMountProtocolVectors holds this module to the golden vectors of
// contracts/sandbox-mount/v1/vectors.json: every vector decodes and re-encodes byte for byte, and
// the required coverage (each kind of entry, a settled and an unsettled generation, CREATE with
// truncate and with exclusive, a BULKREAD with names left out, a 1 MiB WRITE as two fragments, one
// vector per protocol error) is asserted. runner-go's mountfs package runs the same test against
// the same file, keeping the two modules in step (plan §6.11, row P).
func TestMountProtocolVectors(t *testing.T) {
	path := filepath.Join("..", "..", "contracts", "sandbox-mount", "v1", "vectors.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	var vf vectorFile
	if err := json.Unmarshal(raw, &vf); err != nil {
		t.Fatalf("parse %s: %v", path, err)
	}
	if vf.Version != 1 {
		t.Fatalf("vector file version %d, not 1", vf.Version)
	}

	t.Run("messages", func(t *testing.T) {
		byName := map[string]vectorMessage{}
		for _, v := range vf.Messages {
			if _, dup := byName[v.Name]; dup {
				t.Fatalf("duplicate vector %q", v.Name)
			}
			byName[v.Name] = v
			t.Run(v.Name, func(t *testing.T) {
				m, err := decodeMountMessage(v.Wire)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				checkHeader(t, m, v.Header)
				if v.Expect != nil {
					checkExpect(t, m, *v.Expect)
				}
				out, err := encodeMountMessage(m)
				if err != nil {
					t.Fatalf("encode: %v", err)
				}
				if !bytes.Equal(out, v.Wire) {
					t.Fatalf("re-encoded %d bytes, want %d; first difference at %d", len(out), len(v.Wire), firstDiff(out, v.Wire))
				}
				if len(v.Fragments) > 0 {
					joined, err := joinFragments(v.Fragments)
					if err != nil {
						t.Fatalf("join fragments: %v", err)
					}
					if !bytes.Equal(joined, v.Wire) {
						t.Fatalf("joined fragments differ from the message")
					}
					split := splitMessage(v.Wire)
					if len(split) != len(v.Fragments) {
						t.Fatalf("split into %d fragments, want %d", len(split), len(v.Fragments))
					}
					for i := range split {
						if !bytes.Equal(split[i], v.Fragments[i]) {
							t.Fatalf("fragment %d differs after split", i)
						}
					}
				}
			})
		}

		// The coverage the acceptance criteria name.
		required := []string{
			// both kinds of entry
			"reply-tree-chunk-1",
			// settled and unsettled generations
			"reply-read", "reply-lookup",
			// CREATE with truncate and with exclusive
			"request-create-truncate", "request-create-exclusive",
			// a BULKREAD with names left out, one per reason
			"reply-bulkread-left-out",
			// a 1 MiB WRITE as two fragments
			"request-write-1mib",
		}
		for _, name := range required {
			v, ok := byName[name]
			if !ok {
				t.Errorf("required vector %q is missing", name)
				continue
			}
			if name == "request-write-1mib" && len(v.Fragments) != 2 {
				t.Errorf("vector %q has %d fragments, want 2", name, len(v.Fragments))
			}
		}
	})

	t.Run("protocol-errors", func(t *testing.T) {
		codes := map[string]bool{}
		for _, v := range vf.ProtocolErrors {
			codes[v.Code] = true
			t.Run(v.Name, func(t *testing.T) {
				switch {
				case len(v.Wire) > 0:
					_, err := decodeMountMessage(v.Wire)
					pe := asProtocolError(err)
					if pe == nil {
						t.Fatalf("decode succeeded or failed without a protocol error: %v", err)
					}
					if pe.code != v.Code {
						t.Fatalf("protocol error %s, want %s", pe.code, v.Code)
					}
				case v.Scenario != nil:
					table := map[uint64][32]byte{}
					for _, e := range v.Scenario.Table {
						d, err := hex.DecodeString(e.Digest)
						if err != nil || len(d) != 32 {
							t.Fatalf("bad digest in vector: %v", err)
						}
						table[e.ID] = [32]byte(d)
					}
					d, err := hex.DecodeString(v.Scenario.IncomingDigest)
					if err != nil || len(d) != 32 {
						t.Fatalf("bad incoming digest in vector: %v", err)
					}
					_, err = checkMutatingID(v.Scenario.IncomingID, v.Scenario.Floor, v.Scenario.HighestSeen, table, [32]byte(d))
					pe := asProtocolError(err)
					if pe == nil {
						t.Fatalf("the id check passed, want protocol error %s", v.Code)
					}
					if pe.code != v.Code {
						t.Fatalf("protocol error %s, want %s", pe.code, v.Code)
					}
				case v.Extra != nil:
					var err error
					switch kind, _ := v.Extra["kind"].(string); kind {
					case "tree":
						done, _ := v.Extra["treeDone"].(bool)
						err = checkTreeAllowed(done, mountPath{"a"})
					case "pings":
						waiting, _ := v.Extra["waiting"].(float64)
						err = checkPingsWaiting(int(waiting))
					default:
						t.Fatalf("unknown scenario kind %q", kind)
					}
					pe := asProtocolError(err)
					if pe == nil || pe.code != v.Code {
						t.Fatalf("got %v, want protocol error %s", err, v.Code)
					}
				default:
					t.Fatalf("vector %q has neither wire nor scenario", v.Name)
				}
			})
		}
		// One vector per protocol error of contract §8.
		for _, code := range []string{
			protoBadVersion, protoUnknownType, protoUnknownOp, protoMalformedPath, protoMalformed,
			protoIDBelowFloor, protoIDDigestMismatch, protoIDWindowFull, protoIDSkipped,
			protoSecondTree, protoPingOverflow,
		} {
			if !codes[code] {
				t.Errorf("no vector for protocol error %s", code)
			}
		}
	})

	t.Run("mac", func(t *testing.T) {
		for _, v := range vf.MACVectors {
			t.Run(v.Name, func(t *testing.T) {
				k := mustHex(t, v.K)
				mountID := mustHex(t, v.MountID)
				nr := mustHex(t, v.Nr)
				nd := mustHex(t, v.Nd)
				macd := macDaemonProof(k, mountID, v.Epoch, nr, nd)
				if got := hex.EncodeToString(macd[:]); got != v.Macd {
					t.Errorf("MACd = %s, want %s", got, v.Macd)
				}
				macr := macRunnerProof(k, mountID, v.Epoch, nr, nd)
				if got := hex.EncodeToString(macr[:]); got != v.Macr {
					t.Errorf("MACr = %s, want %s", got, v.Macr)
				}
			})
		}
	})

	t.Run("tls-keys", func(t *testing.T) {
		if len(vf.TLSKeyVectors) == 0 {
			t.Fatal("no TLS key vectors")
		}
		for _, v := range vf.TLSKeyVectors {
			t.Run(v.Name, func(t *testing.T) {
				daemon, runner := directKeys(mustHex(t, v.K), mustHex(t, v.MountID))
				for _, c := range []struct {
					name         string
					key          ed25519.PrivateKey
					seed, public string
				}{{"daemon", daemon, v.DaemonSeed, v.DaemonPublic}, {"runner", runner, v.RunnerSeed, v.RunnerPublic}} {
					if got := hex.EncodeToString(c.key.Seed()); got != c.seed {
						t.Errorf("%s seed = %s, want %s", c.name, got, c.seed)
					}
					if got := hex.EncodeToString(c.key.Public().(ed25519.PublicKey)); got != c.public {
						t.Errorf("%s public key = %s, want %s", c.name, got, c.public)
					}
				}
			})
		}
	})
}

type vectorFile struct {
	Version        int             `json:"version"`
	Messages       []vectorMessage `json:"messages"`
	ProtocolErrors []vectorError   `json:"protocolErrors"`
	MACVectors     []vectorMAC     `json:"macVectors"`
	TLSKeyVectors  []struct {
		Name         string `json:"name"`
		K            string `json:"k"`
		MountID      string `json:"mountId"`
		DaemonSeed   string `json:"daemonSeed"`
		DaemonPublic string `json:"daemonPublic"`
		RunnerSeed   string `json:"runnerSeed"`
		RunnerPublic string `json:"runnerPublic"`
	} `json:"tlsKeyVectors"`
}

type vectorMessage struct {
	Name      string   `json:"name"`
	Note      string   `json:"note"`
	Wire      []byte   `json:"wire"`
	Fragments [][]byte `json:"fragments"`
	Header    struct {
		Type  string   `json:"type"`
		Op    string   `json:"op"`
		Flags []string `json:"flags"`
		ID    uint64   `json:"id"`
		Floor uint64   `json:"floor"`
		Seq   uint64   `json:"seq"`
		Sent  int64    `json:"sent"`
	} `json:"header"`
	Expect *vectorExpect `json:"expect"`
}

type vectorExpect struct {
	EntryKinds     []string `json:"entryKinds"`
	Settled        *bool    `json:"settled"`
	Truncate       *bool    `json:"truncate"`
	Exclusive      *bool    `json:"exclusive"`
	LeftOutReasons []string `json:"leftOutReasons"`
	EstaleEntry    *bool    `json:"estaleEntry"`
	DataBytes      int      `json:"dataBytes"`
}

type vectorError struct {
	Name     string          `json:"name"`
	Code     string          `json:"code"`
	Wire     []byte          `json:"wire"`
	Scenario *vectorScenario `json:"scenario"`
	Extra    map[string]any  `json:"extra"`
}

type vectorScenario struct {
	Floor       uint64 `json:"floor"`
	HighestSeen uint64 `json:"highestSeen"`
	Table       []struct {
		ID     uint64 `json:"id"`
		Digest string `json:"digest"`
	} `json:"table"`
	IncomingID     uint64 `json:"incomingId"`
	IncomingDigest string `json:"incomingDigest"`
}

type vectorMAC struct {
	Name    string `json:"name"`
	K       string `json:"k"`
	MountID string `json:"mountId"`
	Epoch   uint64 `json:"epoch"`
	Nr      string `json:"nr"`
	Nd      string `json:"nd"`
	Macd    string `json:"macd"`
	Macr    string `json:"macr"`
}

func asProtocolError(err error) *protocolError {
	if pe, ok := err.(*protocolError); ok {
		return pe
	}
	return nil
}

func mustHex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatalf("bad hex %q: %v", s, err)
	}
	return b
}

func firstDiff(a, b []byte) int {
	n := len(a)
	if len(b) < n {
		n = len(b)
	}
	for i := 0; i < n; i++ {
		if a[i] != b[i] {
			return i
		}
	}
	return n
}

func checkHeader(t *testing.T, m *mountMessage, h struct {
	Type  string   `json:"type"`
	Op    string   `json:"op"`
	Flags []string `json:"flags"`
	ID    uint64   `json:"id"`
	Floor uint64   `json:"floor"`
	Seq   uint64   `json:"seq"`
	Sent  int64    `json:"sent"`
}) {
	t.Helper()
	if name := mountTypeName(m.Type); name != h.Type {
		t.Errorf("type %s, want %s", name, h.Type)
	}
	if h.Op != "" {
		if name := mountOpName(m.Op); name != h.Op {
			t.Errorf("op %s, want %s", name, h.Op)
		}
	}
	for _, f := range h.Flags {
		switch f {
		case "MORE":
			if m.Flags&flagMore == 0 {
				t.Errorf("MORE flag not set")
			}
		case "PREFETCH":
			if m.Flags&flagPrefetch == 0 {
				t.Errorf("PREFETCH flag not set")
			}
		case "SENT":
			if m.Flags&flagSent == 0 {
				t.Errorf("SENT flag not set")
			}
		default:
			t.Errorf("unknown flag name %q in vector", f)
		}
	}
	if m.Flags&^(uint32(flagMore)|uint32(flagPrefetch)|uint32(flagSent)) != 0 {
		t.Errorf("unexpected flag bits %#x", m.Flags)
	}
	if m.Sent != h.Sent {
		t.Errorf("send clock %d, want %d", m.Sent, h.Sent)
	}
	if m.ID != h.ID {
		t.Errorf("id %d, want %d", m.ID, h.ID)
	}
	if m.Floor != h.Floor {
		t.Errorf("floor %d, want %d", m.Floor, h.Floor)
	}
	if m.Seq != h.Seq {
		t.Errorf("seq %d, want %d", m.Seq, h.Seq)
	}
}

func mountTypeName(v uint8) string {
	switch v {
	case msgTypeOpen:
		return "OPEN"
	case msgTypeReady:
		return "READY"
	case msgTypeRequest:
		return "REQUEST"
	case msgTypeReply:
		return "REPLY"
	case msgTypeChange:
		return "CHANGE"
	case msgTypeTrust:
		return "TRUST"
	case msgTypeMode:
		return "MODE"
	case msgTypeBarrier:
		return "BARRIER"
	case msgTypeCancel:
		return "CANCEL"
	case msgTypeHello:
		return "HELLO"
	case msgTypeProve:
		return "PROVE"
	case msgTypeAccept:
		return "ACCEPT"
	case msgTypeRefuse:
		return "REFUSE"
	case msgTypePing:
		return "PING"
	case msgTypePong:
		return "PONG"
	case msgTypeEnd:
		return "END"
	case msgTypeDrain:
		return "DRAIN"
	}
	return "UNKNOWN"
}

func mountOpName(v uint16) string {
	switch v {
	case opTree:
		return "TREE"
	case opLookup:
		return "LOOKUP"
	case opGetattr:
		return "GETATTR"
	case opReadlink:
		return "READLINK"
	case opListdir:
		return "LISTDIR"
	case opOpen:
		return "OPEN"
	case opRead:
		return "READ"
	case opBulkread:
		return "BULKREAD"
	case opWrite:
		return "WRITE"
	case opCreate:
		return "CREATE"
	case opMkdir:
		return "MKDIR"
	case opSymlink:
		return "SYMLINK"
	case opUnlink:
		return "UNLINK"
	case opRmdir:
		return "RMDIR"
	case opRename:
		return "RENAME"
	case opSetattr:
		return "SETATTR"
	case opFsync:
		return "FSYNC"
	case opFsyncdir:
		return "FSYNCDIR"
	case opStatfs:
		return "STATFS"
	case opBulkwrite:
		return "BULKWRITE"
	case opBulkunlink:
		return "BULKUNLINK"
	}
	return "UNKNOWN"
}

func checkExpect(t *testing.T, m *mountMessage, ex vectorExpect) {
	t.Helper()
	if len(ex.EntryKinds) > 0 {
		got := entryKindsOf(m)
		for _, want := range ex.EntryKinds {
			if !got[want] {
				t.Errorf("no entry of kind %q", want)
			}
		}
	}
	if ex.Settled != nil {
		g, ok := firstGeneration(m)
		if !ok {
			t.Errorf("no generation to check the settled mark on")
		} else if g.Settled != *ex.Settled {
			t.Errorf("settled = %v, want %v", g.Settled, *ex.Settled)
		}
	}
	if ex.Truncate != nil || ex.Exclusive != nil {
		r, ok := m.Body.(*requestBody)
		if !ok || m.Op != opCreate {
			t.Errorf("expected a CREATE request")
		} else {
			if ex.Truncate != nil && r.Truncate != *ex.Truncate {
				t.Errorf("truncate = %v, want %v", r.Truncate, *ex.Truncate)
			}
			if ex.Exclusive != nil && r.Exclusive != *ex.Exclusive {
				t.Errorf("exclusive = %v, want %v", r.Exclusive, *ex.Exclusive)
			}
		}
	}
	if len(ex.LeftOutReasons) > 0 {
		r, ok := m.Body.(*replyBody)
		if !ok || m.Op != opBulkread {
			t.Fatalf("expected a BULKREAD reply")
		}
		got := map[string]bool{}
		for _, item := range r.Bulk {
			got[bulkOutcomeName(item.Outcome)] = true
		}
		for _, want := range ex.LeftOutReasons {
			if !got[want] {
				t.Errorf("no name left out for reason %q", want)
			}
		}
	}
	if ex.EstaleEntry != nil {
		r, ok := m.Body.(*replyBody)
		if !ok {
			t.Fatalf("expected a reply")
		}
		if (r.Errno == errnoStale && r.Entry != nil) != *ex.EstaleEntry {
			t.Errorf("ESTALE entry present = %v, want %v", r.Errno == errnoStale && r.Entry != nil, *ex.EstaleEntry)
		}
	}
	if ex.DataBytes > 0 {
		var data []byte
		switch b := m.Body.(type) {
		case *requestBody:
			data = b.Data
			for _, p := range b.Puts {
				data = append(data, p.Data...)
			}
		case *replyBody:
			data = b.Data
		}
		if len(data) != ex.DataBytes {
			t.Errorf("data is %d bytes, want %d", len(data), ex.DataBytes)
		}
	}
}

func entryKindsOf(m *mountMessage) map[string]bool {
	out := map[string]bool{}
	mark := func(kind int) {
		switch kind {
		case entryServed:
			out["served"] = true
		case entryRefused:
			out["listed-refused"] = true
		}
	}
	switch b := m.Body.(type) {
	case *replyBody:
		for _, e := range b.Entries {
			mark(e.Kind)
		}
		for _, pe := range b.Tree {
			mark(pe.Kind)
		}
		if b.Entry != nil {
			mark(b.Entry.Kind)
		}
	case *changeBody:
		for _, item := range b.Changes {
			mark(item.Kind)
		}
	}
	return out
}

func firstGeneration(m *mountMessage) (mountGeneration, bool) {
	switch b := m.Body.(type) {
	case *replyBody:
		if b.Gen != nil {
			return *b.Gen, true
		}
		for _, r := range b.Results {
			if r.Gen != nil {
				return *r.Gen, true
			}
		}
		for _, e := range b.Entries {
			if e.Kind == entryServed {
				return e.Gen, true
			}
		}
		for _, pe := range b.Tree {
			if pe.Kind == entryServed {
				return pe.Gen, true
			}
		}
		if b.Entry != nil && b.Entry.Kind == entryServed {
			return b.Entry.Gen, true
		}
	case *changeBody:
		for _, item := range b.Changes {
			if item.Kind == entryServed {
				return item.Gen, true
			}
		}
	case *requestBody:
		for _, n := range b.Names {
			return n.Gen, true
		}
	}
	return mountGeneration{}, false
}

func bulkOutcomeName(o uint8) string {
	switch o {
	case bulkServed:
		return "SERVED"
	case bulkChanged:
		return "CHANGED"
	case bulkTooLarge:
		return "TOO_LARGE"
	case bulkNotServedFile:
		return "NOT_SERVED_FILE"
	case bulkPrefetchEmpty:
		return "PREFETCH_EMPTY"
	}
	return "UNKNOWN"
}
