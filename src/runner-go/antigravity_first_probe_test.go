//go:build linux || darwin

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// fakeSignedInAgy is an agy signed in to Google whose /usage takes usageDelay to answer, as a real one takes 4–6 s on
// a Cloud runner, with one weekly bucket half used.
func fakeSignedInAgy(t *testing.T, usageDelay string) (dir, exe string) {
	t.Helper()
	dir = t.TempDir()
	exe = "orbit-test-agy-signed-in"
	script := `#!/bin/sh
for arg in "$@"; do
  case "$arg" in
    --version) echo "1.5.26"; exit 0 ;;
    --print=/usage)
      sleep ` + usageDelay + `
      echo '{"event":"init"}'
      echo '{"event":"result","result":{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"buckets":[{"id":"weekly","window":"7d","remaining_fraction":0.5,"reset_time":"2026-12-20T00:00:00Z"}]}]}}}}'
      exit 0 ;;
  esac
done
exit 1
`
	firstProbeMust(t, os.WriteFile(filepath.Join(dir, exe), []byte(script), 0o755))
	return dir, exe
}

// signInAntigravity saves a Google sign-in for agy in Default's directory and in each of the accounts' directories.
func signInAntigravity(t *testing.T, accountDirs ...string) {
	t.Helper()
	for _, dir := range append([]string{antigravityGoogleDir()}, accountDirs...) {
		token := antigravityTokenFile(dir)
		firstProbeMust(t, os.MkdirAll(filepath.Dir(token), 0o700))
		firstProbeMust(t, os.WriteFile(token, []byte(`{"refresh_token":"orbit-test"}`), 0o600))
	}
}

// A signed-in Antigravity no longer holds the engine probe's first answer, which a managed runner's first heartbeat
// waits for: its sign-in is read from the stored token, and agy's /usage, which takes seconds, is asked right after.
// That full answer then takes the place of the first, with the account's quota, and the heartbeat is asked for.
func TestASignedInAntigravityDoesNotHoldTheEngineProbesFirstAnswer(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	t.Setenv("GEMINI_API_KEY", "")
	dir, exe := fakeSignedInAgy(t, "3")
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	spec, ok := specFor(providerAntigravity)
	if !ok {
		t.Fatal("no Antigravity spec")
	}
	spec.exe = exe
	previous := engineSpecs
	engineSpecs = []engineSpec{spec}
	t.Cleanup(func() { engineSpecs = previous })
	signInAntigravity(t)

	beat := make(chan struct{}, 1)
	p := &engineHealthProbe{onDeferredAnswer: func() { beat <- struct{}{} }}
	began := time.Now()
	logs := captureLogs(t, func() {
		go p.refresh()
		select {
		case <-p.probed():
		case <-time.After(10 * time.Second):
			t.Fatal("the engine probe did not answer")
		}
		answered := time.Since(began)
		if answered > 2*time.Second {
			t.Errorf("the engine probe's first answer took %s, behind agy's /usage", answered)
		}
		first := p.snapshotNow()
		if len(first) != 1 || first[0].Engine != providerAntigravity || !first[0].Installed || first[0].Auth != "yes" ||
			first[0].AuthSource != "google" || first[0].PlanUsage != nil {
			t.Fatalf("the first answer is %+v, want Antigravity signed in with Google from its stored sign-in, its quota not read yet", first)
		}
		select {
		case <-beat:
		case <-time.After(20 * time.Second):
			t.Fatal("the full answer did not come, or did not ask for a heartbeat")
		}
	})
	full := p.snapshotNow()
	if len(full) != 1 || full[0].Auth != "yes" || full[0].PlanUsage == nil || len(full[0].PlanUsage.Buckets) != 1 ||
		full[0].PlanUsage.Buckets[0].ID != "weekly" {
		t.Fatalf("the full answer is %+v, want Antigravity signed in with its weekly bucket", full)
	}
	for _, want := range []string{"engine probe: first answer in ", "; asking antigravity in full next", "engine probe: antigravity answered in full "} {
		if !strings.Contains(logs, want) {
			t.Errorf("the log does not say %q:\n%s", want, logs)
		}
	}
}

// Its added accounts too: each one's stored sign-in answers the first probe, without an agy each.
func TestProbeEnginesFirstReadsAntigravityAccountsFromTheirStoredSignIns(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	t.Setenv("GEMINI_API_KEY", "")
	dir, exe := fakeSignedInAgy(t, "2")
	spec, ok := specFor(providerAntigravity)
	if !ok {
		t.Fatal("no Antigravity spec")
	}
	spec.exe = exe
	slot, err := antigravityAccountKind.create("Work")
	firstProbeMust(t, err)
	signInAntigravity(t, slot.Dir)

	began := time.Now()
	reports, _, deferred := probeEnginesFirst([]engineSpec{spec}, dir)
	if took := time.Since(began); took > 1500*time.Millisecond {
		t.Fatalf("the first answer took %s, asking agy", took)
	}
	if len(deferred) != 1 || deferred[0] != providerAntigravity {
		t.Fatalf("deferred %v, want antigravity to be asked in full next", deferred)
	}
	if len(reports) != 1 || reports[0].Auth != "yes" {
		t.Fatalf("reports %+v", reports)
	}
	signedIn := 0
	for _, account := range reports[0].Accounts {
		if account.Auth == "yes" {
			signedIn++
		}
	}
	if signedIn != 2 {
		t.Fatalf("accounts %+v, want Default and the added one signed in", reports[0].Accounts)
	}

	// With no sign-in saved there is nothing agy would have been asked, so nothing is left to ask.
	signedOutHome := t.TempDir()
	t.Setenv("ORBIT_HOME", signedOutHome)
	if _, _, deferred := probeEnginesFirst([]engineSpec{spec}, dir); len(deferred) != 0 {
		t.Fatalf("a signed-out Antigravity was left to ask in full: %v", deferred)
	}

	// A probe after the first one asks agy as it always has.
	if _, _, deferred := probeEnginesWith([]engineSpec{spec}, dir, false); len(deferred) != 0 {
		t.Fatalf("a full probe deferred %v", deferred)
	}
}

// The stored answer is no more than the files say: no token is signed out (or the API key's), an empty token unknown.
func TestAntigravityStoredAuth(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	t.Setenv("GEMINI_API_KEY", "")
	if auth, source := antigravityStoredAuth(nil); auth != authNo || source != "" {
		t.Fatalf("no sign-in: %s %q", authWord(auth), source)
	}
	t.Setenv("GEMINI_API_KEY", "key")
	if auth, source := antigravityStoredAuth(nil); auth != authYes || source != "env_key" {
		t.Fatalf("an API key: %s %q", authWord(auth), source)
	}
	token := antigravityGoogleTokenPath()
	firstProbeMust(t, os.MkdirAll(filepath.Dir(token), 0o700))
	firstProbeMust(t, os.WriteFile(token, nil, 0o600))
	if auth, source := antigravityStoredAuth(nil); auth != authUnknown || source != "google" {
		t.Fatalf("an empty token: %s %q", authWord(auth), source)
	}
	signInAntigravity(t)
	if auth, source := antigravityStoredAuth(nil); auth != authYes || source != "google" {
		t.Fatalf("a saved sign-in: %s %q", authWord(auth), source)
	}
}

func firstProbeMust(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
