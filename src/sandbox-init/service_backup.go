package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

// Off-cluster backups of a hosted service's volume (docs/cloud-services-design.md §9.8). `init service-backup` runs in
// the backup Pod, which runs no code of the App. restic does the work: it encrypts, sends what changed and restores.
// It talks to a server on this process's own loopback, in restic's REST protocol. For each object that server asks the
// manager, over the exec stream that started it, for a signed URL, and moves the bytes itself. So this Pod never holds
// the storage key, and what may be written or deleted is decided by the manager.
//
// Both directions of the stream are JSON lines. stdin: the job, then an answer for each request. stdout: the requests,
// then one result or failure.

const (
	backupRestic = "/.orbit/restic"
	backupVolume = "/target"
	backupTmp    = "/tmp"
)

type backupJob struct {
	Op       string `json:"op"` // backup | restore, and of the database's log (service_wal.go): wal | recover
	Password string `json:"password"`
	// Roots are the release's root filesystems, one for each component. backup: copied with the data. restore: restored
	// instead of the data. recover: the database's own.
	Roots []string `json:"roots,omitempty"`
	// Checksums reads every kept file and reports one checksum for each folder.
	Checksums bool `json:"checksums,omitempty"`
	// Snapshot and Folders are the copy to restore and the folders in it.
	Snapshot string   `json:"snapshot,omitempty"`
	Folders  []string `json:"folders,omitempty"`
	// Listed are the folders the App mounts: one the copy does not have is made, empty, when it is not there.
	Listed []string `json:"listed,omitempty"`
	// Folder is the database's, and Archive names its log in the storage.
	Folder  string `json:"folder,omitempty"`
	Archive string `json:"archive,omitempty"`
	// wal: Keep leaves the segments on the volume, which cannot be written.
	Keep bool `json:"keep,omitempty"`
	// recover: the segments the storage has, the moment to stop at ("" is the end of the log), and whether every page
	// is checked afterwards.
	Segments []string `json:"segments,omitempty"`
	Target   string   `json:"target,omitempty"`
	Check    bool     `json:"check,omitempty"`
}

type backupFolder struct {
	Name   string `json:"name"`
	Files  int64  `json:"files"`
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256,omitempty"`
}

type backupResult struct {
	Snapshot   string         `json:"snapshot,omitempty"`
	AddedBytes int64          `json:"addedBytes"`
	Folders    []backupFolder `json:"folders"`
}

type objectRequest struct {
	ID     int64  `json:"id"`
	Op     string `json:"op"` // put | get | head | list
	Type   string `json:"type"`
	Name   string `json:"name,omitempty"`
	Size   int64  `json:"size,omitempty"`
	SHA256 string `json:"sha256,omitempty"`
}

type objectAnswer struct {
	ID      int64             `json:"id"`
	URL     string            `json:"url,omitempty"`
	Headers map[string]string `json:"headers,omitempty"`
	Objects []storedObject    `json:"objects,omitempty"`
	Error   string            `json:"error,omitempty"`
}

type storedObject struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
}

// objectBroker asks the manager for what one request to the storage needs.
type objectBroker struct {
	mu      sync.Mutex
	out     io.Writer
	next    int64
	waiting map[int64]chan objectAnswer
	closed  bool
}

func (b *objectBroker) send(v any) error {
	line, err := json.Marshal(v)
	if err != nil {
		return err
	}
	_, err = b.out.Write(append(line, '\n'))
	return err
}

func (b *objectBroker) ask(ctx context.Context, req objectRequest) (objectAnswer, error) {
	ch := make(chan objectAnswer, 1)
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return objectAnswer{}, errors.New("the manager has gone")
	}
	b.next++
	req.ID = b.next
	b.waiting[req.ID] = ch
	err := b.send(req)
	b.mu.Unlock()
	if err != nil {
		return objectAnswer{}, err
	}
	select {
	case a, ok := <-ch:
		if !ok {
			return a, errors.New("the manager has gone")
		}
		if a.Error != "" {
			return a, errors.New(a.Error)
		}
		return a, nil
	case <-ctx.Done():
		return objectAnswer{}, ctx.Err()
	}
}

// listen hands each answer to who asked. It returns when the manager is gone, and then nothing more can be asked.
func (b *objectBroker) listen(in *bufio.Reader) {
	for {
		line, err := in.ReadBytes('\n')
		var a objectAnswer
		if json.Unmarshal(line, &a) == nil {
			b.mu.Lock()
			if ch := b.waiting[a.ID]; ch != nil {
				delete(b.waiting, a.ID)
				ch <- a
			}
			b.mu.Unlock()
		}
		if err != nil {
			b.mu.Lock()
			b.closed = true
			for _, ch := range b.waiting {
				close(ch)
			}
			b.waiting = nil
			b.mu.Unlock()
			return
		}
	}
}

// resticServer answers restic's REST protocol (version 2) from signed URLs. restic's lock files stay in memory: the
// manager lets one job at a time at a repository, and the bucket would refuse to delete them.
type resticServer struct {
	broker *objectBroker
	client *http.Client
	mu     sync.Mutex
	locks  map[string][]byte
	// refused is the last answer of the storage that was not a success: a status and a method, never a name or a URL.
	refused string
}

var (
	objectTypeRe = regexp.MustCompile(`^(data|index|snapshots|keys|locks)$`)
	objectNameRe = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

func (s *resticServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	kind, name, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
	switch {
	case kind == "" && r.Method == http.MethodPost: // ?create=true: a bucket needs no directories
		w.WriteHeader(http.StatusOK)
	case kind == "config" && name == "":
		s.object(w, r, kind, "")
	case !objectTypeRe.MatchString(kind) || (name != "" && !objectNameRe.MatchString(name)):
		http.NotFound(w, r)
	case kind == "locks":
		s.lock(w, r, name)
	case name == "":
		s.list(w, r, kind)
	default:
		s.object(w, r, kind, name)
	}
}

func (s *resticServer) lock(w http.ResponseWriter, r *http.Request, name string) {
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		http.Error(w, "read", http.StatusBadRequest)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	held, ok := s.locks[name]
	switch {
	case name == "":
		objects := []storedObject{}
		for n, b := range s.locks {
			objects = append(objects, storedObject{n, int64(len(b))})
		}
		writeObjects(w, objects)
	case r.Method == http.MethodPost:
		s.locks[name] = body
	case r.Method == http.MethodDelete:
		delete(s.locks, name)
	case !ok:
		http.NotFound(w, r)
	default:
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(held))
	}
}

func writeObjects(w http.ResponseWriter, objects []storedObject) {
	w.Header().Set("Content-Type", "application/vnd.x.restic.rest.v2")
	_ = json.NewEncoder(w).Encode(objects)
}

func (s *resticServer) list(w http.ResponseWriter, r *http.Request, kind string) {
	if r.Method != http.MethodGet {
		http.Error(w, "refused", http.StatusMethodNotAllowed)
		return
	}
	a, err := s.broker.ask(r.Context(), objectRequest{Op: "list", Type: kind})
	if err != nil {
		s.fail(w, "LIST "+kind+": "+err.Error(), true)
		return
	}
	if a.Objects == nil {
		a.Objects = []storedObject{}
	}
	writeObjects(w, a.Objects)
}

// fail answers with a status restic tries again for up to 15 minutes, or, when a retry cannot help, one it gives up on.
func (s *resticServer) fail(w http.ResponseWriter, why string, final bool) {
	s.mu.Lock()
	s.refused = why
	s.mu.Unlock()
	status := http.StatusBadGateway
	if final {
		status = http.StatusForbidden
	}
	http.Error(w, "the storage did not answer", status)
}

// request sends one signed request. The error of http.Client holds the URL, which is a credential, so it is not kept.
func (s *resticServer) request(ctx context.Context, method string, a objectAnswer, body io.Reader, size int64, headers map[string]string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, a.URL, body)
	if err != nil {
		return nil, errors.New("a signed URL could not be read")
	}
	if body != nil {
		req.ContentLength = size
	}
	for _, set := range []map[string]string{a.Headers, headers} {
		for k, v := range set {
			req.Header.Set(k, v)
		}
	}
	res, err := s.client.Do(req)
	if err != nil {
		return nil, errors.New("the storage could not be reached")
	}
	return res, nil
}

var s3CodeRe = regexp.MustCompile(`<Code>([A-Za-z0-9]{1,64})</Code>`)

func answered(what string, res *http.Response) string {
	body, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
	res.Body.Close()
	code := ""
	if m := s3CodeRe.FindSubmatch(body); m != nil {
		code = " " + string(m[1])
	}
	return fmt.Sprintf("%s answered %d%s", what, res.StatusCode, code)
}

// refusal says that the storage understood the request and will answer the next one the same way.
func refusal(status int) bool {
	return status/100 == 4 && status != http.StatusRequestTimeout && status != http.StatusTooManyRequests
}

func (s *resticServer) object(w http.ResponseWriter, r *http.Request, kind, name string) {
	ctx := r.Context()
	what := r.Method + " " + kind
	switch r.Method {
	case http.MethodPost:
		s.store(w, r, kind, name)
		return
	case http.MethodGet, http.MethodHead:
	default: // DELETE: no copy is changed from here
		http.Error(w, "refused", http.StatusForbidden)
		return
	}
	a, err := s.broker.ask(ctx, objectRequest{Op: strings.ToLower(r.Method), Type: kind, Name: name})
	if err != nil {
		s.fail(w, what+": "+err.Error(), true)
		return
	}
	headers := map[string]string{"Accept-Encoding": "identity"}
	if v := r.Header.Get("Range"); v != "" {
		headers["Range"] = v
	}
	res, err := s.request(ctx, r.Method, a, nil, 0, headers)
	if err != nil {
		s.fail(w, what+": "+err.Error(), false)
		return
	}
	switch res.StatusCode {
	case http.StatusOK, http.StatusPartialContent:
	case http.StatusNotFound:
		res.Body.Close()
		http.NotFound(w, r)
		return
	default:
		s.fail(w, answered(what, res), refusal(res.StatusCode))
		return
	}
	defer res.Body.Close()
	for _, h := range []string{"Content-Length", "Content-Range"} {
		if v := res.Header.Get(h); v != "" {
			w.Header().Set(h, v)
		}
	}
	w.WriteHeader(res.StatusCode)
	_, _ = io.Copy(w, res.Body)
}

func (s *resticServer) store(w http.ResponseWriter, r *http.Request, kind, name string) {
	// Every object but the config is named after its own sha256.
	body, size, sum := io.Reader(r.Body), r.ContentLength, name
	if kind == "config" {
		b, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		if err != nil {
			http.Error(w, "read", http.StatusBadRequest)
			return
		}
		h := sha256.Sum256(b)
		body, size, sum = bytes.NewReader(b), int64(len(b)), hex.EncodeToString(h[:])
	}
	if size <= 0 {
		http.Error(w, "length required", http.StatusLengthRequired)
		return
	}
	a, err := s.broker.ask(r.Context(), objectRequest{Op: "put", Type: kind, Name: name, Size: size, SHA256: sum})
	if err != nil {
		s.fail(w, "PUT "+kind+": "+err.Error(), true)
		return
	}
	res, err := s.request(r.Context(), http.MethodPut, a, body, size, nil)
	if err != nil {
		s.fail(w, "PUT "+kind+": "+err.Error(), false)
		return
	}
	if res.StatusCode == http.StatusConflict || res.StatusCode == http.StatusPreconditionFailed {
		// An upload whose answer was lost has stored it already, and the bucket's lock refuses it again.
		if s.stored(r.Context(), kind, name, size) {
			res.Body.Close()
			w.WriteHeader(http.StatusOK)
			return
		}
	}
	if res.StatusCode/100 != 2 {
		s.fail(w, answered("PUT "+kind, res), refusal(res.StatusCode))
		return
	}
	res.Body.Close()
	w.WriteHeader(http.StatusOK)
}

func (s *resticServer) stored(ctx context.Context, kind, name string, size int64) bool {
	if kind == "config" { // not named after its content, so another one may be there
		return false
	}
	a, err := s.broker.ask(ctx, objectRequest{Op: "head", Type: kind, Name: name})
	if err != nil {
		return false
	}
	res, err := s.request(ctx, http.MethodHead, a, nil, 0, nil)
	if err != nil {
		return false
	}
	res.Body.Close()
	return res.StatusCode == http.StatusOK && res.Header.Get("Content-Length") == strconv.FormatInt(size, 10)
}

// backupRun is one job, with its restic and its paths, which the tests replace.
type backupRun struct {
	restic string
	vol    string
	tmp    string
	job    backupJob
	repo   string
}

var errResticFailed = errors.New("restic failed")

// exec runs restic and hands each line of its standard output to onLine. Its stderr can hold names of the App's files,
// so it goes to this process's own stderr alone, which the manager does not keep.
func (b *backupRun) exec(ctx context.Context, onLine func([]byte), args ...string) (int, error) {
	// Without its cache restic asks the storage for each folder's list by itself, more than once.
	cmd := exec.CommandContext(ctx, b.restic, append([]string{"--repo", b.repo, "--cache-dir", filepath.Join(b.tmp, "cache"), "--json"}, args...)...)
	cmd.Dir = b.vol
	cmd.Env = []string{"RESTIC_PASSWORD=" + b.job.Password, "TMPDIR=" + b.tmp, "HOME=" + b.tmp, "GOGC=20", "PATH=/"}
	cmd.Stderr = os.Stderr
	out, err := cmd.StdoutPipe()
	if err != nil {
		return -1, err
	}
	if err := cmd.Start(); err != nil {
		return -1, err
	}
	lines := bufio.NewReader(out)
	for {
		line, err := lines.ReadBytes('\n')
		if len(line) > 0 && onLine != nil {
			onLine(line)
		}
		if err != nil {
			break
		}
	}
	err = cmd.Wait()
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return exit.ExitCode(), nil
	}
	return 0, err
}

func (b *backupRun) must(ctx context.Context, step string, onLine func([]byte), args ...string) error {
	code, err := b.exec(ctx, onLine, args...)
	if err != nil {
		return fmt.Errorf("%s: %w", step, errResticFailed)
	}
	if code != 0 {
		return fmt.Errorf("%s: %w with exit code %d", step, errResticFailed, code)
	}
	return nil
}

// resticNoRepository is restic's exit code for a repository that is not there.
const resticNoRepository = 10

func (b *backupRun) backup(ctx context.Context) (*backupResult, error) {
	folders, err := b.folderNames()
	if err != nil {
		return nil, err
	}
	result := &backupResult{Folders: []backupFolder{}}
	for _, name := range folders {
		f, err := folderSum(filepath.Join(b.vol, dataDir), name, b.job.Checksums)
		if err != nil {
			return nil, errors.New("a kept folder could not be read")
		}
		result.Folders = append(result.Folders, *f)
	}
	code, err := b.exec(ctx, nil, "cat", "config")
	if err != nil {
		return nil, errResticFailed
	}
	if code == resticNoRepository {
		if err := b.must(ctx, "init", nil, "init"); err != nil {
			return nil, err
		}
	} else if code != 0 {
		return nil, fmt.Errorf("open: %w with exit code %d", errResticFailed, code)
	}
	// Relative to the volume, so the copy's own paths are /data and /releases/ID.
	args := append([]string{"backup", "--host", "orbit", "--group-by", "host", dataDir}, b.job.Roots...)
	err = b.must(ctx, "backup", func(line []byte) {
		var m struct {
			Type     string `json:"message_type"`
			Snapshot string `json:"snapshot_id"`
			Added    int64  `json:"data_added_packed"`
		}
		if json.Unmarshal(line, &m) == nil && m.Type == "summary" {
			result.Snapshot, result.AddedBytes = m.Snapshot, m.Added
		}
	}, args...)
	if err != nil {
		return nil, err
	}
	if !objectNameRe.MatchString(result.Snapshot) {
		return nil, errors.New("backup: restic named no snapshot")
	}
	return result, nil
}

// folderNames lists the data area: the folders the App keeps now, and the ones it kept before.
func (b *backupRun) folderNames() ([]string, error) {
	ents, err := os.ReadDir(filepath.Join(b.vol, dataDir))
	if err != nil {
		return nil, errors.New("the app has no data area")
	}
	names := []string{}
	for _, e := range ents {
		if e.IsDir() && serviceFolderRe.MatchString(e.Name()) {
			names = append(names, e.Name())
		}
	}
	return names, nil
}

func (b *backupRun) restore(ctx context.Context) (*backupResult, error) {
	for _, dir := range []string{"releases", dataDir} {
		if err := os.MkdirAll(filepath.Join(b.vol, dir), 0o711); err != nil {
			return nil, err
		}
	}
	result := &backupResult{Folders: []backupFolder{}}
	if len(b.job.Roots) > 0 {
		args := []string{"restore", b.job.Snapshot, "--verify", "--target", b.vol}
		for _, root := range b.job.Roots {
			args = append(args, "--include", "/"+root)
		}
		if err := b.must(ctx, "restore", nil, args...); err != nil {
			return nil, err
		}
	} else if len(b.job.Folders) > 0 {
		data := filepath.Join(b.vol, dataDir)
		args := []string{"restore", b.job.Snapshot + ":/" + dataDir, "--verify", "--target", data}
		for _, name := range b.job.Folders {
			// The volume is a new one, or a clone made for this restore: the App's own data is on another.
			if err := os.RemoveAll(filepath.Join(data, name)); err != nil {
				return nil, err
			}
			// The copy may be from when the component had another user: its next start gives the folder over again.
			if err := os.RemoveAll(filepath.Join(b.vol, ownersDir, name)); err != nil {
				return nil, err
			}
			args = append(args, "--include", "/"+name)
		}
		if err := b.must(ctx, "restore", nil, args...); err != nil {
			return nil, err
		}
		for _, name := range b.job.Folders {
			f, err := folderSum(data, name, b.job.Checksums)
			if err != nil {
				return nil, errors.New("a folder of the copy was not restored")
			}
			result.Folders = append(result.Folders, *f)
		}
	}
	for _, name := range b.job.Listed {
		if err := os.Mkdir(filepath.Join(b.vol, dataDir, name), 0o755); err != nil && !os.IsExist(err) {
			return nil, err
		}
	}
	return result, syncVolume(b.vol)
}

func syncVolume(vol string) error {
	fd, err := unix.Open(vol, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	defer unix.Close(fd)
	return unix.Syncfs(fd)
}

// folderSum counts a folder's files and, with content, makes one checksum of everything a restore has to bring back:
// each path, type, mode, owner, size, modification time and link target, and each file's content.
func folderSum(data, name string, content bool) (*backupFolder, error) {
	f := &backupFolder{Name: name}
	sum := sha256.New()
	root := filepath.Join(data, name)
	// WalkDir goes in lexical order.
	err := filepath.WalkDir(root, func(path string, _ os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		var st unix.Stat_t
		if err := unix.Lstat(path, &st); err != nil {
			return err
		}
		kind := st.Mode & unix.S_IFMT
		if kind == unix.S_IFSOCK { // restic leaves sockets out: they mean nothing without their process
			return nil
		}
		size, link, hash := int64(0), "", ""
		switch kind {
		case unix.S_IFREG:
			size = st.Size
			f.Files++
			f.Bytes += st.Size
			if content {
				if hash, err = fileSum(path); err != nil {
					return err
				}
			}
		case unix.S_IFLNK:
			if link, err = os.Readlink(path); err != nil {
				return err
			}
		}
		if content {
			fmt.Fprintf(sum, "%q %o %d %d %d %d.%09d %q %s\n",
				path[len(root):], st.Mode, st.Uid, st.Gid, size, st.Mtim.Sec, st.Mtim.Nsec, link, hash)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if content {
		f.SHA256 = hex.EncodeToString(sum.Sum(nil))
	}
	return f, nil
}

func fileSum(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	h := sha256.New()
	if _, err := io.Copy(h, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func (j *backupJob) check() error {
	if j.Password == "" || !slices.Contains([]string{"backup", "restore", "wal", "recover"}, j.Op) {
		return errors.New("the job is not complete")
	}
	if j.Op == "wal" || j.Op == "recover" {
		if !serviceFolderRe.MatchString(j.Folder) || !archiveIDRe.MatchString(j.Archive) || (j.Op == "recover" && len(j.Roots) != 1) {
			return errors.New("the job names no database")
		}
		if !slices.IsSorted(j.Segments) || slices.ContainsFunc(j.Segments, func(s string) bool { return !walSegmentRe.MatchString(s) }) {
			return errors.New("the job names a segment that cannot be one")
		}
		if _, err := time.Parse(time.RFC3339Nano, j.Target); j.Target != "" && err != nil {
			return errors.New("the job names no moment")
		}
	}
	for _, root := range j.Roots {
		if !serviceRootRe.MatchString(root) {
			return errors.New("the job names no release's root")
		}
	}
	if j.Op == "restore" && !objectNameRe.MatchString(j.Snapshot) {
		return errors.New("the job names no copy")
	}
	for _, name := range append(append([]string{}, j.Folders...), j.Listed...) {
		if !serviceFolderRe.MatchString(name) {
			return errors.New("the job names a folder that cannot be kept")
		}
	}
	return nil
}

// runBackupJob serves one job from in to out. restic and vol are parameters for the tests.
func runBackupJob(ctx context.Context, in io.Reader, out io.Writer, restic, vol, tmp string) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	broker := &objectBroker{out: out, waiting: map[int64]chan objectAnswer{}}
	fail := func(why string) error {
		broker.mu.Lock()
		defer broker.mu.Unlock()
		_ = broker.send(map[string]string{"failure": why})
		return errors.New(why)
	}
	lines := bufio.NewReader(in)
	first, err := lines.ReadBytes('\n')
	if err != nil {
		return fail("no job was given")
	}
	run := &backupRun{restic: restic, vol: vol, tmp: tmp}
	if err := json.Unmarshal(first, &run.job); err != nil {
		return fail("the job could not be read")
	}
	if err := run.job.check(); err != nil {
		return fail(err.Error())
	}
	go func() {
		broker.listen(lines)
		cancel()
	}()

	storage := &resticServer{broker: broker, locks: map[string][]byte{}, client: &http.Client{
		Transport:     &http.Transport{MaxIdleConnsPerHost: 8, ResponseHeaderTimeout: 2 * time.Minute, TLSHandshakeTimeout: 20 * time.Second},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
	if run.job.Op == "backup" || run.job.Op == "restore" {
		listener, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			return fail("the local server could not start")
		}
		server := &http.Server{Handler: storage}
		go func() { _ = server.Serve(listener) }()
		defer server.Close()
		run.repo = "rest:http://" + listener.Addr().String() + "/"
	}

	var result any
	switch run.job.Op {
	case "backup":
		result, err = run.backup(ctx)
	case "restore":
		result, err = run.restore(ctx)
	case "wal":
		result, err = run.shipWal(ctx, storage)
	default:
		result, err = run.recover(ctx, storage)
	}
	if err != nil {
		why := err.Error()
		var path *os.PathError
		if errors.Is(err, unix.ENOSPC) || errors.Is(err, unix.EDQUOT) {
			why = "the disk is full"
		} else if errors.As(err, &path) { // its text has the name of a file of the App
			why = "the volume could not be written: " + path.Err.Error()
		}
		storage.mu.Lock()
		if storage.refused != "" {
			why += "; storage: " + storage.refused
		}
		storage.mu.Unlock()
		return fail(why)
	}
	broker.mu.Lock()
	defer broker.mu.Unlock()
	return broker.send(map[string]any{"result": result})
}

func serviceBackupMain(args []string) int {
	if len(args) != 0 {
		fmt.Fprintln(os.Stderr, "usage: init service-backup (the job on stdin)")
		return 2
	}
	if err := runBackupJob(context.Background(), os.Stdin, os.Stdout, backupRestic, backupVolume, backupTmp); err != nil {
		return 1
	}
	return 0
}
