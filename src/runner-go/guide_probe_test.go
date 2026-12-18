package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

// The guide's machine checks (guide_probe.go; docs/guide-in-ask-design.md §4.4, §5: "a spec that every path outside
// the named probes is refused; redaction tests on the runner").

const (
	guideTestWorkspace = "0193e3a8-7c2f-7b1e-9d4a-5f6b7c8d9e0f"
	guideTestSecret    = "sk-ant-api03-Zx9Qw7Lm2Nb5Vc8Kd1Fg4Hj6"
)

// guideTestSources stands in a machine: two log lines, Claude Code installed, one workspace. looked records every
// folder a workspace check was run on.
func guideTestSources(looked *[]string) guideProbeSources {
	var mu sync.Mutex
	return guideProbeSources{
		logLines: func() []string { return []string{"runner started", "spawn claude: exit 1"} },
		engines: func() []EngineHealthReport {
			return []EngineHealthReport{{Engine: "claude", Installed: true, Version: "2.4.1", Auth: "yes"}}
		},
		workspaces: func() map[string]string { return map[string]string{guideTestWorkspace: "/srv/shop"} },
		look: func(_ context.Context, dir string) map[string]interface{} {
			mu.Lock()
			defer mu.Unlock()
			*looked = append(*looked, dir)
			return map[string]interface{}{"exists": true}
		},
		names: func() []string { return nil },
	}
}

func guideProbes(t *testing.T, items ...string) []json.RawMessage {
	t.Helper()
	out := make([]json.RawMessage, 0, len(items))
	for _, item := range items {
		if !json.Valid([]byte(item)) {
			t.Fatalf("the test's own check is not JSON: %s", item)
		}
		out = append(out, json.RawMessage(item))
	}
	return out
}

// The three checks answer, each with its own kind of output.
func TestGuideProbeCollectsTheNamedChecks(t *testing.T) {
	var looked []string
	result := collectGuideProbes(GuideProbeCommand{ID: "c1", Probes: guideProbes(t,
		`{"name":"runner-log"}`,
		`{"name":"engine","engine":"claude"}`,
		`{"name":"workspace","workspaceId":"`+strings.ToUpper(guideTestWorkspace)+`"}`,
	)}, guideTestSources(&looked), time.Second)
	if result.ID != "c1" || result.Redaction != guideRedactionV1 || len(result.Outputs) != 3 {
		t.Fatalf("result = %+v", result)
	}
	if got := result.Outputs[0]; got.Refused != "" || !reflect.DeepEqual(got.Lines, []string{"runner started", "spawn claude: exit 1"}) {
		t.Errorf("the log check answered %+v", got)
	}
	if got := result.Outputs[1]; got.Refused != "" || got.Facts["version"] != "2.4.1" || got.Facts["signedIn"] != "yes" || got.Facts["installed"] != true {
		t.Errorf("the engine check answered %+v", got)
	}
	if got := result.Outputs[2]; got.Refused != "" || got.Facts["exists"] != true {
		t.Errorf("the workspace check answered %+v", got)
	}
	// The folder looked at is the one the control plane listed for that workspace, and no other.
	if !reflect.DeepEqual(looked, []string{"/srv/shop"}) {
		t.Errorf("the workspace check looked at %v", looked)
	}
}

// Every way of asking for something outside the three checks is refused, with nothing looked at and nothing of the
// request repeated in the answer.
func TestGuideProbeRefusesEveryCheckOutsideTheNamedOnes(t *testing.T) {
	refused := map[string]string{
		// Names that are not checks.
		`{"name":"file"}`:                        guideRefusedUnknown,
		`{"name":"read-file"}`:                   guideRefusedUnknown,
		`{"name":"dir"}`:                         guideRefusedUnknown,
		`{"name":"shell"}`:                       guideRefusedUnknown,
		`{"name":"exec"}`:                        guideRefusedUnknown,
		`{"name":"env"}`:                         guideRefusedUnknown,
		`{"name":"transcript"}`:                  guideRefusedUnknown,
		`{"name":"RUNNER-LOG"}`:                  guideRefusedUnknown,
		`{"name":"runner-log "}`:                 guideRefusedUnknown,
		`{"name":"../runner-log"}`:               guideRefusedUnknown,
		`{"name":"/etc/passwd"}`:                 guideRefusedUnknown,
		`{"name":"~/.ssh/id_ed25519"}`:           guideRefusedUnknown,
		`{"name":"C:\\Users\\mia\\secrets.txt"}`: guideRefusedUnknown,
		`{"name":""}`:                            guideRefusedUnknown,
		`{}`:                                     guideRefusedUnknown,
		// A named check carrying something no check takes.
		`{"name":"runner-log","path":"/etc/passwd"}`:                                    guideRefusedShape,
		`{"name":"runner-log","file":"/var/log/auth.log"}`:                              guideRefusedShape,
		`{"name":"runner-log","lines":100000}`:                                          guideRefusedShape,
		`{"name":"runner-log","follow":true}`:                                           guideRefusedShape,
		`{"name":"workspace","path":"/etc"}`:                                            guideRefusedShape,
		`{"name":"workspace","workspaceId":"` + guideTestWorkspace + `","path":"/etc"}`: guideRefusedShape,
		`{"name":"workspace","workspaceId":"` + guideTestWorkspace + `","dir":"/etc"}`:  guideRefusedShape,
		`{"name":"workspace","workspaceId":"` + guideTestWorkspace + `","file":".env"}`: guideRefusedShape,
		`{"name":"workspace","workspaceId":"` + guideTestWorkspace + `","glob":"**/*"}`: guideRefusedShape,
		`{"name":"engine","engine":"claude","command":"cat /etc/passwd"}`:               guideRefusedShape,
		`{"name":"engine","engine":"claude","args":["--print","hi"]}`:                   guideRefusedShape,
		`{"name":"engine","engine":"claude","binary":"/bin/sh"}`:                        guideRefusedShape,
		// The wrong fields for the check, or the wrong type.
		`{"name":"runner-log","engine":"claude"}`:                          guideRefusedShape,
		`{"name":"runner-log","workspaceId":"` + guideTestWorkspace + `"}`: guideRefusedShape,
		`{"name":"engine"}`: guideRefusedShape,
		`{"name":"engine","engine":"claude","workspaceId":"` + guideTestWorkspace + `"}`: guideRefusedShape,
		`{"name":"workspace"}`: guideRefusedShape,
		`{"name":"workspace","workspaceId":["` + guideTestWorkspace + `"]}`: guideRefusedShape,
		`{"name":["runner-log"]}`: guideRefusedShape,
		`"runner-log"`:            guideRefusedShape,
		`["runner-log"]`:          guideRefusedShape,
		`null`:                    guideRefusedUnknown,
		// An engine that is a path or a program, not one this runner probes.
		`{"name":"engine","engine":"/bin/sh"}`:                               guideRefusedEngine,
		`{"name":"engine","engine":"../../usr/bin/env"}`:                     guideRefusedEngine,
		`{"name":"engine","engine":"claude --dangerously-skip-permissions"}`: guideRefusedEngine,
		`{"name":"engine","engine":"codex"}`:                                 guideRefusedEngine,
		// A workspace that is a path, or not one of this machine's.
		`{"name":"workspace","workspaceId":"/etc"}`:                                 guideRefusedWorkspace,
		`{"name":"workspace","workspaceId":"/srv/shop"}`:                            guideRefusedWorkspace,
		`{"name":"workspace","workspaceId":"/srv/shop/../../etc"}`:                  guideRefusedWorkspace,
		`{"name":"workspace","workspaceId":"~"}`:                                    guideRefusedWorkspace,
		`{"name":"workspace","workspaceId":"` + guideTestWorkspace + `/../.."}`:     guideRefusedWorkspace,
		`{"name":"workspace","workspaceId":"0193e3a8-0000-7000-8000-000000000000"}`: guideRefusedWorkspace,
	}
	asked := make([]string, 0, len(refused))
	for item := range refused {
		asked = append(asked, item)
	}
	sort.Strings(asked)
	for _, item := range asked {
		var looked []string
		result := collectGuideProbes(GuideProbeCommand{ID: "c1", Probes: guideProbes(t, item)}, guideTestSources(&looked), time.Second)
		if len(result.Outputs) != 1 {
			t.Fatalf("%s: %d outputs", item, len(result.Outputs))
		}
		out := result.Outputs[0]
		if out.Refused != refused[item] {
			t.Errorf("%s: refused %q, want %q", item, out.Refused, refused[item])
		}
		if out.Lines != nil || out.Facts != nil || out.Engine != "" || out.WorkspaceID != "" {
			t.Errorf("%s: a refused check answered with %+v", item, out)
		}
		if out.Name != "" && out.Name != guideProbeRunnerLog && out.Name != guideProbeEngine && out.Name != guideProbeWorkspace {
			t.Errorf("%s: the refusal repeats the name it refused: %q", item, out.Name)
		}
		if len(looked) != 0 {
			t.Errorf("%s: a refused check looked at %v", item, looked)
		}
	}
	// One refused check does not stop the ones beside it, and at most guideProbeMaxItems run.
	var looked []string
	many := []string{`{"name":"runner-log","path":"/etc/passwd"}`}
	for i := 0; i < guideProbeMaxItems+3; i++ {
		many = append(many, `{"name":"runner-log"}`)
	}
	result := collectGuideProbes(GuideProbeCommand{ID: "c2", Probes: guideProbes(t, many...)}, guideTestSources(&looked), time.Second)
	if len(result.Outputs) != guideProbeMaxItems+1 {
		t.Fatalf("%d outputs for %d checks", len(result.Outputs), len(many))
	}
	if result.Outputs[0].Refused != guideRefusedShape || result.Outputs[1].Refused != "" || len(result.Outputs[1].Lines) != 2 {
		t.Errorf("a refused check beside a named one: %+v", result.Outputs[:2])
	}
	if last := result.Outputs[guideProbeMaxItems]; last.Refused != guideRefusedTooMany || last.Lines != nil {
		t.Errorf("past the limit: %+v", last)
	}
}

// The workspace check, on a real disk: it looks at the folder listed for a workspace, and answers flags and counts.
// A folder beside it, and a link out of it, are reached by no request, because a request names no folder.
func TestGuideWorkspaceCheckLooksOnlyAtListedFolders(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("links and access(2) are Unix's")
	}
	root := t.TempDir()
	listed, outside := filepath.Join(root, "shop"), filepath.Join(root, "payroll-private")
	for _, dir := range []string{listed, outside} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	mustGit(t, listed, "init", "-b", "customer-acme-rescue")
	mustGit(t, listed, "-c", "user.email=test@orbit", "-c", "user.name=Test", "commit", "--allow-empty", "-m", "base")
	for name, body := range map[string]string{"salaries-2026.csv": "mia,100", "notes.md": "merge on friday"} {
		if err := os.WriteFile(filepath.Join(listed, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	mustGit(t, listed, "add", "notes.md")
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte(guideTestSecret), 0o644); err != nil {
		t.Fatal(err)
	}
	// A link inside the workspace that leads out of it.
	if err := os.Symlink(outside, filepath.Join(listed, "escape")); err != nil {
		t.Fatal(err)
	}
	sources := guideProbeSources{
		logLines:   func() []string { return nil },
		engines:    func() []EngineHealthReport { return nil },
		workspaces: func() map[string]string { return map[string]string{guideTestWorkspace: listed} },
		look:       lookAtGuideWorkspace,
		names:      func() []string { return nil },
	}
	quoted := func(path string) string {
		encoded, _ := json.Marshal(path)
		return string(encoded)
	}
	result := collectGuideProbes(GuideProbeCommand{ID: "c1", Probes: guideProbes(t,
		`{"name":"workspace","workspaceId":"`+guideTestWorkspace+`"}`,
		`{"name":"workspace","workspaceId":`+quoted(outside)+`}`,
		`{"name":"workspace","workspaceId":`+quoted(filepath.Join(listed, "escape"))+`}`,
		`{"name":"workspace","workspaceId":`+quoted(filepath.Join(listed, "escape", "secret.txt"))+`}`,
		`{"name":"workspace","workspaceId":`+quoted(listed)+`}`,
		`{"name":"workspace","workspaceId":"`+guideTestWorkspace+`","path":`+quoted(filepath.Join(listed, "escape"))+`}`,
	)}, sources, 10*time.Second)
	facts := result.Outputs[0].Facts
	for key, want := range map[string]interface{}{
		"exists": true, "isDirectory": true, "isGitRepository": true, "writable": true, "onABranch": true,
		"changedFiles": 1, "untrackedFiles": 2,
	} {
		if !reflect.DeepEqual(facts[key], want) {
			t.Errorf("the listed workspace's %s = %v, want %v (%+v)", key, facts[key], want, result.Outputs[0])
		}
	}
	for i, out := range result.Outputs[1:5] {
		if out.Refused != guideRefusedWorkspace || out.Facts != nil {
			t.Errorf("a folder asked for by path (%d) answered %+v", i+1, out)
		}
	}
	if out := result.Outputs[5]; out.Refused != guideRefusedShape || out.Facts != nil {
		t.Errorf("a workspace check carrying a path answered %+v", out)
	}
	// Flags and counts only: no file's name, no branch's name, no folder's name, and nothing from outside.
	sent, _ := json.Marshal(result)
	for _, private := range []string{"salaries", "notes.md", "customer-acme", "payroll", "secret.txt", "escape", guideTestSecret, root} {
		if strings.Contains(string(sent), private) {
			t.Errorf("the result names %q: %s", private, sent)
		}
	}
	// A workspace whose folder is gone says so, and is not an error.
	gone := sources
	gone.workspaces = func() map[string]string {
		return map[string]string{guideTestWorkspace: filepath.Join(root, "moved-away")}
	}
	missing := collectGuideProbes(GuideProbeCommand{ID: "c2", Probes: guideProbes(t, `{"name":"workspace","workspaceId":"`+guideTestWorkspace+`"}`)}, gone, 10*time.Second)
	if got := missing.Outputs[0]; got.Refused != "" || got.Facts["exists"] != false || got.Facts["couldNotLook"] != nil {
		t.Errorf("a workspace whose folder is gone answered %+v", got)
	}
}

// Whatever a check reads, what leaves the machine is redacted: the result handed to the POST, and the bytes on the
// wire, hold none of the keys, paths or names the checks read.
func TestGuideProbeResultIsRedactedBeforeItLeaves(t *testing.T) {
	// A made-up machine: nothing here is read from disk, every source is stood in.
	home := "/Users/mia"
	workspace := home + "/code/payroll-engine"
	sources := guideProbeSources{
		logLines: func() []string {
			return []string{
				"spawn claude: exit 1 · cannot write " + home + "/.claude/settings.json: read-only file system",
				"claude stderr: invalid x-api-key " + guideTestSecret,
				"env ANTHROPIC_API_KEY=" + guideTestSecret + " HOME=" + home,
				"claimed session in " + workspace + "/src/salaries.go for mia@acme.example",
				"runner started as mia on mia-macbook.local (10.2.3.44)",
				"workspace payroll-engine: git push https://mia:hunter2pw@github.com/acme/payroll-engine.git refused",
			}
		},
		engines: func() []EngineHealthReport {
			return []EngineHealthReport{{
				Engine: "claude", Installed: true, Auth: "no",
				// An engine that answers its version with where it lives.
				Version:           "2.4.1 (" + home + "/.local/bin/claude)",
				InstallationError: "npm ERR! EACCES " + home + "/.npm/_cacache token=" + guideTestSecret,
			}}
		},
		workspaces: func() map[string]string { return map[string]string{guideTestWorkspace: workspace} },
		look: func(_ context.Context, dir string) map[string]interface{} {
			return map[string]interface{}{"exists": true, "note": "looked at " + dir}
		},
		names: func() []string { return []string{"mia", "mia-macbook.local", "mia-macbook"} },
	}
	cmd := &GuideProbeCommand{ID: "c1", Probes: guideProbes(t,
		`{"name":"runner-log"}`,
		`{"name":"engine","engine":"claude"}`,
		`{"name":"workspace","workspaceId":"`+guideTestWorkspace+`"}`,
	)}
	private := []string{
		guideTestSecret, "sk-ant", "hunter2pw", home, "payroll-engine", "payroll", "salaries",
		"mia", "acme", "10.2.3.44", "EACCES", "_cacache",
	}

	var body []byte
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/runner/guide-probe-result" {
			body, _ = io.ReadAll(r.Body)
		}
		_, _ = w.Write([]byte(`{"ok":true,"applied":true}`))
	}))
	defer server.Close()
	var ops countedOps
	var handed RunnerGuideProbeResult
	transport := NewTransport(server.URL, "runner-token")
	startGuideProbe(cmd, &ops, sources, func(result RunnerGuideProbeResult) error {
		handed = result
		return transport.guideProbeResult(result)
	})
	ops.wg.Wait()

	if handed.Redaction != guideRedactionV1 || len(handed.Outputs) != 3 {
		t.Fatalf("handed to the POST: %+v", handed)
	}
	inMemory, _ := json.Marshal(handed)
	for what, sent := range map[string]string{"the result handed to the POST": string(inMemory), "the request body": string(body)} {
		if sent == "" {
			t.Fatalf("%s is empty", what)
		}
		for _, word := range private {
			if strings.Contains(sent, word) {
				t.Errorf("%s holds %q: %s", what, word, sent)
			}
		}
	}
	// What a guide can use is still there.
	for _, kept := range []string{
		"spawn claude: exit 1 · cannot write [path]/.claude/settings.json: read-only file system",
		`"signedIn":"no"`, `"installFailed":true`, `"version":"2.4.1 ([path]/.local/bin/claude)"`,
		`"redaction":"guide-redact/v1"`,
	} {
		if !strings.Contains(string(body), kept) {
			t.Errorf("the request body lost %q: %s", kept, body)
		}
	}
	// A command with no id is nobody's collection: nothing is collected and nothing is sent.
	startGuideProbe(&GuideProbeCommand{Probes: cmd.Probes}, &ops, sources, func(RunnerGuideProbeResult) error {
		t.Error("a command with no id was answered")
		return nil
	})
	startGuideProbe(nil, &ops, sources, func(RunnerGuideProbeResult) error {
		t.Error("no command was answered")
		return nil
	})
	ops.wg.Wait()
}

// The log check reads the runner's newest lines from memory, as logln wrote them, oldest first.
func TestGuideLogKeepsTheNewestLines(t *testing.T) {
	ring := &guideLogRing{}
	if got := ring.snapshot(); len(got) != 0 {
		t.Fatalf("an empty log answered %v", got)
	}
	for i := 0; i < guideProbeLogLines+50; i++ {
		ring.add("line " + strings.Repeat("i", i%3) + " " + string(rune('a'+i%26)))
	}
	got := ring.snapshot()
	if len(got) != guideProbeLogLines {
		t.Fatalf("the log holds %d lines, want %d", len(got), guideProbeLogLines)
	}
	if first, last := got[0], got[len(got)-1]; first != "line ii "+string(rune('a'+50%26)) || last != "line "+strings.Repeat("i", (guideProbeLogLines+49)%3)+" "+string(rune('a'+(guideProbeLogLines+49)%26)) {
		t.Errorf("the log runs from %q to %q", first, last)
	}
	logln("guide log test line", 7)
	lines := guideLog.snapshot()
	if len(lines) == 0 || !strings.HasSuffix(lines[len(lines)-1], " guide log test line 7") {
		t.Errorf("logln's line is not the newest the log check reads: %v", lines)
	}
}

// The contract both sides spell alike (@orbit/shared help.ts): the capability, the three names, the redaction's name
// and the limits; and the capability is declared on every call and in the link's Hello.
func TestGuideProbeContractMatchesShared(t *testing.T) {
	shared, err := os.ReadFile("../shared/src/help.ts")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"export const GUIDE_PROBE_CAPABILITY = '" + guideProbeCapabilityV1 + "';",
		"export const GUIDE_PROBES = ['" + guideProbeRunnerLog + "', '" + guideProbeEngine + "', '" + guideProbeWorkspace + "'] as const;",
		"export const GUIDE_PROBE_REDACTION = '" + guideRedactionV1 + "';",
		"export const GUIDE_PROBE_MAX_ITEMS = 8;",
		"export const GUIDE_PROBE_LOG_LINES = 200;",
		"export const GUIDE_PROBE_LINE_CHARS = 300;",
	} {
		if !strings.Contains(string(shared), want) {
			t.Errorf("@orbit/shared does not say %s", want)
		}
	}
	if guideProbeMaxItems != 8 || guideProbeLogLines != 200 || guideProbeLineChars != 300 {
		t.Errorf("the runner's limits are %d checks, %d lines, %d characters", guideProbeMaxItems, guideProbeLogLines, guideProbeLineChars)
	}
	var header string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header = r.Header.Get(runnerCapabilitiesHeader)
		_, _ = w.Write([]byte(`{"ok":true,"applied":true}`))
	}))
	defer server.Close()
	if err := NewTransport(server.URL, "runner-token").guideProbeResult(RunnerGuideProbeResult{ID: "c1"}); err != nil {
		t.Fatal(err)
	}
	hello := strings.Join(linkHello("process-a").GetCapabilities(), ",")
	if !strings.Contains(","+header+",", ","+guideProbeCapabilityV1+",") || !strings.Contains(","+hello+",", ","+guideProbeCapabilityV1+",") {
		t.Errorf("guide-probe/v1 is not declared: header %q, hello %q", header, hello)
	}
	// A heartbeat answer's request decodes with each check left raw, for the strict read.
	var resp HeartbeatResponse
	if err := json.Unmarshal([]byte(`{"guideProbeRequest":{"id":"c1","probes":[{"name":"runner-log","path":"/etc/passwd"}]}}`), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.GuideProbeRequest == nil || len(resp.GuideProbeRequest.Probes) != 1 || !strings.Contains(string(resp.GuideProbeRequest.Probes[0]), "/etc/passwd") {
		t.Errorf("the request decoded as %+v", resp.GuideProbeRequest)
	}
}
