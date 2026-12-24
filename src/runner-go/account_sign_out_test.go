package main

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

// leaverSignOut is the request for the login of somebody who left the team: nobody is there to confirm it.
func leaverSignOut(engine, account string) AccountRemoveCommand {
	return AccountRemoveCommand{Engine: engine, Account: account, Action: accountRemoveActionSignOut, Force: true, Attempt: "a1"}
}

// An added account is signed out in its own directory: its credential goes and nothing else does, neither what the
// engine keeps beside it nor the login of Default or of another account.
func TestAddedAccountSignOutDeletesOnlyItsCredential(t *testing.T) {
	signsOut := func(engine string) func(t *testing.T) {
		return func(t *testing.T) {
			newFakeSecurity(t)
			var kind accountSlotKind
			var root, def, credential string
			var signIn func(dir string)
			switch engine {
			case providerClaude:
				home, _ := claudeAccountSlotTestHomes(t)
				kind, root, def, credential = claudeAccountKind, filepath.Dir(home), filepath.Join(home, ".claude"), ".credentials.json"
				signIn = func(dir string) { signInClaudeDir(t, dir) }
			case providerCodex:
				home, _ := codexAccountSlotTestHomes(t)
				fakeCodexWithLogout(t)
				kind, root, def, credential = codexAccountKind, filepath.Dir(home), filepath.Join(home, ".codex"), "auth.json"
				signIn = func(dir string) { signInCodexHome(t, dir) }
			case providerKimi:
				home, orbitHome := kimiAccountTestHomes(t)
				dir := t.TempDir()
				bin := writeFakeBin(t, dir, providerKimi, fakeKimiWithACPLogout+fakeKimiForAccounts)
				t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
				t.Setenv("FAKE_KIMI_SEEN", filepath.Join(t.TempDir(), "seen"))
				previous := lookLoginEngine
				lookLoginEngine = func(engine string) (string, bool) { return bin, engine == providerKimi }
				t.Cleanup(func() { lookLoginEngine = previous })
				kind, root, def, credential = kimiAccountKind, filepath.Dir(orbitHome), home, "credentials/kimi-code.json"
				signIn = func(dir string) { signInKimiHome(t, dir, kimiRegionMainland) }
			case providerCursor:
				root = useCursorRealHome(t)
				kind, def = cursorAccountKind, cursorDefaultAccountDir()
				credential, _ = filepath.Rel(def, cursorStoredLoginPath(def))
				signIn = func(dir string) { signInCursorAccount(t, dir, "token") }
			case providerAntigravity:
				root = t.TempDir()
				t.Setenv("ORBIT_HOME", root)
				kind, def = antigravityAccountKind, antigravityGoogleDir()
				credential, _ = filepath.Rel(def, antigravityTokenFile(def))
				signIn = func(dir string) { writeSiblings(t, dir, credential) }
			}
			ada, err := kind.create("Ada")
			if err != nil {
				t.Fatal(err)
			}
			ben, err := kind.create("Ben")
			if err != nil {
				t.Fatal(err)
			}
			for _, dir := range []string{def, ada.Dir, ben.Dir} {
				signIn(dir)
				writeSiblings(t, dir, "projects/-work/0001.jsonl", "history.jsonl")
			}
			before := fileDigests(t, root)
			want := AccountRemoveResultRequest{Engine: engine, Account: ada.ID, Attempt: "a1", Status: "done"}
			for i := 0; i < 2; i++ {
				if res := signOutResult(leaverSignOut(engine, ada.ID), nil); !reflect.DeepEqual(res, want) {
					t.Fatalf("sign-out #%d = %+v, want %+v", i+1, res, want)
				}
			}
			after := fileDigests(t, root)
			adas, _ := filepath.Rel(root, ada.Dir)
			// Kimi Code rewrites its own config.toml as it logs out.
			delete(before, filepath.ToSlash(filepath.Join(adas, "config.toml")))
			delete(after, filepath.ToSlash(filepath.Join(adas, "config.toml")))
			assertOnlyRemoved(t, before, after, []string{filepath.Join(adas, credential)}, nil)
			if slots, err := kind.list(); err != nil || len(slots) != 3 {
				t.Fatalf("accounts after the sign-out = %+v (%v), want Default, Ada's and Ben's", slots, err)
			}

			// One that has been taken off the machine since is signed out: the request outlives it.
			if err := kind.remove(ben.ID, nil); err != nil {
				t.Fatal(err)
			}
			if res := signOutResult(leaverSignOut(engine, ben.ID), nil); res.Status != "done" {
				t.Fatalf("the sign-out of a removed account = %+v, want done", res)
			}
		}
	}
	for _, engine := range []string{providerClaude, providerCodex, providerKimi, providerCursor, providerAntigravity} {
		t.Run(engine, signsOut(engine))
	}
}

// Without force it is refused while a session runs on that account, which it names, as Default's is.
func TestAddedAccountSignOutNamesTheSessionsOnIt(t *testing.T) {
	home, _ := claudeAccountSlotTestHomes(t)
	newFakeSecurity(t)
	ada, err := claudeAccountKind.create("Ada")
	if err != nil {
		t.Fatal(err)
	}
	signInClaudeDir(t, ada.Dir)
	signInClaudeDir(t, filepath.Join(home, ".claude"))
	writeTestSessionMeta(t, "on-default", sessionMeta{Provider: providerClaude, WorkDir: "/w"})
	writeTestSessionMeta(t, "on-ada", sessionMeta{Provider: providerClaude, ClaudeConfigDir: ada.Dir, WorkDir: "/w"})
	asked := leaverSignOut(providerClaude, ada.ID)
	asked.Force = false
	res := signOutResult(asked, []string{"on-default", "on-ada"})
	if res.Status != "failed" || !reflect.DeepEqual(res.SessionIDs, []string{"on-ada"}) {
		t.Fatalf("unforced sign-out = %+v, want refused naming on-ada", res)
	}
	if _, err := os.Stat(filepath.Join(ada.Dir, ".credentials.json")); err != nil {
		t.Fatalf("a refused sign-out removed the login: %v", err)
	}
}

// Grok keeps one login and no accounts: it is signed out as "default", and a session on a key is not on it.
func TestGrokSignOut(t *testing.T) {
	home := t.TempDir()
	setTestUserHome(t, home)
	t.Setenv("ORBIT_HOME", filepath.Join(home, ".orbit"))
	t.Setenv("XAI_API_KEY", "")
	t.Setenv("GROK_CODE_XAI_API_KEY", "")
	auth := filepath.Join(home, ".grok", "auth.json")
	writeSiblings(t, filepath.Dir(auth), "auth.json", "config.toml")
	bin := writeFakeBin(t, t.TempDir(), providerGrok, `case "$1" in
whoami) if [ -f '`+auth+`' ]; then echo "Logged in as ada@example.com"; else echo "Not logged in"; fi ;;
logout) rm -f '`+auth+`' ;;
esac`)
	previous := lookLoginEngine
	lookLoginEngine = func(engine string) (string, bool) { return bin, engine == providerGrok }
	t.Cleanup(func() { lookLoginEngine = previous })
	writeTestSessionMeta(t, "on-login", sessionMeta{Provider: providerGrok, WorkDir: "/w"})
	writeTestSessionMeta(t, "on-key", sessionMeta{Provider: providerGrok, WorkDir: "/w"})
	if err := os.MkdirAll(filepath.Join(runDir("on-key"), "grok", "home"), 0o700); err != nil {
		t.Fatal(err)
	}

	live := []string{"on-login", "on-key"}
	if res := signOutResult(signOutRequest(providerGrok, false), live); res.Status != "failed" || !reflect.DeepEqual(res.SessionIDs, []string{"on-login"}) {
		t.Fatalf("unforced sign-out = %+v, want refused naming on-login", res)
	}
	for i := 0; i < 2; i++ {
		if res := signOutResult(signOutRequest(providerGrok, true), live); res.Status != "done" {
			t.Fatalf("sign-out #%d = %+v, want done", i+1, res)
		}
	}
	if _, err := os.Stat(auth); !os.IsNotExist(err) {
		t.Fatalf("the login survived (err %v)", err)
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(auth), "config.toml")); err != nil {
		t.Fatalf("what is beside the login did not survive: %v", err)
	}
	if res := signOutResult(leaverSignOut(providerGrok, "0a1b2c3d"), nil); res.Status != "failed" {
		t.Fatalf("an account Grok does not have = %+v, want failed", res)
	}
}

// The sign-out of somebody who left also ends what runs on their login, any of which may save it back: a sign-in
// under way and an idle engine are stopped at once, and a turn in progress runs to its end. Until it has, the
// sign-out is reported failed, so that it is asked for again; nothing on another account is touched.
func TestSignOutOfALeaverEndsWhatRunsOnTheirLogin(t *testing.T) {
	home, _ := claudeAccountSlotTestHomes(t)
	newFakeSecurity(t)
	previous := signOutUseWait
	signOutUseWait = 250 * time.Millisecond
	t.Cleanup(func() { signOutUseWait = previous })
	ada, err := claudeAccountKind.create("Ada")
	if err != nil {
		t.Fatal(err)
	}
	ben, err := claudeAccountKind.create("Ben")
	if err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{filepath.Join(home, ".claude"), ada.Dir, ben.Dir} {
		signInClaudeDir(t, dir)
	}
	signedIn := func(slot accountSlot) bool {
		_, err := os.Stat(filepath.Join(slot.Dir, ".credentials.json"))
		return err == nil
	}

	p := newSessionPool(8)
	var mu sync.Mutex
	stopped := map[string]bool{}
	// An engine on slot that saves a refreshed login as it stops, the way a CLI may. Idle unless a turn runs in it.
	start := func(id string, slot accountSlot, turn bool) *liveSession {
		writeTestSessionMeta(t, id, sessionMeta{Provider: providerClaude, ClaudeConfigDir: slot.Dir, WorkDir: "/w"})
		s := registerPoolSession(t, p, id, true)
		gen, _, ok := p.reserveEngine(s, context.Background(), context.Background())
		if !ok {
			t.Fatalf("engine for %s was not reserved", id)
		}
		p.engineStarted(s, gen, func() {
			go func() {
				signInClaudeDir(t, slot.Dir)
				mu.Lock()
				stopped[id] = true
				mu.Unlock()
				p.engineStopped(s, gen)
			}()
		})
		if !turn {
			parkPoolSession(p, s)
		}
		return s
	}
	start("ada-idle", ada, false)
	busy := start("ada-busy", ada, true)
	start("ben-idle", ben, false)
	signInEnded := false
	login := &loginRelay{runs: map[string]*loginRun{}}
	for id, cancel := range map[string]func(){ada.ID: func() { signInEnded = true }, ben.ID: func() { t.Error("Ben's sign-in was ended") }} {
		key := loginAccountKey(providerClaude, id)
		login.runs[key] = &loginRun{key: key, attempt: "sign-in", cancel: cancel}
	}

	var signOuts accountSignOuts
	var ops countedOps
	var reports []AccountRemoveResultRequest
	refreshed := 0
	ask := func() AccountRemoveResultRequest {
		signOuts.handle(leaverSignOut(providerClaude, ada.ID), &ops, p, login,
			func(r AccountRemoveResultRequest) error { reports = append(reports, r); return nil }, func(string) { refreshed++ }, func() {})
		ops.wg.Wait()
		return reports[len(reports)-1]
	}
	res := ask()
	if res.Status != "failed" || !reflect.DeepEqual(res.SessionIDs, []string{"ada-busy"}) || !strings.Contains(res.Message, "may save it again") {
		t.Fatalf("while a turn runs on it: %+v, want failed naming ada-busy", res)
	}
	if signedIn(ada) || !signInEnded || refreshed != 1 {
		t.Fatalf("signed in %v, sign-in ended %v, refreshed %d; want it signed out for now", signedIn(ada), signInEnded, refreshed)
	}
	mu.Lock()
	if !reflect.DeepEqual(stopped, map[string]bool{"ada-idle": true}) {
		t.Fatalf("engines stopped = %v, want ada-idle alone", stopped)
	}
	mu.Unlock()

	parkPoolSession(p, busy)
	if res := ask(); res.Status != "done" || len(res.SessionIDs) != 0 {
		t.Fatalf("once the turn is over: %+v, want done", res)
	}
	mu.Lock()
	defer mu.Unlock()
	if signedIn(ada) || !signedIn(ben) || !reflect.DeepEqual(stopped, map[string]bool{"ada-idle": true, "ada-busy": true}) {
		t.Fatalf("Ada signed in %v, Ben %v, engines stopped %v; want Ada's gone and Ben's as they were", signedIn(ada), signedIn(ben), stopped)
	}
	if _, err := os.Stat(filepath.Join(home, ".claude", ".credentials.json")); err != nil {
		t.Fatalf("Default's login did not survive: %v", err)
	}
}

// Default is the machine's own: a person who signs it out anyway is told their sessions fail on their next turn, and
// none of them is stopped.
func TestForcedDefaultSignOutStopsNoEngine(t *testing.T) {
	for _, tc := range []struct {
		rr   AccountRemoveCommand
		ends bool
	}{
		{signOutRequest(providerClaude, true), false},
		{signOutRequest(providerClaude, false), false},
		{leaverSignOut(providerCodex, "0a1b2c3d"), true},
		{signOutRequest(providerGrok, true), true},
		{signOutRequest(providerGrok, false), false},
	} {
		if got := tc.rr.endsUse(); got != tc.ends {
			t.Errorf("%+v ends the account's use = %v, want %v", tc.rr, got, tc.ends)
		}
	}
}
