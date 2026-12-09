//go:build linux || darwin

package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// pendingRemovalFiles are the files an upload door is asked about while a removal is pending and no grant is held.
type pendingRemovalFiles struct {
	clean          string // holds nothing the runner knows of
	holding        string // holds the value whose removal is pending
	recordedSHA1   string // its SHA-1 blob id is in the record, from an earlier removal
	recordedSHA256 string // its SHA-256 blob id is in the record
}

// pendingRemovalFixture leaves testSecretValue pending (its scan running, or failed and retried when failed is set),
// and writes a record under ORBIT_HOME naming two other files by blob id, one in each object format. ORBIT_HOME is
// the caller's.
func pendingRemovalFixture(t *testing.T, failed bool) pendingRemovalFiles {
	t.Helper()
	dir := t.TempDir()
	write := func(name, content string) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	files := pendingRemovalFiles{
		clean:          write("clean.txt", "nothing secret here\n"),
		holding:        write("run.env", "KEY="+testSecretValue+"\n"),
		recordedSHA1:   write("old-one.env", "OLD_KEY=an-earlier-removed-value-1\n"),
		recordedSHA256: write("old-two.env", "OLD_KEY=an-earlier-removed-value-2\n"),
	}
	one, err := rawBlobIDs(files.recordedSHA1)
	if err != nil {
		t.Fatal(err)
	}
	two, err := rawBlobIDs(files.recordedSHA256)
	if err != nil {
		t.Fatal(err)
	}
	if err := writeSecretTaint([]secretTaintEntry{{
		Repo:    filepath.Join(dir, "repo", ".git"),
		Objects: []secretTaintObject{{ID: one[0], Path: "old-one.env"}, {ID: two[1], Path: "old-two.env"}},
	}}); err != nil {
		t.Fatal(err)
	}

	r := newSecretRedactor([]string{testSecretValue})
	secretTaintPending.Lock()
	secretTaintPending.list = append(secretTaintPending.list, r)
	if secretTaintPending.running == nil {
		secretTaintPending.running = map[*integrationOutputRedactor]bool{}
	}
	secretTaintPending.running[r] = !failed
	secretTaintPending.Unlock()
	t.Cleanup(func() {
		secretTaintPending.Lock()
		secretTaintPending.list = nil
		delete(secretTaintPending.running, r)
		secretTaintPending.Unlock()
	})
	if !secretTaintIsPending() {
		t.Fatal("fixture: the removal is not pending")
	}
	return files
}

// pendingRemovalStates names the two ways a removal stays pending.
var pendingRemovalStates = []struct {
	name   string
	failed bool
}{{"scan running", false}, {"scan failed and retried", true}}

// The `orbit mcp` socket path: the runner answers secret_scan exactly while a removal is pending and no grant is held.
// A clean file is allowed, and a file holding the pending value or named by the record is answered "holds", never
// with an error (which `orbit mcp` would take for "allowed").
func TestSecretScanSocketIsExactWhileARemovalIsPending(t *testing.T) {
	for _, state := range pendingRemovalStates {
		t.Run(state.name, func(t *testing.T) {
			// Short: a unix socket path is bounded (bgSocketPathCap).
			home, err := os.MkdirTemp("", "osp")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { os.RemoveAll(home) })
			t.Setenv("ORBIT_HOME", home)
			files := pendingRemovalFixture(t, state.failed)

			store := newSecretStore(newFakeSecretAPI(), filepath.Join(home, "ledger.json"))
			if store.scrubber() != nil {
				t.Fatal("fixture: a grant is held")
			}
			token, err := newBgSessionToken()
			if err != nil {
				t.Fatal(err)
			}
			svc := &bgJobService{token: token, sessionID: secretExecSession, secrets: store}
			stop, err := startBgJobService(context.Background(), svc, bgSocketPath(secretExecSession), bgTokenPath(secretExecSession))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(stop)

			for _, c := range []struct {
				name, path string
				holds      bool
			}{
				{"clean file", files.clean, false},
				{"file holding the pending value", files.holding, true},
				{"recorded blob, SHA-1", files.recordedSHA1, true},
				{"recorded blob, SHA-256", files.recordedSHA256, true},
			} {
				raw, err := bgSocketCall(bgSocketPath(secretExecSession), token, "secret_scan", map[string]interface{}{"path": c.path})
				if err != nil {
					t.Fatalf("%s: the socket answered with an error, which `orbit mcp` takes for allowed: %v", c.name, err)
				}
				var answer struct {
					Holds bool `json:"holds"`
				}
				if err := json.Unmarshal(raw, &answer); err != nil {
					t.Fatalf("%s: %v", c.name, err)
				}
				if answer.Holds != c.holds {
					t.Errorf("%s: secret_scan said holds=%v, want %v", c.name, answer.Holds, c.holds)
				}
			}
		})
	}
}

// The runner-process path (artifacts, file tools): refuseFileHoldingSecret in the runner, which holds the store, is
// exact while a removal is pending and no grant is held.
func TestRunnerUploadIsExactWhileARemovalIsPending(t *testing.T) {
	for _, state := range pendingRemovalStates {
		t.Run(state.name, func(t *testing.T) {
			t.Setenv("ORBIT_HOME", t.TempDir())
			t.Setenv(envBgSocket, "")
			t.Setenv(envBgToken, "")
			files := pendingRemovalFixture(t, state.failed)
			store := newSecretStore(newFakeSecretAPI(), filepath.Join(t.TempDir(), "ledger.json"))
			runnerSecretStore.Store(store)
			t.Cleanup(func() { runnerSecretStore.Store(nil) })
			if runnerSecrets().scrubber() != nil {
				t.Fatal("fixture: a grant is held")
			}

			for _, c := range []struct {
				name, path string
				refused    bool
			}{
				{"clean file", files.clean, false},
				{"file holding the pending value", files.holding, true},
				{"recorded blob, SHA-1", files.recordedSHA1, true},
				{"recorded blob, SHA-256", files.recordedSHA256, true},
			} {
				f, err := os.Open(c.path)
				if err != nil {
					t.Fatal(err)
				}
				err = refuseFileHoldingSecret(f, c.path)
				f.Close()
				switch {
				case c.refused && !errors.Is(err, errFileHoldsOwnerSecret):
					t.Errorf("%s: was not refused: %v", c.name, err)
				case !c.refused && err != nil:
					t.Errorf("%s: was refused: %v", c.name, err)
				}
			}
		})
	}
}

// A record file that cannot be read still refuses every file, through both paths, while a removal is pending: only
// the pending state stopped refusing everything.
func TestUploadRefusesOnAnUnreadableRecordWhileARemovalIsPending(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	t.Setenv(envBgSocket, "")
	t.Setenv(envBgToken, "")
	files := pendingRemovalFixture(t, true)
	if err := os.WriteFile(secretTaintPath(), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	store := newSecretStore(newFakeSecretAPI(), filepath.Join(t.TempDir(), "ledger.json"))
	if holds, err := secretFileHoldsValue(store, files.clean); err != nil || !holds {
		t.Fatalf("secret_scan with an unreadable record: holds=%v err=%v", holds, err)
	}
	runnerSecretStore.Store(store)
	t.Cleanup(func() { runnerSecretStore.Store(nil) })
	f, err := os.Open(files.clean)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := refuseFileHoldingSecret(f, files.clean); !errors.Is(err, errFileHoldsOwnerSecret) {
		t.Fatalf("the runner-process door allowed a file with an unreadable record: %v", err)
	}
}
