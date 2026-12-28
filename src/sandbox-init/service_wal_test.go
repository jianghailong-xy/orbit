package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

const testArchive = "44444444-4444-4444-4444-444444444444"

// runWal plays the manager for a job of the log.
func runWal(t *testing.T, bucket *httptest.Server, vol string, job backupJob, result any) string {
	t.Helper()
	jobIn, toJob := io.Pipe()
	fromJob, jobOut := io.Pipe()
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = runBackupJob(context.Background(), jobIn, jobOut, "", vol, "")
		jobOut.Close()
	}()
	enc := json.NewEncoder(toJob)
	_ = enc.Encode(job)
	var last struct {
		Result  json.RawMessage `json:"result"`
		Failure string          `json:"failure"`
		objectRequest
	}
	for lines := bufio.NewScanner(fromJob); lines.Scan(); {
		last.objectRequest = objectRequest{}
		if err := json.Unmarshal(lines.Bytes(), &last); err != nil {
			t.Fatal(err)
		}
		if last.ID == 0 {
			break
		}
		if last.Type != "wal" || (job.Op == "recover" && last.Op != "get") {
			t.Errorf("%s asked to %s %s", job.Op, last.Op, last.Type)
		}
		_ = enc.Encode(objectAnswer{ID: last.ID, URL: bucket.URL + "/wal/" + last.Name + "?sig=ok"})
	}
	toJob.Close()
	go io.Copy(io.Discard, fromJob)
	<-done
	if last.Result != nil {
		if err := json.Unmarshal(last.Result, result); err != nil {
			t.Fatal(err)
		}
	}
	return last.Failure
}

func walKey() string {
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	return base64.RawURLEncoding.EncodeToString(key)
}

func segment(n int) string { return fmt.Sprintf("0000000100000000%08X", n) }

func TestWalSegmentsAreSentOnceAndRemoved(t *testing.T) {
	store := &fakeBucket{objects: map[string][]byte{}}
	bucket := httptest.NewServer(store)
	defer bucket.Close()
	vol := t.TempDir()
	db := filepath.Join(vol, "data/db-data")
	writeTree(t, db, map[string]string{
		"archive/" + segment(1) + ".gz": "first", "archive/" + segment(2) + ".gz": "second", "archive/" + segment(3) + ".tmp": "half",
		"archive/00000002.history.gz": "not needed", "pgdata/pg_wal/archive_status/" + segment(3) + ".ready": "",
		"pgdata/pg_wal/archive_status/" + segment(1) + ".done": "",
	})
	if err := os.Symlink("/etc/passwd", filepath.Join(db, "archive", segment(4)+".gz")); err != nil {
		t.Fatal(err)
	}
	ready := filepath.Join(db, "pgdata/pg_wal/archive_status", segment(3)+".ready")
	if err := os.Chtimes(ready, time.Now(), time.Now().Add(-time.Minute)); err != nil {
		t.Fatal(err)
	}
	job := backupJob{Op: "wal", Password: walKey(), Folder: "db-data", Archive: testArchive}
	var first walResult
	if why := runWal(t, bucket, vol, job, &first); why != "" || first.Failure != "" {
		t.Fatal(why, first.Failure)
	}
	if !slices.Equal(first.Shipped, []string{segment(1), segment(2)}) || !first.Began {
		t.Errorf("%+v", first)
	}
	if first.Waiting != 1 || first.OldestAgeMs < 59_000 || first.OldestAgeMs > 90_000 || first.TotalBytes <= 0 || first.FreeBytes <= 0 {
		t.Errorf("what Postgres has not handed over yet: %+v", first)
	}
	for key, body := range store.objects {
		if bytes.Contains(body, []byte("first")) || bytes.Contains(body, []byte("second")) {
			t.Errorf("%s is not encrypted", key)
		}
	}
	if left, _ := filepath.Glob(filepath.Join(db, "archive/*1.gz")); len(left) != 0 {
		t.Errorf("a segment that was sent is still there: %v", left)
	}

	// Handed over again after its removal was lost: the lock refuses it, and it is the same one.
	writeTree(t, db, map[string]string{"archive/" + segment(2) + ".gz": "second"})
	var again walResult
	runWal(t, bucket, vol, job, &again)
	if again.Failure != "" || !slices.Equal(again.Shipped, []string{segment(2)}) || again.Began {
		t.Errorf("%+v", again)
	}
	// Another segment under a name that is taken is never thrown away.
	writeTree(t, db, map[string]string{"archive/" + segment(2) + ".gz": "of another history"})
	var clash walResult
	runWal(t, bucket, vol, job, &clash)
	if !strings.Contains(clash.Failure, "another segment") || len(clash.Shipped) != 0 || clash.Waiting != 2 {
		t.Errorf("%+v", clash)
	}
}

func TestWalStaysOnTheVolumeWhileTheStorageRefuses(t *testing.T) {
	store := &fakeBucket{objects: map[string][]byte{}, answer: func(int) (bool, int) { return false, http.StatusForbidden }}
	bucket := httptest.NewServer(store)
	defer bucket.Close()
	vol := t.TempDir()
	writeTree(t, vol, map[string]string{"data/db-data/archive/" + segment(1) + ".gz": "1", "data/db-data/archive/" + segment(2) + ".gz": "2"})
	job := backupJob{Op: "wal", Password: walKey(), Folder: "db-data", Archive: testArchive}
	var got walResult
	runWal(t, bucket, vol, job, &got)
	if got.Failure != "PUT wal answered 403 AccessDenied" || got.Waiting != 2 || store.puts != 1 {
		t.Errorf("%+v after %d puts", got, store.puts)
	}
	store.answer = nil
	job.Keep = true
	var kept walResult
	runWal(t, bucket, vol, job, &kept)
	if kept.Failure != "" || len(kept.Shipped) != 2 || kept.Waiting != 0 {
		t.Errorf("%+v", kept)
	}
	if left, _ := filepath.Glob(filepath.Join(vol, "data/db-data/archive/*.gz")); len(left) != 2 {
		t.Errorf("a volume that is only read was changed: %v", left)
	}
}

// testPostgres is a server on a volume laid out as a hosted App's. It needs root and the root filesystem of the pinned
// image: POSTGRES_ROOT, for example from `docker export`.
type testPostgres struct {
	t    *testing.T
	vol  string
	root string
	run  *postgresRun
	cmd  *exec.Cmd
}

const testDbRoot = "releases/55555555-5555-5555-5555-555555555555"

func newTestPostgres(t *testing.T) *testPostgres {
	image := os.Getenv("POSTGRES_ROOT")
	if image == "" || os.Getuid() != 0 {
		t.Skip("needs root, and POSTGRES_ROOT: the root filesystem of the image the postgres preset pins")
	}
	vol := t.TempDir()
	for dir := vol; len(dir) > len(os.TempDir()); dir = filepath.Dir(dir) { // the server's user has to get through
		if err := os.Chmod(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	root := filepath.Join(vol, testDbRoot)
	if err := os.MkdirAll(filepath.Dir(root), 0o755); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("cp", "-a", image, root).CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	user, err := resolveUser(root, "postgres")
	if err != nil {
		t.Fatal(err)
	}
	p := &testPostgres{t: t, vol: vol, root: root, run: &postgresRun{root: root, user: user, bin: "/usr/lib/postgresql/17/bin/"}}
	home := filepath.Join(root, postgresData)
	if err := os.MkdirAll(filepath.Join(home, walSpool), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{home, filepath.Join(home, walSpool)} {
		if err := os.Chown(dir, user.uid, user.gid); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(home, walWanted), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	// The run Pod has a /dev. A recovery has none, so copy() leaves this out.
	if err := syscall.Mknod(filepath.Join(root, "dev/null"), syscall.S_IFCHR|0o666, 1<<8|3); err != nil {
		t.Skip("cannot make a device here: ", err)
	}
	if err := os.Chmod(filepath.Join(root, "dev/null"), 0o666); err != nil {
		t.Fatal(err)
	}
	if out, err := p.run.command(context.Background(), "initdb", "-D", postgresData+"/pgdata", "-U", "postgres", "--data-checksums").CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	return p
}

func (p *testPostgres) start() {
	d := postgresData + "/" + walSpool
	p.cmd = p.run.command(context.Background(), "postgres", "-D", postgresData+"/pgdata", "-c", "listen_addresses=", "-c", "unix_socket_directories=/tmp",
		"-c", "dynamic_shared_memory_type=mmap", "-c", "archive_mode=on",
		"-c", "archive_command=f="+d+"/%f; gzip -1 <%p >$f.tmp && touch -r %p $f.tmp && mv $f.tmp $f.gz")
	if err := p.cmd.Start(); err != nil {
		p.t.Fatal(err)
	}
	for range 200 {
		if p.run.command(context.Background(), "psql", "-h", "/tmp", "-U", "postgres", "-c", "select 1").Run() == nil {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	p.t.Fatal("the server did not start")
}

func (p *testPostgres) sql(query string) string {
	p.t.Helper()
	out, err := p.run.command(context.Background(), "psql", "-h", "/tmp", "-U", "postgres", "-Atqc", query).CombinedOutput()
	if err != nil {
		p.t.Fatalf("%s: %v: %s", query, err, out)
	}
	return strings.TrimSpace(string(out))
}

// copy is one moment of the running server's files, as a clone of its volume is.
func (p *testPostgres) copy() *testPostgres {
	p.t.Helper()
	group := func(sig syscall.Signal) {
		out, _ := exec.Command("pgrep", "-g", fmt.Sprint(p.cmd.Process.Pid)).Output()
		pids := append(strings.Fields(string(out)), fmt.Sprint(p.cmd.Process.Pid))
		// The server's children lead groups of their own.
		kids, _ := exec.Command("pgrep", "-P", fmt.Sprint(p.cmd.Process.Pid)).Output()
		for _, pid := range append(pids, strings.Fields(string(kids))...) {
			_ = exec.Command("kill", "-"+fmt.Sprint(int(sig)), pid).Run()
		}
	}
	to := &testPostgres{t: p.t, vol: p.t.TempDir()}
	_ = os.Chmod(to.vol, 0o755)
	_ = os.Chmod(filepath.Dir(to.vol), 0o755)
	group(syscall.SIGSTOP)
	out, err := exec.Command("cp", "-a", filepath.Join(p.vol, "releases"), to.vol).CombinedOutput()
	group(syscall.SIGCONT)
	if err != nil {
		p.t.Fatalf("%v: %s", err, out)
	}
	to.root = filepath.Join(to.vol, testDbRoot)
	if err := os.Remove(filepath.Join(to.root, "dev/null")); err != nil {
		p.t.Fatal(err)
	}
	to.run = &postgresRun{root: to.root, user: p.run.user, bin: p.run.bin}
	// As it lies on the App's volume.
	home := filepath.Join(to.root, postgresData)
	if err := os.MkdirAll(filepath.Join(to.vol, dataDir), 0o755); err != nil {
		p.t.Fatal(err)
	}
	if err := os.Rename(home, filepath.Join(to.vol, "data/db-data")); err != nil {
		p.t.Fatal(err)
	}
	if err := os.Mkdir(home, 0o755); err != nil {
		p.t.Fatal(err)
	}
	return to
}

func (p *testPostgres) stop() {
	_ = p.cmd.Process.Signal(syscall.SIGINT)
	_ = p.cmd.Wait()
}

// opened moves the recovered folder to where the server runs, and starts it.
func (p *testPostgres) opened() {
	p.t.Helper()
	if err := os.MkdirAll(filepath.Join(p.root, "var/lib/postgresql"), 0o755); err != nil {
		p.t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(p.vol, "data/db-data"), filepath.Join(p.root, postgresData)); err != nil {
		p.t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(p.root, postgresData, walSpool), 0o700); err != nil {
		p.t.Fatal(err)
	}
	p.start()
}

func TestRecoverToAMomentAndToTheEnd(t *testing.T) {
	p := newTestPostgres(t)
	p.start()
	stopped := false
	defer func() {
		if !stopped {
			p.stop()
		}
	}()
	p.sql("create table t(id int primary key, pad text)")
	p.sql("insert into t select i, 'before the copy' from generate_series(1,100) i")
	base, early, holed, holedEarly, broken := p.copy(), p.copy(), p.copy(), p.copy(), p.copy()
	// Several segments, more than are fetched ahead.
	for i := range 12 {
		p.sql(fmt.Sprintf("insert into t select %d + i, repeat('x', 100) from generate_series(1,2000) i", 1000+i*2000))
		p.sql("select pg_switch_wal()")
	}
	moment := time.Now().UTC().Format(time.RFC3339Nano)
	p.sql("delete from t where id = 7")
	p.sql("insert into t values (999999, 'the last')")
	count := p.sql("select count(*) from t")
	p.stop()
	stopped = true

	store := &fakeBucket{objects: map[string][]byte{}}
	bucket := httptest.NewServer(store)
	defer bucket.Close()
	if err := os.MkdirAll(filepath.Join(p.vol, dataDir), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(p.root, postgresData), filepath.Join(p.vol, "data/db-data")); err != nil {
		t.Fatal(err)
	}
	key := walKey()
	var sent walResult
	if why := runWal(t, bucket, p.vol, backupJob{Op: "wal", Password: key, Folder: "db-data", Archive: testArchive}, &sent); why != "" || sent.Failure != "" || sent.Waiting != 0 {
		t.Fatalf("%q %+v", why, sent)
	}
	if len(sent.Shipped) < 12 {
		t.Fatalf("only %d segments", len(sent.Shipped))
	}
	job := backupJob{Op: "recover", Password: key, Folder: "db-data", Archive: testArchive, Roots: []string{testDbRoot}, Segments: sent.Shipped}

	t.Run("to the end", func(t *testing.T) {
		job := job
		job.Check = true
		var got recoverResult
		if why := runWal(t, bucket, base.vol, job, &got); why != "" {
			t.Fatal(why)
		}
		if got.Segments != len(sent.Shipped) && got.Segments != len(sent.Shipped)-1 {
			t.Errorf("used %d of %d segments", got.Segments, len(sent.Shipped))
		}
		if at, err := time.Parse("2006-01-02 15:04:05.999999-07", got.RecoveredTo); err != nil || time.Since(at) > time.Minute || time.Since(at) < 0 {
			t.Errorf("recovered to %q", got.RecoveredTo)
		}
		base.opened()
		defer base.stop()
		if n := base.sql("select count(*) from t"); n != count || base.sql("select count(*) from t where id in (7, 999999)") != "1" {
			t.Errorf("%s rows, not %s", n, count)
		}
	})
	t.Run("to a moment before a row was deleted", func(t *testing.T) {
		job := job
		job.Target = moment
		var got recoverResult
		if why := runWal(t, bucket, early.vol, job, &got); why != "" {
			t.Fatal(why)
		}
		early.opened()
		defer early.stop()
		if early.sql("select count(*) from t where id = 7") != "1" || early.sql("select count(*) from t where id = 999999") != "0" {
			t.Error("the database is not as it was at that moment")
		}
	})
	t.Run("a hole in the log is no success, whatever was asked for", func(t *testing.T) {
		job := job
		job.Segments = slices.Delete(slices.Clone(sent.Shipped), 5, 6)
		var got recoverResult
		if why := runWal(t, bucket, holed.vol, job, &got); !strings.Contains(why, "part of the database's log is missing") {
			t.Errorf("%q", why)
		}
		job.Target = moment
		if why := runWal(t, bucket, holedEarly.vol, job, &got); !strings.Contains(why, "part of the database's log is missing") {
			t.Errorf("%q", why)
		}
	})
	t.Run("a moment past the end of the log is the end, and a damaged segment is said", func(t *testing.T) {
		job := job
		job.Target = "2099-01-01T00:00:00Z"
		name := "/wal/" + sent.Shipped[4]
		good := store.objects[name]
		store.objects[name] = append(slices.Clone(good[:len(good)-1]), good[len(good)-1]^1)
		var got recoverResult
		if why := runWal(t, bucket, broken.vol, job, &got); why != "a segment of the log is damaged" {
			t.Errorf("%q", why)
		}
		store.objects[name] = good
		if why := runWal(t, bucket, broken.vol, job, &got); why != "" || got.RecoveredTo == "" {
			t.Errorf("%q %+v", why, got)
		}
	})
}
