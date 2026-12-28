package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// fakeBucket is a bucket whose lock refuses to overwrite or delete, and the manager that signs for it.
type fakeBucket struct {
	mu      sync.Mutex
	objects map[string][]byte
	puts    int
	// answer replaces the answer to a PUT after it was stored or refused; 0 leaves it.
	answer func(put int) (store bool, status int)
}

func (b *fakeBucket) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if r.URL.Query().Get("sig") != "ok" {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	held, ok := b.objects[r.URL.Path]
	switch r.Method {
	case http.MethodPut:
		body, _ := io.ReadAll(r.Body)
		b.puts++
		store, status := true, 0
		if b.answer != nil {
			store, status = b.answer(b.puts)
		}
		if ok {
			w.WriteHeader(http.StatusConflict)
			fmt.Fprint(w, "<Error><Code>ObjectLockedByBucketPolicy</Code></Error>")
			return
		}
		if store {
			b.objects[r.URL.Path] = body
		}
		if status != 0 {
			w.WriteHeader(status)
			fmt.Fprint(w, "<Error><Code>AccessDenied</Code></Error>")
		}
	case http.MethodGet, http.MethodHead:
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(held))
	default:
		w.WriteHeader(http.StatusConflict)
	}
}

func resticForTest(t *testing.T) string {
	for _, path := range []string{os.Getenv("RESTIC"), backupRestic} {
		if path != "" {
			if _, err := os.Stat(path); err == nil {
				return path
			}
		}
	}
	if path, err := exec.LookPath("restic"); err == nil {
		return path
	}
	t.Skip("needs restic: set RESTIC to the binary the sandbox-base image pins")
	return ""
}

// runJob plays the manager for one job, and returns its last line.
func runJob(t *testing.T, bucket *httptest.Server, store *fakeBucket, restic, vol string, job backupJob) (backupResult, string) {
	t.Helper()
	jobIn, toJob := io.Pipe()
	fromJob, jobOut := io.Pipe()
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = runBackupJob(context.Background(), jobIn, jobOut, restic, vol, t.TempDir())
		jobOut.Close()
	}()
	enc := json.NewEncoder(toJob)
	if err := enc.Encode(job); err != nil {
		t.Fatal(err)
	}
	var last struct {
		Result  *backupResult `json:"result"`
		Failure string        `json:"failure"`
		objectRequest
	}
	lines := bufio.NewScanner(fromJob)
	for lines.Scan() {
		last.objectRequest = objectRequest{}
		if err := json.Unmarshal(lines.Bytes(), &last); err != nil {
			t.Fatalf("%s: %v", lines.Text(), err)
		}
		if last.ID == 0 {
			break
		}
		a := objectAnswer{ID: last.ID, URL: bucket.URL + "/set/" + strings.TrimSuffix(last.Type+"/"+last.Name, "/") + "?sig=ok"}
		if job.Op == "restore" && last.Op == "put" {
			t.Errorf("a restore asked to write %s", last.Type)
		}
		if last.Op == "list" {
			store.mu.Lock()
			for key, body := range store.objects {
				if name, ok := strings.CutPrefix(key, "/set/"+last.Type+"/"); ok {
					a.Objects = append(a.Objects, storedObject{name, int64(len(body))})
				}
			}
			store.mu.Unlock()
		}
		if err := enc.Encode(a); err != nil {
			t.Fatal(err)
		}
	}
	toJob.Close()
	go io.Copy(io.Discard, fromJob)
	<-done
	if last.Result == nil {
		return backupResult{}, last.Failure
	}
	return *last.Result, last.Failure
}

func writeTree(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for name, content := range files {
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o640); err != nil {
			t.Fatal(err)
		}
	}
}

func TestServiceBackupAndRestore(t *testing.T) {
	restic := resticForTest(t)
	store := &fakeBucket{objects: map[string][]byte{}}
	bucket := httptest.NewServer(store)
	defer bucket.Close()
	root, dbRoot := "releases/11111111-1111-1111-1111-111111111111", "releases/33333333-3333-3333-3333-333333333333"
	vol := t.TempDir()
	secret := "a line no storage may ever see"
	writeTree(t, vol, map[string]string{
		"data/uploads/a": secret, "data/uploads/deep/b": strings.Repeat("b", 100_000), "data/db/table": "rows",
		"data/dropped/old": "kept before, no longer mounted", root + "/app/main": "code", dbRoot + "/bin/db": "db code", "orbit/log": "not copied",
		"releases/22222222-2222-2222-2222-222222222222/app/main": "the release before, not copied",
	})
	if err := os.Symlink("/etc/passwd", filepath.Join(vol, "data/uploads/link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Join(vol, "data/db"), 0o700); err != nil {
		t.Fatal(err)
	}
	if os.Getuid() == 0 {
		if err := unix.Lchown(filepath.Join(vol, "data/db/table"), 70, 70); err != nil {
			t.Fatal(err)
		}
	}
	// The answer to one upload is lost after it was stored: the lock then refuses the retry, and that is no failure.
	store.answer = func(put int) (bool, int) {
		if put == 3 {
			return true, http.StatusInternalServerError
		}
		return true, 0
	}
	first, why := runJob(t, bucket, store, restic, vol, backupJob{Op: "backup", Password: "pw", Roots: []string{root, dbRoot}, Checksums: true})
	if why != "" || first.Snapshot == "" || len(first.Folders) != 3 || first.Folders[2].SHA256 == "" {
		t.Fatalf("%+v %q", first, why)
	}
	for key, body := range store.objects {
		if strings.Contains(key, "locks") {
			t.Errorf("restic's lock went to the storage: %s", key)
		}
		if bytes.Contains(body, []byte(secret)) {
			t.Errorf("%s is not encrypted", key)
		}
	}

	writeTree(t, vol, map[string]string{"data/uploads/a": "changed later"})
	second, why := runJob(t, bucket, store, restic, vol, backupJob{Op: "backup", Password: "pw", Roots: []string{root, dbRoot}})
	if why != "" || second.AddedBytes >= first.AddedBytes || second.Folders[0].SHA256 != "" {
		t.Fatalf("the second copy is not incremental: %+v after %+v %q", second, first, why)
	}

	// Onto an empty volume: the release and the data, from two jobs.
	empty := t.TempDir()
	if _, why := runJob(t, bucket, store, restic, empty, backupJob{Op: "restore", Password: "pw", Snapshot: first.Snapshot, Roots: []string{root, dbRoot}}); why != "" {
		t.Fatal(why)
	}
	names := []string{"db", "dropped", "uploads"}
	got, why := runJob(t, bucket, store, restic, empty, backupJob{
		Op: "restore", Password: "pw", Snapshot: first.Snapshot, Folders: names, Listed: []string{"uploads", "newer"}, Checksums: true,
	})
	if why != "" || fmt.Sprint(got.Folders) != fmt.Sprint(first.Folders) {
		t.Fatalf("restored %+v, copied %+v %q", got.Folders, first.Folders, why)
	}
	if b, _ := os.ReadFile(filepath.Join(empty, dbRoot, "bin/db")); string(b) != "db code" {
		t.Fatalf("the second component's files: %q", b)
	}
	if b, _ := os.ReadFile(filepath.Join(empty, root, "app/main")); string(b) != "code" {
		t.Errorf("the release came back as %q", b)
	}
	if ents, err := os.ReadDir(filepath.Join(empty, "data/newer")); err != nil || len(ents) != 0 {
		t.Errorf("a folder listed after the copy is made, empty: %v %v", ents, err)
	}
	for _, left := range []string{"orbit", "releases/22222222-2222-2222-2222-222222222222"} {
		if _, err := os.Stat(filepath.Join(empty, left)); !os.IsNotExist(err) {
			t.Errorf("%s was copied", left)
		}
	}

	// Onto a volume with newer data: what is in the copy's folders is replaced, another folder is left alone.
	writeTree(t, vol, map[string]string{"data/uploads/new": "after the copy", "data/other/x": "not in the copy"})
	got, why = runJob(t, bucket, store, restic, vol, backupJob{Op: "restore", Password: "pw", Snapshot: first.Snapshot, Folders: names, Checksums: true})
	if why != "" || fmt.Sprint(got.Folders) != fmt.Sprint(first.Folders) {
		t.Fatalf("restored %+v, copied %+v %q", got.Folders, first.Folders, why)
	}
	if b, _ := os.ReadFile(filepath.Join(vol, "data/other/x")); string(b) != "not in the copy" {
		t.Errorf("a folder the copy does not have was changed: %q", b)
	}
	if _, why := runJob(t, bucket, store, restic, empty, backupJob{Op: "backup", Password: "wrong"}); why == "" {
		t.Error("another password opened the copies")
	}
}

func TestServiceBackupSaysWhatTheStorageRefused(t *testing.T) {
	restic := resticForTest(t)
	store := &fakeBucket{objects: map[string][]byte{}, answer: func(int) (bool, int) { return false, http.StatusForbidden }}
	bucket := httptest.NewServer(store)
	defer bucket.Close()
	vol := t.TempDir()
	writeTree(t, vol, map[string]string{"data/uploads/private-name": "x"})
	_, why := runJob(t, bucket, store, restic, vol, backupJob{Op: "backup", Password: "pw"})
	if !strings.Contains(why, "answered 403 AccessDenied") || strings.Contains(why, "sig=") || strings.Contains(why, "private-name") {
		t.Fatalf("%q", why)
	}
}

func TestResticServerNeverDeletesAndKeepsLocksToItself(t *testing.T) {
	s := httptest.NewServer(&resticServer{locks: map[string][]byte{}, broker: &objectBroker{closed: true}})
	defer s.Close()
	name := strings.Repeat("a", 64)
	do := func(method, path, body string) int {
		req, _ := http.NewRequest(method, s.URL+path, strings.NewReader(body))
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	for _, c := range []struct {
		method, path string
		want         int
	}{
		{"DELETE", "/data/" + name, 403}, {"DELETE", "/snapshots/" + name, 403}, {"DELETE", "/config", 403},
		{"POST", "/locks/" + name, 200}, {"HEAD", "/locks/" + name, 200}, {"DELETE", "/locks/" + name, 200}, {"GET", "/locks/" + name, 404},
		{"GET", "/data/../config", 404}, {"GET", "/data/short", 404}, {"GET", "/other/" + name, 404},
		{"GET", "/data/" + name, 403}, // the manager has gone, and a retry cannot bring it back
	} {
		if got := do(c.method, c.path, "x"); got != c.want {
			t.Errorf("%s %s: %d, not %d", c.method, c.path, got, c.want)
		}
	}
}

func TestBackupJobsAreChecked(t *testing.T) {
	snapshot := strings.Repeat("a", 64)
	for _, job := range []backupJob{
		{}, {Op: "backup"}, {Op: "forget", Password: "pw"}, {Op: "backup", Password: "pw", Roots: []string{"../etc"}},
		{Op: "restore", Password: "pw", Snapshot: "latest"},
		{Op: "restore", Password: "pw", Snapshot: snapshot, Folders: []string{"../x"}},
		{Op: "restore", Password: "pw", Snapshot: snapshot, Listed: []string{"a/b"}},
	} {
		if job.check() == nil {
			t.Errorf("%+v was accepted", job)
		}
	}
}
