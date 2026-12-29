package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// accountsBesideAKey runs check for each engine that goes by a key in the runner's environment, once for each variable that is
// such a key, with an added account nobody signed in: its folder is empty, and the CLI answers signed in for the key alone.
func accountsBesideAKey(t *testing.T, check func(t *testing.T, kind accountSlotKind, bin string, slot accountSlot)) {
	for _, kind := range []accountSlotKind{claudeAccountKind, codexAccountKind, kimiAccountKind} {
		var keys []string
		for name := range kind.standIns("") {
			if name != "ANTHROPIC_CONFIG_DIR" { // where a profile is looked for, not one
				keys = append(keys, name)
			}
		}
		for _, key := range keys {
			t.Run(kind.engine+"/"+key, func(t *testing.T) {
				home := t.TempDir()
				setTestUserHome(t, home)
				t.Setenv("ORBIT_HOME", filepath.Join(home, "orbit"))
				t.Setenv(kind.varName, "")
				for _, name := range keys {
					t.Setenv(name, "")
				}
				t.Setenv(key, "x")
				in := `in="$` + strings.Join(keys, "$") + `"` + "\n"
				bin := writeFakeBin(t, t.TempDir(), kind.engine, in+map[string]string{
					providerClaude: `if [ "$in" ]; then echo '{"loggedIn":true}'; else echo '{"loggedIn":false}'; fi`,
					providerCodex:  `[ "$in" ]`,
					providerKimi: `IFS= read -r _
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
IFS= read -r _
if [ "$in" ]; then echo '{"jsonrpc":"2.0","id":2,"result":null}'; else echo '{"jsonrpc":"2.0","id":2,"error":{"code":-32000}}'; fi`,
				}[kind.engine])
				previous := lookLoginEngine
				lookLoginEngine = func(string) (string, bool) { return bin, true }
				t.Cleanup(func() { lookLoginEngine = previous })
				slot, err := kind.create("Theirs")
				if err != nil {
					t.Fatal(err)
				}
				check(t, kind, bin, slot)
			})
		}
	}
}

func wantAccountReads(t *testing.T, kind accountSlotKind, bin string, slot accountSlot, want authState) {
	t.Helper()
	if got := kind.loginStatus(context.Background(), bin, slot.Dir); got != want {
		t.Errorf("the account reads %v, want %v", got, want)
	}
	if got := probeAuthNow(kind.engine, envWithValue(os.Environ(), kind.varName, slot.Dir)); got != want {
		t.Errorf("after a sign-in to it that ended without a word, it reads %v, want %v", got, want)
	}
}

// endedClaudeSignIn has the relay carry out command, a start that adds a Claude account, as the control plane sends it, with a
// claude that gives a link and ends without a login, and a key in the runner's environment. It answers the sign-in's last report
// and the accounts there are after it.
func endedClaudeSignIn(t *testing.T, command string) (LoginResultRequest, []accountSlot) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake claude is a shell script the relay finds on PATH")
	}
	home, bin := t.TempDir(), t.TempDir()
	setTestUserHome(t, home)
	t.Setenv("ORBIT_HOME", filepath.Join(home, "orbit"))
	for name := range claudeLoginStandIns("") {
		t.Setenv(name, "")
	}
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	t.Setenv("ANTHROPIC_API_KEY", "x")
	path := writeFakeBin(t, bin, "claude", `if [ "$2" = login ]; then echo 'https://claude.com/cai/oauth/authorize?code=true&state=abc'; sleep 1; exit 1; fi
if [ "$ANTHROPIC_API_KEY" ]; then echo '{"loggedIn":true}'; else echo '{"loggedIn":false}'; fi`)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	previous := lookLoginEngine
	lookLoginEngine = func(string) (string, bool) { return path, true }
	t.Cleanup(func() { lookLoginEngine = previous })

	var lr LoginCommand
	if err := json.Unmarshal([]byte(command), &lr); err != nil {
		t.Fatal(err)
	}
	relay, reports := &loginRelay{timeout: 30 * time.Second}, make(chan LoginResultRequest, 16)
	relay.start(lr, func(res LoginResultRequest) { reports <- res })
	var last LoginResultRequest
	for last.Status != loginDone && last.Status != loginFailed {
		select {
		case last = <-reports:
		case <-time.After(30 * time.Second):
			t.Fatalf("the sign-in never ended; last report %+v", last)
		}
	}
	relay.stop() // an account it added and nobody signed in to is gone by then
	slots, err := claudeAccountKind.list()
	if err != nil {
		t.Fatal(err)
	}
	return last, slots[1:]
}

// The account of a person in no team is signed in by the runner's key where its own folder holds no login, as it was before
// team accounts.
func TestAnAccountInNoTeamKeepsTheRunnersKey(t *testing.T) {
	accountsBesideAKey(t, func(t *testing.T, kind accountSlotKind, bin string, slot accountSlot) {
		wantAccountReads(t, kind, bin, slot, authYes)
		// An account whose record is lost says nothing of a team either.
		if err := os.Remove(accountSlotMetaPath(filepath.Dir(slot.Dir), slot.ID)); err != nil {
			t.Fatal(err)
		}
		wantAccountReads(t, kind, bin, slot, authYes)
	})
	t.Run("sign-in", func(t *testing.T) {
		last, added := endedClaudeSignIn(t, `{"action":"start","engine":"claude","attempt":"1","accountName":"Work"}`)
		if last.Status != loginDone || len(added) != 1 || claudeAccountKind.inTeam(added[0].Dir) {
			t.Errorf("the sign-in ended %+v with accounts %+v, want done and one account, in no team", last, added)
		}
	})
}

// A team's account is a member's, and their session is given none of the runner's keys: it is signed in by its own login alone.
func TestAnAccountInATeamNeedsItsOwnLogin(t *testing.T) {
	accountsBesideAKey(t, func(t *testing.T, kind accountSlotKind, bin string, slot accountSlot) {
		if err := kind.setTeam(slot.ID, true); err != nil {
			t.Fatal(err)
		}
		wantAccountReads(t, kind, bin, slot, authNo)
		if slots, err := kind.list(); err != nil || len(slots) != 2 || slots[1].Name != "Theirs" || !slots[1].CreatedAt.Equal(slot.CreatedAt) {
			t.Errorf("the account's record lost its name or its time: %+v, %v", slots, err)
		}
		// The machine is a person's own again, and they sign in to the account.
		if err := kind.setTeam(slot.ID, false); err != nil {
			t.Fatal(err)
		}
		wantAccountReads(t, kind, bin, slot, authYes)
	})
	t.Run("sign-in", func(t *testing.T) {
		last, added := endedClaudeSignIn(t, `{"action":"start","engine":"claude","attempt":"1","accountName":"Alice","team":true}`)
		if last.Status != loginFailed || len(added) != 0 {
			t.Errorf("the sign-in ended %+v with accounts %+v, want failed and none left", last, added)
		}
	})
}
