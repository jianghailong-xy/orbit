package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// What the runner writes for a session beside its engine, it asks a claude for on the login of the machine itself: the
// message of a commit Orbit makes, as the session ends or by the Commit button, and the summary of a conversation too
// long to carry, for a rebuild or a handoff. It starts none of them for a session whose requester may not use that
// login, however the session came to it, and writes what a machine without claude would. A commit for a session it has
// no record of has its message from claude. The last case is the control: one whose requester may has all four from claude.
func TestTheRunnerAsksNoClaudeForASessionThatMayNotUseTheMachinesLogin(t *testing.T) {
	const id = "77777777-7777-4777-8777-777777777777"
	const may = `{"sessionId":"` + id + `","sessionUuid":"` + id + `"}`
	const mayNot = `{"sessionId":"` + id + `","sessionUuid":"` + id + `","noMachineLogin":true}`
	claimed := func(wire string) (*ClaimedSession, error) {
		var job ClaimedSession
		err := json.Unmarshal([]byte(wire), &job)
		return &job, err
	}
	reclaimed := func(wire string) (*ClaimedSession, error) {
		var row ReclaimSession
		err := json.Unmarshal([]byte(wire), &row)
		return claimedSessionFromReclaim(row), err
	}
	for _, tc := range []struct {
		name               string
		read               func(string) (*ClaimedSession, error)
		wire               string
		noRecord           bool
		commits, summaries bool // whether claude writes them
	}{
		{name: "claimed, and may not", read: claimed, wire: mayNot},
		{name: "reclaimed, and may not", read: reclaimed, wire: mayNot},
		{name: "no record of the session", read: claimed, wire: may, noRecord: true, commits: true, summaries: true},
		{name: "may", read: claimed, wire: may, commits: true, summaries: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			isolateClaudeRegionEnv(t)
			starts := fakeOwnClaude(t)
			claudeCLIVersion() // Asked once a process, for a rebuilt transcript: not one of the starts counted here.
			job, err := tc.read(tc.wire)
			if err != nil {
				t.Fatal(err)
			}
			repo := initRepo(t)
			const branch = "orbit/s"
			checkout := filepath.Join(worktreesDir(), id)
			mustGit(t, repo, "worktree", "add", "-b", branch, checkout)
			if err := os.MkdirAll(runDir(id), 0o755); err != nil {
				t.Fatal(err)
			}
			if !tc.noRecord {
				writeSessionMeta(runDir(id), job, checkout)
			}

			commits := func(file string, commit func() error) {
				t.Helper()
				if err := os.WriteFile(filepath.Join(checkout, file), []byte("work\n"), 0o644); err != nil {
					t.Fatal(err)
				}
				before, want := len(starts()), "Update "+file
				if err := commit(); err != nil {
					t.Fatal(err)
				}
				if tc.commits {
					want = "feat: written by claude"
				}
				if got := mustGit(t, checkout, "log", "-1", "--format=%s"); got != want {
					t.Errorf("%s was committed as %q, want %q", file, got, want)
				}
				if ran := len(starts()) > before; ran != tc.commits {
					t.Errorf("claude started for the message of %s: %v, want %v", file, ran, tc.commits)
				}
			}
			base := mustGit(t, checkout, "rev-parse", "HEAD")
			commits("ended.txt", func() error {
				_, _, err := finalizeWorktree(&Worktree{Path: checkout, Branch: branch, BaseSha: base, RepoDir: repo, Session: id}, false)
				return err
			})
			commits("button.txt", func() error {
				if res := commitWorktree(CommitCommand{SessionID: id, Branch: branch}); res.Status != "committed" {
					return fmt.Errorf("the Commit button: %s (%s)", res.Status, res.Message)
				}
				return nil
			})

			// The first message alone is more than a rebuild or a handoff carries.
			events := []StoredEvent{
				ev(1, evUser, map[string]interface{}{"text": strings.Repeat("y", transcriptReplayTokenBudget*4)}),
				ev(2, evAssistant, map[string]interface{}{"text": "renamed the widget"}),
				ev(3, evUser, map[string]interface{}{"text": "now the gadget"}),
			}
			api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_ = json.NewEncoder(w).Encode(StoredEventsResponse{Events: events})
			}))
			t.Cleanup(api.Close)
			control := NewTransport(api.URL, "runner-token")
			job.Resume, job.MaxSeq, job.SeedFromRecord = true, len(events), &SessionHandoffSeed{Workspace: "wikova-home"}
			summarizes := func(what string, carry func() (string, error)) {
				t.Helper()
				before := len(starts())
				read, err := carry()
				if err != nil || !strings.Contains(read, "now the gadget") {
					t.Fatalf("%s does not carry the last message (%v)", what, err)
				}
				if got := strings.Contains(read, "A summary written by claude"); got != tc.summaries {
					t.Errorf("claude wrote the summary in %s: %v, want %v", what, got, tc.summaries)
				}
				if ran := len(starts()) > before; ran != tc.summaries {
					t.Errorf("claude started for the summary in %s: %v, want %v", what, ran, tc.summaries)
				}
			}
			summarizes("a rebuilt transcript", func() (string, error) {
				if !ensureClaudeTranscript(context.Background(), control, job, checkout, noEmit) {
					return "", fmt.Errorf("nothing to resume")
				}
				path, _ := claudeTranscriptPath(checkout, job.SessionUUID)
				data, err := os.ReadFile(path)
				return string(data), err
			})
			summarizes("a handoff", func() (string, error) {
				handoff := newSessionHandoff(context.Background(), control, job, noEmit)
				text, _, _, err := handoff.render(handoff.budget)
				return text, err
			})
		})
	}
}

// The control plane lets a member open their own runner to a team only once it declares this, and spells it the same.
func TestTransportDeclaresNoMachineLogin(t *testing.T) {
	if !strings.Contains(","+runnerCapabilitiesV1+",", ","+noMachineLoginCapabilityV1+",") {
		t.Errorf("declared %q", runnerCapabilitiesV1)
	}
	service, err := os.ReadFile("../apiserver/src/runners/added-runners.service.ts")
	if err != nil {
		t.Fatal(err)
	}
	if want := "'" + noMachineLoginCapabilityV1 + "'"; !strings.Contains(string(service), want) {
		t.Errorf("the control plane does not ask for %s", want)
	}
}
