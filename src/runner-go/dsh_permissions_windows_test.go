//go:build windows

package main

import "testing"

// On Windows dsh's shell tool is pwsh. Auto allows its asks as it allows bash's elsewhere, whatever the command; Default
// still puts them on a card. Auto's routine classifier, which Pi reads, still reads a PowerShell line as it does a
// bash one: a commit in the workspace is routine, and a push is not.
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
			if got := dshEscalatedCommandRoutine(escalation("pwsh", tc.command), workspace); got != tc.want {
				t.Fatalf("routine(pwsh %q) = %v, want %v", tc.command, got, tc.want)
			}
		})
	}
	if !dshShellTool("pwsh") || !dshShellTool("bash") || dshShellTool("write") {
		t.Fatal("pwsh and bash are dsh's shell tools on Windows, and write is not")
	}
	push := escalation("pwsh", "git push origin HEAD")
	push.TurnID, push.ToolCallID = "t1", "call-push"
	for _, mode := range []string{"auto", "default"} {
		policy, err := dshPermissionPolicyFor(mode)
		if err != nil {
			t.Fatal(err)
		}
		p, b := newDshBridgeProbe(policy)
		p.calls["call-push"] = push
		b.workspace = workspace
		b.begin()
		b.request("perm-1", dshPermissionParams("call-push"))
		if mode == "auto" {
			if replies := p.waitReplies(t, 1); outcomeOf(replies[0]) != dshAllowOnce || len(p.asked) != 0 {
				t.Fatalf("Auto must allow a pwsh push without a card: %+v", replies)
			}
			continue
		}
		if asked := <-p.asked; asked.ToolCallID != "call-push" {
			t.Fatalf("Default must put a pwsh push on a card: %+v", asked)
		}
		p.answer <- dshRejectOnce
		p.waitReplies(t, 1)
		b.wait()
	}
}
