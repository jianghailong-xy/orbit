package main

import (
	"os"
	"path/filepath"
	"testing"
)

// A Keychain that refuses the read (locked, exit 36 "User interaction is not allowed") hides a login
// kept there from the CLI as well, so the check is unknown and says why — never signed out. One with
// no such item (exit 44) is still the CLI's to answer.
func TestProbeAuthClaudeKeychainUnreadable(t *testing.T) {
	_, _ = claudeAccountSlotTestHomes(t)
	previous := claudeCredentialsUseKeychain
	claudeCredentialsUseKeychain = true
	t.Cleanup(func() { claudeCredentialsUseKeychain = previous })

	bin := t.TempDir()
	runs := filepath.Join(t.TempDir(), "runs")
	claude := writeFakeBin(t, t.TempDir(), "claude", `echo run >> '`+runs+`'; echo '{"loggedIn":false}'`)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	for _, tc := range []struct {
		name       string
		exit       string
		want       authState
		unreadable bool
		asked      bool
	}{
		{"locked", "36", authUnknown, true, false},
		{"no item", "44", authNo, false, true},
	} {
		_ = os.Remove(runs)
		writeFakeBin(t, bin, "security", `echo 'security: SecKeychainItemCopyContent: refused' >&2; exit `+tc.exit)
		if got := probeAuthIn(t.Context(), providerClaude, claude, nil); got != tc.want {
			t.Fatalf("%s: probe = %v, want %v", tc.name, got, tc.want)
		}
		if got := claudeKeychainUnreadable(nil); got != tc.unreadable {
			t.Fatalf("%s: keychainUnreadable = %v, want %v", tc.name, got, tc.unreadable)
		}
		if _, err := os.Stat(runs); (err == nil) != tc.asked {
			t.Fatalf("%s: claude auth status asked = %v, want %v", tc.name, err == nil, tc.asked)
		}
	}

	// The account report carries it beside Default's unknown.
	writeFakeBin(t, bin, "security", `exit 36`)
	accounts := accountHealth(claudeAccountKind, claude, authUnknown)
	if len(accounts) == 0 || accounts[0].ID != accountSlotDefaultID || !accounts[0].KeychainUnreadable {
		t.Fatalf("accounts = %+v, want Default with keychainUnreadable", accounts)
	}
}
