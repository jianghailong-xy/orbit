//go:build windows

package main

import "testing"

// On Windows dsh's shell tool is pwsh, and a session's linked worktree keeps its index and refs in the main
// repository's .git, outside the workspace: Auto allows the escalated commit as it allows bash's elsewhere, and
// still leaves to a person what it leaves there.
func TestDshAutoRoutineEscalationReadsPwshOnWindows(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	workspace, err := dshCanonicalDir(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	escalation := func(tool, command string) dshPermissionAsk {
		return dshPermissionAsk{Name: tool, Input: map[string]interface{}{"command": command, "description": "probe",
			"sandbox_permissions": "danger-full-access", "justification": "probe"}}
	}
	for _, tc := range []struct {
		name, command string
		want          bool
	}{
		// The escalated command of the walk on the Windows VM (2026-12-03), as dsh sent it.
		{name: "commit", command: `git add t83-walk-dsh.txt; git commit -m "t83 walk: DeepSeek Harness writes line 1"`, want: true},
		{name: "status", command: "git status --short", want: true},
		{name: "push", command: "git push origin HEAD", want: false},
		{name: "recursive delete", command: "Remove-Item -Recurse -Force build; git status", want: false},
		{name: "another checkout", command: `git -C C:\Users\Public commit -am x`, want: false},
		{name: "write into the profile", command: `git commit -am x; Copy-Item out.txt $env:USERPROFILE\out.txt`, want: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := dshAutoRoutineEscalation(escalation("pwsh", tc.command), workspace); got != tc.want {
				t.Fatalf("dshAutoRoutineEscalation(pwsh %q) = %v, want %v", tc.command, got, tc.want)
			}
		})
	}
	if !dshAutoRoutineEscalation(escalation("bash", "git status --short"), workspace) {
		t.Fatal("bash stays a shell tool on Windows")
	}
	if dshAutoRoutineEscalation(escalation("write", "git status --short"), workspace) {
		t.Fatal("only a shell tool's command is judged")
	}
}
