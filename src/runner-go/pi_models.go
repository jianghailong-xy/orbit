package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// PI's models and credentials, in its two v1 sources (docs/pi-runtime-contract.md §2.4, §7):
//
//   - BYOK: the control plane synthesizes a models.json with one `orbit-<slug>` provider holding the
//     key (ORBIT_PI_MODELS_JSON), which the runner writes into the session's own PI_CODING_AGENT_DIR and
//     never passes on in an environment. The model is `orbit-<slug>/<model>`.
//   - Built-in (provider `pi`): the runner's own ~/.pi/agent, as OpenCode's own configuration is. The
//     session's PI_CODING_AGENT_DIR still is its own: it links only the runner's auth.json and
//     models.json, so the runner's MCP servers, settings, extensions and sessions never reach it. The
//     model is one of the `<provider>/<model>` values this runner's catalog reports, or "" for PI's default.

// piDialects are the four model APIs Orbit synthesizes BYOK keys for.
var piDialects = map[string]bool{
	"anthropic-messages": true, "openai-responses": true, "openai-completions": true, "google-generative-ai": true,
}

// piThinkingLevels are PI's thinking levels (`--thinking`, set_thinking_level).
var piThinkingLevels = []string{"off", "minimal", "low", "medium", "high", "xhigh", "max"}

var piProviderNamePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)

// piByokModels is the synthesized models.json, checked before it is written. The key and headers are written as
// literals (piLiteralConfigValue): PI would otherwise run a value starting with "!" and expand "$NAME" in one.
func piByokModels(raw string) (data []byte, keys []string, err error) {
	var doc struct {
		Providers map[string]map[string]interface{} `json:"providers"`
	}
	if err := json.Unmarshal([]byte(raw), &doc); err != nil || len(doc.Providers) == 0 {
		return nil, nil, errors.New("PI_KEY_INVALID: the Pi key configuration Orbit sent is not a models.json with a provider")
	}
	for name, provider := range doc.Providers {
		if !strings.HasPrefix(name, "orbit-") || !piProviderNamePattern.MatchString(name) {
			return nil, nil, fmt.Errorf("PI_KEY_INVALID: provider %q is not one Orbit synthesizes", name)
		}
		if !piDialects[firstString(provider, "api")] {
			return nil, nil, fmt.Errorf("PI_KEY_INVALID: provider %q has an unsupported model API", name)
		}
		key := firstString(provider, "apiKey")
		if strings.TrimSpace(key) == "" {
			return nil, nil, fmt.Errorf("PI_KEY_INVALID: provider %q has no API key", name)
		}
		keys = append(keys, key)
		provider["apiKey"] = piLiteralConfigValue(key)
		if base := firstString(provider, "baseUrl"); !strings.HasPrefix(base, "https://") && !strings.HasPrefix(base, "http://") {
			return nil, nil, fmt.Errorf("PI_KEY_INVALID: provider %q has no HTTP endpoint", name)
		}
		if headers, ok := provider["headers"].(map[string]interface{}); ok {
			for header, value := range headers {
				text, ok := value.(string)
				if !ok {
					return nil, nil, fmt.Errorf("PI_KEY_INVALID: provider %q has a header that is not text", name)
				}
				headers[header] = piLiteralConfigValue(text)
			}
		}
		models, _ := provider["models"].([]interface{})
		if len(models) == 0 {
			return nil, nil, fmt.Errorf("PI_KEY_INVALID: provider %q has no model", name)
		}
	}
	sort.Strings(keys)
	data, err = json.MarshalIndent(map[string]interface{}{"providers": doc.Providers}, "", "  ")
	return data, keys, err
}

// piLiteralConfigValue is value as PI's config value resolution reads it back unchanged: "$$" is a literal "$",
// and "$!" a literal "!" where a leading "!" would run the rest as a command.
func piLiteralConfigValue(value string) string {
	escaped := strings.ReplaceAll(value, "$", "$$")
	if strings.HasPrefix(escaped, "!") {
		escaped = "$" + escaped
	}
	return escaped
}

// piLocalAgentDir is the runner's own PI configuration: PI_CODING_AGENT_DIR in the runner's environment, else
// ~/.pi/agent.
func piLocalAgentDir() string {
	if dir := strings.TrimSpace(os.Getenv("PI_CODING_AGENT_DIR")); dir != "" {
		return expandTilde(dir)
	}
	return filepath.Join(userHome(), ".pi", "agent")
}

// piBuiltinFiles are what a built-in session reads of the runner's configuration.
var piBuiltinFiles = []string{"auth.json", "models.json"}

// piBuiltinConfigured is whether the runner has PI credentials or models of its own to run built-in PI on.
func piBuiltinConfigured() bool {
	for _, name := range piBuiltinFiles {
		if info, err := os.Stat(filepath.Join(piLocalAgentDir(), name)); err == nil && info.Mode().IsRegular() {
			return true
		}
	}
	return false
}

// piOwnKeyless is whether a session on the runner's own Pi configuration would have no credential to run on: no
// provider variable in the runner's environment, an auth.json with no entry and a models.json with no provider (or
// neither file). Pi refuses every prompt of such a session ("No API key found …"). A file that cannot be read as
// JSON counts as a credential: Pi is the judge of it, and this only says what is plainly absent.
func piOwnKeyless() bool {
	if len(piRunnerProviderEnv()) > 0 {
		return false
	}
	local := piLocalAgentDir()
	if data, err := os.ReadFile(filepath.Join(local, "auth.json")); err == nil {
		var entries map[string]json.RawMessage
		if json.Unmarshal(data, &entries) != nil || len(entries) > 0 {
			return false
		}
	}
	if data, err := os.ReadFile(filepath.Join(local, "models.json")); err == nil {
		var doc struct {
			Providers map[string]json.RawMessage `json:"providers"`
		}
		if json.Unmarshal(data, &doc) != nil || len(doc.Providers) > 0 {
			return false
		}
	}
	return true
}

// preparePiAgentDir fills the session's PI_CODING_AGENT_DIR for its credential source.
func preparePiAgentDir(job *ClaimedSession, agentDir string) error {
	if err := ensurePrivateDir(agentDir); err != nil {
		return err
	}
	// What an earlier launch put here for the other source goes first.
	for _, name := range append([]string{"settings.json"}, piBuiltinFiles...) {
		path := filepath.Join(agentDir, name)
		if info, err := os.Lstat(path); err == nil && (info.Mode()&os.ModeSymlink != 0 || info.Mode().IsRegular()) {
			if err := os.Remove(path); err != nil {
				return err
			}
		}
	}
	if raw := strings.TrimSpace(job.Agent.Env[piModelsJSONVar]); raw != "" {
		data, _, err := piByokModels(raw)
		if err != nil {
			return err
		}
		return writeFileAtomically(filepath.Join(agentDir, "models.json"), data, 0o600)
	}
	local := piLocalAgentDir()
	for _, name := range piBuiltinFiles {
		target := filepath.Join(local, name)
		if info, err := os.Stat(target); err != nil || !info.Mode().IsRegular() {
			continue
		}
		// A link, not a copy: PI refreshes a sign-in's tokens in place, and locks the file it resolves to.
		if err := os.Symlink(target, filepath.Join(agentDir, name)); err != nil {
			return fmt.Errorf("PI_CONFIG_UNAVAILABLE: cannot link the runner's Pi %s: %w", name, err)
		}
	}
	// The runner's default model, and nothing else of its settings: tools, shell, packages and MCP stay Orbit's.
	settings := map[string]interface{}{}
	if data, err := os.ReadFile(filepath.Join(local, "settings.json")); err == nil {
		var own map[string]interface{}
		if json.Unmarshal(data, &own) == nil {
			for _, key := range []string{"defaultProvider", "defaultModel", "defaultThinkingLevel"} {
				if value, ok := own[key].(string); ok && value != "" {
					settings[key] = value
				}
			}
		}
	}
	data, _ := json.Marshal(settings)
	return writeFileAtomically(filepath.Join(agentDir, "settings.json"), data, 0o600)
}

// piModelRef splits PI's `<provider>/<model>` into its parts; a bare model leaves provider empty.
func piModelRef(model string) (provider, id string) {
	model = strings.TrimSpace(model)
	if before, after, ok := strings.Cut(model, "/"); ok && before != "" && after != "" {
		return before, after
	}
	return "", model
}

// piThinkingLevel is the session's effort as a PI thinking level, or "" when it names none.
func piThinkingLevel(effort string) string {
	effort = strings.ToLower(strings.TrimSpace(effort))
	for _, level := range piThinkingLevels {
		if effort == level {
			return level
		}
	}
	return ""
}

func piCLIAvailable() bool {
	if !piBuiltinConfigured() {
		return false
	}
	_, _, err := piRuntime()
	return err == nil
}

// fetchPiModelCatalog is the runner's built-in PI catalog: what `get_available_models` answers on the runner's
// own credentials, read by a PI that has no gate, tools, session or network of its own to use.
func fetchPiModelCatalog(ctx context.Context) ([]ModelInfo, error) {
	node, entry, err := piRuntime()
	if err != nil {
		return nil, err
	}
	root, err := os.MkdirTemp("", "orbit-pi-catalog-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(root)
	agentDir := filepath.Join(root, "agent")
	if err := preparePiAgentDir(&ClaimedSession{}, agentDir); err != nil {
		return nil, err
	}
	cctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	env := append(piBaseEnv(), "PI_OFFLINE=1", "PI_CODING_AGENT_DIR="+agentDir)
	env = append(env, piRunnerProviderEnv()...)
	client, err := startPiRPC(cctx, piProcess{node: node, args: []string{entry, "--mode", "rpc", "--no-extensions", "-na", "-nc",
		"--no-tools", "--no-session"}, env: runnerChildEnv(env), cwd: root}, nil, nil)
	if err != nil {
		return nil, err
	}
	defer client.dispose()
	data, err := client.call(cctx, map[string]interface{}{"type": "get_available_models"})
	if err != nil {
		return nil, err
	}
	return piCatalogModels(data), nil
}

// piCatalogModels reads get_available_models' answer.
func piCatalogModels(data map[string]interface{}) []ModelInfo {
	rows, _ := data["models"].([]interface{})
	out := make([]ModelInfo, 0, len(rows))
	seen := map[string]bool{}
	for _, row := range rows {
		model := mapValue(row)
		provider, id := firstString(model, "provider"), firstString(model, "id")
		if provider == "" || id == "" {
			continue
		}
		value := provider + "/" + id
		if seen[value] {
			continue
		}
		seen[value] = true
		info := ModelInfo{Value: value, Label: firstNonEmpty(firstString(model, "name"), id) + " (" + provider + ")"}
		if window, ok := model["contextWindow"].(float64); ok && window > 0 {
			info.ContextWindow = int(window)
		}
		if reasoning, _ := model["reasoning"].(bool); reasoning {
			info.ReasoningLevels = []string{"minimal", "low", "medium", "high"}
			info.DefaultReasoningLevel = "medium"
		}
		out = append(out, info)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Value < out[j].Value })
	return out
}
