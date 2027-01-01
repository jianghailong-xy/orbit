package main

import (
	"crypto/rand"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

// How a PI process is launched (docs/pi-runtime-contract.md §2): `node <entry> --mode rpc --no-extensions -na -nc
// -e <orbit-gate.ts> -e builtin:mcp -e builtin:codemode --session <file>`, with PI_OFFLINE=1 and a
// PI_CODING_AGENT_DIR of the session's own. Everything the session keeps lives in one private directory
// outside the workspace, which the gate hides from every tool and Auto's sandbox hides from every command:
//
//	<root>/agent/          PI_CODING_AGENT_DIR (BYOK models.json, or links to the runner's auth.json/models.json)
//	<root>/session.jsonl   the conversation (--session), resumed by the next process
//	<root>/gate/           orbit-gate.ts, its configuration and the appended system prompt
//	<root>/auto/           Auto's sandbox policy and grant socket (prepareAutoLauncher)
//	<root>/orbit-turns.json  which Orbit turns were prompted (piTurnLedger)

const (
	providerPi      = "pi"
	piModelsJSONVar = "ORBIT_PI_MODELS_JSON"
	piGateEnvVar    = "ORBIT_PI_GATE"
	piGateProtocol  = "orbit-pi-gate/v1"
	// Orbit's MCP server is reached through codemode (§5): 100% prompt-cache stable, and every inner call is
	// still one tool_call the gate sees.
	piMCPExposure = "codemode"
)

//go:embed pi-gate/orbit-gate.ts
var piGateSource []byte

// piProviderCredentialEnv are the provider credentials PI reads from its environment (pi-ai's env keys). A
// built-in session's PI gets the runner's own; no command it runs ever does.
var piProviderCredentialEnv = []string{
	"AI_GATEWAY_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_OAUTH_TOKEN", "ANT_LING_API_KEY",
	"AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AZURE_OPENAI_API_KEY", "BASETEN_API_KEY",
	"CEREBRAS_API_KEY", "CLOUDFLARE_API_KEY", "COPILOT_GITHUB_TOKEN", "DEEPSEEK_API_KEY", "FIREWORKS_API_KEY",
	"GEMINI_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_API_KEY", "GROQ_API_KEY", "HF_TOKEN",
	"KIMI_API_KEY", "META_API_KEY", "MINIMAX_API_KEY", "MINIMAX_CN_API_KEY", "MISTRAL_API_KEY", "MOONSHOT_API_KEY",
	"NVIDIA_API_KEY", "OPENAI_API_KEY", "OPENCODE_API_KEY", "OPENROUTER_API_KEY", "QWEN_TOKEN_PLAN_API_KEY",
	"QWEN_TOKEN_PLAN_CN_API_KEY", "QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY", "QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY",
	"QWEN_TOKEN_PLAN_TEAM_API_KEY", "QWEN_TOKEN_PLAN_TEAM_CN_API_KEY", "RADIUS_API_KEY", "TOGETHER_API_KEY",
	"TYPESAFE_API_KEY", "XAI_API_KEY", "XIAOMI_API_KEY", "XIAOMI_TOKEN_PLAN_AMS_API_KEY", "XIAOMI_TOKEN_PLAN_CN_API_KEY",
	"XIAOMI_TOKEN_PLAN_SGP_API_KEY", "ZAI_API_KEY", "ZAI_CODING_CN_API_KEY",
}

// piGateConfig is what orbit-gate.ts reads from ORBIT_PI_GATE.
type piGateConfig struct {
	Protocol      string                            `json:"protocol"`
	Nonce         string                            `json:"nonce"`
	Hidden        []string                          `json:"hidden"`
	ReadOnly      bool                              `json:"readOnly"`
	ScrubEnv      []string                          `json:"scrubEnv"`
	ScrubPrefixes []string                          `json:"scrubPrefixes"`
	PathDrop      []string                          `json:"pathDrop"`
	AutoBash      *piGateAutoBash                   `json:"autoBash"`
	MCPServers    map[string]map[string]interface{} `json:"mcpServers"`
}

type piGateAutoBash struct {
	Helper string `json:"helper"`
	Config string `json:"config"`
}

// piLaunchInput is one PI process to prepare: a session's (piSessionLaunch) or a SubAgent's.
type piLaunchInput struct {
	job  *ClaimedSession
	cwd  string
	root string
	// noSession runs PI on an in-memory session (--no-session).
	noSession bool
	// readOnly launches with `--tools read` and a gate that refuses everything else.
	readOnly bool
	// mcp is what the gate registers; nil loads no MCP support at all.
	mcp map[string]map[string]interface{}
	// prepareAuto readies Auto's sandbox for PI's bash once the directories it hides are known; nil, or a nil
	// launcher, runs PI's bash outside it.
	prepareAuto func(hidden []string) (*piAutoLauncher, error)
}

// piAutoLauncher is the sandbox Auto runs PI's bash in (auto_sandbox.go), prepared before PI starts.
type piAutoLauncher struct {
	sandbox    *autoSandbox
	configPath string
	helper     string
}

// piLaunchSpec is a prepared PI process.
type piLaunchSpec struct {
	Node, Entry string
	Args        []string
	Env         []string
	Cwd         string
	Root        string
	AgentDir    string
	SessionFile string
	Nonce       string
	Hidden      []string
	Builtin     bool
	Model       string
	Thinking    string
	// Auto is the sandbox PI's bash runs in, when Auto's is in force.
	Auto *piAutoLauncher
	// Secrets are the BYOK keys, masked out of whatever PI writes.
	Secrets []string
}

// credentialSource says where the session's model credentials come from, for the launch event.
func (s piLaunchSpec) credentialSource() string {
	if s.Builtin {
		return "runner"
	}
	return "byok"
}

var piSessionIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)

// piSessionRoot is a session's private PI directory.
func piSessionRoot(sessionID string) (string, error) {
	if !piSessionIDPattern.MatchString(sessionID) {
		return "", errors.New("PI_CONFIG_CONFLICT: invalid Orbit session identity")
	}
	return filepath.Join(machineHome(), "pi", "sessions", sessionID), nil
}

// piBaseEnv is the environment every PI process starts from: no runner secret, the runner's locale, proxy and
// certificates, and the service PATH its tools need.
func piBaseEnv() []string {
	keys := []string{"USER", "LOGNAME", "LANG", "LC_ALL", "TERM", "TMPDIR", "SHELL",
		"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy",
		"SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "NODE_USE_ENV_PROXY"}
	env := append([]string{"HOME=" + userHome(), "PATH=" + piServicePath(), envRunnerChild + "=1"}, windowsProcessEnv()...)
	if runtime.GOOS == "windows" {
		keys = append(keys, "USERPROFILE", "APPDATA", "LOCALAPPDATA")
	}
	for _, key := range keys {
		if value, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+value)
		}
	}
	return env
}

// piRunnerProviderEnv is the runner's own provider credentials, which a built-in session's PI may use.
func piRunnerProviderEnv() []string {
	var env []string
	for _, key := range piProviderCredentialEnv {
		if value := os.Getenv(key); value != "" {
			env = append(env, key+"="+value)
		}
	}
	return env
}

// piGateScrub is what the gate removes from every command's environment: PI's own variables, the gate's, and
// every provider credential.
func piGateScrub() (keys, prefixes []string) {
	keys = append([]string{"PI_CODING_AGENT_DIR", piGateEnvVar, piModelsJSONVar, "PI_OFFLINE"}, piProviderCredentialEnv...)
	return keys, []string{"PI_SESSION_", "PI_PROVIDER", "PI_MODEL", "PI_REASONING", "ORBIT_PI_"}
}

func piNonce() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

// preparePiLaunch writes the session's agent directory, gate and prompt, and returns the process to start.
func preparePiLaunch(in piLaunchInput) (piLaunchSpec, error) {
	// unusable is a failure to prepare what Orbit keeps for Pi; the other errors here are not Orbit's files.
	unusable := func(err error) (piLaunchSpec, error) {
		return piLaunchSpec{}, withErrorCode(failureCodeEngineStateUnusable, err)
	}
	job := in.job
	node, entry, err := piRuntime()
	if err != nil {
		return piLaunchSpec{}, err
	}
	cwd, err := dshCanonicalDir(in.cwd)
	if err != nil {
		return piLaunchSpec{}, withErrorCode(failureCodeWorkDirUnusable, fmt.Errorf("PI_CONFIG_CONFLICT: the session's working directory cannot be resolved: %w", err))
	}
	if err := ensurePrivateDir(in.root); err != nil {
		return unusable(err)
	}
	root, err := dshCanonicalDir(in.root)
	if err != nil {
		return unusable(err)
	}
	if within(cwd, root) || within(root, cwd) {
		return piLaunchSpec{}, errors.New("PI_CONFIG_CONFLICT: Pi's private directory must be outside the workspace")
	}
	spec := piLaunchSpec{Node: node, Entry: entry, Cwd: cwd, Root: root, AgentDir: filepath.Join(root, "agent"),
		Builtin: strings.TrimSpace(job.Agent.Env[piModelsJSONVar]) == ""}
	if !spec.Builtin {
		_, keys, err := piByokModels(job.Agent.Env[piModelsJSONVar])
		if err != nil {
			return piLaunchSpec{}, err
		}
		spec.Secrets = keys
	}
	if err := preparePiAgentDir(job, spec.AgentDir); err != nil {
		return unusable(err)
	}
	spec.Hidden = []string{root}
	if local, err := filepath.EvalSymlinks(piLocalAgentDir()); err == nil {
		spec.Hidden = append(spec.Hidden, local)
	}
	if in.prepareAuto != nil {
		if spec.Auto, err = in.prepareAuto(spec.Hidden); err != nil {
			return piLaunchSpec{}, err
		}
	}
	gateDir := filepath.Join(root, "gate")
	if err := ensurePrivateDir(gateDir); err != nil {
		return unusable(err)
	}
	if spec.Nonce, err = piNonce(); err != nil {
		return unusable(err)
	}
	scrubKeys, scrubPrefixes := piGateScrub()
	gate := piGateConfig{Protocol: piGateProtocol, Nonce: spec.Nonce, Hidden: spec.Hidden, ReadOnly: in.readOnly,
		ScrubEnv: scrubKeys, ScrubPrefixes: scrubPrefixes, PathDrop: []string{filepath.Join(spec.AgentDir, "bin")},
		MCPServers: in.mcp}
	if spec.Auto != nil {
		gate.AutoBash = &piGateAutoBash{Helper: spec.Auto.helper, Config: spec.Auto.configPath}
	}
	gateData, err := json.Marshal(gate)
	if err != nil {
		return unusable(err)
	}
	gatePath, gateConfigPath := filepath.Join(gateDir, "orbit-gate.ts"), filepath.Join(gateDir, "config.json")
	if err := writeFileAtomically(gatePath, piGateSource, 0o600); err != nil {
		return unusable(err)
	}
	if err := writeFileAtomically(gateConfigPath, gateData, 0o600); err != nil {
		return unusable(err)
	}
	args := []string{entry, "--mode", "rpc", "--no-extensions", "-na", "-nc", "-e", gatePath}
	if in.mcp != nil {
		args = append(args, "-e", "builtin:mcp", "-e", "builtin:"+piMCPExposure)
	}
	if in.readOnly {
		args = append(args, "--tools", "read")
	}
	if in.noSession {
		args = append(args, "--no-session")
	} else {
		spec.SessionFile = filepath.Join(root, "session.jsonl")
		args = append(args, "--session", spec.SessionFile)
		if err := piRetargetSessionCwd(spec.SessionFile, cwd); err != nil {
			return unusable(fmt.Errorf("PI_CONFIG_CONFLICT: the session file cannot follow the workspace: %w", err))
		}
	}
	// Orbit's instructions go in a file: PI reads an existing path's contents, and an argument has a size limit.
	promptPath := filepath.Join(gateDir, "system-prompt.md")
	if err := writeFileAtomically(promptPath, []byte(piSessionInstructions(job)), 0o600); err != nil {
		return unusable(err)
	}
	args = append(args, "--append-system-prompt", promptPath)
	if model := strings.TrimSpace(job.Agent.Model); model != "" {
		spec.Model = model
		args = append(args, "--model", model)
	}
	if level := piThinkingLevel(job.Agent.Effort); level != "" {
		spec.Thinking = level
		args = append(args, "--thinking", level)
	}
	spec.Args = args
	spec.Env = piProcessEnv(job, spec)
	return spec, nil
}

// piSessionInstructions is what PI appends to its system prompt: the agent's own, then Orbit's.
func piSessionInstructions(job *ClaimedSession) string {
	configured := strings.TrimSpace(strings.Join([]string{strings.TrimSpace(job.Agent.SystemPrompt), job.appendSystemPrompt()}, "\n\n"))
	return withOrbitInstructions(configured, compose(job.sessionShape(orbitCLIExecutable()), piProfile).System)
}

// piProcessEnv is the PI process's environment: the base, the workspace's variables (never one that names the
// session or carries the BYOK key), the session's context for the `orbit` CLI, and PI's own.
func piProcessEnv(job *ClaimedSession, spec piLaunchSpec) []string {
	env := piBaseEnv()
	if spec.Builtin {
		env = append(env, piRunnerProviderEnv()...)
	}
	for key, value := range job.Agent.Env {
		upper := strings.ToUpper(key)
		if sessionContextEnvKey(key) || upper == "ORBIT_HOME" || strings.HasPrefix(upper, "ORBIT_PI_") || strings.HasPrefix(upper, "PI_") {
			continue
		}
		env = envWithValue(env, key, value)
	}
	env = append(env, runnerCacheEnv()...)
	env = append(env, codexOrbitSessionEnv(job)...)
	env = runnerChildEnv(env)
	env = browserOpenerEnv(env, job.BrowserEnabled)
	return append(env, "PI_OFFLINE=1", "PI_CODING_AGENT_DIR="+spec.AgentDir,
		piGateEnvVar+"="+filepath.Join(spec.Root, "gate", "config.json"))
}

// piRetargetSessionCwd points an existing conversation file at the directory it now runs in. PI works in the cwd its
// header records, not the process's, when --session opens a file (SessionManager.open takes no override from the
// CLI), so a session moved to another workspace on this runner would go on working in the old one, or refuse to start
// once that directory is gone. Only the header's cwd changes; every entry after it is kept as written.
func piRetargetSessionCwd(file, cwd string) error {
	data, err := os.ReadFile(file)
	if os.IsNotExist(err) {
		return nil
	} else if err != nil {
		return err
	}
	line, rest, _ := strings.Cut(string(data), "\n")
	var header map[string]json.RawMessage
	if json.Unmarshal([]byte(line), &header) != nil {
		return nil
	}
	var kind, was string
	_ = json.Unmarshal(header["type"], &kind)
	_ = json.Unmarshal(header["cwd"], &was)
	if kind != "session" || was == cwd {
		return nil
	}
	if header["cwd"], err = json.Marshal(cwd); err != nil {
		return err
	}
	updated, err := json.Marshal(header)
	if err != nil {
		return err
	}
	return writeFileAtomically(file, append(append(updated, '\n'), rest...), 0o600)
}
