package main

import (
	"strings"
	"testing"
	"unicode/utf8"
)

// What a guide check's text loses before it leaves the machine (guide_redact.go; docs/guide-in-ask-design.md §4.4:
// "size-capped and redacted on the runner").

// The redactor of a machine whose user is mia, on mia-macbook, with workspaces in folders shop and billing-api.
func testGuideRedactor() *guideRedactor {
	return newGuideRedactor("mia", "Mia Chen", "mia-macbook.local", "mia-macbook", "shop", "billing-api")
}

func TestGuideRedactionRemovesKeys(t *testing.T) {
	r := testGuideRedactor()
	for _, c := range []struct{ what, line, secret string }{
		{"an Anthropic key", "claude: invalid x-api-key sk-ant-api03-Zx9Qw7Lm2Nb5Vc8Kd1Fg4Hj6", "sk-ant-api03-Zx9Qw7Lm2Nb5Vc8Kd1Fg4Hj6"},
		{"an OpenAI key", "codex exited: sk-proj-A1b2C3d4E5f6G7h8I9j0K1l2 rejected", "sk-proj-A1b2C3d4E5f6G7h8I9j0K1l2"},
		{"an environment variable", "env ANTHROPIC_API_KEY=abc123def456 passed to claude", "abc123def456"},
		{"a quoted environment variable", `spawn with OPENAI_API_KEY="hunter2 with spaces"`, "hunter2"},
		{"a JSON password", `config {"password": "correct horse", "port": 22}`, "correct horse"},
		{"a token after a colon", "refresh token: 1//0gAbCdEfGh expired", "1//0gAbCdEfGh"},
		{"a client secret", "client_secret=GOCSPX-abcdefgh", "GOCSPX-abcdefgh"},
		{"a bearer header", "request failed: Authorization: Bearer abcDEF123456ghiJKL", "abcDEF123456ghiJKL"},
		{"a basic header", "proxy auth Basic bWlhOmh1bnRlcjI=", "bWlhOmh1bnRlcjI="},
		{"a GitHub token", "git push used ghp_abcdefghijklmnopqrstuvwxyz0123456789", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"},
		{"a fine-grained GitHub token", "github_pat_11ABCDEFG0abcdefghijklmnop", "github_pat_11ABCDEFG0abcdefghijklmnop"},
		{"a Slack token", "webhook xoxb-1234567890-abcdefghij", "xoxb-1234567890-abcdefghij"},
		{"an AWS access key", "aws AKIAIOSFODNN7EXAMPLE denied", "AKIAIOSFODNN7EXAMPLE"},
		{"an AWS secret", "aws secret wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"},
		{"a Google key", "gemini AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q", "AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q"},
		{"an Orbit access token", "orbit api: orbit_pat_abcdefghijklmnopqrstuvwx refused", "orbit_pat_abcdefghijklmnopqrstuvwx"},
		{"a JSON Web Token", "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.SflKxwRJSMeKKF2QT4fwpMeJf36P", "eyJhbGciOiJIUzI1NiJ9"},
		{"a URL's password", "clone https://mia:s3cretpw@github.com/acme/shop.git failed", "s3cretpw"},
		{"a private key", "-----BEGIN OPENSSH PRIVATE KEY-----b3BlbnNzaC1rZXk", "b3BlbnNzaC1rZXk"},
		{"a long hex string", "session cookie 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822c", "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822c"},
		{"a long opaque string", "cursor key Zm9vYmFyQmF6MTIzNDU2Nzg5MEFCQ0RFRkdISUpLTE1OT1A", "Zm9vYmFyQmF6MTIzNDU2Nzg5MEFCQ0RFRkdISUpLTE1OT1A"},
	} {
		got := r.text(c.line)
		if strings.Contains(got, c.secret) {
			t.Errorf("%s was kept: %q", c.what, got)
		}
		if !strings.Contains(got, guideKeyMark) {
			t.Errorf("%s: %q does not say a key was removed", c.what, got)
		}
	}
}

func TestGuideRedactionCutsPathsToKnownNames(t *testing.T) {
	r := testGuideRedactor()
	for _, c := range []struct{ line, want string }{
		// The board's own line (docs/mocks/guide-in-ask 02 ③).
		{"spawn claude: exit 1 · cannot write /Users/mia/.claude/settings.json: read-only file system",
			"spawn claude: exit 1 · cannot write [path]/.claude/settings.json: read-only file system"},
		{"cwd /Users/mia/code/shop/src/checkout/pay.go:12", "cwd [path]"},
		{"exec /usr/local/bin/claude --version", "exec /usr/local/bin/claude --version"},
		{"worktree /home/mia/.orbit/worktrees/7f3a/src/secret_plan.md is dirty", "worktree [path]/.orbit/worktrees/[path] is dirty"},
		{"reading ~/.codex/auth.json", "reading ~/.codex/auth.json"},
		{"reading ~/clients/acme/notes.txt", "reading ~/[path]"},
		{`open C:\Users\mia\.claude\settings.json: access denied`, `open [path]\.claude\settings.json: access denied`},
		{`share \\fileserver\projects\acme`, `share [path]`},
		{"HOME=/Users/mia", "HOME=[path]"},
		{`cwd="/srv/acme/shop"`, `cwd="[path]"`},
		{"fetch https://github.com/acme/shop.git: 404", "fetch https://github.com/[path]: 404"},
		{"POST https://api.anthropic.com/v1/messages 529", "POST https://api.anthropic.com/[path] 529"},
		{"remote git@github.com:acme/shop.git rejected the push", "remote [email]:[path] rejected the push"},
		{"dial tcp /var/run/docker.sock", "dial tcp /var/run/[path]"},
	} {
		if got := r.text(c.line); got != c.want {
			t.Errorf("redacting %q:\n got  %q\n want %q", c.line, got, c.want)
		}
	}
	// Whatever else a path holds, the person's folder and file names are not in what is left.
	for _, line := range []string{
		"/Users/mia/code/shop/src/checkout/pay.go",
		"~/code/shop/.env.production",
		`D:\work\billing-api\customers.csv`,
		"file:///Users/mia/Documents/tax-2026.pdf",
		"ssh://deploy@build.acme.internal/srv/git/shop.git",
	} {
		got := r.text("could not read " + line)
		for _, private := range []string{"mia", "shop", "checkout", "pay.go", ".env", "billing", "customers", "tax-2026", "Documents", "deploy", "/srv/git"} {
			if strings.Contains(got, private) {
				t.Errorf("%q kept %q: %q", line, private, got)
			}
		}
	}
}

func TestGuideRedactionRemovesNames(t *testing.T) {
	r := testGuideRedactor()
	for _, c := range []struct{ line, want string }{
		{"runner started as mia on mia-macbook.local", "runner started as [name] on [name]"},
		{"workspace shop has no checkout", "workspace [name] has no checkout"},
		{"claimed session for billing-api (shop)", "claimed session for [name] ([name])"},
		{"signed in as mia.chen@acme.example", "signed in as [email]"},
		{"Mia Chen's login keychain is locked", "[name]'s login keychain is locked"},
		{"connect 10.2.3.44:443: connection refused", "connect [ip]:443: connection refused"},
		{"listening on 127.0.0.1:2086", "listening on 127.0.0.1:2086"},
		// A name inside another word is not that name.
		{"the workshop and the premiat build", "the workshop and the premiat build"},
	} {
		if got := r.text(c.line); got != c.want {
			t.Errorf("redacting %q:\n got  %q\n want %q", c.line, got, c.want)
		}
	}
	// An account name every machine has says nothing about its person, and is left so the log still reads.
	if got := newGuideRedactor("root", "runner", "ab").text("runner started as root in ab"); got != "runner started as root in ab" {
		t.Errorf("a generic account name was removed: %q", got)
	}
}

func TestGuideRedactionKeepsWhatAGuideReads(t *testing.T) {
	r := testGuideRedactor()
	for _, line := range []string{
		"spawn claude: exit 1",
		"engine probe: claude 2.4.1 installed, signed in",
		"heartbeat failed: 503 Service Unavailable, retrying in 5s",
		"session 0193e3a8-7c2f-7b1e-9d4a-5f6b7c8d9e0f claimed",
		"the control plane confirmed this managed runner's sleep; stopping claims and draining before exit",
		"read-only file system",
	} {
		if got := r.text(line); got != line {
			t.Errorf("a line with nothing private in it changed:\n got  %q\n want %q", got, line)
		}
	}
}

func TestGuideRedactionCapsALineAfterRedacting(t *testing.T) {
	r := testGuideRedactor()
	// The key straddles the cap: cut first, its head would no longer match a key's pattern and would be sent.
	line := strings.Repeat("x ", (guideProbeLineChars-20)/2) + "sk-ant-api03-Zx9Qw7Lm2Nb5Vc8Kd1Fg4Hj6Zx9Qw7Lm2Nb5Vc8Kd1Fg4Hj6"
	got := r.text(line)
	if strings.Contains(got, "sk-ant") {
		t.Errorf("a key cut by the cap was kept: %q", got[len(got)-60:])
	}
	if n := utf8.RuneCountInString(r.text(strings.Repeat("word ", 400))); n > guideProbeLineChars+1 {
		t.Errorf("a line is %d characters, over the cap of %d", n, guideProbeLineChars)
	}
	if got := r.text("one\x1b[31m red\x1b[0m line\nand a second\x00"); strings.ContainsAny(got, "\x1b\n\x00") {
		t.Errorf("control characters were kept: %q", got)
	}
}
