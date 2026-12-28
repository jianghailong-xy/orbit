package main

import (
	"bufio"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// The database's write-ahead log outside the cluster, and recovery to a chosen moment (docs/cloud-services-design.md
// §9.10). Postgres hands each finished segment to its archive_command (service-postgres.ts), which leaves it compressed
// in a spool folder on the volume. `init service-wal` in the run Pod encrypts what is there, sends it and removes it.
// A copy of the volume is the base: a clone is one moment of the whole volume, pg_wal included, so Postgres first
// recovers it as after a power cut, and then goes on with the segments that were sent.

const (
	walSpool      = "archive"
	walWanted     = walSpool + "/wanted" // its time is the last visit: archive_command keeps nothing a day after it
	walSegmentMax = 32 << 20             // a segment is 16 MiB, and gzip adds little to one it cannot compress
	walAhead      = 8                    // segments fetched before Postgres asks for them
	postgresData  = "/var/lib/postgresql/data"
)

var (
	walSegmentRe      = regexp.MustCompile(`^[0-9A-F]{24}$`)
	postgresVersionRe = regexp.MustCompile(`^[1-9][0-9]$`)
	archiveIDRe       = regexp.MustCompile(`^[0-9a-f-]{36}$`)
)

type walResult struct {
	Shipped []string `json:"shipped"`
	// Waiting counts the finished segments that are still only on the volume, and OldestAgeMs is how long ago the
	// first of them was finished.
	Waiting     int   `json:"waiting"`
	OldestAgeMs int64 `json:"oldestAgeMs"`
	FreeBytes   int64 `json:"freeBytes"`
	TotalBytes  int64 `json:"totalBytes"`
	// Began: nobody collected the segments until now, so ones finished earlier may be gone.
	Began   bool   `json:"began,omitempty"`
	Failure string `json:"failure,omitempty"`
}

type recoverResult struct {
	// RecoveredTo is the time of the last transaction in the database, or "" when the log had none.
	RecoveredTo string `json:"recoveredTo,omitempty"`
	// Segments is how many the storage gave and Postgres asked for.
	Segments int `json:"segments"`
}

func walCipher(password string) (cipher.AEAD, error) {
	key, err := base64.RawURLEncoding.DecodeString(password)
	if err != nil || len(key) != 32 {
		return nil, errors.New("the job has no key")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// shipWal sends the finished segments in order. What stops it is part of its result, beside how much is left.
func (b *backupRun) shipWal(ctx context.Context, storage *resticServer) (*walResult, error) {
	aead, err := walCipher(b.job.Password)
	if err != nil {
		return nil, err
	}
	folder, err := os.OpenRoot(filepath.Join(b.vol, dataDir, b.job.Folder))
	if err != nil {
		return nil, errors.New("the database's folder is not there")
	}
	defer folder.Close()
	result := &walResult{Shipped: []string{}}
	if !b.job.Keep {
		fi, err := folder.Stat(walWanted)
		result.Began = err != nil || time.Since(fi.ModTime()) > 23*time.Hour
		if err := folder.WriteFile(walWanted, nil, 0o644); err != nil {
			return nil, errors.New("the database does not hand over its log")
		}
		if err := folder.Chtimes(walWanted, time.Now(), time.Now()); err != nil {
			return nil, err
		}
	}
	names, _ := walNames(folder, walSpool, ".gz")
	until := time.Now().Add(time.Minute)
	for _, name := range names {
		if time.Now().After(until) { // the rest goes with the next pass
			break
		}
		path := filepath.Join(walSpool, name+".gz")
		if err := b.shipSegment(ctx, storage, aead, folder, path, name); err != nil {
			result.Failure = err.Error()
			break
		}
		result.Shipped = append(result.Shipped, name)
		if !b.job.Keep {
			if err := folder.Remove(path); err != nil && !os.IsNotExist(err) {
				result.Failure = "a segment that was sent could not be removed"
				break
			}
		}
	}
	// What is not sent yet, and what archive_command has not taken yet.
	waiting := map[string]time.Time{}
	for dir, suffix := range map[string]string{walSpool: ".gz", "pgdata/pg_wal/archive_status": ".ready"} {
		names, times := walNames(folder, dir, suffix)
		for i, name := range names {
			if b.job.Keep && slices.Contains(result.Shipped, name) {
				continue
			}
			if at, ok := waiting[name]; !ok || times[i].Before(at) {
				waiting[name] = times[i]
			}
		}
	}
	result.Waiting = len(waiting)
	for _, at := range waiting {
		result.OldestAgeMs = max(result.OldestAgeMs, time.Since(at).Milliseconds())
	}
	var st unix.Statfs_t
	if err := unix.Statfs(b.vol, &st); err == nil {
		result.FreeBytes, result.TotalBytes = int64(st.Bavail)*st.Bsize, int64(st.Blocks)*st.Bsize
	}
	return result, nil
}

// walNames lists the segments in a folder of the database, by name and when each was finished. Other files the server
// archives, such as a timeline's history, are not needed: recovery finds those on the volume.
func walNames(folder *os.Root, dir, suffix string) ([]string, []time.Time) {
	d, err := folder.Open(dir)
	if err != nil {
		return nil, nil
	}
	defer d.Close()
	ents, _ := d.ReadDir(-1)
	slices.SortFunc(ents, func(a, b os.DirEntry) int { return strings.Compare(a.Name(), b.Name()) })
	var names []string
	var times []time.Time
	for _, e := range ents {
		name, ok := strings.CutSuffix(e.Name(), suffix)
		if !ok || !walSegmentRe.MatchString(name) || !e.Type().IsRegular() {
			continue
		}
		if fi, err := e.Info(); err == nil {
			names, times = append(names, name), append(times, fi.ModTime())
		}
	}
	return names, times
}

func (b *backupRun) shipSegment(ctx context.Context, storage *resticServer, aead cipher.AEAD, folder *os.Root, path, name string) error {
	f, err := folder.OpenFile(path, os.O_RDONLY|unix.O_NONBLOCK, 0)
	if err != nil {
		return errors.New("a segment could not be read")
	}
	defer f.Close()
	plain, err := io.ReadAll(io.LimitReader(f, walSegmentMax+1))
	if err != nil || len(plain) == 0 || len(plain) > walSegmentMax {
		return errors.New("a segment could not be read")
	}
	nonce := make([]byte, aead.NonceSize(), aead.NonceSize()+len(plain)+aead.Overhead())
	if _, err := rand.Read(nonce); err != nil {
		return err
	}
	sealed := aead.Seal(nonce, nonce, plain, b.walLabel(name))
	sum := sha256.Sum256(sealed)
	size := int64(len(sealed))
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	a, err := storage.broker.ask(ctx, objectRequest{Op: "put", Type: "wal", Name: name, Size: size, SHA256: hex.EncodeToString(sum[:])})
	if err != nil {
		return fmt.Errorf("PUT wal: %w", err)
	}
	res, err := storage.request(ctx, http.MethodPut, a, strings.NewReader(string(sealed)), size, nil)
	if err != nil {
		return fmt.Errorf("PUT wal: %w", err)
	}
	if res.StatusCode == http.StatusConflict || res.StatusCode == http.StatusPreconditionFailed {
		// It was sent before, and the answer or the removal was lost. gzip makes the same bytes of the same segment.
		res.Body.Close()
		if storage.stored(ctx, "wal", name, size) {
			return nil
		}
		return errors.New("PUT wal: the storage has another segment of this name")
	}
	if res.StatusCode/100 != 2 {
		return errors.New(answered("PUT wal", res))
	}
	res.Body.Close()
	return nil
}

// walLabel binds an object to its place, so that none can be put in the place of another.
func (b *backupRun) walLabel(name string) []byte { return []byte(b.job.Archive + "/" + name) }

func (b *backupRun) fetchSegment(ctx context.Context, storage *resticServer, aead cipher.AEAD, name string) ([]byte, error) {
	var last error
	for try := range 5 {
		if try > 0 {
			select {
			case <-time.After(time.Duration(try) * time.Second):
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		a, err := storage.broker.ask(ctx, objectRequest{Op: "get", Type: "wal", Name: name})
		if err != nil {
			return nil, fmt.Errorf("GET wal: %w", err)
		}
		res, err := storage.request(ctx, http.MethodGet, a, nil, 0, nil)
		if err != nil {
			last = fmt.Errorf("GET wal: %w", err)
			continue
		}
		if res.StatusCode != http.StatusOK {
			last = errors.New(answered("GET wal", res))
			if refusal(res.StatusCode) {
				return nil, last
			}
			continue
		}
		sealed, err := io.ReadAll(io.LimitReader(res.Body, walSegmentMax+1024))
		res.Body.Close()
		if err != nil {
			last = errors.New("GET wal: the answer was cut off")
			continue
		}
		if len(sealed) < aead.NonceSize() {
			return nil, errors.New("a segment of the log is damaged")
		}
		plain, err := aead.Open(nil, sealed[:aead.NonceSize()], sealed[aead.NonceSize():], b.walLabel(name))
		if err != nil {
			return nil, errors.New("a segment of the log is damaged")
		}
		return plain, nil
	}
	return nil, last
}

// recover brings the database on this volume, which came from a copy, to the job's target or to the end of the log. It
// runs the App's own Postgres, as its own user and in its own root, and leaves it shut down cleanly.
func (b *backupRun) recover(ctx context.Context, storage *resticServer) (*recoverResult, error) {
	aead, err := walCipher(b.job.Password)
	if err != nil {
		return nil, err
	}
	root := filepath.Join(b.vol, b.job.Roots[0])
	user, err := resolveUser(root, "postgres")
	if err != nil || user.uid == 0 {
		return nil, errors.New("the database's image has no user for it")
	}
	// Nothing can be mounted here, so the folder is moved to where the server looks for it.
	home := filepath.Join(b.vol, dataDir, b.job.Folder)
	at, err := folderIn(root, keptFolder{name: b.job.Folder, path: postgresData}, true)
	if err != nil {
		return nil, err
	}
	// Onto the empty folder there, which os.Rename refuses.
	if err := unix.Rename(home, at); err != nil {
		return nil, fmt.Errorf("the database's folder could not be moved: %w", err)
	}
	defer unix.Rename(at, home)
	folder, err := os.OpenRoot(at)
	if err != nil {
		return nil, err
	}
	defer folder.Close()
	version, err := folder.ReadFile("pgdata/PG_VERSION")
	if err != nil || !postgresVersionRe.MatchString(strings.TrimSpace(string(version))) {
		return nil, errors.New("the copy has no database")
	}
	// The segments that waited on the volume are in the storage, or were lost with it.
	if err := folder.RemoveAll(walSpool); err != nil {
		return nil, err
	}
	if err := folder.Mkdir(walSpool, 0o700); err != nil {
		return nil, err
	}
	if err := folder.WriteFile("pgdata/recovery.signal", nil, 0o600); err != nil {
		return nil, err
	}
	for _, path := range []string{walSpool, "pgdata/recovery.signal"} {
		if err := folder.Chown(path, user.uid, user.gid); err != nil {
			return nil, err
		}
	}
	pg := &postgresRun{root: root, user: user, bin: "/usr/lib/postgresql/" + strings.TrimSpace(string(version)) + "/bin/"}
	feed := &walFeed{folder: folder, segments: b.job.Segments, fetch: func(ctx context.Context, name string) ([]byte, error) {
		return b.fetchSegment(ctx, storage, aead, name)
	}}
	result := &recoverResult{}
	early, err := pg.recover(ctx, feed, b.job.Target, result)
	if err == nil && early {
		// No transaction is later than the target, so the end of the log is that moment.
		if err = feed.complete(); err == nil {
			_, err = pg.recover(ctx, feed, "", result)
		}
	}
	if err == nil && (b.job.Target == "" || early) {
		err = feed.complete()
	}
	if err != nil {
		return nil, err
	}
	result.Segments = feed.used()
	if b.job.Check {
		if err := pg.command(ctx, "pg_checksums", "--check", "-D", postgresData+"/pgdata").Run(); err != nil {
			return nil, errors.New("a page of the database has a wrong checksum")
		}
	}
	if err := folder.RemoveAll(walSpool); err != nil {
		return nil, err
	}
	return result, syncVolume(b.vol)
}

// walFeed gives the server the segments it asks for. restore_command writes the name it wants and waits for the file.
type walFeed struct {
	folder   *os.Root
	segments []string // sorted
	fetch    func(ctx context.Context, name string) ([]byte, error)

	mu              sync.Mutex
	first, furthest string
}

const walRestoreCommand = `case %f in *.history) exit 1;; esac; d=` + postgresData + `/` + walSpool + `; ` +
	`echo %f >$d/want.new && mv $d/want.new $d/want; ` +
	`until [ -e $d/%f.gz ]; do [ -e $d/%f.none ] && exit 1; sleep 0.05; done; gunzip <$d/%f.gz >%p`

// serve runs until ctx is done, or the storage fails.
func (f *walFeed) serve(ctx context.Context) error {
	have := map[string]bool{}
	for {
		busy := false
		if line, err := f.folder.ReadFile(walSpool + "/want"); err == nil {
			want := strings.TrimSpace(string(line))
			if !walSegmentRe.MatchString(want) {
				return errors.New("the database asked for a segment that cannot be one")
			}
			f.mu.Lock()
			if f.first == "" {
				f.first = want
			}
			f.furthest = max(f.furthest, want)
			f.mu.Unlock()
			i, found := slices.BinarySearch(f.segments, want)
			if !found && !have[want] {
				if err := f.put(want+".none", nil); err != nil {
					return err
				}
				have[want] = true
			}
			// The server asks for its last segment twice, so the one before stays.
			keep := f.segments[max(0, i-1):min(len(f.segments), i+walAhead)]
			for name := range have {
				if name != want && !slices.Contains(keep, name) {
					_ = f.folder.Remove(walSpool + "/" + name + ".gz")
					_ = f.folder.Remove(walSpool + "/" + name + ".none")
					delete(have, name)
				}
			}
			for _, name := range f.segments[min(i, len(f.segments)):min(len(f.segments), i+walAhead)] {
				if have[name] {
					continue
				}
				segment, err := f.fetch(ctx, name)
				if err != nil {
					return err
				}
				if err := f.put(name+".gz", segment); err != nil {
					return err
				}
				have[name], busy = true, true
				break // it may want another by now
			}
		}
		if busy {
			continue
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(20 * time.Millisecond):
		}
	}
}

func (f *walFeed) put(name string, content []byte) error {
	path := walSpool + "/" + name
	if err := f.folder.WriteFile(path+".new", content, 0o644); err != nil {
		return err
	}
	return f.folder.Rename(path+".new", path)
}

// complete says whether the server came to the end of the log, and not to a hole in it.
func (f *walFeed) complete() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.segments) > 0 && f.furthest <= f.segments[len(f.segments)-1] {
		return errors.New("a part of the database's log is missing")
	}
	return nil
}

func (f *walFeed) used() int {
	n := 0
	for _, name := range f.segments {
		if f.first != "" && name >= f.first && name <= f.furthest {
			n++
		}
	}
	return n
}

type postgresRun struct {
	root string
	user processUser
	bin  string
}

func (p *postgresRun) command(ctx context.Context, name string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, p.bin+name, args...)
	cmd.Dir = "/"
	cmd.Env = []string{"PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/tmp", "LC_ALL=C"}
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Chroot: p.root, Credential: &syscall.Credential{Uid: uint32(p.user.uid), Gid: uint32(p.user.gid)}, Setpgid: true,
	}
	return cmd
}

const recoveryEndedEarly = "recovery ended before configured recovery target was reached"

// recover starts the server until it takes connections, and stops it. early: the log ends before the target.
func (p *postgresRun) recover(ctx context.Context, feed *walFeed, target string, result *recoverResult) (early bool, err error) {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	args := []string{"-D", postgresData + "/pgdata"}
	settings := []string{
		"listen_addresses=", "unix_socket_directories=/tmp", "dynamic_shared_memory_type=mmap", "archive_mode=off", "hot_standby=off",
		"log_destination=stderr", "logging_collector=off", "log_line_prefix=", "log_timezone=UTC", "lc_messages=C",
		"restore_command=" + walRestoreCommand, "recovery_target_timeline=current", "recovery_target_action=promote",
	}
	if target != "" {
		at, err := time.Parse(time.RFC3339Nano, target)
		if err != nil {
			return false, err
		}
		settings = append(settings, "recovery_target_time="+at.UTC().Format("2006-01-02 15:04:05.999999+00"))
	}
	for _, s := range settings {
		args = append(args, "-c", s)
	}
	cmd := p.command(ctx, "postgres", args...)
	lines, err := cmd.StderrPipe()
	if err != nil {
		return false, err
	}
	if err := cmd.Start(); err != nil {
		return false, errors.New("the database's server could not be started")
	}
	fed := make(chan struct{})
	go func() {
		defer close(fed)
		if err := feed.serve(ctx); err != nil {
			cancel(err)
		}
	}()
	ready, fatal := false, ""
	for scan := bufio.NewScanner(lines); scan.Scan(); {
		line := scan.Text()
		if _, at, ok := strings.Cut(line, "last completed transaction was at log time "); ok {
			if at, err := time.Parse("2006-01-02 15:04:05.999999-07", strings.TrimSpace(at)); err == nil {
				result.RecoveredTo = at.UTC().Format(time.RFC3339Nano)
			}
		} else if _, why, ok := strings.Cut(line, "FATAL:  "); ok && fatal == "" {
			fatal = why
		} else if strings.Contains(line, "database system is ready to accept connections") {
			ready = true
			_ = cmd.Process.Signal(unix.SIGINT)
		}
	}
	err = cmd.Wait()
	cause := context.Cause(ctx)
	cancel(nil)
	<-fed
	switch {
	case cause != nil:
		return false, cause
	case ready && err == nil:
		return false, nil
	case target != "" && fatal == recoveryEndedEarly:
		return true, nil
	case fatal != "":
		return false, fmt.Errorf("the database could not be recovered: %.200s", fatal)
	}
	return false, errors.New("the database's server stopped before it was recovered")
}

// serviceWalMain runs in the run Pod, beside the App.
func serviceWalMain(args []string) int {
	if len(args) != 0 {
		fmt.Fprintln(os.Stderr, "usage: init service-wal (the job on stdin)")
		return 2
	}
	// Stdin carries the key of the log.
	if err := unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0); err != nil {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: "+err.Error())
		return exitRefused
	}
	if err := runBackupJob(context.Background(), os.Stdin, os.Stdout, "", volRoot, ""); err != nil {
		return 1
	}
	return 0
}
