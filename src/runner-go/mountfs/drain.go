package mountfs

import (
	"context"
	"fmt"
	"strings"
)

// FeatureWriteBehind is the daemon's announcement that it supports W3 write-behind (bounded
// journal, pipelined mutations up to WriteBehindIDWindow, and MsgTypeDrain).
const FeatureWriteBehind = "write-behind"

// RefusedChange records one journalled mutation that the runner refused under write-behind.
type RefusedChange struct {
	ID     uint64 `json:"id,omitempty"`
	Op     string `json:"op,omitempty"`
	Path   string `json:"path"`
	Errno  uint32 `json:"errno"`
	Reason string `json:"reason"`
}

// UnappliedEntry is one journal entry the daemon still held when a mount ended before draining.
type UnappliedEntry struct {
	ID   uint64 `json:"id,omitempty"`
	Path string `json:"path"`
}

// DrainResult is the outcome of draining the daemon's write-behind journal at a drain point.
type DrainResult struct {
	Drained     bool            `json:"drained"`
	Refused     []RefusedChange `json:"refused,omitempty"`
	Lost        []string        `json:"lost,omitempty"`
	LostUnknown bool            `json:"lostUnknown,omitempty"`
	// LostLater: the list may still come from the sandbox, and a notice in the session will name it.
	LostLater bool `json:"lostLater,omitempty"`
}

// FormatDrainNotes turns a DrainResult into the human-readable lines shown in a command's result.
func FormatDrainNotes(r DrainResult) []string {
	var notes []string
	if len(r.Refused) > 0 {
		parts := make([]string, 0, len(r.Refused))
		for _, c := range r.Refused {
			parts = append(parts, fmt.Sprintf("%s (%s)", c.Path, c.Reason))
		}
		if len(r.Refused) == 1 {
			notes = append(notes, "1 change to the worktree was refused: "+parts[0])
		} else {
			notes = append(notes, fmt.Sprintf("%d changes to the worktree were refused: %s", len(r.Refused), strings.Join(parts, ", ")))
		}
	}
	if len(r.Lost) > 0 {
		if len(r.Lost) == 1 {
			notes = append(notes, "1 change to the worktree was not applied: "+r.Lost[0])
		} else {
			notes = append(notes, fmt.Sprintf("%d changes to the worktree were not applied: %s", len(r.Lost), strings.Join(r.Lost, ", ")))
		}
	}
	if !r.Drained && r.LostUnknown {
		notes = append(notes, "The worktree mount ended before its journal was drained, and the sandbox could not say which changes were not applied: some may be missing from the worktree.")
		if r.LostLater {
			notes = append(notes, "Once the sandbox can be reached again, a notice in this session will name them.")
		}
	}
	return notes
}

func opName(op uint16) string {
	switch op {
	case OpWrite:
		return "write"
	case OpCreate:
		return "create"
	case OpMkdir:
		return "mkdir"
	case OpSymlink:
		return "symlink"
	case OpUnlink:
		return "unlink"
	case OpRmdir:
		return "rmdir"
	case OpRename:
		return "rename"
	case OpSetattr:
		return "setattr"
	case OpOpen:
		return "truncate"
	case OpBulkwrite:
		return "create"
	case OpBulkunlink:
		return "unlink"
	default:
		return fmt.Sprintf("op-%d", op)
	}
}

func mutationPath(m *Message) string {
	b, ok := m.Body.(*RequestBody)
	if !ok || b == nil {
		return ""
	}
	switch m.Op {
	case OpCreate, OpMkdir, OpSymlink, OpUnlink, OpRmdir:
		return strings.Join(childPath(b.Parent, b.Name), "/")
	case OpRename:
		from := strings.Join(childPath(b.Parent, b.Name), "/")
		to := strings.Join(childPath(b.ToParent, b.ToName), "/")
		if from == to {
			return from
		}
		return from + " -> " + to
	default:
		if len(b.Path) == 0 {
			return "."
		}
		return strings.Join(b.Path, "/")
	}
}

func errnoReason(e Errno) string {
	switch e {
	case EPERM:
		return "operation not permitted"
	case ENOENT:
		return "no such file or directory"
	case EINTR:
		return "interrupted system call"
	case EIO:
		return "input/output error"
	case EACCES:
		return "permission denied"
	case EBUSY:
		return "device or resource busy"
	case EEXIST:
		return "file exists"
	case EXDEV:
		return "invalid cross-device link"
	case ENOTDIR:
		return "not a directory"
	case EISDIR:
		return "is a directory"
	case EINVAL:
		return "invalid argument"
	case EFBIG:
		return "file too large"
	case ENOSPC:
		return "no space left on device"
	case EROFS:
		return "read-only file system"
	case ENAMETOOLONG:
		return "file name too long"
	case ENOTEMPTY:
		return "directory not empty"
	case ELOOP:
		return "too many levels of symbolic links"
	case EOPNOTSUPP:
		return "operation not supported"
	case ESTALE:
		return "stale file handle"
	case EDQUOT:
		return "disk quota exceeded"
	default:
		return fmt.Sprintf("errno %d", e)
	}
}

// WriteBehind reports whether W3 write-behind is active on this mount.
func (s *Server) WriteBehind() bool {
	return s.writeBehind.Load()
}

func (s *Server) enableWriteBehind() {
	if s.writeBehind.Swap(true) {
		return
	}
	s.ids.setWindow(WriteBehindIDWindow)
	s.mu.Lock()
	if s.cur != nil && !s.ended {
		if wire, err := EncodeMessage(&Message{Type: MsgTypeDrain, ID: 0, Seq: batchLevel, Body: &struct{}{}}); err == nil {
			s.enqueueLocked(wire)
		}
	}
	s.mu.Unlock()
}

// RefusalCursor returns a snapshot cursor into the mount's refusal log, taken before a command
// starts so Drain reports only the refusals recorded while that command ran.
func (s *Server) RefusalCursor() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.refusals)
}

// RefusalsSince returns every refusal recorded at or after cursor.
func (s *Server) RefusalsSince(cursor int) []RefusedChange {
	s.mu.Lock()
	defer s.mu.Unlock()
	if cursor < 0 {
		cursor = 0
	}
	if cursor >= len(s.refusals) {
		return nil
	}
	out := make([]RefusedChange, len(s.refusals)-cursor)
	copy(out, s.refusals[cursor:])
	return out
}

func (s *Server) recordRefusal(m *Message, errno Errno) {
	if !s.writeBehind.Load() || errno == OK || errno == EINTR {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.refusedIDs[m.ID] {
		return
	}
	s.refusedIDs[m.ID] = true
	s.refusals = append(s.refusals, RefusedChange{
		ID:     m.ID,
		Op:     opName(m.Op),
		Path:   mutationPath(m),
		Errno:  uint32(errno),
		Reason: errnoReason(errno),
	})
}

// FilterUnapplied compares the daemon's remaining unacknowledged journal entries against the
// runner's id table. Entries the runner already applied (errno OK) or already refused (recorded
// in Refused) are removed; only truly unapplied paths are returned, deduplicated in order.
func (s *Server) FilterUnapplied(entries []UnappliedEntry) []string {
	var lost []string
	seen := make(map[string]bool, len(entries))
	for _, e := range entries {
		if e.ID > 0 {
			done, errno := s.ids.status(e.ID)
			if done && errno != EINTR {
				// Applied (OK) or already recorded in Refused (non-OK, non-EINTR).
				continue
			}
		}
		if e.Path == "" || seen[e.Path] {
			continue
		}
		seen[e.Path] = true
		lost = append(lost, e.Path)
	}
	return lost
}

// Drain asks the daemon to flush every mutation currently in its write-behind journal and waits
// until the daemon confirms they have all received runner replies, or until the mount ends or ctx
// is cancelled. On a mount without write-behind, Drain returns once no mutations are in flight.
func (s *Server) Drain(ctx context.Context, cursor int) DrainResult {
	if !s.writeBehind.Load() {
		s.mu.Lock()
		ended := s.ended
		s.mu.Unlock()
		return DrainResult{Drained: !ended, Refused: s.RefusalsSince(cursor)}
	}
	s.mu.Lock()
	if s.ended {
		s.mu.Unlock()
		<-s.mutDone
		return DrainResult{Drained: false, Refused: s.RefusalsSince(cursor)}
	}
	s.drainNext++
	id := s.drainNext
	ch := make(chan struct{})
	s.drains[id] = ch
	if s.cur != nil {
		if wire, err := EncodeMessage(&Message{Type: MsgTypeDrain, ID: id, Body: &struct{}{}}); err == nil {
			s.enqueueLocked(wire)
		}
	}
	s.mu.Unlock()

	select {
	case <-ch:
		return DrainResult{Drained: true, Refused: s.RefusalsSince(cursor)}
	case <-s.done:
		s.mu.Lock()
		delete(s.drains, id)
		s.mu.Unlock()
		<-s.mutDone
		return DrainResult{Drained: false, Refused: s.RefusalsSince(cursor)}
	case <-ctx.Done():
		s.mu.Lock()
		delete(s.drains, id)
		s.mu.Unlock()
		return DrainResult{Drained: false, Refused: s.RefusalsSince(cursor)}
	}
}
