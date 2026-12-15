package main

import (
	"strings"
	"testing"
)

// TestPrepareCandidateDeletesRetiredHoldingRefs: a PREPARE_CANDIDATE deletes the holding refs its
// command names as retired (a candidate superseded by a policy re-gate), answers which are gone, and
// touches nothing else — not a LANDED or live candidate's ref, not a task holding ref, not its own ref.
// A second run deletes nothing more and still answers the retired ref as gone.
func TestPrepareCandidateDeletesRetiredHoldingRefs(t *testing.T) {
	t.Parallel()
	r := newIntegrationRepo(t)

	r.checkoutNew("orbit/task/t1", "main")
	r.write("t1.txt", "task 1\n")
	r.commit("task 1")
	t1Sha := r.rev("HEAD")
	r.push("orbit/task/t1")
	r.checkout("main")

	const (
		superseded = "refs/heads/orbit/candidate/cand-superseded"
		landed     = "refs/heads/orbit/candidate/cand-landed"
		live       = "refs/heads/orbit/candidate/cand-live"
		neverMade  = "refs/heads/orbit/candidate/cand-conflicted"
		taskRef    = "refs/heads/orbit/task/t1"
	)
	prepare := func(id string, retired []string) integrationResult {
		t.Helper()
		return runIntegrationJob(IntegrationJobCommand{
			JobID:           "job-prep-" + id,
			Kind:            "PREPARE_CANDIDATE",
			ClaimGeneration: "1",
			LeaseOwner:      "lease-1",
			WorkDir:         r.work,
			RemoteName:      "origin",
			RefAuthority:    "REMOTE",
			UpstreamRef:     "refs/heads/main",
			TargetRef:       "refs/heads/main",
			CandidateID:     id,
			CandidateRef:    "refs/heads/orbit/candidate/" + id,
			CandidateSourceCommits: []IntegrationCandidateSourceCommit{
				{TaskID: "task-1", Sha: t1Sha, Ref: taskRef},
			},
			RetiredCandidateRefs: retired,
			scratchRoot:          t.TempDir(),
		}, silent)
	}
	// Three prepared candidates, each holding its ref on the remote.
	for _, id := range []string{"cand-superseded", "cand-landed", "cand-live"} {
		if res := prepare(id, nil); res.State != "READY" {
			t.Fatalf("prepare %s = %s %s %v", id, res.State, res.ErrorCode, res.ErrorDetail)
		}
	}
	held := map[string]string{}
	for _, ref := range []string{superseded, landed, live, taskRef} {
		if held[ref] = r.originRev(ref); held[ref] == "" {
			t.Fatalf("fixture: %s missing on origin", ref)
		}
	}

	// The re-gate's replacement prepares; its command names the superseded ref, one never pushed, and
	// (defensively) its own ref and a task holding ref, which the runner must refuse to delete.
	own := "refs/heads/orbit/candidate/cand-replacement"
	first := prepare("cand-replacement", []string{superseded, neverMade, own, taskRef, superseded})
	if first.State != "READY" {
		t.Fatalf("replacement prepare = %s %s %v", first.State, first.ErrorCode, first.ErrorDetail)
	}
	if got := strings.Join(first.RetiredCandidateRefsDeleted, ","); got != superseded+","+neverMade {
		t.Fatalf("first run deleted %q, want the superseded ref and the absent one", got)
	}
	if got := r.originRev(superseded); got != "" {
		t.Fatalf("superseded holding ref still on origin at %s", got)
	}
	for _, ref := range []string{landed, live, taskRef} {
		if got := r.originRev(ref); got != held[ref] {
			t.Fatalf("%s = %q after the cleanup, want it untouched at %s", ref, got, held[ref])
		}
	}
	if got := r.originRev(own); got != first.TestedSha {
		t.Fatalf("own holding ref = %q, want %s", got, first.TestedSha)
	}

	// Second run: nothing more is removed.
	second := prepare("cand-replacement-2", []string{superseded, neverMade})
	if second.State != "READY" {
		t.Fatalf("second prepare = %s %s %v", second.State, second.ErrorCode, second.ErrorDetail)
	}
	if got := strings.Join(second.RetiredCandidateRefsDeleted, ","); got != superseded+","+neverMade {
		t.Fatalf("second run answered %q, want both still gone", got)
	}
	for _, ref := range []string{landed, live, taskRef} {
		if got := r.originRev(ref); got != held[ref] {
			t.Fatalf("%s = %q after the second run, want it untouched at %s", ref, got, held[ref])
		}
	}
	if got := r.originRev(own); got != first.TestedSha {
		t.Fatalf("own ref of the first replacement = %q after the second run, want %s", got, first.TestedSha)
	}
}

// TestPrepareCandidateRetiresRefsEvenOnConflict: the deletion does not depend on the prepare's own outcome.
func TestPrepareCandidateRetiresRefsEvenOnConflict(t *testing.T) {
	t.Parallel()
	r := newIntegrationRepo(t)
	r.checkoutNew("orbit/task/t1", "main")
	r.write("README.md", "task 1 change\n")
	r.commit("task 1 readme")
	t1Sha := r.rev("HEAD")
	r.push("orbit/task/t1")
	r.checkoutNew("orbit/task/t2", "main")
	r.write("README.md", "task 2 conflicting change\n")
	r.commit("task 2 readme")
	t2Sha := r.rev("HEAD")
	r.push("orbit/task/t2")
	r.checkoutNew("orbit/candidate/cand-old", "main")
	r.push("orbit/candidate/cand-old")
	r.checkout("main")
	const old = "refs/heads/orbit/candidate/cand-old"

	res := runIntegrationJob(IntegrationJobCommand{
		JobID: "job-prep-conflict", Kind: "PREPARE_CANDIDATE", ClaimGeneration: "1", LeaseOwner: "lease-1",
		WorkDir: r.work, RemoteName: "origin", RefAuthority: "REMOTE",
		UpstreamRef: "refs/heads/main", TargetRef: "refs/heads/main",
		CandidateID: "cand-new", CandidateRef: "refs/heads/orbit/candidate/cand-new",
		CandidateSourceCommits: []IntegrationCandidateSourceCommit{
			{TaskID: "task-1", Sha: t1Sha, Ref: "refs/heads/orbit/task/t1"},
			{TaskID: "task-2", Sha: t2Sha, Ref: "refs/heads/orbit/task/t2"},
		},
		RetiredCandidateRefs: []string{old},
		scratchRoot:          t.TempDir(),
	}, silent)
	if res.State != "CONFLICT" {
		t.Fatalf("state = %s, want CONFLICT", res.State)
	}
	if len(res.RetiredCandidateRefsDeleted) != 1 || res.RetiredCandidateRefsDeleted[0] != old {
		t.Fatalf("deleted = %v, want [%s]", res.RetiredCandidateRefsDeleted, old)
	}
	if got := r.originRev(old); got != "" {
		t.Fatalf("%s still on origin at %s", old, got)
	}
}
