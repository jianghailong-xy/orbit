package main

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestAutoEscapeAuthSupportedOnLinuxAndMacOS(t *testing.T) {
	for goos, want := range map[string]bool{
		"linux":   true,
		"darwin":  true,
		"windows": false,
		"freebsd": false,
	} {
		useCursorEscapeAuthPlatform(t, goos)
		if got := autoEscapeAuthSupported(); got != want {
			t.Errorf("%s: autoEscapeAuthSupported() = %v, want %v", goos, got, want)
		}
	}
}

func TestAutoGrantLifecycle(t *testing.T) {
	b := newAutoGrantLedger()
	key := autoGrantKey{"session-1", "/workspace", "printf 'exact\n'"}

	// Invalid inputs are ignored.
	b.add("", key)
	b.add("empty-conv", autoGrantKey{"", key.Cwd, key.Command})
	b.add("empty-cwd", autoGrantKey{key.Conversation, "", key.Command})
	b.add("empty-cmd", autoGrantKey{key.Conversation, key.Cwd, ""})
	b.add("nul-cmd", autoGrantKey{key.Conversation, key.Cwd, "echo ok\x00extra"})
	if b.consume(key) {
		t.Fatal("invalid grant was accepted")
	}

	// One-shot consumption under concurrency + exact key matching.
	b.add("one", key)
	b.add("one", key) // duplicate request id must not grant twice
	for _, wrong := range []autoGrantKey{
		{"other", key.Cwd, key.Command},
		{key.Conversation, "/other", key.Command},
		{key.Conversation, key.Cwd, key.Command + " "},
	} {
		if b.consume(wrong) {
			t.Fatalf("inexact key %+v consumed grant", wrong)
		}
	}
	var consumed atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 32; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if b.consume(key) {
				consumed.Add(1)
			}
		}()
	}
	wg.Wait()
	if consumed.Load() != 1 {
		t.Fatalf("one grant allowed %d consumptions, want 1", consumed.Load())
	}

	// Re-adding an already-seen request id cannot revive a consumed grant.
	b.add("one", key)
	if b.consume(key) {
		t.Fatal("duplicate request id revived consumed grant")
	}

	// Distinct request ids consume independently.
	b.add("two", key)
	b.add("three", key)
	if !b.consume(key) || !b.consume(key) || b.consume(key) {
		t.Fatal("independent grants miscounted")
	}

	// Expiry purges the grant and denies consumption.
	b.add("expired", key)
	grant := b.grants["expired"]
	grant.expires = time.Now().Add(-time.Second)
	b.grants["expired"] = grant
	if b.consume(key) || len(b.grants) != 0 {
		t.Fatal("expired grant remained or was consumed")
	}

	// Turn-boundary revocation clears live grants and blocks revival of the same request id.
	b.add("turn-grant", key)
	b.revoke()
	if b.consume(key) {
		t.Fatal("grant survived revoke()")
	}
	b.add("turn-grant", key)
	if b.consume(key) {
		t.Fatal("revoked request id revived grant")
	}

	// Closed broker rejects both add and consume.
	b.add("before-close", key)
	b.close()
	if b.consume(key) {
		t.Fatal("closed broker allowed consume")
	}
	b.add("after-close", key)
	if b.consume(key) {
		t.Fatal("closed broker accepted new grant")
	}
}

func TestAutoRoutineCommand(t *testing.T) {
	ws := t.TempDir()
	cases := []struct {
		name           string
		command        string
		workspace      string
		sandbox, allow bool
	}{
		{name: "empty command", command: "", workspace: ws, sandbox: true, allow: false},
		{name: "relative workspace", command: "pwd", workspace: "relative/dir", sandbox: true, allow: false},
		{name: "sandboxed git worktree list", command: "git worktree list", workspace: ws, sandbox: true, allow: true},
		{name: "sandboxed read outside workspace", command: "cat /etc/hosts", workspace: ws, sandbox: true, allow: true},
		{name: "unsandboxed read outside workspace", command: "cat /etc/hosts", workspace: ws, sandbox: false, allow: false},
		{name: "sandboxed inline script safe", command: "python3 -c 'print(1)'", workspace: ws, sandbox: true, allow: true},
		{name: "unsandboxed inline script", command: "python3 -c 'print(1)'", workspace: ws, sandbox: false, allow: false},
		{name: "sandboxed git push blocked", command: "git push origin main", workspace: ws, sandbox: true, allow: false},
		{name: "sandboxed git fetch blocked", command: "git fetch origin", workspace: ws, sandbox: true, allow: false},
		{name: "sandboxed npm install blocked", command: "npm install left-pad", workspace: ws, sandbox: true, allow: false},
		{name: "sandboxed bare yarn blocked", command: "yarn", workspace: ws, sandbox: true, allow: false},
		{name: "sandboxed pip install blocked", command: "pip3 install requests", workspace: ws, sandbox: true, allow: false},
		{name: "sandboxed go install blocked", command: "go install example.com/tool@latest", workspace: ws, sandbox: true, allow: false},
		{name: "sandboxed kubectl blocked", command: "kubectl get pods", workspace: ws, sandbox: true, allow: false},
		{name: "sandboxed osascript blocked", command: "osascript -e 'beep'", workspace: ws, sandbox: true, allow: false},
		{name: "sandboxed ssh path blocked", command: "ls ~/.ssh", workspace: ws, sandbox: true, allow: false},
		{name: "sandboxed aws path blocked", command: "cat ~/.aws/credentials", workspace: ws, sandbox: true, allow: false},
		{name: "sandboxed inline script git push blocked", command: "python3 -c \"import subprocess; subprocess.run(['git', 'push'])\"", workspace: ws, sandbox: true, allow: false},
		{name: "sandboxed docker blocked", command: "docker ps", workspace: ws, sandbox: true, allow: false},
		{name: "sandboxed unterminated heredoc blocked", command: "cat <<EOF\nhello", workspace: ws, sandbox: true, allow: false},
		{name: "sandboxed terminated heredoc allowed", command: "cat <<EOF\nhello\nEOF", workspace: ws, sandbox: true, allow: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := autoRoutineCommand(tc.command, tc.workspace, tc.sandbox); got != tc.allow {
				t.Errorf("autoRoutineCommand(%q, %q, sandbox=%t) = %t, want %t", tc.command, tc.workspace, tc.sandbox, got, tc.allow)
			}
		})
	}
}

func TestAutoSandboxOutputRedirections(t *testing.T) {
	const ws = "/work/project"
	for _, command := range []string{
		"echo ok > relative", "echo ok > '/work/project/path with spaces'", "echo ok > /tmp/result",
		"echo ok &>>/dev/null", "echo ok 1>/dev/stdout", "echo ok 2>/dev/stderr",
		"echo ok 1>/dev/fd/2", "echo ok >&2", "echo ok 2>&1", "echo '> /etc/example'",
		"cat /etc/hosts", "git worktree list",
	} {
		if !autoRoutineCommand(command, ws, true) {
			t.Errorf("routine command asked for approval: %s", command)
		}
	}
	for _, command := range []string{
		"echo ok >/etc/result", "echo ok >> /etc/result", "echo ok >|/etc/result",
		"echo ok &>/etc/result", "echo ok &>> /etc/result", "echo ok 1>/etc/result", "echo ok 2>>/etc/result",
		"echo ok > ../result", "echo ok > ~/result", "echo ok > \"$HOME/result\"", "echo ok > ${OUT}/result",
		"echo ok > '$'HOME/../../../../etc/result", "cd /etc && echo ok > result", "echo $(echo ok >/etc/result)",
	} {
		if autoRoutineCommand(command, ws, true) {
			t.Errorf("outside or unresolved destination ran unasked: %s", command)
		}
	}
}
