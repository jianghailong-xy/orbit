package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestParentSyncCheckpointAndCompletion(t *testing.T) {
	for _, mode := range []string{"clean-read", "dirty-write", "moved-parent", "dirty-parent", "wrong-result"} {
		t.Run(mode, func(t *testing.T) {
			fx := newGithubFixture(t)
			req := fx.request("repo")
			if report := cloneWorkDir(context.Background(), req, testCloneMachine, func(int) {}); report.State != cloneStateReady {
				t.Fatalf("clone: %+v", report)
			}
			dir := req.WorkDir
			read := func(dir string, args ...string) string {
				t.Helper()
				out, err := git(dir, args...)
				if err != nil {
					t.Fatal(err)
				}
				return out
			}
			p := parentSync{ref: "refs/orbit/sync/session/run", machine: "mac"}
			before := read(dir, "rev-parse", "HEAD")
			if mode == "dirty-write" {
				writeTestFile(t, filepath.Join(dir, "work.txt"), "uncommitted work")
				read(dir, "config", "commit.gpgsign", "true")
				hooks := t.TempDir()
				read(dir, "config", "core.hooksPath", hooks)
				if err := os.WriteFile(filepath.Join(hooks, "pre-commit"), []byte("#!/bin/sh\nexit 1\n"), 0755); err != nil {
					t.Fatal(err)
				}
			}
			if err := p.checkpoint(dir, "build"); err != nil {
				t.Fatal(err)
			}
			if base := read(fx.bare, "rev-parse", p.ref); base != p.base {
				t.Fatalf("published %s, expected %s", base, p.base)
			}
			if mode == "dirty-write" {
				if read(fx.bare, "show", p.ref+":work.txt") != "uncommitted work" || read(dir, "log", "-1", "--format=%an <%ae>") != "Orbit <orbit@local>" {
					t.Fatal("checkpoint missing content or fallback identity")
				}
			} else if p.base != before {
				t.Fatal("clean handoff created a checkpoint")
			}
			var result string
			if mode != "clean-read" {
				target := t.TempDir()
				read(target, "init")
				read(target, "fetch", fx.bare, p.ref)
				read(target, "checkout", "--detach", "FETCH_HEAD")
				writeTestFile(t, filepath.Join(target, "result.txt"), "target edits")
				read(target, "add", "result.txt")
				read(target, "-c", "user.name=T", "-c", "user.email=t@local", "commit", "-m", "target result")
				result = read(target, "rev-parse", "HEAD")
				read(target, "push", "--force-with-lease="+p.ref+":"+p.base, fx.bare, "HEAD:"+p.ref)
				if _, err := git(target, "push", "--force-with-lease="+p.ref+":"+p.base, fx.bare, p.base+":"+p.ref); err == nil {
					t.Fatal("stale lease accepted")
				}
			}
			switch mode {
			case "moved-parent":
				read(dir, "-c", "user.name=P", "-c", "user.email=p@local", "commit", "--allow-empty", "-m", "parent moved")
			case "dirty-parent":
				writeTestFile(t, filepath.Join(dir, "result.txt"), "parent edits")
			}
			head := read(dir, "rev-parse", "HEAD")
			if mode == "wrong-result" {
				note, received := p.finish(dir, p.base)
				if received != "" || !strings.Contains(note, "expected "+p.base) {
					t.Fatalf("unverified result acknowledged: %q, %q", received, note)
				}
				return
			}
			note, received := p.finish(dir, result)
			if received != result {
				t.Fatalf("received %q, want %q", received, result)
			}
			if mode == "moved-parent" || mode == "dirty-parent" {
				if read(dir, "rev-parse", "HEAD") != head || !strings.Contains(note, "git cherry-pick "+result) || !strings.Contains(note, "git merge "+result) {
					t.Fatalf("diverged parent result: %s", note)
				}
				if mode == "dirty-parent" {
					data, _ := os.ReadFile(filepath.Join(dir, "result.txt"))
					if string(data) != "parent edits" {
						t.Fatal("lost parent edits")
					}
				}
				read(dir, "cat-file", "-e", result+"^{commit}")
			} else if note != "" || (result != "" && read(dir, "rev-parse", "HEAD") != result) {
				t.Fatalf("unexpected pull-back: %s", note)
			}
			if _, err := git(fx.bare, "show-ref", "--verify", p.ref); err == nil {
				t.Fatal("remote sync ref survived completion")
			}
		})
	}
}

func TestParentSyncRefusalAbortsBeforeDispatch(t *testing.T) {
	for _, cause := range []string{".env", "large.bin", "push failure"} {
		t.Run(cause, func(t *testing.T) {
			dir := initSyncVetTestRepo(t)
			remote := t.TempDir()
			mustRun(t, remote, "git", "init", "--bare")
			mustRun(t, dir, "git", "remote", "add", "origin", remote)
			switch cause {
			case ".env":
				writeTestFile(t, filepath.Join(dir, cause), "private")
			case "large.bin":
				writeTestFile(t, filepath.Join(dir, cause), "")
				if err := os.Truncate(filepath.Join(dir, cause), 51<<20); err != nil {
					t.Fatal(err)
				}
			case "push failure":
				mustRun(t, dir, "git", "remote", "set-url", "origin", filepath.Join(remote, "missing"))
			}
			ref := "refs/orbit/sync/session/run"
			var stopped bool
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/subagents"):
					var body map[string]any
					if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body["machine"] != "mac" || body["prompt"] != "build" {
						t.Errorf("bad machine request: %v", body)
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"runId": "run", "remote": map[string]string{"syncRef": ref, "targetWorkspaceMachineId": "mac"}})
				case strings.HasSuffix(r.URL.Path, "/stop"):
					stopped = true
					_, _ = w.Write([]byte("{}"))
				default:
					t.Errorf("unexpected dispatch or follow: %s %s", r.Method, r.URL.Path)
					w.WriteHeader(409)
				}
			}))
			defer server.Close()
			s := bgJobService{sessionID: "session", execDir: dir, t: NewTransport(server.URL, "runner"), bg: &bgTailer{}, job: &ClaimedSession{}}
			_, err := s.startSubagent(map[string]any{"toolUseId": "tool", "machine": "mac", "prompt": "build"})
			if err == nil || !stopped || s.subagents.get("run") != nil {
				t.Fatalf("run did not abort: %v", err)
			}
			if cause != "push failure" && !strings.Contains(err.Error(), cause) {
				t.Fatalf("missing refused path: %v", err)
			}
			if _, err := git(remote, "show-ref", "--verify", ref); err == nil {
				t.Fatal("published refused handoff")
			}
		})
	}
}

// Exercise the runner doors in order. Stand in for the target runner with a
// separate checkout that can write back only against the base the parent sent.
func TestParentSyncBackgroundDelegate(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	parent := initSyncVetTestRepo(t)
	target, remote := t.TempDir(), t.TempDir()
	mustRun(t, remote, "git", "init", "--bare")
	mustRun(t, parent, "git", "remote", "add", "origin", remote)
	writeTestFile(t, filepath.Join(parent, "handoff.txt"), "work in progress")
	ref := "refs/orbit/sync/session/run"
	published := make(chan string, 1)
	completed := make(chan string, 1)
	ack := make(chan string, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case "POST":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body["needs"] == nil || body["prompt"] != "build" {
				t.Errorf("bad needs request: %v", body)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"status": "RUNNING", "runId": "run", "remote": map[string]string{"workspaceName": "repo", "targetWorkspaceMachineId": "mac", "syncRef": ref}})
		case "PATCH":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			if sha, ok := body["syncBaseSha"].(string); ok {
				tip, err := git(remote, "rev-parse", ref)
				if err != nil || tip != sha {
					t.Errorf("published %s before push: %s %v", sha, tip, err)
				}
				published <- sha
			} else if body["syncFinished"] == true {
				if got := getString(body, "syncReceivedSha"); got == "" || !strings.Contains(getString(body, "resultSummary"), got) {
					t.Errorf("returned SHA missing from parent acknowledgment: %v", body)
				}
				if _, err := git(remote, "show-ref", "--verify", ref); err == nil {
					t.Error("wake released before cleanup")
				}
				ack <- getString(body, "resultSummary")
			}
			_, _ = w.Write([]byte("{}"))
		case "GET":
			select {
			case sha := <-completed:
				_ = json.NewEncoder(w).Encode(map[string]any{"status": "DONE", "resultSummary": "built", "syncResultSha": sha})
			case <-r.Context().Done():
			}
		}
	}))
	defer server.Close()
	output := make(chan string, 1)
	s := bgJobService{sessionID: "session", execDir: parent, job: &ClaimedSession{}, t: NewTransport(server.URL, "runner"), bg: &bgTailer{emit: func(_ string, payload map[string]interface{}) { output <- getString(payload, "output") }}}
	report, err := s.startSubagent(map[string]any{"toolUseId": "tool", "needs": []string{"os:darwin"}, "description": "cross build", "prompt": "build", "background": true})
	if err != nil || report.Status != subagentStatusRunning {
		t.Fatalf("start: %+v %v", report, err)
	}
	base := <-published
	mustRun(t, target, "git", "init")
	mustRun(t, target, "git", "fetch", remote, ref)
	mustRun(t, target, "git", "checkout", "--detach", "FETCH_HEAD")
	if content, err := os.ReadFile(filepath.Join(target, "handoff.txt")); err != nil || string(content) != "work in progress" {
		t.Fatal("target did not see parent work")
	}
	writeTestFile(t, filepath.Join(target, "result.txt"), "target work")
	mustRun(t, target, "git", "add", "result.txt")
	mustRun(t, target, "git", "-c", "user.name=T", "-c", "user.email=t@local", "commit", "-m", "build")
	mustRun(t, target, "git", "push", "--force-with-lease="+ref+":"+base, remote, "HEAD:"+ref)
	result, err := git(target, "rev-parse", "HEAD")
	if err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(parent, "result.txt"), "concurrent work")
	completed <- result
	select {
	case <-s.subagents.get("run").done:
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for parent pull-back")
	}
	note := <-ack
	if !strings.Contains(note, "git merge "+result) || <-output != note {
		t.Fatalf("background wake did not carry recovery note: %s", note)
	}
	if content, err := os.ReadFile(filepath.Join(parent, "result.txt")); err != nil || string(content) != "concurrent work" {
		t.Fatal("parent work changed")
	}
}
