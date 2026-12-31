package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A team's account is signed in by the login in its own folder. Each of these CLIs answers signed in for an empty folder where
// the runner's environment holds what it goes by instead, and Claude Code also beside an Anthropic profile on the machine: a
// member would seem signed in, their session would start and find nothing, and a sign-in given up would count as made. Default
// may be signed in by just that.
func TestAnAccountIsSignedInByTheLoginInItsFolder(t *testing.T) {
	const kimiAnswers = `IFS= read -r _
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
IFS= read -r _
if [ "$in" ]; then echo '{"jsonrpc":"2.0","id":2,"result":null}'; else echo '{"jsonrpc":"2.0","id":2,"error":{"code":-32000}}'; fi`
	for _, tc := range []struct {
		kind    accountSlotKind
		instead []string
		answer  string // the CLI's, with $in set for signed in
	}{
		{claudeAccountKind, []string{
			"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_PROFILE", "ANTHROPIC_FEDERATION_RULE_ID",
			"CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
			"CLAUDE_CODE_USE_MANTLE", "CLAUDE_CODE_USE_ANTHROPIC_AWS", "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
		}, `[ "$ANTHROPIC_CONFIG_DIR" = "$CLAUDE_CONFIG_DIR" ] || in=a-profile
if [ "$in" ]; then echo '{"loggedIn":true}'; else echo '{"loggedIn":false}'; fi`},
		{codexAccountKind, []string{"CODEX_ACCESS_TOKEN"}, `[ "$1" != logout ] || rm -f "$CODEX_HOME/login"
[ "$in" ]`},
		{kimiAccountKind, []string{"KIMI_MODEL_NAME", "KIMI_MODEL_API_KEY"}, kimiAnswers},
	} {
		t.Run(tc.kind.engine, func(t *testing.T) {
			home := t.TempDir()
			setTestUserHome(t, home)
			t.Setenv("ORBIT_HOME", filepath.Join(home, "orbit"))
			t.Setenv(tc.kind.varName, "")
			for _, name := range tc.instead {
				t.Setenv(name, "")
			}
			bin := writeFakeBin(t, t.TempDir(), tc.kind.engine, `in=$(cat "$`+tc.kind.varName+`/login" 2>/dev/null)$`+strings.Join(tc.instead, "$")+"\n"+tc.answer)
			previous := lookLoginEngine
			lookLoginEngine = func(string) (string, bool) { return bin, true }
			t.Cleanup(func() { lookLoginEngine = previous })
			theirs, err := tc.kind.create("Theirs")
			if err != nil {
				t.Fatal(err)
			}
			if err := tc.kind.setTeam(theirs.ID, true); err != nil {
				t.Fatal(err)
			}
			def, err := defaultAccountSlot(tc.kind)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.MkdirAll(def.Dir, 0o700); err != nil {
				t.Fatal(err)
			}
			ask := func(dir string) authState { return tc.kind.loginStatus(context.Background(), bin, dir) }
			signIn := func() {
				if err := os.WriteFile(filepath.Join(theirs.Dir, "login"), []byte("theirs"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			for _, name := range tc.instead {
				t.Setenv(name, "x")
				if got := ask(theirs.Dir); got != authNo {
					t.Errorf("with %s in the runner's environment, an account nobody signed in reads %v, want signed out", name, got)
				}
				if got := probeAuthNow(tc.kind.engine, envWithValue(os.Environ(), tc.kind.varName, theirs.Dir)); got != authNo {
					t.Errorf("with %s in the runner's environment, a sign-in given up reads %v, want signed out", name, got)
				}
				if got := ask(def.Dir); got != authYes {
					t.Errorf("with %s in the runner's environment, Default reads %v, want signed in", name, got)
				}
				signIn()
				if got := ask(theirs.Dir); got != authYes {
					t.Errorf("with %s in the runner's environment, a signed-in account reads %v, want signed in", name, got)
				}
				if tc.kind.engine == providerCodex {
					if err := signOutAccount(providerCodex, theirs.ID, false, nil); err != nil {
						t.Errorf("with %s in the runner's environment, signing the account out: %v", name, err)
					}
				}
				_ = os.Remove(filepath.Join(theirs.Dir, "login"))
				t.Setenv(name, "")
			}
		})
	}
}
