package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// signOutDefault leaves the fixture's Default as `claude /logout` does: credentials holding only the
// MCP sign-ins (or none at all when noCreds), and no oauthAccount in $HOME/.claude.json.
func (f *claudeSwapFixture) signOutDefault(t *testing.T, noCreds bool) {
	t.Helper()
	path := filepath.Join(f.def.dir, ".credentials.json")
	if noCreds {
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		delete(f.files, path)
	} else {
		f.files[path] = []byte(`{"mcpOAuth":{"linear|1":{"accessToken":"mcp-default"}}}`)
	}
	cfg, err := jsonDeleteTopLevelValue(f.files[f.def.configJSON], "oauthAccount")
	if err != nil {
		t.Fatal(err)
	}
	f.files[f.def.configJSON] = cfg
	for p, b := range f.files {
		if err := os.WriteFile(p, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

// moveSwap is the fixture's swap whose `claude auth status` answers loggedIn false for a folder with
// no login, as the CLI does.
func (f *claudeSwapFixture) moveSwap(t *testing.T) *claudeLoginSwap {
	s := f.swap(t)
	s.status = func(ctx context.Context, folder claudeLoginFolder) (claudeAuthStatus, error) {
		st, err := f.status(ctx, folder)
		if err != nil {
			return claudeAuthStatus{AuthMethod: "none"}, nil
		}
		return st, nil
	}
	return s
}

// With Default signed out, Set as default moves the added account's login into Default: its
// claudeAiOauth and oauthAccount go there, every other key of all four documents stays, and the added
// folder is left signed out.
func TestClaudeLoginSwapMovesIntoASignedOutDefault(t *testing.T) {
	for _, noCreds := range []bool{false, true} {
		t.Run(map[bool]string{false: "mcp-only credentials", true: "no credentials file"}[noCreds], func(t *testing.T) {
			f := newClaudeSwapFixture(t)
			f.signOutDefault(t, noCreds)
			defCreds, acctCreds := filepath.Join(f.def.dir, ".credentials.json"), filepath.Join(f.acct.dir, ".credentials.json")
			s := f.moveSwap(t)
			out := s.run(context.Background())
			if !out.ok || out.defaultAccountUUID != "uuid-work" || out.accountAccountUUID != "" || out.accountEmail != "" {
				t.Fatalf("move = %+v, want done with work in Default", out)
			}
			gotDefCreds, err := os.ReadFile(defCreds)
			if err != nil {
				t.Fatal(err)
			}
			if v := topValue(t, gotDefCreds, "claudeAiOauth"); v != topValue(t, f.files[acctCreds], "claudeAiOauth") {
				t.Errorf("Default's login = %s", v)
			}
			if !noCreds && topValue(t, gotDefCreds, "mcpOAuth") != topValue(t, f.files[defCreds], "mcpOAuth") {
				t.Errorf("Default's MCP sign-ins moved: %s", gotDefCreds)
			}
			gotAcctCreds, _ := os.ReadFile(acctCreds)
			if want := `{"mcpOAuth":{"github|2":{"accessToken":"mcp-work"}}}`; string(gotAcctCreds) != want {
				t.Errorf("added folder's credentials = %s, want %s", gotAcctCreds, want)
			}
			gotDefCfg, _ := os.ReadFile(f.def.configJSON)
			if v := topValue(t, gotDefCfg, "oauthAccount"); v != topValue(t, f.files[f.acct.configJSON], "oauthAccount") {
				t.Errorf("Default's account = %s", v)
			}
			if back, _ := jsonDeleteTopLevelValue(gotDefCfg, "oauthAccount"); !bytes.Equal(back, f.files[f.def.configJSON]) {
				t.Errorf("Default's .claude.json changed outside oauthAccount:\n%s", gotDefCfg)
			}
			gotAcctCfg, _ := os.ReadFile(f.acct.configJSON)
			if want, _ := jsonDeleteTopLevelValue(f.files[f.acct.configJSON], "oauthAccount"); !bytes.Equal(gotAcctCfg, want) {
				t.Errorf("added folder's .claude.json = %s, want %s", gotAcctCfg, want)
			}
			if st, _ := s.status(context.Background(), f.acct); st.LoggedIn {
				t.Errorf("added folder still signed in: %+v", st)
			}
			if _, err := os.Stat(s.backupDir); !os.IsNotExist(err) {
				t.Errorf("backup kept after a verified move: %v", err)
			}
		})
	}
}

// A move failing after any step leaves all four documents as they were — a Default that had no
// credentials file has none again — and says Default is still signed out.
func TestClaudeLoginSwapMoveFailingAfterEachStepPutsTheLoginBack(t *testing.T) {
	for _, noCreds := range []bool{false, true} {
		for _, step := range []string{claudeSwapStepBackup, claudeSwapStepCredentials, claudeSwapStepOAuthAccount, claudeSwapStepVerify} {
			t.Run(step, func(t *testing.T) {
				f := newClaudeSwapFixture(t)
				f.signOutDefault(t, noCreds)
				s := f.moveSwap(t)
				s.after = func(at string) error {
					if at == step {
						return errors.New("injected failure after " + step)
					}
					return nil
				}
				out := s.run(context.Background())
				if want := "Rolled back: injected failure after " + step + " — the login is back where it was and Default is still signed out."; out.ok || out.message != want {
					t.Fatalf("move = %+v, want %q", out, want)
				}
				f.assertOriginal(t, "after a failure after "+step)
				if _, err := os.Stat(filepath.Join(f.def.dir, ".credentials.json")); noCreds && !os.IsNotExist(err) {
					t.Errorf("Default has a credentials file after the rollback: %v", err)
				}
			})
		}
	}
}

// A Default signed in some other way than a Claude account (an API key) is neither swapped nor moved
// into, and nothing changes.
func TestClaudeLoginSwapRefusesADefaultSignedInWithAnAPIKey(t *testing.T) {
	f := newClaudeSwapFixture(t)
	f.signOutDefault(t, false)
	s := f.moveSwap(t)
	inner := s.status
	s.status = func(ctx context.Context, folder claudeLoginFolder) (claudeAuthStatus, error) {
		if folder == f.def {
			return claudeAuthStatus{LoggedIn: true, AuthMethod: "api_key"}, nil
		}
		return inner(ctx, folder)
	}
	out := s.run(context.Background())
	if out.ok || !strings.Contains(out.message, `Not moved: Default is not signed in with a Claude account (auth method "api_key")`) {
		t.Fatalf("move = %+v", out)
	}
	f.assertOriginal(t, "after a refused move")
}

func TestJSONSetAndDeleteTopLevelValueKeepEveryOtherByte(t *testing.T) {
	indented := []byte("{\n  \"a\": 1,\n  \"b\": {\"c\": 2}\n}\n")
	for _, c := range []struct {
		name string
		got  func() ([]byte, error)
		want string
	}{
		{"add to indented", func() ([]byte, error) { return jsonSetTopLevelValue(indented, "k", []byte(`{"x":1}`)) }, "{\n  \"a\": 1,\n  \"b\": {\"c\": 2},\n  \"k\": {\"x\":1}\n}\n"},
		{"add to compact", func() ([]byte, error) { return jsonSetTopLevelValue([]byte(`{"m":{}}`), "k", []byte(`1`)) }, `{"m":{},"k":1}`},
		{"add to empty", func() ([]byte, error) { return jsonSetTopLevelValue(nil, "k", []byte(`1`)) }, `{"k":1}`},
		{"replace", func() ([]byte, error) { return jsonSetTopLevelValue(indented, "a", []byte(`7`)) }, "{\n  \"a\": 7,\n  \"b\": {\"c\": 2}\n}\n"},
		{"delete first", func() ([]byte, error) { return jsonDeleteTopLevelValue(indented, "a") }, "{\n  \"b\": {\"c\": 2}\n}\n"},
		{"delete last", func() ([]byte, error) { return jsonDeleteTopLevelValue(indented, "b") }, "{\n  \"a\": 1\n}\n"},
		{"delete only", func() ([]byte, error) { return jsonDeleteTopLevelValue([]byte(`{"k":1}`), "k") }, `{}`},
		{"delete missing", func() ([]byte, error) { return jsonDeleteTopLevelValue(indented, "z") }, string(indented)},
	} {
		got, err := c.got()
		if err != nil || string(got) != c.want {
			t.Errorf("%s = %q, %v; want %q", c.name, got, err, c.want)
		}
	}
}
