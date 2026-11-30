package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"orbit/linkpb"
)

// TODAY'S REAP-THEN-RECONNECT, PINNED (project "Runner disconnects keep their work", plan step 1).
//
// A runner goes silent with a turn in flight, the control plane reaps the session (`runner offline`, realtime/
// reaper.service.ts), and the runner comes back. The apiserver half of this is
// src/apiserver/src/realtime/reap-then-reconnect.pg.spec.ts; this is the runner's half, on the real supervisor
// (runInteractiveSession) with the scripted Claude CLI, over a fake link whose ingest stores events, in a real git
// worktree on a branch of its own. The engine is mid-turn, waiting on a tool, and has written a file it has not
// committed. Two ways the runner hears that the session is gone, one case each:
//
//   - the heartbeat answer names it in leaseLostSessionIds (runloop.go, the loop over resp.LeaseLostSessionIDs), and
//     the supervisor is detached (session_pool.go detachExpectedForTakeover);
//   - its next event batch is refused CONFLICT "session is no longer open" (link_events.go failLocked).
//
// Every assertion of today's behaviour is marked `TODAY:` with the plan step that is to change it, so a later task
// finds and flips exactly the ones it changes:
//
//   - engine cancelled            → step 3 (conversations) and step 4 (auto-run tasks) keep it running;
//   - spool deleted on a refusal  → step 2 keeps it for the revived session;
//   - uncommitted files, no commit → step 5 WIP-commits on a "released" signal (a takeover still commits nothing).
//
//     go test -run TestReapThenReconnectToday -count=1 .

// reapedTurnFile is the file the engine wrote during its turn and never committed.
const reapedTurnFile = "widget.go"

// superviseTurnInFlightInWorktree supervises a Claude session over the link in a real checkout, and returns once its
// turn is in flight: the engine's tool call is stored, and it waits on a tool that does not return until the test
// releases "after-outage". The engine has written reapedTurnFile into the checkout by then.
func superviseTurnInFlightInWorktree(t *testing.T, r *linkWorkRig, in *fakeIngest, pool *sessionPool) (s *supervisedSession, base string) {
	t.Helper()
	engineOutwaitsTheTest(t) // the scripted CLI's own wait would otherwise end the turn before the test does
	repo := initRepo(t)
	base = mustGit(t, repo, "rev-parse", "HEAD")
	branch := "orbit/reap-reconnect"
	checkout := filepath.Join(t.TempDir(), "session-worktree")
	mustGit(t, repo, "worktree", "add", "-b", branch, checkout)
	s = superviseClaudeSessionOverLinkVia(t, r, pool, context.Background(), func(s *supervisedSession) {
		s.job.WT = &Worktree{Path: checkout, Branch: branch, BaseSha: base, RepoDir: repo, Session: s.job.SessionID}
		s.job.IsolationStatus = isoWorktree
		s.execDir = checkout
	},
		fakeStep{Await: "user"},
		fakeStep{Emit: "replay_user"},
		fakeStep{Emit: "system_init"},
		fakeStep{Emit: "assistant", Text: "renaming the widget"},
		fakeStep{Emit: "tool_use", ToolUseID: "toolu_build", ToolName: "Bash", Input: map[string]interface{}{"command": "make build"}},
		fakeStep{Await: "release", Text: "after-outage"},
		fakeStep{Emit: "assistant", Text: "still renaming the widget"},
		fakeStep{Await: "release", Text: "never"},
	)
	linkWaitFor(t, 20*time.Second, "the engine's tool call to be stored", func() bool {
		seqs, _, _ := in.storedSeqs(s.job.SessionID)
		for _, seq := range seqs {
			if ev := in.event(s.job.SessionID, seq); ev != nil && ev.GetType() == evToolUse {
				return true
			}
		}
		return false
	})
	if err := os.WriteFile(filepath.Join(checkout, reapedTurnFile), []byte("package widget\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return s, base
}

// engineGone is whether the scripted CLI's process has exited (and been waited for).
func engineGone(t *testing.T, s *supervisedSession) bool {
	t.Helper()
	spawns := s.fake.Spawns()
	if len(spawns) != 1 {
		t.Fatalf("%d engines were started, want the one", len(spawns))
	}
	return errors.Is(syscall.Kill(spawns[0].PID, 0), syscall.ESRCH)
}

// supervisorGone is whether the pool no longer holds the session: its supervisor returned.
func supervisorGone(pool *sessionPool, sessionID string) bool {
	pool.mu.Lock()
	defer pool.mu.Unlock()
	return pool.sessions[sessionID] == nil
}

// assertWorkLeftUncommitted checks the checkout as the session left it: the engine's file still there and not
// committed, and the branch still at its base.
func assertWorkLeftUncommitted(t *testing.T, s *supervisedSession, base string) {
	t.Helper()
	checkout := s.job.WT.Path
	// TODAY: the work done in the turn stays in the worktree, uncommitted (step 5 WIP-commits it on "released").
	if status := mustGit(t, checkout, "status", "--porcelain", "--untracked-files=all"); !strings.Contains(status, "?? "+reapedTurnFile) {
		t.Errorf("TODAY: the worktree should still hold the engine's uncommitted %s; git status says %q", reapedTurnFile, status)
	}
	// TODAY: no commit is made (step 5 adds a WIP commit on "released"; a takeover keeps making none).
	if head := mustGit(t, checkout, "rev-parse", "HEAD"); head != base {
		t.Errorf("TODAY: the branch should still be at its base %s, but a commit was made: HEAD is %s (%s)", base, head,
			mustGit(t, checkout, "log", "--oneline", base+"..HEAD"))
	}
}

func TestReapThenReconnectToday(t *testing.T) {
	// The heartbeat after the reconnect names the session in leaseLostSessionIds (the apiserver spec pins that it does):
	// the supervisor is detached and the engine killed mid-turn, its work left as it was.
	t.Run("lease lost on the heartbeat", func(t *testing.T) {
		r, in := newLinkEventsRig(t)
		pool := newSessionPool(2)
		s, base := superviseTurnInFlightInWorktree(t, r, in, pool)
		id := s.job.SessionID

		// runloop.go, as one heartbeat answer is applied: the supervisors as the beat advertised them, then, first of
		// all, every lease the answer says is lost (`for _, id := range resp.LeaseLostSessionIDs {`).
		supervisors, _ := pool.heartbeatSnapshot()
		resp := HeartbeatResponse{LeaseLostSessionIDs: []string{id}}
		detached := false
		for _, lost := range resp.LeaseLostSessionIDs {
			if snapshot, ok := supervisors[lost]; ok {
				_, detached = pool.detachExpectedForTakeover(snapshot.supervisor)
			}
		}
		// TODAY: the supervisor receives the lease loss and is detached (steps 3 and 4: a reaped conversation or
		// auto-run task is no longer named lost while its runner was merely unreachable).
		if !detached {
			t.Fatal("TODAY: the heartbeat's lease loss should detach the session's supervisor")
		}
		// TODAY: the engine is cancelled mid-turn and the supervisor returns (steps 3 and 4 keep it running).
		linkWaitFor(t, 30*time.Second, "TODAY: the engine to be killed by the lease loss", func() bool { return engineGone(t, s) })
		linkWaitFor(t, 30*time.Second, "TODAY: the supervisor to return after the lease loss", func() bool { return supervisorGone(pool, id) })
		assertWorkLeftUncommitted(t, s, base)
	})

	// The link was down long enough that what the engine emitted spilled from memory to the spool. On the reconnect
	// the batches are refused as the reaped session's are (CONFLICT "session is no longer open"): the stream ends, the
	// spool is deleted, and the engine's next event ends the session as a lost lease.
	t.Run("a batch refused as no longer open", func(t *testing.T) {
		r, in := newLinkEventsRig(t)
		pool := newSessionPool(2)
		s, base := superviseTurnInFlightInWorktree(t, r, in, pool)
		id := s.job.SessionID
		spool := r.m.events.spool.dir

		// The outage: nothing is stored, and the session's events go past what memory holds into the spool.
		in.setDown(true)
		stream := r.m.events.stream(id)
		if stream == nil {
			t.Fatal("the session has no event stream")
		}
		_, tail := stream.holding()
		const payload = 32 << 10
		outage := (linkSessionMemoryBytes / payload) + 64
		for i := 0; i < outage; i += 50 {
			if err := stream.submit(linkTestRunEvents(int(tail)+1+i, 50, payload)); err != nil {
				t.Fatal(err)
			}
		}
		linkWaitFor(t, 30*time.Second, "the outage's events to spill into the spool", func() bool { return len(spoolFiles(spool)) > 0 })

		// The reconnect: a new connection, on which every batch of the session is refused as the apiserver refuses a
		// reaped session's (runner-api.controller.ts ingestSteps).
		conns := r.g.open()
		welcomed := len(r.g.welcomed())
		in.mu.Lock()
		in.down = false
		in.refuseBatch = func(eb *linkpb.EventBatch) *linkpb.Failure {
			if decodeSessionID(eb.GetSessionId()) != decodeSessionID(id) {
				return nil
			}
			return &linkpb.Failure{Code: "CONFLICT", Message: "session is no longer open"}
		}
		in.mu.Unlock()
		for _, c := range conns {
			c.drop()
		}
		r.g.waitWelcomed(t, welcomed+1)

		// TODAY: the refusal deletes the session's spool, and what it held is never sent (step 2 keeps the spool for the
		// revived session to send).
		linkWaitFor(t, 30*time.Second, "TODAY: the refusal to delete the session's spool", func() bool { return len(spoolFiles(spool)) == 0 })
		if line := strings.Join(r.logs.all(), "\n"); !strings.Contains(line, "the control plane will store no more events of session "+id) {
			t.Errorf("TODAY: the stream should end as one the control plane stores no more of; the runner logged:\n%s", line)
		}
		if err := stream.submit(linkTestRunEvents(int(tail)+outage+1, 1, 10)); !isLeaseOwnershipError(err) {
			t.Errorf("TODAY: the ended stream should refuse what it is handed as a lost lease, got %v", err)
		}

		// The engine, which kept working through the outage, emits again: TODAY that ends the session as a lost lease,
		// and the engine is killed mid-turn (steps 3 and 4 keep it running).
		s.fake.Release("after-outage")
		linkWaitFor(t, 30*time.Second, "TODAY: the engine to be killed after the refusal", func() bool { return engineGone(t, s) })
		linkWaitFor(t, 30*time.Second, "TODAY: the supervisor to return after the refusal", func() bool { return supervisorGone(pool, id) })
		if n := len(spoolFiles(spool)); n != 0 {
			t.Errorf("TODAY: nothing of the session should be kept in the spool once it ended; %d segment(s) are", n)
		}
		assertWorkLeftUncommitted(t, s, base)
	})
}
