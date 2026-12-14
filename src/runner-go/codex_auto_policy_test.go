package main

import (
	"path/filepath"
	"reflect"
	"testing"
)

// TestCodexSandboxPolicy: Auto is the one mode with a workspaceWrite sandbox, and its writable
// roots are the two session directories, the linked worktree's shared .git metadata and the
// runner-owned cache root the session's Go and npm caches live in. Every other mode stays
// dangerFullAccess and states no roots at all.
func TestCodexSandboxPolicy(t *testing.T) {
	home := t.TempDir()
	t.Setenv("ORBIT_HOME", home)
	cacheRoot := filepath.Join(home, "caches")
	worktree := &ClaimedSession{WT: &Worktree{RepoDir: "/repo-root"}}
	for _, tc := range []struct {
		name, mode string
		job        *ClaimedSession
		wantType   string
		wantRoots  []string
	}{
		{
			name: "auto with a linked worktree", mode: "auto", job: worktree, wantType: "workspaceWrite",
			wantRoots: []string{"/repo", "/tmp/uploads", "/repo-root/.git", cacheRoot},
		},
		{
			name: "auto without a worktree", mode: "auto", wantType: "workspaceWrite",
			wantRoots: []string{"/repo", "/tmp/uploads", cacheRoot},
		},
		{name: "default", mode: "default", wantType: "dangerFullAccess"},
		{name: "plan", mode: "plan", wantType: "dangerFullAccess"},
		{name: "dontAsk", mode: "dontAsk", wantType: "dangerFullAccess"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			policy := codexSandboxPolicy(tc.mode, tc.job, "/repo", "/tmp/uploads")
			if policy["type"] != tc.wantType {
				t.Fatalf("type = %v, want %s", policy["type"], tc.wantType)
			}
			if tc.wantType != "workspaceWrite" {
				if len(policy) != 1 {
					t.Fatalf("policy = %#v, want only its type outside Auto", policy)
				}
				return
			}
			if policy["networkAccess"] != false || len(policy) != 3 {
				t.Fatalf("policy = %#v, want workspaceWrite with network disabled and roots", policy)
			}
			if roots, _ := policy["writableRoots"].([]string); !reflect.DeepEqual(roots, tc.wantRoots) {
				t.Fatalf("writableRoots = %#v, want %#v", policy["writableRoots"], tc.wantRoots)
			}
			// The same roots are what a turn states, so Codex's own path checks agree with the
			// sandbox it enforces.
			if roots := codexRuntimeWorkspaceRoots(tc.mode, tc.job, "/repo", "/tmp/uploads"); !reflect.DeepEqual(roots, tc.wantRoots) {
				t.Fatalf("runtimeWorkspaceRoots = %#v, want %#v", roots, tc.wantRoots)
			}
		})
	}
}

func TestCodexAutoPolicyGitSubcommandsAndEnvOverrides(t *testing.T) {
	root := t.TempDir()
	work := filepath.Join(root, "work")
	uploads := filepath.Join(root, "uploads")
	outside := filepath.Join(root, "outside")
	workSlash := filepath.ToSlash(work)
	outsideSlash := filepath.ToSlash(outside)
	auto := codexAutoApprovalContextFor(work, uploads)

	for _, tc := range []struct {
		name    string
		command string
		want    bool
	}{
		// Safe local git subcommands whose flags (-C context lines, --git-dir queries) appear after the subcommand.
		{name: "git show refspec", command: "git show origin/main:src/runner-go/dsh_permissions.go", want: true},
		{name: "git log oneline", command: "git log --oneline -n 5", want: true},
		{name: "git diff -C rename detection", command: "git diff -C", want: true},
		{name: "git show --stat -C", command: "git show --stat -C", want: true},
		{name: "git rev-parse --git-dir", command: "git rev-parse --git-dir", want: true},
		{name: "git grep -C context", command: `git grep -n -C 20 "pattern" origin/main -- src/`, want: true},
		{name: "subshell workspace git -C", command: "(git -C " + workSlash + " status)", want: true},
		{name: "subshell in-workspace vitest", command: "(cd src/web && npx vitest run src/App.test.tsx)", want: true},
		{name: "benign env assignment", command: "NODE_ENV=test npm test", want: true},
		{name: "gocache env assignment", command: "GOCACHE=/tmp/go-build go test ./...", want: true},

		// Unsafe git options, high-impact verbs, inline interpreters, network/priv tools, and env-var code injection.
		{name: "git -C outside workspace", command: "git -C " + outsideSlash + " status", want: false},
		{name: "git -c before outside -C", command: "git -c color.ui=never -C " + outsideSlash + " status", want: false},
		{name: "git unknown global option before outside -C", command: "git --unknown arg -C " + outsideSlash + " status", want: false},
		{name: "dangling git -C", command: "git -C", want: false},
		{name: "git push", command: "git push origin main", want: false},
		{name: "git fetch", command: "git fetch origin", want: false},
		{name: "git pull", command: "git pull", want: false},
		{name: "git reset --hard", command: "git reset --hard HEAD", want: false},
		{name: "git clean", command: "git clean -fd", want: false},
		{name: "git worktree add", command: "git worktree add ../wt", want: false},
		{name: "LD_PRELOAD override", command: "LD_PRELOAD=./evil.so ls", want: false},
		{name: "subshell LD_PRELOAD override", command: "(cd src/web && LD_PRELOAD=./evil.so npm test)", want: false},
		{name: "LD_PRELOAD append override", command: "LD_PRELOAD+=./evil.so ls", want: false},
		{name: "LD_LIBRARY_PATH override", command: "LD_LIBRARY_PATH=. ./app", want: false},
		{name: "DYLD_INSERT_LIBRARIES override", command: "DYLD_INSERT_LIBRARIES=./a.dylib ls", want: false},
		{name: "BASH_ENV override", command: "BASH_ENV=./hook.sh bash -c true", want: false},
		{name: "ENV override", command: "ENV=./hook.sh sh -c true", want: false},
		{name: "GIT_SSH_COMMAND override", command: "GIT_SSH_COMMAND='ssh -i k' git status", want: false},
		{name: "python3 -c inline code", command: "python3 -c 'print(1)'", want: false},
		{name: "node -e inline code", command: "node -e 'console.log(1)'", want: false},
		{name: "remote curl", command: "curl https://example.com", want: false},
		{name: "ssh", command: "ssh host ls", want: false},
		{name: "sudo", command: "sudo ls", want: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			allowed, decided := codexAutoApproval(codexApprovalRequest{}, map[string]interface{}{
				"command": tc.command,
				"cwd":     work,
			}, auto)
			if allowed != tc.want || decided != tc.want {
				t.Fatalf("codexAutoApproval(%q) = (%v, %v), want (%v, %v)", tc.command, allowed, decided, tc.want, tc.want)
			}
		})
	}
}
