package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// An engine started on a key beside a login its requester may not use (ClaimedSession.NoMachineLogin) sends nothing with
// that login and spends nothing of it. What each engine does with a login it finds was measured with made-up ones on Claude
// Code 2.1.357, Kimi Code 2.11.0, Codex 0.180.0, Grok 2.0.13 and OpenCode 2.6.4; held to here is how the runner starts them.

// fakeEngineSeeing puts first on PATH an engine that prints what the shell script look does, and then ends. It returns what
// the last one started printed.
func fakeEngineSeeing(t *testing.T, engine, look string) func() string {
	t.Helper()
	dir := t.TempDir()
	seen := filepath.Join(dir, "seen")
	writeFakeBin(t, dir, engine, "{ "+look+"\n} > '"+seen+"'\nexit 1")
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	return func() string {
		t.Helper()
		b, err := os.ReadFile(seen)
		if err != nil {
			t.Fatalf("%s never started: %v", engine, err)
		}
		_ = os.Remove(seen)
		return strings.Join(strings.Fields(string(b)), " ")
	}
}

// Claude Code on a key beside such a login is told that its provider is given (claudeProviderGivenVar), which is the control
// plane's to do, and then runs on what it is handed alone. It passes over the proxy and the certificates of a settings file too,
// so it is handed those, and nothing else that file says.
func TestClaudeWithItsProviderGivenIsHandedTheNetworkOfItsSettings(t *testing.T) {
	given := func(more ...string) map[string]string {
		env := map[string]string{claudeProviderGivenVar: "1", "ANTHROPIC_AUTH_TOKEN": "sk-team"}
		for i := 0; i < len(more); i += 2 {
			env[more[i]] = more[i+1]
		}
		return env
	}
	for _, tc := range []struct {
		name string
		env  map[string]string
		want string
	}{
		{"on a key", given(), "http://proxy.lan:3128 /etc/lan.pem /etc/lan.pem none none"},
		{"on a key, with a proxy of the workspace's", given("HTTPS_PROXY", "http://team.lan:3128"), "http://team.lan:3128 /etc/lan.pem /etc/lan.pem none none"},
		{"on a key, the workspace wanting none", given("HTTPS_PROXY", ""), "none /etc/lan.pem /etc/lan.pem none none"},
		{"on a login, whose settings Claude Code reads", nil, "none none none none none"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			machines := isolateClaudeRegionEnv(t)
			withClaudeSpawnVersion(t, "2.1.357")
			for _, name := range []string{"NODE_EXTRA_CA_CERTS", "GIT_SSL_CAINFO", "GIT_CONFIG_COUNT"} {
				t.Setenv(name, "")
			}
			writeClaudeSettingsEnv(t, machines, map[string]interface{}{
				"HTTPS_PROXY": "http://proxy.lan:3128", "NODE_EXTRA_CA_CERTS": "/etc/lan.pem", "GIT_SSL_CAINFO": "/etc/lan.pem",
				"ANTHROPIC_API_KEY": "sk-somebodys", "GIT_CONFIG_COUNT": 0,
			})
			seen := fakeEngineSeeing(t, providerClaude, `echo "${HTTPS_PROXY:-none} ${NODE_EXTRA_CA_CERTS:-none} ${GIT_SSL_CAINFO:-none} \
${ANTHROPIC_API_KEY:-none} ${GIT_CONFIG_COUNT:-none}"`)
			job := &ClaimedSession{SessionID: "sess-1", SessionUUID: "11111111-2222-3333-4444-555555555555",
				NoMachineLogin: true, Agent: AgentExecConfig{Env: tc.env}}
			for what, started := range map[string]*ClaimedSession{
				"the session": job, "a SubAgent of it": subagentChildJob(job, job.Agent, subagentDefinition{Name: "general"}, "run1", providerClaude, ""),
			} {
				proc, err := spawnClaude(context.Background(), started, t.TempDir(), nil)
				if err != nil {
					t.Fatal(err)
				}
				_ = proc.stdin.Close()
				_ = proc.cmd.Wait()
				if got := seen(); got != tc.want {
					t.Errorf("%s started with %q, want %q", what, got, tc.want)
				}
			}
		})
	}

	// And where it goes is not read from that file either.
	machines := isolateClaudeRegionEnv(t)
	for _, elsewhere := range []map[string]interface{}{{"ANTHROPIC_BASE_URL": deepseekBaseURL}, {"CLAUDE_CODE_USE_BEDROCK": "1"}} {
		writeClaudeSettingsEnv(t, machines, elsewhere)
		if claudeTurnIsAnthropicBound(map[string]string{"ANTHROPIC_AUTH_TOKEN": "sk-team"}) || !claudeTurnIsAnthropicBound(given()) {
			t.Errorf("with %v in its settings, Claude Code on a key goes to Anthropic only with its provider given", elsewhere)
		}
	}
}

// Kimi sends a login it finds as it starts on a key, and offers the model a web search that is paid for with it. Its private
// home then has the sessions of the machine's own and nothing of the login.
func TestKimiStartsWithoutALoginItsRequesterMayNotUse(t *testing.T) {
	machines, _ := kimiAccountTestHomes(t)
	signInKimiHome(t, machines, kimiRegionGlobal)
	theirs, err := kimiAccountKind.create("Theirs")
	if err != nil {
		t.Fatal(err)
	}
	signInKimiHome(t, theirs.Dir, kimiRegionGlobal)
	before := kimiTreeSnapshot(t, filepath.Join(machines, "credentials"))
	seen := fakeEngineSeeing(t, providerKimi, `cd "$KIMI_CODE_HOME" && ls -d credentials oauth config.toml sessions 2>/dev/null`)
	const all, noLogin = "config.toml credentials oauth sessions", "sessions"

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	nowhere := NewTransport("http://127.0.0.1:1", "runner-token")
	starts := map[string]func(job *ClaimedSession){
		"the session": func(job *ClaimedSession) {
			runKimiServerSessionProcess(ctx, ctx, nowhere, job, "1", t.TempDir(), t.TempDir(), noEmit, nil, func(string) {}, false, nil, nil, nil, nil)
		},
		"the session over ACP": func(job *ClaimedSession) {
			runKimiSessionProcess(ctx, ctx, nowhere, job, "1", t.TempDir(), t.TempDir(), noEmit, nil, func(string) {}, false, nil, nil, nil, nil)
		},
		"a SubAgent of it": func(job *ClaimedSession) {
			_, _, _ = runKimiChild(ctx, subagentChild{t: nowhere, parent: job, exec: job.Agent, def: subagentDefinition{Name: "general"},
				runID: "run1", cwd: t.TempDir(), scratch: t.TempDir(), prompt: "look", emit: noEmit})
		},
	}
	onKey := map[string]string{"KIMI_MODEL_NAME": "kimi-k3", "KIMI_MODEL_API_KEY": "sk-team"}
	for _, tc := range []struct {
		name   string
		mayNot bool
		env    map[string]string
		want   string
	}{
		{"on a key", true, onKey, noLogin},
		{"on a key, and may use it", false, onKey, all},
		{"on a login of their own", true, map[string]string{"KIMI_CODE_HOME": theirs.Dir}, all},
	} {
		for what, start := range starts {
			start(&ClaimedSession{SessionID: "kimi-session", SessionUUID: "kimi-session", Provider: providerKimi, NoMachineLogin: tc.mayNot,
				Agent: AgentExecConfig{Provider: providerKimi, Env: tc.env}})
			if got := seen(); got != tc.want {
				t.Errorf("%s, %s started with %q in its home, want %q", tc.name, what, got, tc.want)
			}
		}
	}
	if after := kimiTreeSnapshot(t, filepath.Join(machines, "credentials")); len(before) == 0 || len(after) != len(before) {
		t.Errorf("the machine's own login is %v, was %v", after, before)
	}
}

// Codex sends the login in its home as it starts, on a key too, and offers the model that person's connectors. On a key a
// session has a home of its own, but not one that names a thread this machine has no record of: that went to the machine's.
func TestCodexNeverStartsInTheMachinesHomeForASessionThatMayNotUseIt(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("ORBIT_HOME", filepath.Join(root, "orbit"))
	t.Setenv("CODEX_HOME", "")
	t.Setenv("OPENAI_API_KEY", "")
	t.Setenv("OPENAI_BASE_URL", "")
	seen := fakeEngineSeeing(t, providerCodex, `echo "$CODEX_HOME"`)
	machines, theirs := filepath.Join(root, ".codex"), filepath.Join(root, "orbit", "codex-accounts", "a1b2c3d4")
	onKey := map[string]string{"OPENAI_BASE_URL": "https://gateway.test/v1", "OPENAI_API_KEY": "sk-team"}
	onTheirs := map[string]string{"CODEX_HOME": theirs}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	nowhere := NewTransport("http://127.0.0.1:1", "runner-token")

	for _, mayNot := range []bool{true, false} {
		job := func() *ClaimedSession {
			return &ClaimedSession{SessionID: "codex-session", Provider: providerCodex, RuntimeSessionID: "thread-1", NoMachineLogin: mayNot,
				Agent: AgentExecConfig{Provider: providerCodex, Env: onKey}}
		}
		scratch, ofChild := t.TempDir(), t.TempDir()
		runCodexAppServerSessionProcess(ctx, context.Background(), nowhere, job(), "", t.TempDir(), scratch, noEmit, nil, func(string) {}, false, nil, nil,
			func(TurnCompleteRequest, ...context.Context) error { return nil }, func(context.Context) bool { return true }, func(error) {})
		want := machines
		if mayNot {
			want = filepath.Join(scratch, "codex-home")
		}
		if got := seen(); got != want {
			t.Errorf("may not: %v, the session started in %s, want %s", mayNot, got, want)
		}
		_, _, _ = runCodexChild(ctx, subagentChild{t: nowhere, parent: job(), exec: job().Agent, def: subagentDefinition{Name: "general"}, runID: "run1",
			resume: true, engineSession: "thread-2", cwd: t.TempDir(), scratch: ofChild, prompt: "look", emit: noEmit})
		if mayNot {
			want = filepath.Join(ofChild, "codex-home")
		}
		if got := seen(); got != want {
			t.Errorf("may not: %v, a SubAgent of it started in %s, want %s", mayNot, got, want)
		}
	}

	recordOf := func(home string) *sessionMeta {
		return &sessionMeta{RuntimeSessionID: "thread-1", CodexStateLayout: codexStateLayoutShared, CodexStatePartition: codexStatePartition(home), CodexStateHome: home}
	}
	for _, tc := range []struct {
		name   string
		mayNot bool
		env    map[string]string
		record string
		want   string
	}{
		{"on their login, a record of the machine's home", true, onTheirs, machines, theirs},
		{"on their login", true, onTheirs, theirs, theirs},
		{"on a key, a thread they began on their login", true, onKey, theirs, theirs},
		{"on a key, and may use the machine's", false, onKey, machines, machines},
	} {
		job := &ClaimedSession{RuntimeSessionID: "thread-1", NoMachineLogin: tc.mayNot, Agent: AgentExecConfig{Env: tc.env}}
		state, err := codexStateFor(t.TempDir(), job, recordOf(tc.record), envWithAgent(tc.env), t.TempDir())
		if err != nil || state.CodexHome != tc.want || !state.Shared {
			t.Errorf("%s: %#v (%v), want the home %s", tc.name, state, err, tc.want)
		}
	}
}

// Grok runs on the login in its home rather than on the key it is handed. On a key a session has a home of its own, also where
// the runner itself was started with one.
func TestGrokOnAKeyStartsInAHomeOfItsOwnBesideAnothersLogin(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	const machines = "/home/member/.grok"
	t.Setenv("GROK_HOME", machines)
	own := filepath.Join(runDir("grok-session"), "grok", "home")
	onKey := map[string]string{"XAI_API_KEY": "sk-team", "GROK_CODE_XAI_API_KEY": ""}
	for _, tc := range []struct {
		name   string
		mayNot bool
		env    map[string]string
		want   string
	}{
		{"on a key", true, onKey, own},
		{"on a key, and may use the machine's", false, onKey, machines},
		{"on their own login, the one of the machine", true, map[string]string{"XAI_API_KEY": "", "GROK_CODE_XAI_API_KEY": ""}, machines},
	} {
		job := &ClaimedSession{SessionID: "grok-session", Provider: providerGrok, NoMachineLogin: tc.mayNot,
			Agent: AgentExecConfig{Provider: providerGrok, PermissionMode: "default", Env: tc.env}}
		for what, started := range map[string]*ClaimedSession{
			"the session": job, "a SubAgent of it": subagentChildJob(job, job.Agent, subagentDefinition{Name: "general"}, "run1", providerGrok, ""),
		} {
			spec, err := prepareGrokLaunch(started, t.TempDir(), "/usr/local/bin/grok")
			if err != nil {
				t.Fatal(err)
			}
			if got := envValue(spec.Env, "GROK_HOME"); got != tc.want {
				t.Errorf("%s, %s started in %s, want %s", tc.name, what, got, tc.want)
			}
		}
	}
}

// OpenCode sends the sign-ins in its data folder as it starts, and runs a free model on one. On a member's own runner another
// member's session therefore has it keep its data apart, wherever the workspace names one, and `orbit resume` looks there.
func TestOpenCodeKeepsItsDataApartFromWhatAMemberSetUp(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	t.Setenv("XDG_DATA_HOME", "/home/member/.local/share")
	apart := filepath.Join(machineHome(), "opencode-data")
	for _, tc := range []struct {
		name  string
		apart bool
		env   map[string]string
		want  string
	}{
		{"on the member's runner", true, nil, apart},
		{"on the member's runner, a folder named by the workspace", true, map[string]string{"XDG_DATA_HOME": "/home/member/data"}, apart},
		{"anywhere else", false, nil, "/home/member/.local/share"},
	} {
		job := &ClaimedSession{SessionID: "opencode-session", RuntimeSessionID: "ses_1", Provider: providerOpenCode, NoMachineLogin: true, NoMachineSetup: tc.apart,
			Agent: AgentExecConfig{Provider: providerOpenCode, Env: tc.env}}
		scratch := t.TempDir()
		if got := envValue(openCodeBaseEnv(job, t.TempDir(), scratch, "{}", 2), "XDG_DATA_HOME"); got != tc.want {
			t.Errorf("%s, OpenCode keeps its data in %s, want %s", tc.name, got, tc.want)
		}
		writeSessionMeta(scratch, job, t.TempDir())
		cmd, err := resumeCommand(job.SessionID, scratch, readSessionMeta(filepath.Join(scratch, "meta.json")))
		if err != nil {
			t.Fatal(err)
		}
		if got := envValue(cmd.Environ(), "XDG_DATA_HOME"); tc.env == nil && got != tc.want {
			t.Errorf("%s, orbit resume looks in %s, want %s", tc.name, got, tc.want)
		}
	}
	if info, err := os.Stat(apart); err != nil || (modeBitsMeanAccess && info.Mode().Perm() != machineHomePerm) {
		t.Errorf("that folder is %v (%v), want one of the runner's alone", info, err)
	}
}

// Both marks reach the job however it comes to this machine: claimed, reclaimed, or as a SubAgent of a session elsewhere.
func TestWhoseTheMachineIsReachesEveryJob(t *testing.T) {
	for _, tc := range []struct {
		wire         string
		login, setup bool
	}{
		{`{}`, false, false},
		{`{"noMachineLogin":true}`, true, false},
		{`{"noMachineLogin":true,"noMachineSetup":true}`, true, true},
	} {
		var claimed ClaimedSession
		var row ReclaimSession
		var elsewhere remoteSubagentClaim
		for _, into := range []interface{}{&claimed, &row, &elsewhere} {
			if err := json.Unmarshal([]byte(tc.wire), into); err != nil {
				t.Fatal(err)
			}
		}
		_, parent := remoteSubagentParent(elsewhere, t.TempDir())
		for what, job := range map[string]*ClaimedSession{"claimed": &claimed, "reclaimed": claimedSessionFromReclaim(row), "a SubAgent": parent} {
			if job.NoMachineLogin != tc.login || job.NoMachineSetup != tc.setup {
				t.Errorf("%s with %s: %v and %v, want %v and %v", what, tc.wire, job.NoMachineLogin, job.NoMachineSetup, tc.login, tc.setup)
			}
		}
	}
}
