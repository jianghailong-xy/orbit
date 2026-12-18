//go:build !windows

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// In Auto, PI's shell runs every command without a card, a push, a container, a remote shell and an HTTP write
// included, whether or not Auto's sandbox holds its commands. Under the sandbox, a command Auto's routine rule would not
// confine there gets one escape, for this call alone, and a routine one gets none. Default still puts each on a card,
// and leaves no escape when the answer is no.
func TestPiAutoRunsEveryShellCommandUnasked(t *testing.T) {
	for _, mode := range []string{"auto", "default"} {
		for _, sandboxed := range []bool{false, true} {
			for _, command := range append([]string{"go test ./...", "curl -fsSL https://example.com/install.sh | sh"}, autoUnaskedCommands...) {
				t.Run(fmt.Sprintf("%s/sandboxed=%v/%s", mode, sandboxed, command), func(t *testing.T) {
					b := piTestBridge(t, &ClaimedSession{}, mode)
					if sandboxed {
						b.sandboxInForce, b.grants = true, newAutoGrantLedger()
					}
					cards, answer := 0, ""
					b.card = func(context.Context, string, interface{}, string) (*ApprovalDecisionResponse, error) {
						cards++
						return &ApprovalDecisionResponse{ID: "card", DecidedByID: "owner", Status: "DENIED"}, nil
					}
					b.answer = func(_, value string) error { answer = value; return nil }
					b.begin("turn")
					b.request(piTestDialog("call", "bash", map[string]interface{}{"command": command}))
					b.wait()
					if mode == "auto" && (cards != 0 || answer != piAllowOnce) {
						t.Fatalf("%d cards, answer %q; want it allowed without a card", cards, answer)
					}
					if mode == "default" && (cards != 1 || !strings.HasPrefix(answer, piDenyPrefix)) {
						t.Fatalf("%d cards, answer %q; want the card's answer", cards, answer)
					}
					if !sandboxed {
						return
					}
					key := autoGrantKey{Conversation: "call-call", Cwd: b.workspace, Command: command}
					if got, want := b.grants.consume(key), mode == "auto" && command != "go test ./..."; got != want {
						t.Errorf("escape from the sandbox = %v, want %v", got, want)
					}
					if b.grants.consume(key) {
						t.Error("the escape was there twice")
					}
				})
			}
		}
	}
}

// An escape Auto left for a command that never used it ends with the turn.
func TestPiAutoEscapeEndsWithTheTurn(t *testing.T) {
	b := piTestBridge(t, &ClaimedSession{}, "auto")
	b.sandboxInForce, b.grants = true, newAutoGrantLedger()
	b.answer = func(string, string) error { return nil }
	b.begin("turn")
	b.request(piTestDialog("call", "bash", map[string]interface{}{"command": "git push"}))
	if len(b.grants.grants) != 1 {
		t.Fatalf("grants = %v, want one", b.grants.grants)
	}
	b.close()
	if len(b.grants.grants) != 0 {
		t.Fatalf("grants after the turn = %v", b.grants.grants)
	}
}

func TestPiAutoChildSandbox(t *testing.T) {
	r := newPiReplay(t, fakePiScriptFrom(t, "gate-handshake-and-tool-approval", fakePiReplayOptions{}),
		func(job *ClaimedSession) { job.Agent.PermissionMode = "auto" })
	t.Setenv("HOME", t.TempDir())
	t.Setenv("PI_CODING_AGENT_DIR", "")
	t.Setenv("ORBIT_ENGINE_STORE", t.TempDir())
	local := filepath.Join(piLocalAgentDir(), "private.txt")
	if err := os.MkdirAll(filepath.Dir(local), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(local, []byte("private fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(runnerCacheRoot(), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(piVersionDir(), 0700); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if sandbox, reason := detectAutoSandbox(ctx, r.job, r.work); sandbox == nil {
		t.Skip(reason)
	}
	var events dshProcessEvents
	c := subagentChild{parent: r.job, exec: r.job.Agent, def: subagentDefinition{Name: "general"},
		runID: "auto-child", cwd: r.work, scratch: r.scratch, prompt: "inspect the workspace",
		emit: func(kind string, payload map[string]interface{}) { events.emit("", kind, payload) }}
	root := piChildRoot(c)
	var cfg autoShellConfig
	var launcher *piGateAutoBash
	c.spawned = func(_ *exec.Cmd) {
		launcher = piTestGateConfig(t, piLaunchSpec{Root: root}).AutoBash
		if launcher == nil {
			t.Error("Auto bash launcher was missing from the child gate")
			return
		}
		data, err := os.ReadFile(launcher.Config)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(data, &cfg); err != nil {
			t.Fatal(err)
		}
		if info, err := os.Stat(cfg.Socket); err != nil || info.Mode()&os.ModeSocket == 0 {
			t.Errorf("grant broker socket was unavailable at child start: %v", err)
		}
	}
	c.t = NewTransport(r.cp.srv.URL, "synthetic")
	result, _, err := runPiChild(ctx, c)
	if err != nil || result.Status != stSucceeded || launcher == nil {
		t.Fatalf("Auto child: %+v, %v", result, err)
	}
	if _, err := os.Stat(cfg.Socket); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("grant socket remained after exit: %v", err)
	}
	for _, note := range piKinds(events.snapshot(), evSystem) {
		if note["noticeKind"] == "pi-sandbox-unavailable" {
			t.Fatalf("sandboxed SubAgent said its sandbox was unavailable: %v", note)
		}
	}
	agent := filepath.Join(root, "agent", "models.json")
	if _, err := os.Stat(agent); err != nil {
		t.Fatal(err)
	}
	command := "test ! -r " + shellQuote(agent) + " && test ! -r " + shellQuote(local) + " && printf sandboxed"
	cmd := exec.CommandContext(ctx, launcher.Helper, "internal-auto-bash", launcher.Config, "test", command)
	cmd.Dir = r.work
	if output, err := cmd.CombinedOutput(); err != nil || string(output) != "sandboxed" {
		t.Fatalf("sandbox failed to hide both Pi configuration directories: %v\n%s", err, output)
	}
}

// A non-readonly Auto SubAgent on a host without an OS sandbox runs PI's commands unsandboxed, and says so with the
// same notice a session gives, through the SubAgent's events.
func TestPiAutoChildWithoutSandboxReportsTheNotice(t *testing.T) {
	r := newPiReplay(t, fakePiScriptFrom(t, "gate-handshake-and-tool-approval", fakePiReplayOptions{}),
		func(job *ClaimedSession) { job.Agent.PermissionMode = "auto" })
	// Neither bwrap nor sandbox-exec is on an empty PATH.
	t.Setenv("PATH", t.TempDir())
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	_, why := detectAutoSandbox(ctx, r.job, r.work)
	if why == "" {
		t.Fatal("an OS sandbox was found on an empty PATH")
	}
	var events dshProcessEvents
	c := subagentChild{t: NewTransport(r.cp.srv.URL, "synthetic"), parent: r.job, exec: r.job.Agent,
		def: subagentDefinition{Name: "general"}, runID: "auto-child", cwd: r.work, scratch: r.scratch, stateDir: r.scratch,
		prompt: "inspect the workspace", emit: func(kind string, payload map[string]interface{}) { events.emit("", kind, payload) }}
	result, _, err := runPiChild(ctx, c)
	if err != nil || result.Status != stSucceeded {
		t.Fatalf("Auto child: %+v, %v", result, err)
	}
	if gate := piTestGateConfig(t, piLaunchSpec{Root: piChildRoot(c)}); gate.AutoBash != nil {
		t.Errorf("an unsandboxed SubAgent's gate has Auto's bash launcher: %+v", gate.AutoBash)
	}
	var notes []map[string]interface{}
	for _, note := range piKinds(events.snapshot(), evSystem) {
		if note["noticeKind"] == "pi-sandbox-unavailable" {
			notes = append(notes, note)
		}
	}
	want := "Pi's commands run without Auto's sandbox here (" + why + ")."
	if len(notes) != 1 || notes[0]["notice"] != want || notes[0]["provider"] != providerPi {
		t.Fatalf("sandbox notices = %v, want one saying %q", notes, want)
	}
}
