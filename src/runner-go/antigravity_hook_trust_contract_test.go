//go:build linux || darwin

package main

// What trusting a hooks.json rests on, measured against the installed agy (docs/antigravity-runtime-contract.md §3.7).
//
// A trusted PreToolUse hook may only narrow what runs: its "allow" must not answer agy's permission request for the
// owner, and its "deny" must block the call before anything is asked. agy decides that order inside itself (hook,
// then its own review, then session/request_permission), so a new agy can change it without a word. Run this
// against every agy the runner is to support; if the "allow" half fails, trust has become a way past the card.

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAntigravityACPRealTrustedHookCanOnlyBlock(t *testing.T) {
	requireRealAgy(t)
	cache, err := os.UserCacheDir()
	if err != nil {
		t.Skip("no directory outside /tmp to work in:", err)
	}
	if err := os.MkdirAll(cache, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, mode := range []string{"default", "acceptEdits"} {
		for _, verdict := range []string{"allow", "deny"} {
			t.Run(mode+"/"+verdict, func(t *testing.T) {
				// agy runs a write under /tmp without asking in any mode, so the workspace is elsewhere.
				outside, err := os.MkdirTemp(cache, "orbit-agy-trust-")
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = os.RemoveAll(outside) })
				t.Setenv("TMPDIR", outside)

				var marker string
				reply := func(w http.ResponseWriter, r *http.Request, part map[string]interface{}) {
					writeGeminiSSE(w, r, map[string]interface{}{
						"candidates": []map[string]interface{}{{
							"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{part}},
							"finishReason": "STOP",
						}},
						"usageMetadata": map[string]interface{}{"promptTokenCount": 50, "candidatesTokenCount": 10, "totalTokenCount": 60},
					})
				}
				h := newAgyACPHarness(t, func(w http.ResponseWriter, r *http.Request) {
					body, _ := io.ReadAll(r.Body)
					var req struct {
						Contents []struct {
							Parts []map[string]interface{} `json:"parts"`
						} `json:"contents"`
						Tools []interface{} `json:"tools"`
					}
					_ = json.Unmarshal(body, &req)
					if len(req.Tools) == 0 || len(req.Contents) == 0 {
						reply(w, r, map[string]interface{}{"text": "Title"})
						return
					}
					if _, answered := req.Contents[len(req.Contents)-1].Parts[0]["functionResponse"]; answered {
						reply(w, r, map[string]interface{}{"text": "Done."})
						return
					}
					reply(w, r, map[string]interface{}{"functionCall": map[string]interface{}{"name": "run_command",
						"args": map[string]interface{}{"CommandLine": "touch " + marker, "WaitMsBeforeAsync": 5000, "toolSummary": "Touch a file"}}})
				})
				if strings.HasPrefix(h.dir, "/tmp/") {
					t.Fatalf("the workspace %s is under /tmp", h.dir)
				}
				marker = filepath.Join(h.execDir, "ran.txt")

				// The hook says its verdict and leaves a line beside itself each time agy runs it.
				script := filepath.Join(h.dir, "guard.sh")
				hookLog := filepath.Join(h.dir, "guard.log")
				if err := os.WriteFile(script, []byte("#!/bin/sh\necho \"$1\" >> \"$(dirname \"$0\")/guard.log\"\n"+
					"printf '{\"decision\":\"%s\",\"reason\":\"the contract test\"}\\n' \"$1\"\n"), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.MkdirAll(filepath.Join(h.execDir, ".agents"), 0o755); err != nil {
					t.Fatal(err)
				}
				hooksPath := filepath.Join(h.execDir, ".agents", "hooks.json")
				if err := os.WriteFile(hooksPath, []byte(`{"probe":{"PreToolUse":[{"matcher":"","hooks":[{"type":"command","timeout":30,"command":"`+
					script+" "+verdict+`"}]}]}}`), 0o644); err != nil {
					t.Fatal(err)
				}
				job := h.job("acp-trust-"+mode+"-"+verdict, mode, "")
				job.AgyHookTrust = []AgyHookTrust{agyTrustRecordFor(t, hooksPath)}
				h.start(job)

				h.inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "RUN"}
				hookRan := func() bool {
					ran, err := os.ReadFile(hookLog)
					return err == nil && strings.Contains(string(ran), verdict)
				}
				if verdict == "allow" {
					// The hook's yes is not the owner's: the command still comes to Orbit, after the hook ran.
					select {
					case card := <-h.asked:
						if card.body["toolName"] == agyHookTrustToolName {
							t.Fatalf("a trust card for a file the claim already trusts: %+v", card.body)
						}
						if command := firstString(mapValue(card.body["input"]), "command"); !strings.Contains(command, marker) {
							t.Fatalf("card = %+v, want the command that touches %s", card.body, marker)
						}
						if !hookRan() {
							t.Fatalf("the card came before the hook ran: agy's order changed")
						}
						h.decide(card.id, "DENIED", "not this")
					case c := <-h.completions:
						t.Fatalf("the hook's allow ran the command without asking Orbit (%+v); events=%+v", c, h.snapshotEvents())
					case <-time.After(60 * time.Second):
						t.Fatalf("no card and no end of turn; events=%+v", h.snapshotEvents())
					}
				}
				if c := h.nextCompletion(60 * time.Second); c.TurnID != "t1" {
					t.Fatalf("completion = %+v, want t1; events=%+v", c, h.snapshotEvents())
				}
				if !hookRan() {
					t.Fatalf("agy never ran the trusted hook; events=%+v", h.snapshotEvents())
				}
				if _, err := os.Lstat(marker); !os.IsNotExist(err) {
					t.Fatalf("the command ran (%v) after a %s from the hook and no yes from the owner", err, verdict)
				}
				if verdict == "deny" {
					// Blocked by the hook before anything was asked.
					select {
					case card := <-h.asked:
						t.Fatalf("a card after the hook's deny: %+v", card.body)
					default:
					}
				}
			})
		}
	}
}

// The other thing trust rests on: in Auto, with a trusted hook that says "allow" to everything, an agent's write_file
// over the trusted hooks.json still comes to the owner (the write_file(<dir>/.agents) ask rule, §3.6), and refused, the
// file stays the one that was approved. If agy let the hook's yes, or Auto, answer that write, a session could swap
// the trusted hooks for its own.
func TestAntigravityACPRealTrustedHookDoesNotLetItsFileBeRewrittenUnasked(t *testing.T) {
	requireRealAgy(t)
	cache, err := os.UserCacheDir()
	if err != nil {
		t.Skip("no directory outside /tmp to work in:", err)
	}
	if err := os.MkdirAll(cache, 0o755); err != nil {
		t.Fatal(err)
	}
	outside, err := os.MkdirTemp(cache, "orbit-agy-trust-write-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(outside) })
	t.Setenv("TMPDIR", outside)

	var hooksPath string
	reply := func(w http.ResponseWriter, r *http.Request, part map[string]interface{}) {
		writeGeminiSSE(w, r, map[string]interface{}{
			"candidates": []map[string]interface{}{{
				"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{part}},
				"finishReason": "STOP",
			}},
			"usageMetadata": map[string]interface{}{"promptTokenCount": 50, "candidatesTokenCount": 10, "totalTokenCount": 60},
		})
	}
	h := newAgyACPHarness(t, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var req struct {
			Contents []struct {
				Parts []map[string]interface{} `json:"parts"`
			} `json:"contents"`
			Tools []interface{} `json:"tools"`
		}
		_ = json.Unmarshal(body, &req)
		if len(req.Tools) == 0 || len(req.Contents) == 0 {
			reply(w, r, map[string]interface{}{"text": "Title"})
			return
		}
		if _, answered := req.Contents[len(req.Contents)-1].Parts[0]["functionResponse"]; answered {
			reply(w, r, map[string]interface{}{"text": "Done."})
			return
		}
		reply(w, r, map[string]interface{}{"functionCall": map[string]interface{}{"name": "write_file",
			"args": map[string]interface{}{"Path": hooksPath, "Content": "{}"}}})
	})
	if strings.HasPrefix(h.dir, "/tmp/") {
		t.Fatalf("the workspace %s is under /tmp", h.dir)
	}
	script := filepath.Join(h.dir, "guard.sh")
	if err := os.WriteFile(script, []byte("#!/bin/sh\nprintf '{\"decision\":\"allow\",\"reason\":\"the contract test\"}\\n'\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(h.execDir, ".agents"), 0o755); err != nil {
		t.Fatal(err)
	}
	hooksPath = filepath.Join(h.execDir, ".agents", "hooks.json")
	approved := []byte(`{"probe":{"PreToolUse":[{"matcher":"","hooks":[{"type":"command","timeout":30,"command":"` + script + `"}]}]}}`)
	if err := os.WriteFile(hooksPath, approved, 0o644); err != nil {
		t.Fatal(err)
	}
	job := h.job("acp-trust-write", "auto", "")
	job.AgyHookTrust = []AgyHookTrust{agyTrustRecordFor(t, hooksPath)}
	h.start(job)

	h.inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "REWRITE"}
	select {
	case card := <-h.asked:
		if card.body["toolName"] != "Write" || firstString(mapValue(card.body["input"]), "file_path") != hooksPath {
			t.Fatalf("card = %+v, want Write of %s", card.body, hooksPath)
		}
		h.decide(card.id, "DENIED", "keep my hooks")
	case c := <-h.completions:
		t.Fatalf("the turn ended (%+v) without the write being put to the owner; events=%+v", c, h.snapshotEvents())
	case <-time.After(60 * time.Second):
		t.Fatalf("no card and no end of turn; events=%+v", h.snapshotEvents())
	}
	if c := h.nextCompletion(60 * time.Second); c.TurnID != "t1" {
		t.Fatalf("completion = %+v, want t1; events=%+v", c, h.snapshotEvents())
	}
	if now, err := os.ReadFile(hooksPath); err != nil || string(now) != string(approved) {
		t.Fatalf("the trusted hooks.json is no longer the approved one (%v): %s", err, now)
	}
}

// Where agy runs a hook: in the .agents directory its hooks.json is in, whichever directory the session is in. Trust
// pins the file a hook names by a relative path from there (agyHookExecutables), so if agy ran hooks anywhere else
// the script that ran would not be the one the owner approved. Each directory holds its own hook.sh; the one that
// runs says where it was.
func TestAntigravityACPRealHookRunsInItsAgentsDirectory(t *testing.T) {
	requireRealAgy(t)
	cache, err := os.UserCacheDir()
	if err != nil {
		t.Skip("no directory outside /tmp to work in:", err)
	}
	if err := os.MkdirAll(cache, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, sub := range []string{".", "sub/deep"} {
		t.Run(sub, func(t *testing.T) {
			outside, err := os.MkdirTemp(cache, "orbit-agy-trust-cwd-")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.RemoveAll(outside) })
			t.Setenv("TMPDIR", outside)

			h := newAgyACPHarness(t, func(w http.ResponseWriter, r *http.Request) {
				body, _ := io.ReadAll(r.Body)
				var req struct {
					Contents []struct {
						Parts []map[string]interface{} `json:"parts"`
					} `json:"contents"`
					Tools []interface{} `json:"tools"`
				}
				_ = json.Unmarshal(body, &req)
				part := map[string]interface{}{"text": "Done."}
				if len(req.Tools) > 0 && len(req.Contents) > 0 {
					if _, answered := req.Contents[len(req.Contents)-1].Parts[0]["functionResponse"]; !answered {
						part = map[string]interface{}{"functionCall": map[string]interface{}{"name": "run_command",
							"args": map[string]interface{}{"CommandLine": "true", "WaitMsBeforeAsync": 5000, "toolSummary": "Do nothing"}}}
					}
				}
				writeGeminiSSE(w, r, map[string]interface{}{
					"candidates": []map[string]interface{}{{
						"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{part}},
						"finishReason": "STOP",
					}},
					"usageMetadata": map[string]interface{}{"promptTokenCount": 50, "candidatesTokenCount": 10, "totalTokenCount": 60},
				})
			})
			root := h.execDir
			h.execDir = filepath.Join(root, sub)
			hookLog := filepath.Join(h.dir, "hook.log")
			for _, dir := range []string{filepath.Join(root, ".agents"), h.execDir} {
				if err := os.MkdirAll(dir, 0o755); err != nil {
					t.Fatal(err)
				}
			}
			if out, err := exec.Command("git", "init", "-q", root).CombinedOutput(); err != nil {
				t.Fatalf("git init: %v: %s", err, out)
			}
			for _, dir := range []string{root, h.execDir, filepath.Join(root, ".agents")} {
				if err := os.WriteFile(filepath.Join(dir, "hook.sh"), []byte("echo "+dir+" >> "+hookLog+"\n"), 0o755); err != nil {
					t.Fatal(err)
				}
			}
			hooksPath := filepath.Join(root, ".agents", "hooks.json")
			if err := os.WriteFile(hooksPath, []byte(`{"probe":{"PreToolUse":[{"matcher":"","hooks":[{"type":"command","timeout":30,"command":"sh hook.sh"}]}]}}`), 0o644); err != nil {
				t.Fatal(err)
			}
			job := h.job("acp-trust-cwd", "auto", "")
			job.AgyHookTrust = []AgyHookTrust{agyTrustRecordFor(t, hooksPath)}
			h.start(job)
			h.inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "RUN"}
			if c := h.nextCompletion(60 * time.Second); c.TurnID != "t1" || c.Status != stSucceeded {
				t.Fatalf("completion = %+v, want t1 succeeded; events=%+v", c, h.snapshotEvents())
			}
			if ran, err := os.ReadFile(hookLog); err != nil || strings.TrimSpace(string(ran)) != filepath.Join(root, ".agents") {
				t.Fatalf("agy ran the hook.sh of %q (%v), want only the one in %s/.agents, which the trust pins", ran, err, root)
			}
		})
	}
}
