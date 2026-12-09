package main

import (
	"reflect"
	"slices"
	"testing"
)

// onCloud makes this runner an Orbit Cloud runner, or not, for one test.
func onCloud(t *testing.T, cloud bool) {
	t.Helper()
	prev := codexOnCloud
	codexOnCloud = func() bool { return cloud }
	t.Cleanup(func() { codexOnCloud = prev })
}

func autoJob() *ClaimedSession {
	return &ClaimedSession{SessionID: "019fcbf3-0fa8-7f83-9302-46b25389cb16", Agent: AgentExecConfig{PermissionMode: "auto"}}
}

// On Orbit Cloud the Pod is the sandbox: Auto asks for danger-full-access on thread/start and turn/start,
// keeps Auto's approval policy and reviewer, and app-server starts with danger-full-access as its default so
// Codex does not look for bubblewrap.
func TestCodexAutoOnCloudRunsInThePodSandbox(t *testing.T) {
	onCloud(t, true)
	job := autoJob()

	thread := codexThreadParams(job, "/repo", "/up")
	if thread["sandbox"] != "danger-full-access" {
		t.Errorf("thread/start sandbox = %v, want danger-full-access", thread["sandbox"])
	}
	if thread["approvalPolicy"] != "on-request" || thread["approvalsReviewer"] != "auto_review" {
		t.Errorf("thread/start approval = %v / %v, want Auto's on-request / auto_review", thread["approvalPolicy"], thread["approvalsReviewer"])
	}
	turn := codexTurnParams("thread-1", job, "/repo", "/up", "turn-1", "work", nil, codexTurnContextOptions{})
	if got := turn["sandboxPolicy"]; !reflect.DeepEqual(got, map[string]interface{}{"type": "dangerFullAccess"}) {
		t.Errorf("turn/start sandboxPolicy = %#v, want dangerFullAccess", got)
	}
	if turn["approvalPolicy"] != "on-request" || turn["approvalsReviewer"] != "auto_review" {
		t.Errorf("turn/start approval = %v / %v, want Auto's on-request / auto_review", turn["approvalPolicy"], turn["approvalsReviewer"])
	}
	args := codexAppServerCommandArgs(job, "/state", "")
	if i := slices.Index(args, `sandbox_mode="danger-full-access"`); i < 1 || args[i-1] != "-c" {
		t.Errorf("app-server args = %q, want -c sandbox_mode=\"danger-full-access\"", args)
	}
}

// A self-registered runner keeps Codex's own sandbox: workspace-write, and no sandbox default on app-server.
func TestCodexAutoOffCloudKeepsWorkspaceWrite(t *testing.T) {
	onCloud(t, false)
	job := autoJob()
	if got := codexThreadParams(job, "/repo", "/up")["sandbox"]; got != "workspace-write" {
		t.Errorf("thread/start sandbox = %v, want workspace-write", got)
	}
	turn := codexTurnParams("thread-1", job, "/repo", "/up", "turn-1", "work", nil, codexTurnContextOptions{})
	if policy, _ := turn["sandboxPolicy"].(map[string]interface{}); policy["type"] != "workspaceWrite" {
		t.Errorf("turn/start sandboxPolicy = %#v, want workspaceWrite", turn["sandboxPolicy"])
	}
	for _, arg := range codexAppServerCommandArgs(job, "/state", "") {
		if arg == `sandbox_mode="danger-full-access"` {
			t.Errorf("a self-registered runner's app-server got %s", arg)
		}
	}
}

// On Orbit Cloud a read-only run (a read-only SubAgent, a scheduled CHECK_ONLY check) runs in the Pod's
// sandbox too, rather than in a read-only sandbox that cannot start; its approval policy is unchanged.
func TestCodexReadonlyRunsOnCloudRunInThePodSandbox(t *testing.T) {
	for _, job := range []*ClaimedSession{
		{readonlySubagent: true, Agent: AgentExecConfig{PermissionMode: "auto"}},
		{Agent: AgentExecConfig{PermissionMode: "plan", ScheduledCheckOnly: true}},
	} {
		onCloud(t, false)
		if got := codexThreadParams(job, "/repo", "/up")["sandbox"]; got != "read-only" {
			t.Errorf("off Cloud: thread/start sandbox = %v, want read-only", got)
		}
		wantApproval := codexThreadParams(job, "/repo", "/up")["approvalPolicy"]
		onCloud(t, true)
		thread := codexThreadParams(job, "/repo", "/up")
		if thread["sandbox"] != "danger-full-access" {
			t.Errorf("on Cloud: thread/start sandbox = %v, want danger-full-access", thread["sandbox"])
		}
		if thread["approvalPolicy"] != wantApproval {
			t.Errorf("on Cloud: approvalPolicy = %v, want %v as off Cloud", thread["approvalPolicy"], wantApproval)
		}
		turn := codexTurnParams("thread-1", job, "/repo", "/up", "turn-1", "work", nil, codexTurnContextOptions{})
		if got := turn["sandboxPolicy"]; !reflect.DeepEqual(got, map[string]interface{}{"type": "dangerFullAccess"}) {
			t.Errorf("on Cloud: turn/start sandboxPolicy = %#v, want dangerFullAccess", got)
		}
	}
}

// On Orbit Cloud every other mode asks for the sandbox it asks for anywhere else.
func TestCodexCloudSandboxOffOnlyChangesAutoAndReadonly(t *testing.T) {
	for _, mode := range []string{"default", "acceptEdits", "plan", "dontAsk", "bypassPermissions"} {
		onCloud(t, false)
		wantMode, wantPolicy := codexThreadSandboxMode(mode), codexSandboxPolicy(mode, nil, "/repo", "/up")
		onCloud(t, true)
		if got := codexThreadSandboxMode(mode); got != wantMode {
			t.Errorf("%s: sandbox %q, want %q", mode, got, wantMode)
		}
		if got := codexSandboxPolicy(mode, nil, "/repo", "/up"); !reflect.DeepEqual(got, wantPolicy) {
			t.Errorf("%s: sandboxPolicy %#v, want %#v", mode, got, wantPolicy)
		}
	}
}
