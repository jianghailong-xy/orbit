package main

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

const worktreeTarget = "/mnt/worktree"

type mountMemory struct {
	BudgetBytes int64 `json:"budgetBytes"`
	HeldBytes   int64 `json:"heldBytes"`
}

type mountStatus struct {
	ID     string      `json:"id"`
	Mode   string      `json:"mode"`
	State  string      `json:"state,omitempty"`
	Since  time.Time   `json:"since"`
	Memory mountMemory `json:"memory"`
}

type mountRecord struct {
	mountStatus
	PID int `json:"pid"`
}

func validMountID(s string) bool {
	if len(s) != 32 {
		return false
	}
	for _, ch := range s {
		if !(ch >= 'a' && ch <= 'f' || ch >= '0' && ch <= '9') {
			return false
		}
	}
	return true
}

func mountID(s string) [16]byte {
	var id [16]byte
	_, _ = hex.Decode(id[:], []byte(s))
	return id
}

func mountMode(mode uint8) string {
	if mode == 2 {
		return "read-only"
	}
	return "read-write"
}

func daemonAlive(pid int, id string) bool {
	if pid <= 1 || !validMountID(id) {
		return false
	}
	b, err := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid))
	return err == nil && bytes.Equal(b, []byte("/.orbit/init\x00__mountd\x00"+id+"\x00"))
}

func openRecords(vol string) (*os.File, error) {
	return recordsDir(vol, true)
}

func recordsDir(vol string, create bool) (*os.File, error) {
	fd, err := unix.Open(vol, unix.O_DIRECTORY|unix.O_RDONLY|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
	if err != nil {
		return nil, err
	}
	for _, name := range []string{"orbit", "mounts"} {
		if create {
			if e := unix.Mkdirat(fd, name, 0700); e != nil && e != unix.EEXIST {
				unix.Close(fd)
				return nil, e
			}
		}
		next, e := unix.Openat(fd, name, unix.O_DIRECTORY|unix.O_RDONLY|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
		unix.Close(fd)
		if e != nil {
			return nil, e
		}
		fd = next
	}
	return os.NewFile(uintptr(fd), filepath.Join(vol, "orbit", "mounts")), nil
}

func recordFile(dir *os.File, id string, flags int) (*os.File, error) {
	if !validMountID(id) {
		return nil, fmt.Errorf("invalid mount id")
	}
	fd, err := unix.Openat(int(dir.Fd()), id+".json", flags|unix.O_CLOEXEC|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0600)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), id)
	s, err := f.Stat()
	if err != nil || !s.Mode().IsRegular() {
		f.Close()
		return nil, fmt.Errorf("invalid mount record")
	}
	return f, nil
}

func (r mountRecord) write(f *os.File) error {
	b, err := json.Marshal(r)
	if err != nil {
		return err
	}
	if len(b) > 512 {
		return fmt.Errorf("mount record is too large")
	}
	// One positional write on the inherited regular file; an updated record can shrink.
	for len(b) < 512 {
		b = append(b, ' ')
	}
	_, err = f.WriteAt(b, 0)
	return err
}

func readRecord(f *os.File) (mountRecord, error) {
	var r mountRecord
	err := json.NewDecoder(io.NewSectionReader(f, 0, 512)).Decode(&r)
	return r, err
}

func records(dir *os.File) ([]mountRecord, error) {
	names, err := dir.Readdirnames(-1)
	if err != nil {
		return nil, err
	}
	var out []mountRecord
	for _, name := range names {
		id, ok := strings.CutSuffix(name, ".json")
		if !ok || !validMountID(id) {
			continue
		}
		f, err := recordFile(dir, id, unix.O_RDONLY)
		if err != nil {
			continue
		}
		r, err := readRecord(f)
		f.Close()
		if err == nil && r.ID == id {
			out = append(out, r)
		}
	}
	return out, nil
}

func isFuse(fs string) bool { return fs == "fuse" || strings.HasPrefix(fs, "fuse.") }

func fuseHere(m []mountEntry, target string) bool {
	for _, e := range m {
		if e.point == target && isFuse(e.fstype) {
			return true
		}
	}
	return false
}

// Only mountinfo is consulted. In particular, PID 1 never opens a name on a stalled mount.
func mountedWorktrees(vol, rootfs string, m []mountEntry, alive func(int, string) bool) []mountStatus {
	out := []mountStatus{}
	dir, err := recordsDir(vol, false)
	if err != nil {
		return out
	}
	defer dir.Close()
	locked := unix.Flock(int(dir.Fd()), unix.LOCK_EX|unix.LOCK_NB) == nil
	rs, _ := records(dir)
	present := fuseHere(m, filepath.Join(rootfs, worktreeTarget))
	for _, r := range rs {
		switch {
		case present && alive(r.PID, r.ID):
			r.State = "live"
		case present:
			r.State = "dead"
		default:
			if locked && !alive(r.PID, r.ID) {
				_ = unix.Unlinkat(int(dir.Fd()), r.ID+".json", 0)
			}
			continue
		}
		out = append(out, r.mountStatus)
	}
	return out
}

func lostRecordFile(dir *os.File, id string, flags int) (*os.File, error) {
	return mountSideFile(dir, id, ".lost.json", flags)
}

// ledgerFile is the daemon's ledger (mount_ledger.go), beside its lost record.
func ledgerFile(dir *os.File, id string, flags int) (*os.File, error) {
	return mountSideFile(dir, id, ".lost.log", flags)
}

func mountSideFile(dir *os.File, id, suffix string, flags int) (*os.File, error) {
	if !validMountID(id) {
		return nil, fmt.Errorf("invalid mount id")
	}
	fd, err := unix.Openat(int(dir.Fd()), id+suffix, flags|unix.O_CLOEXEC|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0600)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), id+suffix)
	s, err := f.Stat()
	if err != nil || !s.Mode().IsRegular() {
		f.Close()
		return nil, fmt.Errorf("invalid %s mount record", suffix)
	}
	return f, nil
}

// removeLostRecords removes the list and the ledger a mount's daemon left.
func removeLostRecords(dir *os.File, id string) {
	_ = unix.Unlinkat(int(dir.Fd()), id+".lost.json", 0)
	_ = unix.Unlinkat(int(dir.Fd()), id+".lost.log", 0)
}

// lostRecord is what a write-behind daemon leaves beside its mount record (plan W3): the journal
// entries it had no reply for when it stopped taking changes. ctl creates the file empty; only the
// daemon writes Final, once no new change can enter its journal, so an empty, torn or unfinished
// file says the list is unknown, never that nothing was lost. A daemon killed before it wrote one
// leaves its ledger (mount_ledger.go) instead.
type lostRecord struct {
	Final     bool             `json:"final"`
	Unapplied []unappliedEntry `json:"unapplied"`
}

// readLostRecord returns the mount's unapplied entries and whether the list is final: the one the
// daemon left, or, once a daemon that could not leave one is gone, the one in its ledger.
func readLostRecord(dir *os.File, id string) ([]unappliedEntry, bool) {
	return readLostList(dir, id, recordedDaemonRunning(dir, id))
}

// recordedDaemonRunning says whether the daemon the mount's record names still runs. A missing
// record says it does not: only ctl removes one, once its daemon is gone.
func recordedDaemonRunning(dir *os.File, id string) bool {
	f, err := recordFile(dir, id, unix.O_RDONLY)
	if err != nil {
		return false
	}
	defer f.Close()
	r, err := readRecord(f)
	return err == nil && daemonAlive(r.PID, id)
}

// readLostList reads the daemon's final list, or, when it left none and no longer runs, the list
// its ledger gives. While it runs, its ledger still changes and says nothing final.
func readLostList(dir *os.File, id string, running bool) ([]unappliedEntry, bool) {
	if unapplied, ok := readFinalLost(dir, id); ok {
		return unapplied, true
	}
	if running {
		return nil, false
	}
	f, err := ledgerFile(dir, id, unix.O_RDONLY)
	if err != nil {
		return nil, false
	}
	defer f.Close()
	return parseLedger(io.LimitReader(f, ledgerMax))
}

func readFinalLost(dir *os.File, id string) ([]unappliedEntry, bool) {
	f, err := lostRecordFile(dir, id, unix.O_RDONLY)
	if err != nil {
		return nil, false
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, 4<<20))
	if err != nil || len(b) == 0 {
		return nil, false
	}
	var r lostRecord
	if json.Unmarshal(b, &r) != nil || !r.Final {
		return nil, false
	}
	return r.Unapplied, true
}

// unappliedList is entries as a JSON array, never null: an empty list is known, not absent.
func unappliedList(entries []unappliedEntry) []unappliedEntry {
	if entries == nil {
		return []unappliedEntry{}
	}
	return entries
}

func clearRunMountRecords(vol string) error {
	dir, err := openRecords(vol)
	if err != nil {
		return err
	}
	defer dir.Close()
	names, err := dir.Readdirnames(-1)
	if err != nil {
		return err
	}
	for _, name := range names {
		if id, ok := strings.CutSuffix(name, ".lost.json"); ok && validMountID(id) {
			_ = unix.Unlinkat(int(dir.Fd()), name, 0)
			continue
		}
		if id, ok := strings.CutSuffix(name, ".lost.log"); ok && validMountID(id) {
			_ = unix.Unlinkat(int(dir.Fd()), name, 0)
			continue
		}
		if id, ok := strings.CutSuffix(name, ".json"); ok && validMountID(id) {
			if err := unix.Unlinkat(int(dir.Fd()), name, 0); err != nil {
				return err
			}
		}
	}
	return nil
}

// Detach children (including the local directory bind mounts) before their FUSE parent.
func detachFuse(m []mountEntry, root string, unmount func(string, int) error) error {
	var bases, points []string
	for _, e := range m {
		if (e.point == root || strings.HasPrefix(e.point, root+"/")) && isFuse(e.fstype) {
			bases = append(bases, e.point)
		}
	}
	for _, e := range m {
		for _, base := range bases {
			if e.point == base || strings.HasPrefix(e.point, base+"/") {
				points = append(points, e.point)
				break
			}
		}
	}
	slices.SortFunc(points, func(a, b string) int { return len(b) - len(a) })
	var errs []error
	for _, point := range points {
		if err := unmount(point, unix.MNT_DETACH|unix.UMOUNT_NOFOLLOW); err != nil && err != unix.ENOENT && err != unix.EINVAL {
			// Looking up a local bind through a dead daemon can fail before umount2
			// reaches the bind. MNT_DETACH on its FUSE parent takes the bind with it.
			if err == unix.ENOTCONN && !slices.Contains(bases, point) {
				continue
			}
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func podMemoryLimit() (int64, error) {
	for _, p := range []string{"/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"} {
		if b, e := os.ReadFile(p); e == nil {
			if limit, e := strconv.ParseInt(strings.TrimSpace(string(b)), 10, 64); e == nil && limit > 0 && limit < 1<<60 {
				return limit, nil
			}
		}
	}
	// In gVisor sysinfo reports the sandbox's virtual memory size.
	var si unix.Sysinfo_t
	if err := unix.Sysinfo(&si); err != nil {
		return 0, err
	}
	n := int64(si.Totalram) * int64(si.Unit)
	if n <= 0 {
		return 0, fmt.Errorf("the sandbox memory size is unavailable")
	}
	return n, nil
}
