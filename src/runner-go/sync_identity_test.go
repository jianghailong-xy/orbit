package main

import (
	"path/filepath"
	"testing"
)

// A machine whose git config names the owner, globally and in the repository: Orbit's own
// cross-machine sync commits must still carry Orbit <orbit@local> as author and committer.
func setMachineGitIdentity(t *testing.T) {
	t.Helper()
	global := filepath.Join(t.TempDir(), "gitconfig")
	writeTestFile(t, global, "[user]\n\tname = Private User\n\temail = private@example.com\n")
	t.Setenv("GIT_CONFIG_GLOBAL", global)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
}

const orbitSyncIdentity = "Orbit <orbit@local> Orbit <orbit@local>"

func TestParentSyncCheckpointUsesOrbitIdentity(t *testing.T) {
	setMachineGitIdentity(t)
	dir := initSyncVetTestRepo(t) // also names a user in the repository's own config
	remote := t.TempDir()
	mustRun(t, remote, "git", "init", "--bare")
	mustRun(t, dir, "git", "remote", "add", "origin", remote)
	before := mustGit(t, dir, "rev-parse", "HEAD")
	writeTestFile(t, filepath.Join(dir, "work.txt"), "uncommitted work")
	p := parentSync{ref: "refs/orbit/sync/session/run", machine: "mac"}
	if err := p.checkpoint(dir, "build"); err != nil {
		t.Fatal(err)
	}
	if p.base == before {
		t.Fatal("no checkpoint commit")
	}
	if got := mustGit(t, dir, "log", "-1", "--format=%an <%ae> %cn <%ce>", p.base); got != orbitSyncIdentity {
		t.Fatalf("checkpoint identity %q, want %q", got, orbitSyncIdentity)
	}
}

func TestSyncRemoteSubagentChangesUsesOrbitIdentity(t *testing.T) {
	setMachineGitIdentity(t)
	workDir := initSyncVetTestRepo(t) // also names a user in the repository's own config
	remote := t.TempDir()
	mustRun(t, remote, "git", "init", "--bare")
	mustRun(t, workDir, "git", "remote", "add", "origin", remote)
	base := mustGit(t, workDir, "rev-parse", "HEAD")
	ref := "refs/orbit/sync/session/run"
	mustRun(t, workDir, "git", "push", "origin", base+":"+ref)
	tree := filepath.Join(t.TempDir(), "tree")
	mustGit(t, workDir, "worktree", "add", "--detach", tree, base)
	writeTestFile(t, filepath.Join(tree, "result.txt"), "target edits")
	claim := remoteSubagentClaim{SyncRef: ref, SyncBaseSHA: base, SessionID: "session"}
	sha, _, err := syncRemoteSubagentChanges(tree, workDir, claim)
	if err != nil {
		t.Fatal(err)
	}
	if sha == "" || sha == base {
		t.Fatalf("write-back sha %q, base %q", sha, base)
	}
	if got := mustGit(t, workDir, "log", "-1", "--format=%an <%ae> %cn <%ce>", sha); got != orbitSyncIdentity {
		t.Fatalf("write-back identity %q, want %q", got, orbitSyncIdentity)
	}
	if got := mustGit(t, remote, "rev-parse", ref); got != sha {
		t.Fatalf("sync ref at %q, want %q", got, sha)
	}
}
