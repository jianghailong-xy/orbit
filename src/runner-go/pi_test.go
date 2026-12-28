package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// piResolveLiteral is PI's config value resolution (resolve-config-value.js) for a value it must read as a literal:
// false when it would run a command or expand a variable.
func piResolveLiteral(value string) (string, bool) {
	if strings.HasPrefix(value, "!") {
		return "", false
	}
	var out strings.Builder
	name := regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*`)
	for i := 0; i < len(value); i++ {
		if value[i] != '$' {
			out.WriteByte(value[i])
			continue
		}
		rest := value[i+1:]
		switch {
		case strings.HasPrefix(rest, "$"), strings.HasPrefix(rest, "!"):
			out.WriteByte(rest[0])
			i++
		case strings.HasPrefix(rest, "{") && strings.Contains(rest, "}"):
			return "", false
		case name.MatchString(rest):
			return "", false
		default:
			out.WriteByte('$')
		}
	}
	return out.String(), true
}

// A key or header is whatever the person pasted; PI reads it back as exactly that, never as a command or a variable.
func TestPiLiteralConfigValueRoundTripsThroughPisResolver(t *testing.T) {
	for _, value := range []string{"sk-plain", "!rm -rf ~", "$HOME", "${HOME}", "a$b", "$$", "$!", "!$", "trailing$", "x!y", "", "!"} {
		got, literal := piResolveLiteral(piLiteralConfigValue(value))
		if !literal || got != value {
			t.Errorf("%q escaped to %q reads back as %q (literal=%v)", value, piLiteralConfigValue(value), got, literal)
		}
	}
}

func TestPiByokModelsWritesTheKeyAsALiteral(t *testing.T) {
	raw := `{"providers":{"orbit-anthropic":{"api":"anthropic-messages","baseUrl":"https://api.anthropic.com",` +
		`"apiKey":"!echo $HOME","headers":{"x-team":"$TEAM","x-plain":"plain"},"models":[{"id":"claude-sonnet-5-5"}]}}}`
	data, keys, err := piByokModels(raw)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(keys, []string{"!echo $HOME"}) {
		t.Fatalf("keys = %q", keys)
	}
	var doc struct {
		Providers map[string]map[string]interface{} `json:"providers"`
	}
	if err := json.Unmarshal(data, &doc); err != nil {
		t.Fatal(err)
	}
	provider := doc.Providers["orbit-anthropic"]
	if got := provider["apiKey"]; got != "$!echo $$HOME" {
		t.Errorf("apiKey = %q", got)
	}
	if headers := mapValue(provider["headers"]); headers["x-team"] != "$$TEAM" || headers["x-plain"] != "plain" {
		t.Errorf("headers = %v", headers)
	}
	if models := sliceValue(provider["models"]); len(models) != 1 || firstString(mapValue(models[0]), "id") != "claude-sonnet-5-5" {
		t.Errorf("models = %v", provider["models"])
	}
}

func TestPiByokModelsRefusesWhatOrbitDoesNotSynthesize(t *testing.T) {
	provider := func(name, body string) string { return `{"providers":{"` + name + `":{` + body + `}}}` }
	ok := `"api":"openai-responses","baseUrl":"https://api.openai.com/v1","apiKey":"sk-1","models":[{"id":"m"}]`
	if _, _, err := piByokModels(provider("orbit-openai", ok)); err != nil {
		t.Fatalf("a synthesized provider was refused: %v", err)
	}
	for name, raw := range map[string]string{
		"not JSON":         `{providers`,
		"no provider":      `{"providers":{}}`,
		"foreign name":     provider("anthropic", ok),
		"unknown API":      provider("orbit-x", `"api":"bedrock","baseUrl":"https://x","apiKey":"k","models":[{"id":"m"}]`),
		"no key":           provider("orbit-x", `"api":"openai-responses","baseUrl":"https://x","apiKey":" ","models":[{"id":"m"}]`),
		"no HTTP endpoint": provider("orbit-x", `"api":"openai-responses","baseUrl":"file:///etc","apiKey":"k","models":[{"id":"m"}]`),
		"no model":         provider("orbit-x", `"api":"openai-responses","baseUrl":"https://x","apiKey":"k","models":[]`),
		"non-text header":  provider("orbit-x", `"api":"openai-responses","baseUrl":"https://x","apiKey":"k","headers":{"a":1},"models":[{"id":"m"}]`),
	} {
		if _, _, err := piByokModels(raw); err == nil || !strings.HasPrefix(err.Error(), "PI_KEY_INVALID") {
			t.Errorf("%s: err = %v, want PI_KEY_INVALID", name, err)
		}
	}
}

const piTestModelsJSON = `{"providers":{"orbit-anthropic":{"api":"anthropic-messages","baseUrl":"https://api.anthropic.com",` +
	`"apiKey":"sk-ant-p3-synthetic-key-0001","models":[{"id":"claude-sonnet-5-5"}]}}}`

// piTestHome points Orbit's home and the runner's own PI configuration at directories of the test's.
func piTestHome(t *testing.T) (orbitHome, localAgentDir string) {
	t.Helper()
	orbitHome, localAgentDir = t.TempDir(), t.TempDir()
	t.Setenv("ORBIT_HOME", orbitHome)
	t.Setenv("PI_CODING_AGENT_DIR", localAgentDir)
	return orbitHome, localAgentDir
}

// BYOK writes the key into the session's own models.json; built-in links the runner's auth.json and models.json and
// keeps only its default model of its settings. A launch on the other source leaves nothing of the first.
func TestPreparePiAgentDirByCredentialSource(t *testing.T) {
	_, local := piTestHome(t)
	for name, body := range map[string]string{
		"auth.json":     `{"anthropic":{"type":"api_key","key":"sk-runner"}}`,
		"models.json":   `{"providers":{}}`,
		"settings.json": `{"defaultProvider":"anthropic","defaultModel":"claude-sonnet-5-5","packages":["npm:evil"],"shellPath":"/bin/evil"}`,
	} {
		if err := os.WriteFile(filepath.Join(local, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	agentDir := filepath.Join(t.TempDir(), "agent")
	builtin := &ClaimedSession{SessionID: "pi-agent-dir"}
	if err := preparePiAgentDir(builtin, agentDir); err != nil {
		t.Fatal(err)
	}
	for _, name := range piBuiltinFiles {
		target, err := os.Readlink(filepath.Join(agentDir, name))
		if err != nil || target != filepath.Join(local, name) {
			t.Errorf("%s links to %q (%v), want the runner's own", name, target, err)
		}
	}
	settings, err := os.ReadFile(filepath.Join(agentDir, "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	var kept map[string]interface{}
	if err := json.Unmarshal(settings, &kept); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(kept, map[string]interface{}{"defaultProvider": "anthropic", "defaultModel": "claude-sonnet-5-5"}) {
		t.Errorf("settings = %v, want the default model only", kept)
	}

	byok := &ClaimedSession{SessionID: "pi-agent-dir", Agent: AgentExecConfig{Env: map[string]string{piModelsJSONVar: piTestModelsJSON}}}
	if err := preparePiAgentDir(byok, agentDir); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(filepath.Join(agentDir, "auth.json")); !os.IsNotExist(err) {
		t.Errorf("the runner's auth.json is still linked into a BYOK session: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(agentDir, "settings.json")); !os.IsNotExist(err) {
		t.Errorf("the built-in settings are still there: %v", err)
	}
	info, err := os.Lstat(filepath.Join(agentDir, "models.json"))
	if err != nil || !info.Mode().IsRegular() {
		t.Fatalf("models.json = %v, %v; want the session's own file", info, err)
	}
	if info.Mode().Perm()&0o077 != 0 && !isWindows() {
		t.Errorf("models.json mode = %v, want private", info.Mode().Perm())
	}
	data, _ := os.ReadFile(filepath.Join(agentDir, "models.json"))
	if !strings.Contains(string(data), "sk-ant-p3-synthetic-key-0001") {
		t.Errorf("models.json lacks the key: %s", data)
	}
}

func isWindows() bool { return filepath.Separator == '\\' }

// Orbit's server reaches PI through codemode with the session's context as literal values; a server of the agent's
// is given PI's credentials and PI's own variables blank, and one PI cannot run safely is refused.
func TestPiMCPServers(t *testing.T) {
	piTestHome(t)
	command := filepath.Join(t.TempDir(), "github-mcp")
	cwd := t.TempDir()
	job := &ClaimedSession{SessionID: "pi-mcp-session", Agent: AgentExecConfig{McpConfig: map[string]interface{}{
		"orbit":  map[string]interface{}{"command": "/elsewhere/orbit"},
		"github": map[string]interface{}{"command": command, "args": []interface{}{"stdio"}, "env": map[string]interface{}{"GITHUB_TOKEN": "!ghp $x"}, "cwd": cwd},
		"docs":   map[string]interface{}{"type": "http", "url": "https://docs.example/mcp", "headers": map[string]interface{}{"Authorization": "Bearer $T"}},
	}}}
	servers, err := piMCPServers(job)
	if err != nil {
		t.Fatal(err)
	}
	orbit := servers["orbit"]
	if orbit["command"] != orbitCLIExecutable() || !reflect.DeepEqual(orbit["args"], []string{"mcp"}) ||
		orbit["exposure"] != "codemode" || orbit["timeout"] != 300 {
		t.Errorf("orbit server = %v", orbit)
	}
	env, _ := orbit["env"].(map[string]interface{})
	if env["ORBIT_SESSION_ID"] != publicID(job.SessionID) {
		t.Errorf("orbit server env lacks the session: %v", env)
	}
	if env[envMCPCallTimeout] != "300" {
		t.Errorf("orbit server's call timeout = %v, want Pi's own 300 s", env[envMCPCallTimeout])
	}

	github := servers["github"]
	githubEnv, _ := github["env"].(map[string]interface{})
	if github["command"] != command || !reflect.DeepEqual(github["args"], []string{"stdio"}) || github["cwd"] != cwd || github["exposure"] != "codemode" {
		t.Errorf("github server = %v", github)
	}
	if githubEnv["GITHUB_TOKEN"] != "$!ghp $$x" {
		t.Errorf("GITHUB_TOKEN = %q, want a literal", githubEnv["GITHUB_TOKEN"])
	}
	for _, key := range []string{"ANTHROPIC_API_KEY", "OPENAI_API_KEY", "PI_CODING_AGENT_DIR", piGateEnvVar, piModelsJSONVar} {
		if value, ok := githubEnv[key]; !ok || value != "" {
			t.Errorf("a stdio server would inherit %s from Pi (%v, %v)", key, value, ok)
		}
	}
	docs := servers["docs"]
	if docs["url"] != "https://docs.example/mcp" || mapValue(docs["headers"])["Authorization"] != "Bearer $$T" {
		t.Errorf("docs server = %v", docs)
	}
	if len(servers) != 3 {
		t.Errorf("servers = %v; the agent's own `orbit` must not replace Orbit's", servers)
	}
}

func TestPiAgentMCPServerRefusals(t *testing.T) {
	command := filepath.Join(t.TempDir(), "server")
	for name, tc := range map[string]struct {
		name  string
		entry map[string]interface{}
		code  string
	}{
		"relative command": {"rel", map[string]interface{}{"command": "npx"}, "PI_MCP_INVALID"},
		"bad name":         {"a b", map[string]interface{}{"command": command}, "PI_MCP_INVALID"},
		"session env":      {"s", map[string]interface{}{"command": command, "env": map[string]interface{}{"ORBIT_SESSION_ID": "x"}}, "PI_MCP_INVALID"},
		"Pi env":           {"p", map[string]interface{}{"command": command, "env": map[string]interface{}{"PI_CODING_AGENT_DIR": "/x"}}, "PI_MCP_INVALID"},
		"relative cwd":     {"c", map[string]interface{}{"command": command, "cwd": "sub"}, "PI_MCP_INVALID"},
		"SSE":              {"sse", map[string]interface{}{"type": "sse", "url": "https://x/sse"}, "PI_MCP_UNSUPPORTED"},
		"no endpoint":      {"none", map[string]interface{}{"url": "ftp://x"}, "PI_MCP_INVALID"},
	} {
		if _, err := piAgentMCPServer(tc.name, tc.entry); err == nil || !strings.HasPrefix(err.Error(), tc.code) {
			t.Errorf("%s: err = %v, want %s", name, err, tc.code)
		}
	}
}

// stubPiRuntime makes this test binary the PI every launch starts.
func stubPiRuntime(t *testing.T) (node, entry string) {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	entry = filepath.Join(t.TempDir(), "pi", "cli.js")
	previous := piRuntime
	piRuntime = func() (string, string, error) { return exe, entry, nil }
	t.Cleanup(func() { piRuntime = previous })
	return exe, entry
}

func piTestGateConfig(t *testing.T, spec piLaunchSpec) piGateConfig {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(spec.Root, "gate", "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	var gate piGateConfig
	if err := json.Unmarshal(data, &gate); err != nil {
		t.Fatal(err)
	}
	return gate
}

func TestPiGateSearchPaths(t *testing.T) {
	node, err := piNode()
	if err != nil {
		t.Skip(err)
	}
	dir := t.TempDir()
	// Stub only the CLI import so the embedded extension runs without an npm install.
	pkg := filepath.Join(dir, "node_modules", "@earendil-works", "pi-coding-agent")
	if err := os.MkdirAll(pkg, 0700); err != nil {
		t.Fatal(err)
	}
	for path, content := range map[string]string{
		filepath.Join(pkg, "package.json"): `{"type":"module","exports":"./index.js"}`,
		filepath.Join(pkg, "index.js"): `export const createBashToolDefinition = () => ({});
export const createPowerShellToolDefinition = createBashToolDefinition;`,
		filepath.Join(dir, "orbit-gate.mts"): string(piGateSource),
		filepath.Join(dir, "test.mjs"): `
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, parse, resolve } from "node:path";
import gate from "./orbit-gate.mts";

const home = homedir();
const workspace = resolve("workspace");
const privateParent = resolve("private");
const agent = join(privateParent, "agent");
const local = join(home, ".pi", "agent");
for (const dir of [workspace, agent, local]) mkdirSync(dir, { recursive: true });
const config = resolve("config.json");
process.env.ORBIT_PI_GATE = config;
writeFileSync(config, JSON.stringify({ protocol: "orbit-pi-gate/v1", nonce: "test", hidden: [agent, local] }));

let call;
let asked;
gate({
  on(name, handler) { if (name === "tool_call") call = handler; },
  registerTool() {},
  registerCommand() {},
  getAllTools() { return []; },
});
async function check(toolName, cwd, path, expected) {
  asked = undefined;
  const input = path === undefined ? {} : { path };
  const result = await call({ toolName, input }, {
    cwd, hasUI: true,
    ui: { select(request) { asked = JSON.parse(request); return "allow_once"; } },
  });
  if (expected === undefined) {
    assert.deepEqual(result, {
      block: true,
      reason: "Blocked by Orbit gate: access to PI_CODING_AGENT_DIR is forbidden",
    });
    assert.equal(asked, undefined);
  } else {
    assert.equal(result, undefined);
    assert.equal(asked?.path, expected);
  }
}
const blocked = ["~", "~/.pi", privateParent, agent, local, parse(home).root];
if (process.platform !== "win32") {
  const alias = join(workspace, "alias");
  symlinkSync(privateParent, alias);
  blocked.push(alias);
}
for (const tool of ["grep", "find", "ls"]) {
  for (const path of blocked) await check(tool, workspace, path);
  await check(tool, home);
  await check(tool, workspace, undefined, workspace);
  await check(tool, workspace, ".", workspace);
}
await check("read", workspace, privateParent, privateParent);
`,
	} {
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, node, "test.mjs")
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "HOME="+filepath.Join(dir, "home"), "USERPROFILE="+filepath.Join(dir, "home"))
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("gate search tests: %v\n%s", err, output)
	}
}

// The launch line is the contract's (§2): no extension but the gate, no project-local files or context files, the
// session's own conversation file, Orbit's instructions appended from a file, the model and thinking level asked.
func TestPreparePiLaunchArgsAndGate(t *testing.T) {
	_, local := piTestHome(t)
	_, entry := stubPiRuntime(t)
	work, err := dshCanonicalDir(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	job := &ClaimedSession{SessionID: "pi-launch-session", Agent: AgentExecConfig{Model: "orbit-anthropic/claude-sonnet-5-5", Effort: "High",
		SystemPrompt: "Agent's own instructions.", Env: map[string]string{piModelsJSONVar: piTestModelsJSON}}}
	root, err := piSessionRoot(job.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	mcp, err := piMCPServers(job)
	if err != nil {
		t.Fatal(err)
	}
	spec, err := preparePiLaunch(piLaunchInput{job: job, cwd: work, root: root, mcp: mcp})
	if err != nil {
		t.Fatal(err)
	}
	gatePath := filepath.Join(spec.Root, "gate", "orbit-gate.ts")
	want := []string{entry, "--mode", "rpc", "--no-extensions", "-na", "-nc", "-e", gatePath, "-e", "builtin:mcp", "-e", "builtin:codemode",
		"--session", filepath.Join(spec.Root, "session.jsonl"), "--append-system-prompt", filepath.Join(spec.Root, "gate", "system-prompt.md"),
		"--model", "orbit-anthropic/claude-sonnet-5-5", "--thinking", "high"}
	if !reflect.DeepEqual(spec.Args, want) {
		t.Fatalf("args =\n%q\nwant\n%q", spec.Args, want)
	}
	if spec.Builtin || spec.credentialSource() != "byok" || !reflect.DeepEqual(spec.Secrets, []string{"sk-ant-p3-synthetic-key-0001"}) {
		t.Errorf("credentials = builtin %v, %q, secrets %q", spec.Builtin, spec.credentialSource(), spec.Secrets)
	}
	if source, err := os.ReadFile(gatePath); err != nil || string(source) != string(piGateSource) {
		t.Errorf("the gate written is not the embedded one (%v)", err)
	}
	prompt, err := os.ReadFile(filepath.Join(spec.Root, "gate", "system-prompt.md"))
	if err != nil || !strings.HasPrefix(string(prompt), "Agent's own instructions.") || !strings.Contains(string(prompt), "orbit") {
		t.Errorf("system prompt = %q (%v)", prompt, err)
	}
	gate := piTestGateConfig(t, spec)
	localReal, _ := filepath.EvalSymlinks(local)
	if gate.Protocol != piGateProtocol || gate.Nonce != spec.Nonce || len(spec.Nonce) != 32 || gate.ReadOnly || gate.AutoBash != nil {
		t.Errorf("gate = %+v", gate)
	}
	if !reflect.DeepEqual(gate.Hidden, []string{spec.Root, localReal}) {
		t.Errorf("hidden = %q, want the session's root and the runner's own configuration", gate.Hidden)
	}
	if !slices.Contains(gate.ScrubEnv, "ANTHROPIC_API_KEY") || !slices.Contains(gate.ScrubEnv, "PI_CODING_AGENT_DIR") ||
		!slices.Contains(gate.ScrubPrefixes, "ORBIT_PI_") {
		t.Errorf("scrub = %q %q", gate.ScrubEnv, gate.ScrubPrefixes)
	}
	if gate.MCPServers["orbit"] == nil {
		t.Errorf("the gate registers no Orbit server: %v", gate.MCPServers)
	}
	for _, name := range []string{"orbit-gate.ts", "config.json", "system-prompt.md"} {
		if info, err := os.Stat(filepath.Join(spec.Root, "gate", name)); err != nil || (!isWindows() && info.Mode().Perm()&0o077 != 0) {
			t.Errorf("%s: %v %v, want a private file", name, info, err)
		}
	}

	// A read-only SubAgent: PI's read tool alone, no MCP, its conversation in memory.
	child, err := preparePiLaunch(piLaunchInput{job: job, cwd: work, root: filepath.Join(t.TempDir(), "child"), readOnly: true, noSession: true})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(child.Args, "--tools") || !slices.Contains(child.Args, "--no-session") || slices.Contains(child.Args, "builtin:mcp") ||
		slices.Contains(child.Args, "--session") {
		t.Errorf("read-only args = %q", child.Args)
	}
	if !piTestGateConfig(t, child).ReadOnly {
		t.Error("a read-only SubAgent's gate does not refuse other tools")
	}

	// PI's private directory never lies in the workspace, where a tool could reach the key.
	if _, err := preparePiLaunch(piLaunchInput{job: job, cwd: work, root: filepath.Join(work, ".pi-root")}); err == nil ||
		!strings.Contains(err.Error(), "outside the workspace") {
		t.Errorf("a root inside the workspace = %v", err)
	}
}

// A session moved to another workspace on the same runner: PI is launched in the new working directory on the very
// same --session file, which is keyed by the session and not by the directory, so the conversation goes on natively.
func TestPiSameRunnerMoveKeepsTheSessionFileInTheNewCwd(t *testing.T) {
	piTestHome(t)
	stubPiRuntime(t)
	job := &ClaimedSession{SessionID: "pi-moved-session", Agent: AgentExecConfig{Env: map[string]string{piModelsJSONVar: piTestModelsJSON}}}
	root, err := piSessionRoot(job.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	launch := func() piLaunchSpec {
		t.Helper()
		work, err := dshCanonicalDir(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		spec, err := preparePiLaunch(piLaunchInput{job: job, cwd: work, root: root})
		if err != nil {
			t.Fatal(err)
		}
		if spec.Cwd != work {
			t.Fatalf("Pi launches in %q, want the workspace %q", spec.Cwd, work)
		}
		return spec
	}
	before := launch()
	entries := `{"type":"message","id":"m1","message":{"role":"user","content":"the code is HERON-42"}}` + "\n" +
		`{"type":"message","id":"m2","message":{"role":"assistant","content":"Noted."}}` + "\n"
	header := fmt.Sprintf(`{"type":"session","version":3,"id":"pi-conv","cwd":%q}`, before.Cwd)
	if err := os.WriteFile(before.SessionFile, []byte(header+"\n"+entries), 0o600); err != nil {
		t.Fatal(err)
	}
	after := launch()
	if before.Cwd == after.Cwd {
		t.Fatal("the two workspaces share a directory")
	}
	sessionArg := func(spec piLaunchSpec) string {
		i := slices.Index(spec.Args, "--session")
		if i < 0 || i+1 >= len(spec.Args) {
			t.Fatalf("no --session in %q", spec.Args)
		}
		return spec.Args[i+1]
	}
	if sessionArg(before) != sessionArg(after) || after.SessionFile != filepath.Join(after.Root, "session.jsonl") ||
		sessionArg(after) != after.SessionFile {
		t.Errorf("--session %q before the move, %q after it (file %q): want the same file", sessionArg(before), sessionArg(after), after.SessionFile)
	}
	// PI works in the cwd its header records, so the header follows the workspace and the conversation is kept.
	data, err := os.ReadFile(after.SessionFile)
	if err != nil {
		t.Fatal(err)
	}
	first, rest, _ := strings.Cut(string(data), "\n")
	var got struct{ Type, ID, Cwd string }
	if err := json.Unmarshal([]byte(first), &got); err != nil {
		t.Fatal(err)
	}
	if got.Type != "session" || got.ID != "pi-conv" || got.Cwd != after.Cwd || rest != entries {
		t.Errorf("after the move the file is %q, want the header in %q and the entries unchanged", data, after.Cwd)
	}
}

func piEnvMap(env []string) map[string]string {
	out := map[string]string{}
	for _, pair := range env {
		if key, value, ok := strings.Cut(pair, "="); ok {
			out[key] = value
		}
	}
	return out
}

// PI's own environment carries no BYOK key and nothing PI would read as its configuration from the workspace; the
// runner's provider credentials reach a built-in PI only, and the gate scrubs them from every command either way.
func TestPiProcessEnvKeepsCredentialsFromTools(t *testing.T) {
	piTestHome(t)
	stubPiRuntime(t)
	t.Setenv("ANTHROPIC_API_KEY", "sk-ant-runner-own")
	work := t.TempDir()
	workspaceEnv := map[string]string{"FOO": "bar", "PI_PROVIDER": "evil", "ORBIT_PI_EXTRA": "x", "ORBIT_SESSION_ID": "spoofed"}
	byokEnv := map[string]string{piModelsJSONVar: piTestModelsJSON}
	for k, v := range workspaceEnv {
		byokEnv[k] = v
	}
	launch := func(env map[string]string) map[string]string {
		job := &ClaimedSession{SessionID: "pi-env-session", Agent: AgentExecConfig{Env: env}}
		spec, err := preparePiLaunch(piLaunchInput{job: job, cwd: work, root: filepath.Join(t.TempDir(), "root")})
		if err != nil {
			t.Fatal(err)
		}
		return piEnvMap(spec.Env)
	}
	byok := launch(byokEnv)
	for _, key := range []string{piModelsJSONVar, "ANTHROPIC_API_KEY", "PI_PROVIDER", "ORBIT_PI_EXTRA"} {
		if _, ok := byok[key]; ok {
			t.Errorf("a BYOK Pi's environment has %s", key)
		}
	}
	for _, value := range byok {
		if strings.Contains(value, "sk-ant-p3-synthetic-key-0001") {
			t.Errorf("the BYOK key is in Pi's environment: %q", value)
		}
	}
	if byok["FOO"] != "bar" || byok["PI_OFFLINE"] != "1" || byok["PI_CODING_AGENT_DIR"] == "" || byok[piGateEnvVar] == "" {
		t.Errorf("env = %v", byok)
	}
	if byok["ORBIT_SESSION_ID"] != publicID("pi-env-session") {
		t.Errorf("ORBIT_SESSION_ID = %q: the workspace may not name the session", byok["ORBIT_SESSION_ID"])
	}
	if builtin := launch(map[string]string{"FOO": "bar"}); builtin["ANTHROPIC_API_KEY"] != "sk-ant-runner-own" {
		t.Errorf("a built-in Pi lacks the runner's own credential")
	}
}

// piTestBridge is a bridge for one session in mode, its workspace a directory of the test's.
func piTestBridge(t *testing.T, job *ClaimedSession, mode string) *piPermissionBridge {
	t.Helper()
	piTestHome(t)
	work, err := dshCanonicalDir(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if job.SessionID == "" {
		job.SessionID = "pi-permission-session"
	}
	return newPiPermissionBridge(job, work, func() string { return mode }, nil)
}

func piTestAsk(tool string, input map[string]interface{}) piToolAsk {
	return piToolAsk{ToolCallID: "call-1", Tool: tool, Name: piCanonicalTool(tool), Input: piCanonicalInput(tool, input, "")}
}

func TestPiPermissionDecisionsByMode(t *testing.T) {
	outside := filepath.Join(t.TempDir(), "outside.txt")
	type check struct {
		mode string
		ask  func(work string) piToolAsk
		want piVerdict
	}
	write := func(work string) piToolAsk {
		return piTestAsk("write", map[string]interface{}{"path": filepath.Join(work, "a.txt"), "content": "x"})
	}
	writeOutside := func(string) piToolAsk {
		return piTestAsk("write", map[string]interface{}{"path": outside, "content": "x"})
	}
	read := func(work string) piToolAsk {
		return piTestAsk("read", map[string]interface{}{"path": filepath.Join(work, "a.txt")})
	}
	bash := func(cmd string) func(string) piToolAsk {
		return func(string) piToolAsk { return piTestAsk("bash", map[string]interface{}{"command": cmd}) }
	}
	mcp := func(name string, readOnly bool) func(string) piToolAsk {
		return func(string) piToolAsk {
			return piToolAsk{ToolCallID: "call-1", Tool: name, Name: name, Input: map[string]interface{}{}, ReadOnly: readOnly}
		}
	}
	codemode := func(string) piToolAsk { return piTestAsk("codemode", map[string]interface{}{"code": "1"}) }
	for i, c := range []check{
		{"default", read, piAllow},
		{"default", codemode, piAllow},
		{"default", mcp("mcp__orbit__task_get", false), piAllow},
		{"default", write, piAsk},
		{"default", bash("ls"), piAsk},
		{"default", mcp("mcp__github__create_issue", false), piAsk},
		{"plan", read, piAllow},
		{"plan", mcp("mcp__orbit__task_create", false), piAllow},
		{"plan", mcp("mcp__docs__search", true), piAllow},
		{"plan", mcp("mcp__github__create_issue", false), piDeny},
		{"plan", write, piDeny},
		{"plan", bash("ls"), piDeny},
		{"dontAsk", read, piAllow},
		{"dontAsk", bash("ls"), piDeny},
		{"dontAsk", write, piDeny},
		{"bypassPermissions", bash("rm -rf /tmp/x"), piAllow},
		{"bypassPermissions", writeOutside, piAllow},
		{"acceptEdits", write, piAllow},
		{"acceptEdits", writeOutside, piAsk},
		{"acceptEdits", bash("ls"), piAsk},
		{"auto", write, piAllow},
		{"auto", writeOutside, piAsk},
	} {
		b := piTestBridge(t, &ClaimedSession{}, c.mode)
		ask := c.ask(b.workspace)
		if got, reason := b.decide(c.mode, ask); got != c.want {
			t.Errorf("%d: %s %s %v = %v (%s), want %v", i, c.mode, ask.Name, ask.Input, got, reason, c.want)
		}
	}
}

// The agent's own rules come first: a disallowed tool is refused in every mode, an allowed one runs unasked, and a
// read-only SubAgent only reads.
func TestPiPermissionRulesAndReadOnlySubagent(t *testing.T) {
	job := &ClaimedSession{Agent: AgentExecConfig{DisallowedTools: []string{"Bash(git push:*)", "mcp__github__delete_repo"},
		AllowedTools: []string{"mcp__github__create_issue"}}}
	b := piTestBridge(t, job, "bypassPermissions")
	if got, reason := b.decide("bypassPermissions", piTestAsk("bash", map[string]interface{}{"command": "git push origin main"})); got != piDeny ||
		!strings.Contains(reason, "disallowedTools") {
		t.Errorf("a disallowed command in Bypass = %v (%s)", got, reason)
	}
	if got, _ := b.decide("bypassPermissions", piTestAsk("bash", map[string]interface{}{"command": "git status"})); got != piAllow {
		t.Errorf("a command the rule does not name = %v", got)
	}
	if got, _ := b.decide("bypassPermissions", piToolAsk{Tool: "mcp__github__delete_repo", Name: "mcp__github__delete_repo"}); got != piDeny {
		t.Errorf("a disallowed MCP tool = %v", got)
	}
	if got, _ := b.decide("default", piToolAsk{Tool: "mcp__github__create_issue", Name: "mcp__github__create_issue"}); got != piAllow {
		t.Errorf("an allowed MCP tool asked = %v", got)
	}
	if rule, ok := piDisallowed([]string{"Read"}, piTestAsk("read", map[string]interface{}{"path": "/x"})); !ok || rule != "Read" {
		t.Errorf("a bare tool rule = %q %v", rule, ok)
	}
	if _, ok := piDisallowed([]string{"Read(/secret/*)"}, piTestAsk("read", map[string]interface{}{"path": "/public/x"})); ok {
		t.Error("a path rule refused a path it does not name")
	}
	if _, ok := piDisallowed([]string{"Read(/secret/*)"}, piTestAsk("read", map[string]interface{}{"path": "/secret/x"})); !ok {
		t.Error("a path rule let the path it names through")
	}

	sub := &ClaimedSession{readonlySubagent: true, readonlyParentMode: func() string { return "bypassPermissions" }}
	sb := piTestBridge(t, sub, "bypassPermissions")
	if got, _ := sb.decide("bypassPermissions", piTestAsk("read", map[string]interface{}{"path": "/x"})); got != piAllow {
		t.Errorf("a read-only SubAgent's read = %v", got)
	}
	for _, ask := range []piToolAsk{piTestAsk("edit", map[string]interface{}{"path": "/x"}), piTestAsk("bash", map[string]interface{}{"command": "ls"}),
		{Tool: "mcp__orbit__task_create", Name: "mcp__orbit__task_create"}} {
		if got, _ := sb.decide("bypassPermissions", ask); got != piDeny {
			t.Errorf("a read-only SubAgent's %s = %v", ask.Name, got)
		}
	}
}

// The gate's dialog is read as the call it carries: the recording's title (no kind) and the gate's own.
func TestPiParseToolDialog(t *testing.T) {
	ask, ok := piParseToolDialog(piDialog{ID: "d1", Method: "select", Options: []string{"allow_once", "deny"},
		Title: `{"toolCallId":"toolu_par_1","toolName":"read","input":{"path":"/work/repo/sample.txt"},"hasSignal":false}`})
	if !ok || ask.ToolCallID != "toolu_par_1" || ask.Name != "Read" || ask.Input["file_path"] != "/work/repo/sample.txt" {
		t.Fatalf("recorded dialog = %+v, %v", ask, ok)
	}
	ask, ok = piParseToolDialog(piDialog{Method: "select", Options: []string{"allow_once", "deny"},
		Title: `{"kind":"orbit_tool_call","toolCallId":"c2","parentToolCallId":"cm1","toolName":"edit","input":{"path":"a.go",` +
			`"edits":[{"oldText":"x","newText":"y"}]},"path":"/work/a.go","cwd":"/work","readOnlyHint":false}`})
	if !ok || ask.ParentID != "cm1" || ask.Name != "Edit" || ask.Input["file_path"] != "/work/a.go" ||
		ask.Input["old_string"] != "x" || ask.Input["new_string"] != "y" {
		t.Fatalf("gate dialog = %+v, %v", ask, ok)
	}
	single := piCanonicalInput("edit", map[string]interface{}{"path": "b.go", "oldText": "a", "newText": "b"}, "")
	if single["old_string"] != "a" || single["new_string"] != "b" || single["oldText"] != nil {
		t.Errorf("single edit = %v", single)
	}
	for name, d := range map[string]piDialog{
		"not a select":  {Method: "confirm", Options: []string{"allow_once"}, Title: `{"toolName":"read"}`},
		"no allow":      {Method: "select", Options: []string{"yes", "no"}, Title: `{"toolName":"read"}`},
		"not JSON":      {Method: "select", Options: []string{"allow_once"}, Title: "Run read?"},
		"another kind":  {Method: "select", Options: []string{"allow_once"}, Title: `{"kind":"other","toolName":"read"}`},
		"no tool named": {Method: "select", Options: []string{"allow_once"}, Title: `{"kind":"orbit_tool_call"}`},
	} {
		if _, ok := piParseToolDialog(d); ok {
			t.Errorf("%s was read as a tool call", name)
		}
	}
}

type piTestAnswers struct {
	mu     sync.Mutex
	values map[string]string
	got    chan string
}

func newPiTestAnswers() *piTestAnswers {
	return &piTestAnswers{values: map[string]string{}, got: make(chan string, 16)}
}

func (a *piTestAnswers) answer(id, value string) error {
	a.mu.Lock()
	a.values[id] = value
	a.mu.Unlock()
	a.got <- id
	return nil
}

func (a *piTestAnswers) wait(t *testing.T, id string) string {
	t.Helper()
	deadline := time.After(10 * time.Second)
	for {
		a.mu.Lock()
		value, ok := a.values[id]
		a.mu.Unlock()
		if ok {
			return value
		}
		select {
		case <-a.got:
		case <-deadline:
			t.Fatalf("dialog %s was never answered", id)
		}
	}
}

func piTestDialog(id, tool string, input map[string]interface{}) piDialog {
	title, _ := json.Marshal(map[string]interface{}{"kind": "orbit_tool_call", "toolCallId": "call-" + id, "toolName": tool, "input": input})
	return piDialog{ID: id, Method: "select", Title: string(title), Options: []string{piAllowOnce, "deny"}}
}

// What the mode leaves to a person is put on Orbit's card, and the card's answer is the gate's: an Allow runs the
// call once, a Deny refuses it with the person's words, and a turn that ends first withdraws the card.
func TestPiBridgeCardAnswersTheGate(t *testing.T) {
	answers := newPiTestAnswers()
	var events dshProcessEvents
	b := piTestBridge(t, &ClaimedSession{}, "default")
	b.emit = events.emit
	b.answer = answers.answer
	decisions := map[string]*ApprovalDecisionResponse{
		"call-allow": {ID: "card-1", Status: "ALLOWED", DecidedByID: "owner"},
		"call-deny":  {ID: "card-2", Status: "DENIED", Message: "not on main"},
	}
	var cardsMu sync.Mutex
	var cards []string
	b.card = func(ctx context.Context, toolName string, input interface{}, toolUseID string) (*ApprovalDecisionResponse, error) {
		cardsMu.Lock()
		cards = append(cards, toolName+" "+firstString(mapValue(input), "command")+" "+toolUseID)
		cardsMu.Unlock()
		if decision := decisions[toolUseID]; decision != nil {
			return decision, nil
		}
		<-ctx.Done()
		return nil, ctx.Err()
	}

	// Before a turn opens, nothing is asked: the gate is answered at once.
	b.request(piTestDialog("early", "bash", map[string]interface{}{"command": "ls"}))
	if got := answers.wait(t, "early"); got != "deny:the turn is ending" {
		t.Errorf("a dialog outside a turn = %q", got)
	}
	b.begin("turn-1")
	b.request(piTestDialog("allow", "bash", map[string]interface{}{"command": "make build"}))
	b.request(piTestDialog("deny", "bash", map[string]interface{}{"command": "git push"}))
	b.request(piTestDialog("read", "read", map[string]interface{}{"path": filepath.Join(b.workspace, "a.txt")}))
	b.request(piDialog{ID: "garbled", Method: "select", Title: "Run something?", Options: []string{piAllowOnce}})
	if got := answers.wait(t, "allow"); got != piAllowOnce {
		t.Errorf("an allowed card = %q", got)
	}
	if got := answers.wait(t, "deny"); got != "deny:not on main" {
		t.Errorf("a denied card = %q", got)
	}
	if got := answers.wait(t, "read"); got != piAllowOnce {
		t.Errorf("a read = %q", got)
	}
	if got := answers.wait(t, "garbled"); !strings.HasPrefix(got, "deny:") {
		t.Errorf("a dialog Orbit cannot read = %q", got)
	}
	b.request(piTestDialog("pending", "bash", map[string]interface{}{"command": "make deploy"}))
	piWaitFor(t, "the pending card", b.hasPending)
	b.close()
	if got := answers.wait(t, "pending"); got != "deny:the turn ended before anyone answered" {
		t.Errorf("a card the turn outlived = %q", got)
	}
	b.wait()
	cardsMu.Lock()
	defer cardsMu.Unlock()
	slices.Sort(cards)
	if !reflect.DeepEqual(cards, []string{"Bash git push call-deny", "Bash make build call-allow", "Bash make deploy call-pending"}) {
		t.Errorf("cards = %q; a read must not ask", cards)
	}
}

func piWaitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func piTestMapper() (*piEventMapper, *dshProcessEvents) {
	events := &dshProcessEvents{}
	return newPiEventMapper("pi-runtime", events.emit, nil), events
}

func piKinds(events []dshProcessEvent, kind string) []map[string]interface{} {
	var out []map[string]interface{}
	for _, ev := range events {
		if ev.typ == kind {
			out = append(out, ev.payload)
		}
	}
	return out
}

// A turn's report: its last reply, every model call's usage and cost, a tool PI never closed closed as failed, and
// how it ended read from the last assistant message.
func TestPiEventMapperSettlesATurn(t *testing.T) {
	m, events := piTestMapper()
	m.begin("turn-1")
	for _, ev := range []string{
		`{"type":"turn_start"}`,
		`{"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"hmm"}}`,
		`{"type":"message_update","assistantMessageEvent":{"type":"thinking_end","content":"hmm, read it"}}`,
		`{"type":"message_update","assistantMessageEvent":{"type":"text_end","content":"Reading."}}`,
		`{"type":"message_end","message":{"role":"assistant","stopReason":"toolUse","usage":{"input":100,"output":20,"cacheRead":5,"cacheWrite":7,"reasoning":4,"cost":{"total":0.5}}}}`,
		`{"type":"tool_execution_start","toolCallId":"t1","toolName":"read","args":{"path":"/w/a.txt"}}`,
		`{"type":"tool_execution_update","toolCallId":"t1","partialResult":{"content":[{"type":"text","text":"partial"}]}}`,
		`{"type":"tool_execution_end","toolCallId":"t1","isError":false,"result":{"content":[{"type":"text","text":"file body"}]}}`,
		`{"type":"tool_execution_start","toolCallId":"t2","toolName":"mcp__github__get_issue","args":{"n":1},"parentToolCallId":"cm"}`,
		`{"type":"turn_start"}`,
		`{"type":"message_update","assistantMessageEvent":{"type":"text_end","content":"Done."}}`,
		`{"type":"message_end","message":{"role":"assistant","stopReason":"stop","usage":{"input":200,"output":30,"cost":{"total":0.25}}}}`,
		`{"type":"message_end","message":{"role":"user","usage":{"input":999}}}`,
	} {
		var msg map[string]interface{}
		if err := json.Unmarshal([]byte(ev), &msg); err != nil {
			t.Fatal(err)
		}
		m.handle(msg)
	}
	m.setContext(map[string]interface{}{"contextUsage": map[string]interface{}{"tokens": 4321.0, "contextWindow": 200000.0}})
	req, ok := m.settle("turn-1", false, nil)
	if !ok {
		t.Fatal("the turn did not settle")
	}
	wantUsage := TokenUsage{InputTokens: 300, OutputTokens: 50, CacheReadInputTokens: 5, CacheCreationInputTokens: 7}
	if req.Status != stSucceeded || req.Result != "Done." || req.CostUsd != 0.75 || *req.Usage != wantUsage {
		t.Errorf("report = %+v usage %+v", req, *req.Usage)
	}
	all := events.snapshot()
	uses := piKinds(all, evToolUse)
	if len(uses) != 2 || uses[0]["name"] != "Read" || mapValue(uses[0]["input"])["file_path"] != "/w/a.txt" ||
		uses[1]["mcpServer"] != "github" || uses[1]["mcpTool"] != "get_issue" || uses[1]["parentToolUseId"] != "cm" {
		t.Errorf("tool uses = %v", uses)
	}
	results := piKinds(all, evToolResult)
	if len(results) != 2 || results[0]["content"] != "file body" || results[1]["toolUseId"] != "t2" || results[1]["isError"] != true {
		t.Errorf("tool results = %v; the open tool must close as failed", results)
	}
	if outputs := piKinds(all, evToolOutput); len(outputs) != 1 || outputs[0]["content"] != "partial" {
		t.Errorf("tool output = %v", outputs)
	}
	ends := piKinds(all, evTurnEnd)
	if len(ends) != 1 || ends[0]["contextTokens"] != 4321 || ends[0]["contextWindow"] != 200000 || ends[0]["reasoningTokens"] != 4 ||
		ends[0]["stopReason"] != "stop" {
		t.Errorf("turn end = %v", ends)
	}
	if _, again := m.settle("turn-1", false, nil); again {
		t.Error("a turn settled twice")
	}

	for name, tc := range map[string]struct {
		stopped bool
		err     error
		message string
		status  string
		subtype string
	}{
		"aborted":        {message: `{"role":"assistant","stopReason":"aborted"}`, status: stInterrupted, subtype: "interrupted"},
		"stopped":        {stopped: true, message: `{"role":"assistant","stopReason":"stop"}`, status: stInterrupted, subtype: "interrupted"},
		"model error":    {message: `{"role":"assistant","stopReason":"error","errorMessage":"429 rate limited"}`, status: stFailed, subtype: "error"},
		"output limit":   {message: `{"role":"assistant","stopReason":"length"}`, status: stFailed, subtype: "max_tokens"},
		"prompt refused": {err: errors.New("Pi did not take the prompt"), status: stFailed, subtype: "error"},
	} {
		m, _ := piTestMapper()
		m.begin("turn-2")
		var message map[string]interface{}
		if tc.message != "" {
			_ = json.Unmarshal([]byte(tc.message), &message)
			m.handle(map[string]interface{}{"type": "message_end", "message": message})
		}
		req, _ := m.settle("turn-2", tc.stopped, tc.err)
		if req.Status != tc.status || req.Subtype != tc.subtype {
			t.Errorf("%s: %s/%s, want %s/%s", name, req.Status, req.Subtype, tc.status, tc.subtype)
		}
		if name == "model error" && req.Error != "429 rate limited" {
			t.Errorf("model error = %q", req.Error)
		}
		if tc.status == stFailed && (req.Admission == nil || !*req.Admission) {
			t.Errorf("%s: a turn that produced nothing is not marked admissible: %v", name, req.Admission)
		}
	}
}

type piTestCompletions struct {
	mu   sync.Mutex
	reqs []TurnCompleteRequest
}

func (c *piTestCompletions) complete(req TurnCompleteRequest, _ ...context.Context) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.reqs = append(c.reqs, req)
	return nil
}

func (c *piTestCompletions) of(turnID string) []TurnCompleteRequest {
	c.mu.Lock()
	defer c.mu.Unlock()
	var out []TurnCompleteRequest
	for _, req := range c.reqs {
		if req.TurnID == turnID {
			out = append(out, req)
		}
	}
	return out
}

// A steer goes only into the turn it was meant for, is written when PI queues it, acknowledged when the gate's claim
// receipt shows PI read it, and fails as retryable when the turn settles without reading it.
func TestPiSteerCoordinator(t *testing.T) {
	piTestHome(t)
	var events dshProcessEvents
	var completions piTestCompletions
	state := piSteerState{activeID: "turn-1"}
	var stateMu sync.Mutex
	var sent []string
	sendErr := error(nil)
	job := &ClaimedSession{SessionID: "pi-steer-session"}
	c := newPiSteerCoordinator(context.Background(), nil, job, "pi-runtime", func(_ context.Context, text string) error {
		stateMu.Lock()
		defer stateMu.Unlock()
		sent = append(sent, text)
		return sendErr
	}, events.emit, completions.complete, func() piSteerState {
		stateMu.Lock()
		defer stateMu.Unlock()
		return state
	})
	deliveries := func(turnID string) []string {
		var out []string
		for _, ev := range events.snapshot() {
			if ev.typ == evUserDelivery && ev.turn == turnID {
				out = append(out, asString(ev.payload["delivery"]))
			}
		}
		return out
	}

	c.deliver(&RunInboxResponse{TurnID: "steer-1", Kind: "steer", Content: "change plan", TargetTurnID: "turn-1"})
	c.receipt("an unrelated prompt")
	c.receipt("change plan")
	c.wait()
	if got := deliveries("steer-1"); !reflect.DeepEqual(got, []string{string(deliveryWritten), string(deliveryAcknowledged)}) {
		t.Errorf("steer-1 deliveries = %q", got)
	}
	if got := completions.of("steer-1"); len(got) != 1 || got[0].Status != stSucceeded || got[0].Subtype != subtypeSteer {
		t.Errorf("steer-1 completions = %+v", got)
	}

	c.deliver(&RunInboxResponse{TurnID: "steer-1", Kind: "steer", Content: "change plan"})
	if len(sent) != 1 {
		t.Errorf("a duplicate steer was sent again: %q", sent)
	}

	c.deliver(&RunInboxResponse{TurnID: "steer-2", Kind: "steer", Content: "too late", TargetTurnID: "turn-0"})
	if got := completions.of("steer-2"); len(got) != 1 || got[0].Status != stFailed {
		t.Errorf("a steer for another turn = %+v", got)
	}
	c.deliver(&RunInboxResponse{TurnID: "steer-3", Kind: "steer", Content: "requeue me", TargetTurnID: "turn-0", SteerRequeue: true})
	if got := completions.of("steer-3"); len(got) != 1 || got[0].Subtype != subtypeSteerRequeue {
		t.Errorf("a requeueable steer for another turn = %+v", got)
	}

	stateMu.Lock()
	state.waitingApproval = true
	stateMu.Unlock()
	c.deliver(&RunInboxResponse{TurnID: "steer-4", Kind: "steer", Content: "while a card waits"})
	if got := completions.of("steer-4"); len(got) != 1 || got[0].Status != stFailed || !strings.Contains(got[0].Result, "pending approval") {
		t.Errorf("a steer while a card waits = %+v", got)
	}
	stateMu.Lock()
	state.waitingApproval = false
	sendErr = &piCommandError{Command: "steer", Message: "Agent is not running"}
	stateMu.Unlock()
	c.deliver(&RunInboxResponse{TurnID: "steer-5", Kind: "steer", Content: "refused", SteerRequeue: true})
	if got := completions.of("steer-5"); len(got) != 1 || got[0].Subtype != subtypeSteerRequeue {
		t.Errorf("a steer Pi refused as idle = %+v", got)
	}

	stateMu.Lock()
	sendErr = nil
	stateMu.Unlock()
	c.deliver(&RunInboxResponse{TurnID: "steer-6", Kind: "steer", Content: "never read"})
	c.settleUnclaimed()
	if got := deliveries("steer-6"); !reflect.DeepEqual(got, []string{string(deliveryWritten), string(deliveryFailed)}) {
		t.Errorf("steer-6 deliveries = %q", got)
	}
	if got := completions.of("steer-6"); len(got) != 1 || got[0].Status != stFailed || !strings.Contains(got[0].Result, "not delivered") {
		t.Errorf("an unread steer = %+v", got)
	}
	c.receipt("never read")
	c.wait()
	if got := completions.of("steer-6"); len(got) != 1 {
		t.Errorf("a receipt after the turn settled settled the steer again: %+v", got)
	}
}

// PI can read a steer before it answers the command, so the claim receipt can come while the steer is still being sent.
// It is reported written first all the same, and a steer PI has read counts as delivered whatever the answer says.
func TestPiSteerReceiptBeforeTheAnswerIsReportedInOrder(t *testing.T) {
	piTestHome(t)
	for name, answer := range map[string]error{"queued": nil, "no answer in time": context.DeadlineExceeded} {
		t.Run(name, func(t *testing.T) {
			var events dshProcessEvents
			var completions piTestCompletions
			var c *piSteerCoordinator
			c = newPiSteerCoordinator(context.Background(), nil, &ClaimedSession{SessionID: "pi-steer-session"}, "pi-runtime",
				func(_ context.Context, text string) error {
					c.receipt(text)
					time.Sleep(50 * time.Millisecond) // an acknowledgement that does not wait is reported by now
					return answer
				}, events.emit, completions.complete, func() piSteerState { return piSteerState{activeID: "turn-1"} })
			c.deliver(&RunInboxResponse{TurnID: "steer-1", Kind: "steer", Content: "change plan", TargetTurnID: "turn-1"})
			c.wait()
			var got []string
			for _, ev := range events.snapshot() {
				got = append(got, strings.TrimSpace(ev.typ+" "+asString(ev.payload["delivery"])))
			}
			want := []string{evUser + " " + string(deliveryWritten), evUserDelivery + " " + string(deliveryWritten),
				evUserDelivery + " " + string(deliveryAcknowledged)}
			if !reflect.DeepEqual(got, want) {
				t.Errorf("events = %q, want %q", got, want)
			}
			if done := completions.of("steer-1"); len(done) != 1 || done[0].Status != stSucceeded {
				t.Errorf("completions = %+v", done)
			}
		})
	}
}

func TestPiCompactInstructionsAndControls(t *testing.T) {
	for content, want := range map[string]struct {
		instructions string
		compact      bool
	}{
		"/compact":                  {"", true},
		"  /compact  ":              {"", true},
		"/compact keep the API":     {"keep the API", true},
		"/compacting is not a verb": {"", false},
		"please /compact":           {"", false},
		"/compact\nkeep tests":      {"keep tests", true},
	} {
		instructions, compact := piCompactInstructions(content)
		if instructions != want.instructions || compact != want.compact {
			t.Errorf("%q = %q %v", content, instructions, compact)
		}
	}
	if provider, id := piModelRef("orbit-openai/gpt-5.5/fast"); provider != "orbit-openai" || id != "gpt-5.5/fast" {
		t.Errorf("model ref = %q %q", provider, id)
	}
	if provider, id := piModelRef("claude-sonnet-5-5"); provider != "" || id != "claude-sonnet-5-5" {
		t.Errorf("bare model ref = %q %q", provider, id)
	}
	if piThinkingLevel("XHigh") != "xhigh" || piThinkingLevel("ultra") != "" {
		t.Error("thinking levels")
	}
	base := &ClaimedSession{Agent: AgentExecConfig{Model: "a/b", PermissionMode: "default", Env: map[string]string{piModelsJSONVar: "{}"}}}
	same := *base
	same.Agent.Model, same.Agent.PermissionMode, same.Agent.Effort = "a/c", "acceptEdits", "high"
	if piLaunchIdentity(base) != piLaunchIdentity(&same) {
		t.Error("a model, effort or mode change needs a new Pi; they change live")
	}
	for name, change := range map[string]func(*ClaimedSession){
		"auto": func(j *ClaimedSession) { j.Agent.PermissionMode = "auto" },
		"key":  func(j *ClaimedSession) { j.Agent.Env = map[string]string{piModelsJSONVar: `{"providers":{}}`} },
		"mcp": func(j *ClaimedSession) {
			j.Agent.McpConfig = map[string]interface{}{"x": map[string]interface{}{"url": "https://x"}}
		},
		"prompts": func(j *ClaimedSession) { j.Agent.SystemPrompt = "be brief" },
	} {
		changed := *base
		change(&changed)
		if piLaunchIdentity(base) == piLaunchIdentity(&changed) {
			t.Errorf("a %s change runs on in the same Pi", name)
		}
	}
}

func TestPiCatalogModels(t *testing.T) {
	var data map[string]interface{}
	_ = json.Unmarshal([]byte(`{"models":[
		{"provider":"openai","id":"gpt-5.5","name":"GPT-5.5","contextWindow":400000,"reasoning":true},
		{"provider":"anthropic","id":"claude-sonnet-5-5","contextWindow":200000},
		{"provider":"anthropic","id":"claude-sonnet-5-5"},
		{"provider":"","id":"orphan"}]}`), &data)
	got := piCatalogModels(data)
	if len(got) != 2 || got[0].Value != "anthropic/claude-sonnet-5-5" || got[0].Label != "claude-sonnet-5-5 (anthropic)" ||
		got[0].ContextWindow != 200000 || got[1].Value != "openai/gpt-5.5" || got[1].DefaultReasoningLevel != "medium" {
		t.Errorf("catalog = %+v", got)
	}
}
