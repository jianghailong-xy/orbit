package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// blockedRemovalScan removes grant "g", holding value, from a store whose removal scan records with record but does
// not start recording until release is called: the scan is in flight in between. release is idempotent and also runs
// when the test ends.
func blockedRemovalScan(t *testing.T, value string, record func(r *integrationOutputRedactor) error) (store *secretStore, release func()) {
	t.Helper()
	store = newSecretStore(newFakeSecretAPI(), filepath.Join(t.TempDir(), "ledger.json"))
	store.held["g"] = &heldSecret{id: "g", exposure: secretExposureEnv, name: "K_KEY", value: secretValue(value), revoked: make(chan struct{})}
	store.rebuildScrubLocked()
	gate := make(chan struct{})
	started := make(chan struct{})
	old := secretBeforeForget
	secretBeforeForget = func(r *integrationOutputRedactor) error {
		close(started)
		<-gate
		return record(r)
	}
	var once sync.Once
	release = func() { once.Do(func() { close(gate) }) }
	t.Cleanup(func() {
		release()
		store.waitScans()
		secretBeforeForget = old
		secretTaintPending.Lock()
		secretTaintPending.list = nil
		secretTaintPending.running = nil
		secretTaintPending.Unlock()
	})
	store.remove("g", true)
	select {
	case <-started:
	case <-time.After(10 * time.Second):
		t.Fatal("the removal scan never started")
	}
	if !secretTaintIsPending() {
		t.Fatal("fixture: the removal is not pending while its scan runs")
	}
	return store, release
}

// A merge requested while a grant's removal scan is still running is decided at once from the removed value itself:
// a branch without it merges, a branch holding it is refused for holding it — not refused for a record "that could not
// be written yet" — and it stays refused once the scan has recorded it, with no value known any more.
func TestMergeDuringARemovalScanIsDecidedAndAValueStaysRefusedAfterIt(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	secretWarned.Range(func(key, _ interface{}) bool { secretWarned.Delete(key); return true })
	repo := initRepo(t)
	main := mustGit(t, repo, "rev-parse", "main")
	mustGit(t, repo, "checkout", "-q", "-b", "orbit/leak")
	commitFile(t, repo, "config.env", "KEY="+testSecretValue+"\n", "add key")
	mustGit(t, repo, "checkout", "-q", "-b", "orbit/clean", main)
	commitFile(t, repo, "clean.txt", "clean\n", "clean")
	mustGit(t, repo, "checkout", "-q", "main")

	store, release := blockedRemovalScan(t, testSecretValue, func(r *integrationOutputRedactor) error {
		return recordSecretTaint(repo, "refs/heads/orbit/leak", r, main)
	})

	// In flight: the clean branch merges; the branch holding the removed value is refused for holding it.
	refusal := secretPushRefusal(repo, "refs/heads/orbit/leak", "refs/heads/main")
	if !strings.Contains(refusal, "config.env") || strings.Contains(refusal, "could not be written yet") || strings.Contains(refusal, "could not be read") {
		t.Fatalf("the branch holding the removed value during the scan: %q", refusal)
	}
	if refusal := secretPushRefusal(repo, "refs/heads/orbit/clean", "refs/heads/main"); refusal != "" {
		t.Fatalf("a clean branch was refused during the scan: %q", refusal)
	}
	out := mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/clean", BaseSha: main})
	if out.Status == "error" {
		t.Fatalf("merging a clean branch during the removal scan = %+v", out)
	}
	if mustGit(t, repo, "rev-parse", "main") == main {
		t.Fatal("main did not move for the clean branch")
	}

	// The scan ends and records the commit: the removed value is known to nothing now but the record.
	release()
	store.waitScans()
	if secretTaintIsPending() {
		t.Fatal("the scan left its matcher pending")
	}
	if raw, _ := os.ReadFile(secretTaintPath()); !strings.Contains(string(raw), "config.env") || strings.Contains(string(raw), testSecretValue) {
		t.Fatalf("taint record: %s", raw)
	}
	out = mergeToMain(MergeCommand{WorkDir: repo, Branch: "orbit/leak", BaseSha: main})
	if out.Status != "error" || !strings.Contains(out.Message, "config.env") {
		t.Fatalf("merging the branch holding the removed value after the scan = %+v", out)
	}
	if refusal := secretPushRefusal(repo, "refs/heads/orbit/leak", "refs/heads/main"); !strings.Contains(refusal, "config.env") {
		t.Fatalf("the branch holding the removed value after the scan: %q", refusal)
	}
}

func TestTurnPatchesDuringARemovalScan(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	secretWarned.Range(func(key, _ interface{}) bool { secretWarned.Delete(key); return true })
	if err := recordTaintObjects(secretRepoKey(initRepo(t)), []secretTaintObject{{ID: "abcdef1234567890", Path: "recorded.env"}}); err != nil {
		t.Fatal(err)
	}
	store, _ := blockedRemovalScan(t, testSecretValue, func(*integrationOutputRedactor) error { return nil })
	runnerSecretStore.Store(store)
	t.Cleanup(func() { runnerSecretStore.Store(nil) })
	if r := store.scrubber(); r != nil && r.holds([]byte(testSecretValue)) {
		t.Fatal("store still holds removed value")
	}
	var notices []map[string]interface{}
	defer registerSecretWarnings("sScan", func(_ string, p map[string]interface{}) { notices = append(notices, p) })()
	start := time.Now()
	if got := withoutSecretPatches([]FilePatch{{Path: "clean.txt", Patch: "+clean"}}, "sScan"); len(got) != 1 || len(notices) != 0 {
		t.Fatalf("clean patch: %+v, notices: %+v", got, notices)
	}
	if time.Since(start) > time.Second {
		t.Fatal("clean patch waited for scan")
	}
	for _, patch := range []FilePatch{
		{Path: "leak.env", Patch: "+" + testSecretValue},
		{Path: "preview.env", Preview: testSecretValue},
		{Path: "recorded.env", Patch: "index abcdef1..0000000"},
	} {
		if got := withoutSecretPatches([]FilePatch{patch}, "sScan"); len(got) != 0 {
			t.Fatalf("sent: %+v", got)
		}
	}
	if len(notices) != 3 {
		t.Fatalf("notices: %+v", notices)
	}
	for _, n := range notices {
		if !strings.Contains(n["notice"].(string), "holds the value of a secret") {
			t.Fatalf("notice: %+v", n)
		}
	}
}

// The log line and the notice name the reason a diff was withheld: "holds a secret's value" only when it does, the
// unreadable record otherwise.
func TestSecretFileWarningSaysWhyADiffWasWithheld(t *testing.T) {
	notices := map[string]string{}
	var mu sync.Mutex
	collect := func(session string) func() {
		return registerSecretWarnings(session, func(_ string, payload map[string]interface{}) {
			mu.Lock()
			notices[session], _ = payload["notice"].(string)
			mu.Unlock()
		})
	}

	holdTestSecret(t, testSecretValue)
	defer collect("sRealHit")()
	logs := captureLogs(t, func() {
		withoutSecretPatches([]FilePatch{{Path: "leak.env", Patch: "+KEY=" + testSecretValue + "\n"}}, "sRealHit")
	})
	if !strings.Contains(logs, "holds a secret's value (secret_patch_withheld)") {
		t.Fatalf("log for a real hit: %q", logs)
	}
	if !strings.Contains(notices["sRealHit"], "leak.env holds the value of a secret") {
		t.Fatalf("notice for a real hit: %q", notices["sRealHit"])
	}

	runnerSecretStore.Store(nil)
	if err := os.MkdirAll(filepath.Dir(secretTaintPath()), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(secretTaintPath(), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	defer collect("sUnreadable")()
	logs = captureLogs(t, func() {
		withoutSecretPatches([]FilePatch{{Path: "clean.txt", Patch: "+clean\n"}}, "sUnreadable")
	})
	if strings.Contains(logs, "holds a secret's value") || !strings.Contains(logs, "record_unreadable") {
		t.Fatalf("log for an unreadable record: %q", logs)
	}
	if n := notices["sUnreadable"]; strings.Contains(n, "holds the value") || !strings.Contains(n, "could not read this runner's record") {
		t.Fatalf("notice for an unreadable record: %q", n)
	}
}

// One line of a multi-line value is matched on its own only when it could not be ordinary text: indentation,
// brackets and short JSON keys of a pretty-printed secret are not patterns; a key's long line still is.
func TestMultiLineSecretIndentationLinesAreNotPatterns(t *testing.T) {
	value := "{\n" +
		"    \"type\": \"x\",\n" +
		"    \"key\": \"Zq8vN3kLp0Wm7Rt2Yx5BcHd4\",\n" +
		"    \"nested\": {\n" +
		"        \"a\": 1\n" +
		"        },\n" +
		"        \t   \r\n" +
		"    ]\n" +
		"}\n"
	r := newSecretRedactor([]string{value})
	for _, form := range r.secrets {
		if strings.TrimSpace(form) != form && !strings.Contains(form, "\n") {
			t.Errorf("an untrimmed line became a pattern: %q", form)
		}
	}
	for _, ordinary := range []string{
		"        },\n",
		"    ]\n",
		"    \"type\": \"x\",\n",
		"        \t   \n",
		"    \"nested\": {\n",
		"{\n",
	} {
		if r.holds([]byte("func f() {\n" + ordinary + "}\n")) {
			t.Errorf("ordinary code matched the secret: %q", ordinary)
		}
	}
	if !r.holds([]byte("leaked: \"key\": \"Zq8vN3kLp0Wm7Rt2Yx5BcHd4\",\n")) {
		t.Fatal("the secret's distinctive line is no longer matched on its own")
	}
	if !r.holds([]byte("x" + value + "y")) {
		t.Fatal("the whole value is no longer matched")
	}
}

// deadCheckoutFixture makes a checkout named name under this test's worktrees directory whose .git file names a git
// directory that does not exist, as a checkout of a deleted repository has, with files.
func deadCheckoutFixture(t *testing.T, name string, files map[string]string) string {
	t.Helper()
	dir := filepath.Join(worktreesDir(), name)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	gone := filepath.Join(t.TempDir(), "deleted-repo", ".git", "worktrees", name)
	if err := os.WriteFile(filepath.Join(dir, ".git"), []byte("gitdir: "+gone+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for rel, content := range files {
		path := filepath.Join(dir, rel)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if isGitRepo(dir) {
		t.Fatal("fixture: git can read the dead checkout")
	}
	return dir
}

// A checkout whose git directory is gone, holding nothing of the value, does not fail a removal scan: the
// _rebase-scratch-002-* directories of orbit-ws01 kept a removal pending forever.
func TestRemovalScanPassesADanglingGitDirCheckoutWithCleanFiles(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	deadCheckoutFixture(t, "_rebase-scratch-002-dead01", map[string]string{
		"base.txt": "base\n", "other.txt": "other\n", "work.txt": "work\n",
	})
	if err := taintAllCheckouts(newSecretRedactor([]string{testSecretValue})); err != nil {
		t.Fatalf("taintAllCheckouts = %v, want nil", err)
	}
	if ids, ok := taintObjectsChecked(""); !ok || len(ids) != 0 {
		t.Fatalf("recorded for clean files: %v (readable %v)", ids, ok)
	}
}

// A file of a dead checkout that holds the value is recorded by its raw blob ids, so the upload door refuses it once
// the value is forgotten (no grant held, nothing pending), and still refuses a copy of it after the checkout is gone.
func TestRemovalScanRecordsADanglingGitDirCheckoutFileSoItIsRefusedAfterTheValueIsForgotten(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	runnerSecretStore.Store(nil)
	dir := deadCheckoutFixture(t, "_rebase-scratch-002-dead02", map[string]string{
		"clean.txt":       "clean\n",
		"config/leak.env": "KEY=" + testSecretValue + "\r\n",
	})
	if err := taintAllCheckouts(newSecretRedactor([]string{testSecretValue})); err != nil {
		t.Fatalf("taintAllCheckouts = %v, want nil", err)
	}
	// The value is forgotten: nothing holds it and nothing is pending, so only the record can refuse the file.
	if runnerSecrets() != nil || secretTaintIsPending() {
		t.Fatal("fixture: the value is still known")
	}
	ids, ok := taintObjectsChecked("")
	if !ok || len(ids) != 2 {
		t.Fatalf("recorded ids: %v (readable %v), want the file's SHA-1 and SHA-256 blob ids", ids, ok)
	}
	for _, path := range ids {
		if path != "config/leak.env" {
			t.Fatalf("recorded path %q", path)
		}
	}
	raw, _ := os.ReadFile(secretTaintPath())
	if strings.Contains(string(raw), testSecretValue) {
		t.Fatal("the record holds the value")
	}
	key, _ := json.Marshal(deadCheckoutTaintKey(dir)) // a Windows path's backslashes are escaped in the record
	if !strings.Contains(string(raw), `"repo": `+string(key)) {
		t.Fatalf("the entry is not keyed by the checkout: %s", raw)
	}
	// No repository's own reader takes the dead checkout's key for its own.
	if got := taintObjectIDs(initRepo(t)); len(got) != 0 {
		t.Fatalf("a repository's reader sees the dead checkout's objects: %v", got)
	}

	refused := func(path string) bool {
		t.Helper()
		holds, err := secretFileHoldsValue(nil, path)
		if err != nil {
			t.Fatal(err)
		}
		return holds
	}
	if !refused(filepath.Join(dir, "config", "leak.env")) {
		t.Fatal("the upload door allows the dead checkout's file holding the forgotten value")
	}
	if refused(filepath.Join(dir, "clean.txt")) {
		t.Fatal("the upload door refuses the dead checkout's clean file")
	}

	// The checkout is removed and a later removal scan runs: a copy of the file is still refused.
	copied := filepath.Join(t.TempDir(), "leak.env")
	if err := os.WriteFile(copied, []byte("KEY="+testSecretValue+"\r\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	if err := taintAllCheckouts(newSecretRedactor([]string{"another-removed-value-0123456789"})); err != nil {
		t.Fatal(err)
	}
	if !refused(copied) {
		t.Fatal("the file is allowed once its dead checkout is removed")
	}
}

// Only a git directory that does not exist lets a checkout be scanned by its files. One that exists and still cannot
// be read fails the scan as before, and every checkout that fails is named, not only the first.
func TestRemovalScanStillFailsACheckoutGitCannotReadForAnotherReason(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	broken := []string{}
	for _, name := range []string{"broken-a", "broken-b"} {
		dir := deadCheckoutFixture(t, name, map[string]string{"work.txt": "work\n"})
		// The git directory it names is there, but is no git directory.
		there := filepath.Join(t.TempDir(), "not-a-gitdir")
		if err := os.MkdirAll(there, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, ".git"), []byte("gitdir: "+there+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if isGitRepo(dir) || checkoutGitDirGone(dir) {
			t.Fatal("fixture: the checkout is readable, or its git directory is gone")
		}
		broken = append(broken, dir)
	}
	deadCheckoutFixture(t, "_rebase-scratch-002-dead03", map[string]string{"work.txt": "work\n"})

	err := taintAllCheckouts(newSecretRedactor([]string{testSecretValue}))
	if err == nil {
		t.Fatal("taintAllCheckouts = nil for checkouts git cannot read")
	}
	msg := err.Error()
	for _, dir := range broken {
		if !strings.Contains(msg, "the checkout "+dir+" could not be read by git") {
			t.Fatalf("the failure does not name %s: %q", dir, msg)
		}
	}
	if strings.Contains(msg, "dead03") || !strings.HasPrefix(msg, "2 checkouts could not be scanned: ") || strings.Contains(msg, "\n") {
		t.Fatalf("the failure: %q", msg)
	}
}

// A pending matcher's retried scan is logged when its failure text changes, and an unchanged one only every
// pendingTaintRelogEvery, not every minute.
func TestRetryPendingTaintLogsAFailureWhenItsTextChanges(t *testing.T) {
	r := newSecretRedactor([]string{testSecretValue})
	failures := []string{"disk full", "disk full", "the checkout /x could not be read by git", "the checkout /x could not be read by git"}
	next := 0
	old, oldEvery := secretBeforeForget, pendingTaintRelogEvery
	secretBeforeForget = func(*integrationOutputRedactor) error {
		err := errors.New(failures[next])
		next++
		return err
	}
	t.Cleanup(func() {
		secretBeforeForget, pendingTaintRelogEvery = old, oldEvery
		secretTaintPending.Lock()
		secretTaintPending.list = nil
		secretTaintPending.running = nil
		secretTaintPending.Unlock()
		logPendingTaintFailure(r, nil)
	})
	logs := captureLogs(t, func() {
		recordBeforeForget(r) // disk full: logged
		retryPendingTaint()   // disk full again: not logged
		retryPendingTaint()   // a new failure: logged
	})
	if n := strings.Count(logs, "disk full"); n != 1 {
		t.Fatalf("an unchanged failure was logged %d times: %q", n, logs)
	}
	if n := strings.Count(logs, "the checkout /x could not be read by git"); n != 1 {
		t.Fatalf("a changed failure was logged %d times: %q", n, logs)
	}
	if strings.Contains(logs, "publishes nothing") || !strings.Contains(logs, "checks uploads, merges and pushes against it") {
		t.Fatalf("the log line: %q", logs)
	}
	// Its repeat is due: the same failure is logged again.
	pendingTaintRelogEvery = 0
	if logs := captureLogs(t, retryPendingTaint); !strings.Contains(logs, "the checkout /x could not be read by git") {
		t.Fatalf("an unchanged failure past its repeat interval was not logged: %q", logs)
	}
	if !secretTaintIsPending() {
		t.Fatal("a failed matcher left the pending list")
	}
}
