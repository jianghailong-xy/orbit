package main

import (
	"context"
	"errors"
	"fmt"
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
//   - its next event batch is refused (link_events.go failLocked): CONFLICT "session is no longer open" for a session
//     ended for good, or SESSION_CLOSED_REVIVABLE for one reaped with a retry armed.
//
// Every assertion of today's behaviour is marked `TODAY:` with the plan step that is to change it, so a later task
// finds and flips exactly the ones it changes:
//
//   - engine cancelled            → step 3 (conversations) and step 4 (auto-run tasks) keep it running.
//
// Step 5 is done: a heartbeat that names the session released (releasedSessionIds, session-released-v1) — the control
// plane released it because a replacement run took its place — WIP-commits the checkout onto the session's branch
// before the supervisor is gone; a lease lost to a takeover still finalizes nothing and commits nothing.
//
// Step 2 is done: a refusal that says the session will be revived keeps the spool, and the revived session's supervisor
// sends it first and numbers after it, so every event of the outage is stored once; a session ended for good still has
// its spool dropped.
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
	// The work done in the turn stays in the worktree, uncommitted: only a release WIP-commits it.
	if status := mustGit(t, checkout, "status", "--porcelain", "--untracked-files=all"); !strings.Contains(status, "?? "+reapedTurnFile) {
		t.Errorf("the worktree should still hold the engine's uncommitted %s; git status says %q", reapedTurnFile, status)
	}
	// No commit is made: a takeover, or a refused batch, commits nothing.
	if head := mustGit(t, checkout, "rev-parse", "HEAD"); head != base {
		t.Errorf("the branch should still be at its base %s, but a commit was made: HEAD is %s (%s)", base, head,
			mustGit(t, checkout, "log", "--oneline", base+"..HEAD"))
	}
}

func TestReapThenReconnectToday(t *testing.T) {
	// The heartbeat after the reconnect names the session in leaseLostSessionIds alone (the apiserver spec pins that it
	// does): a newer process took the lease over. The supervisor is detached and the engine killed mid-turn, and the
	// predecessor finalizes nothing and commits nothing: the checkout is the newer process's now.
	t.Run("lease lost to a takeover on the heartbeat", func(t *testing.T) {
		r, in := newLinkEventsRig(t)
		pool := newSessionPool(2)
		s, base := superviseTurnInFlightInWorktree(t, r, in, pool)
		id := s.job.SessionID

		// runloop.go, as one heartbeat answer is applied: the supervisors as the beat advertised them, then, first of
		// all, every lease the answer says is lost (applyLeaseLoss).
		supervisors, _ := pool.heartbeatSnapshot()
		applyLeaseLoss(pool, supervisors, &HeartbeatResponse{LeaseLostSessionIDs: []string{id}})
		if _, detaching := pool.detachingDone(id); !detaching {
			t.Fatal("the heartbeat's lease loss should detach the session's supervisor")
		}
		// TODAY: the engine is cancelled mid-turn and the supervisor returns (steps 3 and 4 keep it running).
		linkWaitFor(t, 30*time.Second, "TODAY: the engine to be killed by the lease loss", func() bool { return engineGone(t, s) })
		linkWaitFor(t, 30*time.Second, "TODAY: the supervisor to return after the lease loss", func() bool { return supervisorGone(pool, id) })
		// The takeover's rule: no finalize, no commit.
		assertNoFinalize(t, s)
		assertWorkLeftUncommitted(t, s, base)
	})

	// The same heartbeat, but the answer also names the session in releasedSessionIds: the control plane released the
	// run because a replacement took its place (apiserver sessions/lost-runner-run.ts releaseLostRun), so nothing else
	// will take its checkout over. The supervisor detaches, still without finalizing, and on its way out WIP-commits the
	// engine's uncommitted file onto the session's branch: the commit is there by the time the supervisor is gone.
	t.Run("released for a replacement on the heartbeat", func(t *testing.T) {
		r, in := newLinkEventsRig(t)
		pool := newSessionPool(2)
		s, base := superviseTurnInFlightInWorktree(t, r, in, pool)
		id := s.job.SessionID
		checkout := s.job.WT.Path

		supervisors, _ := pool.heartbeatSnapshot()
		// The released run is also cancelled (releaseLostRun writes cancel_requested_at), as the control plane answers it.
		resp := &HeartbeatResponse{LeaseLostSessionIDs: []string{id}, ReleasedSessionIDs: []string{id}, CancelSessionIDs: []string{id}}
		applyLeaseLoss(pool, supervisors, resp)
		if _, detaching := pool.detachingDone(id); !detaching {
			t.Fatal("the heartbeat's release should detach the session's supervisor")
		}
		// runloop.go cancels after the lease loss: a detaching supervisor takes the no-finalize path all the same.
		for _, cancelled := range resp.CancelSessionIDs {
			if snapshot, ok := supervisors[cancelled]; ok && snapshot.cancel != nil {
				snapshot.cancel()
			}
		}
		// The moment the supervisor is gone (pool.finish, after runInteractiveSession returned), the commit is there.
		var head string
		linkWaitFor(t, 30*time.Second, "the released supervisor to return", func() bool {
			if !supervisorGone(pool, id) {
				return false
			}
			head = mustGit(t, checkout, "rev-parse", "HEAD")
			return true
		})
		if head == base {
			t.Fatalf("by the time the released supervisor is gone its work should be committed; the branch is still at its base %s", base)
		}
		if !engineGone(t, s) {
			t.Error("the engine should have stopped before the released session's work was committed")
		}
		// One commit, on the session's branch, holding exactly the engine's uncommitted file, marked as Orbit's WIP save.
		if tip := mustGit(t, checkout, "rev-parse", "refs/heads/orbit/reap-reconnect"); tip != head {
			t.Errorf("the WIP commit %s should be the tip of the session's branch, which is at %s", head, tip)
		}
		if n := mustGit(t, checkout, "rev-list", "--count", base+".."+head); n != "1" {
			t.Errorf("the release should make one commit on the branch; %s..%s holds %s", base, head, n)
		}
		if files := mustGit(t, checkout, "diff", "--name-only", base, head); files != reapedTurnFile {
			t.Errorf("the WIP commit should hold the engine's uncommitted %s; it changes %q", reapedTurnFile, files)
		}
		msg := mustGit(t, checkout, "log", "-1", "--format=%B", head)
		if !strings.HasPrefix(msg, "WIP: ") || !strings.Contains(msg, orbitSavedTrailer+": "+orbitSavedReleased) {
			t.Errorf("the commit should read as Orbit's WIP save of a released session; its message is %q", msg)
		}
		if status := mustGit(t, checkout, "status", "--porcelain", "--untracked-files=all"); status != "" {
			t.Errorf("nothing should be left uncommitted in the released session's checkout; git status says %q", status)
		}
		// Still no finalize: the control plane already settled the session.
		assertNoFinalize(t, s)
	})

	// The link was down long enough that what the engine emitted spilled from memory to the spool, and the session was
	// reaped for good: no retry is armed, nothing will open it again. On the reconnect its batches are refused CONFLICT
	// "session is no longer open": the stream ends, the spool is deleted, and the engine's next event ends the session as
	// a lost lease.
	t.Run("a batch refused as no longer open, the session ended for good", func(t *testing.T) {
		o := reconnectRefused(t, "CONFLICT")

		// The final refusal deletes the session's spool, and what it held is never sent: nothing will store it.
		linkWaitFor(t, 30*time.Second, "the final refusal to delete the session's spool", func() bool { return len(spoolFiles(o.spool)) == 0 })
		if line := strings.Join(o.r.logs.all(), "\n"); !strings.Contains(line, "the control plane will store no more events of session "+o.id) ||
			!strings.Contains(line, "they are not sent") {
			t.Errorf("the stream should end as one the control plane stores no more of, its events not sent; the runner logged:\n%s", line)
		}
		o.engineEndsTheSession(t)
		if n := len(spoolFiles(o.spool)); n != 0 {
			t.Errorf("nothing of the session should be kept in the spool once it ended for good; %d segment(s) are", n)
		}
		assertWorkLeftUncommitted(t, o.s, o.base)
	})

	// The same outage, of a session reaped with a retry armed: the reconnected runner's batches are refused
	// SESSION_CLOSED_REVIVABLE (the control plane's answer to a runner that declares linkEventsRevivableV1). The stream
	// ends as it does for good, but what it held stays in the spool, and once the session is revived its next supervisor
	// sends the outage first and numbers its own events after it: every seq of the outage is stored once, with the event
	// the engine emitted at it.
	t.Run("a batch refused as closed but revivable, a retry armed", func(t *testing.T) {
		o := reconnectRefused(t, linkSessionRevivableCode)

		linkWaitFor(t, 30*time.Second, "the revivable refusal to end the stream", func() bool {
			return strings.Contains(strings.Join(o.r.logs.all(), "\n"), "the control plane will store no more events of session "+o.id)
		})
		// The spool keeps every event of the outage: seqs tail+1 through tail+outage, none of them stored.
		first, last := o.tail+1, o.tail+uint64(o.outage)
		assertSpoolHolds(t, o.spool, o.id, first, last)
		if line := strings.Join(o.r.logs.all(), "\n"); !strings.Contains(line, "kept in the spool for its next supervisor") {
			t.Errorf("the stream should say it kept the session's events for its next supervisor; the runner logged:\n%s", line)
		}
		if stored, _, _ := o.in.storedSeqs(o.id); len(stored) == 0 || stored[len(stored)-1] != o.tail {
			t.Fatalf("before the revive the control plane should hold seqs through %d, the turn before the outage; it holds %v", o.tail, stored)
		}

		// TODAY: the engine is still killed by the refusal (steps 3 and 4 keep it running); the spool outlives it.
		o.engineEndsTheSession(t)
		assertSpoolHolds(t, o.spool, o.id, first, last)
		assertWorkLeftUncommitted(t, o.s, o.base)

		// The revive: the retry re-sends, the session is open again, and this runner claims it with the control plane's
		// last seq, the one before the outage. Its new supervisor sends the spool first.
		o.in.mu.Lock()
		o.in.refuseBatch = nil
		o.in.mu.Unlock()
		superviseClaudeSessionOverLinkVia(t, o.r, o.pool, context.Background(), func(s *supervisedSession) {
			s.job.SessionID = o.id
			s.job.MaxSeq = int(o.tail)
		},
			fakeStep{Await: "user"},
			fakeStep{Emit: "replay_user"},
			fakeStep{Emit: "system_init"},
			fakeStep{Emit: "assistant", Text: "picked the widget up again"},
			fakeStep{Emit: "result", Text: "picked the widget up again"},
		)
		linkWaitFor(t, 30*time.Second, "the revived turn's end to be stored", func() bool {
			seqs, _, _ := o.in.storedSeqs(o.id)
			for _, seq := range seqs {
				if e := o.in.event(o.id, seq); e != nil && e.GetType() == evTurnEnd && e.GetTurnId() == "turn-1" && seq > last {
					return true
				}
			}
			return false
		})
		seqs, _, _ := o.in.storedSeqs(o.id)
		end := seqs[len(seqs)-1]
		// No hole and no tombstone: everything before, during and after the outage, each seq once.
		o.in.assertContiguous(t, o.id, 1, end)
		for seq := first; seq <= last; seq++ {
			want := fmt.Sprintf("event %d ", seq)
			if e := o.in.event(o.id, seq); e == nil || e.GetType() != evAssistant || !strings.Contains(string(e.GetPayloadJson()), want) {
				t.Fatalf("seq %d of the outage should hold the event the engine emitted at it (%q…); it holds %v", seq, want, e)
			}
		}
		// The revived supervisor numbered its own events after the outage, never over it.
		for seq := last + 1; seq <= end; seq++ {
			if e := o.in.event(o.id, seq); e != nil && strings.Contains(string(e.GetPayloadJson()), strings.Repeat("x", 64)) {
				t.Errorf("seq %d after the outage holds an event of the outage, not the revived supervisor's own", seq)
			}
		}
		for _, b := range o.in.batchesOf(o.id) {
			if b.result == "stored" && b.first <= last && b.last > last {
				t.Errorf("a batch stored the spool's events with the revived supervisor's own: %+v", b)
			}
		}
		if files := spoolFiles(o.spool); len(files) != 0 {
			t.Errorf("the spool still holds %v once the revived session stored it", files)
		}
	})
}

// refusedReconnect is a session whose turn is in flight, whose link was down long enough for its events to spill into
// the spool, and whose reconnected runner's batches the control plane refuses.
type refusedReconnect struct {
	r      *linkWorkRig
	in     *fakeIngest
	pool   *sessionPool
	s      *supervisedSession
	base   string
	id     string
	spool  string
	stream *linkEventStream
	// tail is the last seq stored before the outage, and outage how many events the engine emitted during it.
	tail   uint64
	outage int
}

// reconnectRefused supervises a turn in flight, takes the link down while outage's worth of events spill into the
// spool, and brings it back on a new connection on which every batch of the session is refused with code, not
// retryable, as the apiserver refuses a reaped session's (runner-api.controller.ts linkEvents).
func reconnectRefused(t *testing.T, code string) *refusedReconnect {
	t.Helper()
	r, in := newLinkEventsRig(t)
	pool := newSessionPool(2)
	s, base := superviseTurnInFlightInWorktree(t, r, in, pool)
	o := &refusedReconnect{r: r, in: in, pool: pool, s: s, base: base, id: s.job.SessionID, spool: r.m.events.spool.dir}

	o.stream = r.m.events.stream(o.id)
	if o.stream == nil {
		t.Fatal("the session has no event stream")
	}
	// Everything of the turn so far is stored, so the outage is exactly what follows.
	linkWaitFor(t, 20*time.Second, "the turn's events so far to be stored", func() bool { held, _ := o.stream.holding(); return held == 0 })

	// The outage: nothing is stored, and the session's events go past what memory holds into the spool.
	in.setDown(true)
	_, o.tail = o.stream.holding()
	const payload = 32 << 10
	o.outage = (linkSessionMemoryBytes / payload) + 64
	for i := 0; i < o.outage; i += 50 {
		if err := o.stream.submit(linkTestRunEvents(int(o.tail)+1+i, min(50, o.outage-i), payload)); err != nil {
			t.Fatal(err)
		}
	}
	linkWaitFor(t, 30*time.Second, "the outage's events to spill into the spool", func() bool { return len(spoolFiles(o.spool)) > 0 })

	// The reconnect: a new connection, on which every batch of the session is refused.
	conns := r.g.open()
	welcomed := len(r.g.welcomed())
	in.mu.Lock()
	in.down = false
	in.refuseBatch = func(eb *linkpb.EventBatch) *linkpb.Failure {
		if decodeSessionID(eb.GetSessionId()) != decodeSessionID(o.id) {
			return nil
		}
		return &linkpb.Failure{Code: code, Message: "the ingest route answered 409"}
	}
	in.mu.Unlock()
	for _, c := range conns {
		c.drop()
	}
	r.g.waitWelcomed(t, welcomed+1)
	return o
}

// engineEndsTheSession has the engine, which kept working through the outage, emit again: TODAY the ended stream refuses
// it as a lost lease, which ends the session, and the engine is killed mid-turn (steps 3 and 4 keep it running).
func (o *refusedReconnect) engineEndsTheSession(t *testing.T) {
	t.Helper()
	if err := o.stream.submit(linkTestRunEvents(int(o.tail)+o.outage+1, 1, 10)); !isLeaseOwnershipError(err) {
		t.Errorf("the ended stream should refuse what it is handed as a lost lease, got %v", err)
	}
	o.s.fake.Release("after-outage")
	linkWaitFor(t, 30*time.Second, "TODAY: the engine to be killed after the refusal", func() bool { return engineGone(t, o.s) })
	linkWaitFor(t, 30*time.Second, "TODAY: the supervisor to return after the refusal", func() bool { return supervisorGone(o.pool, o.id) })
}

// assertSpoolHolds checks that the session's spool holds exactly its events first through last.
func assertSpoolHolds(t *testing.T, dir, sessionID string, first, last uint64) {
	t.Helper()
	sessionDir := filepath.Join(dir, spoolNamePart(decodeSessionID(sessionID)))
	files, err := os.ReadDir(sessionDir)
	if err != nil {
		t.Fatalf("the session's spool is gone: %v", err)
	}
	n, gotFirst, gotLast := linkSpoolDirEvents(sessionDir, files)
	if want := int(last - first + 1); n != want || gotFirst != first || gotLast != last {
		t.Fatalf("the session's spool holds %d events, seqs %d to %d; want the outage's %d, seqs %d to %d", n, gotFirst, gotLast, want, first, last)
	}
}

// assertNoFinalize checks that the supervisor never asked the control plane to finalize the session.
func assertNoFinalize(t *testing.T, s *supervisedSession) {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, p := range s.paths {
		if strings.HasSuffix(p, "/finalize") {
			t.Errorf("a detached supervisor must not finalize the session, but it sent %s", p)
		}
	}
}
