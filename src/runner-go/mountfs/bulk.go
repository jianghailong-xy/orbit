package mountfs

import (
	"strings"
)

// Write-behind batches (fuse-optimization plan W4; contract amendment W4). A daemon running write-behind
// folds what its journal holds before it sends it: a new file's CREATE, its WRITEs and a SETATTR become
// one entry of a BULKWRITE, and a run of UNLINKs in one directory becomes a BULKUNLINK. The runner
// applies a batch entry by entry, in order, through the same handlers a single request uses, so every
// entry gets every check (§6.7.2); it answers one result per entry. A batch is not atomic.

// batchLevel is what the runner says in the seq of its enabling DRAIN(0): 2 accepts BULKWRITE and
// BULKUNLINK. A W3 runner sends 0.
const batchLevel = 2

func bulkOp(op uint16) bool { return op == OpBulkwrite || op == OpBulkunlink }

// bulkEntries is how many files or names a batch carries: what it draws from the ops bucket, which
// counts per file (§4, as amended for W4).
func bulkEntries(m *Message) int {
	b := m.Body.(*RequestBody)
	return len(b.Puts) + len(b.Unlinks)
}

func bulkBytes(b *RequestBody) int {
	n := 0
	for _, p := range b.Puts {
		n += len(p.Data)
	}
	return n
}

// applyBulk runs a batch under the mutation lock, entry by entry. Each entry is the request the daemon
// would have sent alone; its result is that request's errno, and for a written file the attributes and
// generation it was left with.
func (s *Server) applyBulk(m *Message, computed [][]string, lockView func()) *ReplyBody {
	b := m.Body.(*RequestBody)
	out := &ReplyBody{}
	switch m.Op {
	case OpBulkwrite:
		out.Results = make([]BulkEntryResult, len(b.Puts))
		for i := range b.Puts {
			out.Results[i] = s.applyPut(b.Path, &b.Puts[i], computed)
			s.lim.finishReservation()
		}
		// A single reply describes all successful entries. Sample each one's current
		// attributes under the same view in which the caller queues that reply.
		lockView()
		for i, res := range out.Results {
			if res.Errno == 0 {
				r := s.opGetattr(&RequestBody{Path: childPath(b.Path, b.Puts[i].Name), ID: res.Gen.ID})
				out.Results[i] = BulkEntryResult{Errno: r.Errno, Attrs: r.Attrs, Gen: r.Gen}
			}
		}
	case OpBulkunlink:
		out.Results = make([]BulkEntryResult, len(b.Unlinks))
		for i, u := range b.Unlinks {
			r := s.opRemove(&RequestBody{Parent: b.Path, Name: u.Name, ID: u.ID}, computed, false)
			out.Results[i] = BulkEntryResult{Errno: r.Errno}
			s.lim.finishReservation()
		}
	}
	return out
}

// applyPut is one BULKWRITE file: CREATE, then WRITE of its data at offset 0, then the folded SETATTR,
// each refused as it would be alone. A step that is refused ends the entry with its errno; what the steps
// before it did stays done, as it would have had the daemon sent them one by one.
func (s *Server) applyPut(dir Path, p *BulkPut, computed [][]string) BulkEntryResult {
	cr := s.opCreate(&RequestBody{Parent: dir, Name: p.Name, Mode: p.Mode, Exclusive: p.Exclusive, Truncate: p.Truncate}, computed)
	if cr.Errno != 0 {
		return BulkEntryResult{Errno: cr.Errno}
	}
	path := childPath(dir, p.Name)
	id := cr.Gen.ID
	if len(p.Data) > 0 {
		wr := s.opWrite(&RequestBody{Path: path, ID: id, Data: p.Data}, computed, nil)
		if wr.Errno != 0 {
			return BulkEntryResult{Errno: wr.Errno}
		}
		if int(wr.Count) != len(p.Data) {
			return BulkEntryResult{Errno: uint32(ENOSPC)} // a short write: the disk filled under it
		}
	}
	if p.Valid != 0 {
		sr := s.opSetattr(&RequestBody{Path: path, ID: id, Valid: p.Valid, SetMode: p.SetMode,
			AtimeKind: p.AtimeKind, Atime: p.Atime, MtimeKind: p.MtimeKind, Mtime: p.Mtime}, computed)
		if sr.Errno != 0 {
			return BulkEntryResult{Errno: sr.Errno}
		}
	}
	return BulkEntryResult{Gen: cr.Gen}
}

// recordBulkRefusals names each refused entry of a batch in the mount's refusal log, as recordRefusal
// names a single request: a top-level errno (the mount refused writes, or the batch was not run) stands
// for every entry.
func (s *Server) recordBulkRefusals(m *Message, body *ReplyBody) {
	if !s.writeBehind.Load() {
		return
	}
	b := m.Body.(*RequestBody)
	var names []string
	op := "create"
	for _, p := range b.Puts {
		names = append(names, p.Name)
	}
	if m.Op == OpBulkunlink {
		op = "unlink"
		for _, u := range b.Unlinks {
			names = append(names, u.Name)
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.refusedIDs[m.ID] {
		return
	}
	s.refusedIDs[m.ID] = true
	for i, name := range names {
		errno := Errno(body.Errno)
		if errno == OK && i < len(body.Results) {
			errno = Errno(body.Results[i].Errno)
		}
		if errno == OK || errno == EINTR {
			continue
		}
		s.refusals = append(s.refusals, RefusedChange{ID: m.ID, Op: op, Path: strings.Join(childPath(b.Path, name), "/"),
			Errno: uint32(errno), Reason: errnoReason(errno)})
	}
}
