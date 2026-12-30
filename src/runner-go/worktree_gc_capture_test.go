package main

import (
	"os"
	"path/filepath"
	"testing"
)

// candidateDetachedCheckout builds a retired read-only CANDIDATE_COMMIT worktree:
// detached at a pin that lived only on a candidate holding ref, with that pin
// recorded in refs/orbit-base/<session>. The holding ref is then deleted, as
// candidate settlement does, so HEAD is no longer reachable from a named ref.
func candidateDetachedCheckout(t *testing.T, session string) (*gcFixture, string, string) {
	t.Helper()
	f := newGCFixture(t)
	holding := "refs/remotes/origin/orbit/candidate/" + session
	mustGit(t, f.repo, "checkout", "-q", "-b", "tmp-candidate-"+session)
	commitFile(t, f.repo, "candidate.txt", "candidate work\n", "candidate commit")
	pin := mustGit(t, f.repo, "rev-parse", "HEAD")
	mustGit(t, f.repo, "checkout", "-q", "main")
	mustGit(t, f.repo, "branch", "-D", "tmp-candidate-"+session)
	mustGit(t, f.repo, "update-ref", holding, pin)

	path := filepath.Join(worktreesDir(), session)
	mustGit(t, f.repo, "worktree", "add", "-q", "--detach", path, pin)
	mustGit(t, f.repo, "update-ref", baseRefName(session), pin)
	mustGit(t, f.repo, "update-ref", "-d", holding)

	if named, err := detachedHeadHasNamedRef(path, pin); err != nil {
		t.Fatalf("checking named refs: %v", err)
	} else if named {
		t.Fatal("the candidate pin is still reachable from a named ref; the test would not exercise the retired-ref path")
	}
	if status := mustGit(t, path, "status", "--porcelain"); status != "" {
		t.Fatalf("candidate checkout must start clean, got %q", status)
	}
	return f, path, pin
}

func TestRetiredCandidateCommitCheckoutIsReclaimedAfterHoldingRefDeleted(t *testing.T) {
	session := "sess-cand-retired"
	f, path, pin := candidateDetachedCheckout(t, session)
	wt := &Worktree{Path: path, RepoDir: f.repo, Session: session}

	if !checkoutHeadIsCaptured(wt) {
		t.Fatal("a clean detached CANDIDATE_COMMIT checkout whose HEAD equals refs/orbit-base/<session> must count as captured")
	}

	gcWorktrees(f.transport, poolSupervising(), diskUnderTheFloor())

	requireCheckoutReclaimed(t, path, "retired CANDIDATE_COMMIT checkout after its holding ref was deleted")
	if _, err := git(f.repo, "cat-file", "-e", pin+"^{commit}"); err != nil {
		t.Fatalf("the candidate commit itself must remain in the object store: %v", err)
	}
}

func TestDetachedCheckoutAheadOfSessionBaseIsKept(t *testing.T) {
	session := "sess-cand-ahead"
	f, path, pin := candidateDetachedCheckout(t, session)
	commitFile(t, path, "extra.txt", "new work on detached HEAD\n", "commit past the pin")
	head := mustGit(t, path, "rev-parse", "HEAD")
	if head == pin {
		t.Fatal("the extra commit did not move HEAD")
	}
	if named, err := detachedHeadHasNamedRef(path, head); err != nil {
		t.Fatalf("checking named refs: %v", err)
	} else if named {
		t.Fatal("the extra commit must not be on a named ref")
	}

	wt := &Worktree{Path: path, RepoDir: f.repo, Session: session}
	if checkoutHeadIsCaptured(wt) {
		t.Fatal("a detached checkout with a commit past refs/orbit-base/<session> and no named ref must stay protected")
	}

	gcWorktrees(f.transport, poolSupervising(), diskUnderTheFloor())

	requireCheckoutOnDisk(t, path, "detached checkout with a commit past the session base")
	if got := mustGit(t, path, "rev-parse", "HEAD"); got != head {
		t.Fatalf("kept checkout HEAD = %s, want %s", got, head)
	}
}

func nothingToLoseCheckout(t *testing.T, session string) (string, string) {
	t.Helper()
	f := newGCFixture(t)
	path := f.checkout(t, session)
	branch := "orbit/" + session
	return path, branch
}

func ignoreAndWrite(t *testing.T, path, pattern, rel, content string, dir bool) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(path, ".gitignore"), []byte(pattern+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit(t, path, "add", ".gitignore")
	mustGit(t, path, "commit", "-m", "ignore "+pattern)
	target := filepath.Join(path, rel)
	if dir {
		if err := os.MkdirAll(target, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(target, "artifact"), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	} else {
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(target, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if status := mustGit(t, path, "status", "--porcelain"); status != "" {
		t.Fatalf("ignored output must leave git status clean, got %q", status)
	}
}

func TestCheckoutHasNothingToLoseAcceptsRoutineBuildOutputs(t *testing.T) {
	cases := []struct {
		name    string
		pattern string
		rel     string
		dir     bool
	}{
		{name: "xcodeproj", pattern: "*.xcodeproj/", rel: "src/ios/Orbit.xcodeproj", dir: true},
		{name: "swiftpm", pattern: ".swiftpm/", rel: ".swiftpm", dir: true},
		{name: "DerivedData", pattern: "DerivedData/", rel: "DerivedData", dir: true},
		{name: "dist-bin", pattern: "dist-bin/", rel: "dist-bin", dir: true},
		{name: "kotlin", pattern: ".kotlin", rel: ".kotlin", dir: true},
		{name: "gradle-user-home", pattern: ".gradle-user-home/", rel: ".gradle-user-home", dir: true},
		{name: "tsbuildinfo", pattern: "*.tsbuildinfo", rel: "tsconfig.tsbuildinfo", dir: false},
		{name: "orbit-uploads", pattern: "orbit-uploads/", rel: "orbit-uploads", dir: true},
		{name: "DS_Store", pattern: ".DS_Store", rel: ".DS_Store", dir: false},
		{name: "runner-go-orbit", pattern: "/src/runner-go/orbit", rel: "src/runner-go/orbit", dir: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			path, branch := nothingToLoseCheckout(t, "sess-"+tc.name)
			ignoreAndWrite(t, path, tc.pattern, tc.rel, "generated\n", tc.dir)
			if !checkoutHasNothingToLose(path, branch, false, true) {
				status := mustGit(t, path, "status", "--porcelain", "--ignored=matching", "--untracked-files=normal")
				t.Fatalf("checkout holding %s should have nothing to lose; status:\n%s", tc.rel, status)
			}
		})
	}
}

func TestCheckoutHasNothingToLoseStillProtectsUnknownIgnoredFiles(t *testing.T) {
	path, branch := nothingToLoseCheckout(t, "sess-notes")
	ignoreAndWrite(t, path, "notes.local\n", "notes.local", "keep me\n", false)
	if checkoutHasNothingToLose(path, branch, false, true) {
		t.Fatal("an unknown ignored file such as notes.local must keep the checkout")
	}

	envPath, envBranch := nothingToLoseCheckout(t, "sess-env")
	ignoreAndWrite(t, envPath, ".env\n", ".env", "SECRET=only here\n", false)
	if checkoutHasNothingToLose(envPath, envBranch, false, true) {
		t.Fatal("an ignored .env must keep the checkout")
	}

	// A binary named orbit anywhere but src/runner-go/orbit is not the runner build output.
	otherPath, otherBranch := nothingToLoseCheckout(t, "sess-orbit-elsewhere")
	ignoreAndWrite(t, otherPath, "orbit\n", "orbit", "not the runner binary\n", false)
	if checkoutHasNothingToLose(otherPath, otherBranch, false, true) {
		t.Fatal("an ignored file named orbit outside src/runner-go must keep the checkout")
	}
}

func TestCheckoutIgnoredEntryIsDisposableMatchesAllowlist(t *testing.T) {
	allowed := []string{
		"src/ios/Orbit.xcodeproj/",
		".swiftpm/",
		"DerivedData/",
		"dist-bin/",
		".kotlin/",
		".gradle-user-home/",
		"tsconfig.tsbuildinfo",
		"pkg/foo.tsbuildinfo",
		"orbit-uploads/",
		".DS_Store",
		"src/web/.DS_Store",
		"src/runner-go/orbit",
	}
	for _, entry := range allowed {
		if !checkoutIgnoredEntryIsDisposable(entry) {
			t.Errorf("%q should be disposable build output", entry)
		}
	}
	for _, entry := range []string{"notes.local", ".env", "orbit", "src/web/orbit", "custom.dump"} {
		if checkoutIgnoredEntryIsDisposable(entry) {
			t.Errorf("%q must not be treated as disposable", entry)
		}
	}
}
