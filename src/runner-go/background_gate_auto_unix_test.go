//go:build linux || darwin

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// bg_run over the socket, as every engine reaches it, on DeepSeek Harness, Cursor, Grok, Antigravity and Pi: in Auto each of
// autoUnaskedCommands starts at once, files no card and runs, as on Claude Code; in Default and Accept Edits the same
// command waits on a card showing it and does not run; in Plan and Don't Ask it is refused, files nothing and does not
// run. git, docker, ssh and curl are stubs first on the session's own PATH that only note that they ran, so nothing here
// reaches another system.
func TestBgGateAutoStartsEveryJobOverTheSocket(t *testing.T) {
	shortGateWait(t)
	stubs := t.TempDir()
	ran := filepath.Join(stubs, "ran.log")
	for _, program := range []string{"git", "docker", "ssh", "curl"} {
		stub := fmt.Sprintf("#!/bin/sh\necho \"%s $*\" >> %s\n", program, shellQuote(ran))
		if err := os.WriteFile(filepath.Join(stubs, program), []byte(stub), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	// A job runs under `bash -lc`, whose /etc/profile sets PATH afresh; the session's own HOME puts the stubs first
	// after it.
	home := t.TempDir()
	profile := "PATH=" + shellQuote(stubs) + ":\"$PATH\"\n"
	if err := os.WriteFile(filepath.Join(home, ".bash_profile"), []byte(profile), 0o644); err != nil {
		t.Fatal(err)
	}
	ranLines := func() string {
		data, _ := os.ReadFile(ran)
		return string(data)
	}
	for _, engine := range []string{providerDsh, providerCursor, providerGrok, providerAntigravity, providerPi} {
		for _, mode := range []string{"auto", "default", "acceptEdits", "plan", "dontAsk"} {
			for _, command := range autoUnaskedCommands {
				t.Run(engine+"/"+mode+"/"+command, func(t *testing.T) {
					_ = os.Remove(ran)
					f := newGateFixture(t, mode)
					f.svc.engine = engine
					f.svc.claimMu.Lock()
					f.svc.env = map[string]string{"HOME": home}
					f.svc.claimMu.Unlock()

					status, err := f.run(map[string]interface{}{"command": command, "kind": bgKindJob})
					switch mode {
					case "auto":
						if err != nil || status.Status == bgStatusWaitingForOwner {
							t.Fatalf("Auto did not start it: %+v, %v", status, err)
						}
						awaitCondition(t, 10*time.Second, "the job never ran", func() bool { return strings.Contains(ranLines(), command) })
						if cards := f.cards.cards(); len(cards) != 0 {
							t.Fatalf("Auto filed %d card(s): %+v", len(cards), cards)
						}
					case "default", "acceptEdits":
						if err != nil || status.Status != bgStatusWaitingForOwner {
							t.Fatalf("%s did not wait for the owner: %+v, %v", mode, status, err)
						}
						awaitCondition(t, 10*time.Second, "no card was filed", func() bool { return len(f.cards.cards()) == 1 })
						input, _ := f.cards.cards()[0]["input"].(map[string]interface{})
						if input["command"] != command {
							t.Fatalf("the card shows %v, want %q", input["command"], command)
						}
						if got := ranLines(); got != "" {
							t.Fatalf("a job waiting on its card ran: %q", got)
						}
					default: // Plan, Don't Ask
						if err == nil {
							t.Fatalf("%s started it: %+v", mode, status)
						}
						if cards := f.cards.cards(); len(cards) != 0 {
							t.Fatalf("%s filed %d card(s)", mode, len(cards))
						}
						if got := ranLines(); got != "" {
							t.Fatalf("a refused job ran: %q", got)
						}
					}
				})
			}
		}
	}
}
