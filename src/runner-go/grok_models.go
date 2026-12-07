package main

// Grok Build model catalog probe (docs/grok-build-runtime-contract.md).
//
// Probing prefers an ACP `initialize` + `session/new` exchange over `grok --no-auto-update agent ... stdio`,
// which returns rich per-model metadata: `models.availableModels` (modelId, name, _meta.totalContextTokens,
// _meta.reasoningEfforts, _meta.reasoningEffort) alongside `configOptions` (model, reasoning_effort).
// When ACP session creation requires authentication (e.g. unauthenticated home or no key), the probe
// falls back to `grok models` CLI output and treats an unauthenticated default-only listing as signed out.

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strings"
	"time"
)

var errGrokSignedOut = errors.New("grok catalog: not authenticated")

type grokACPAvailableModel struct {
	ModelID     string `json:"modelId"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Meta        struct {
		TotalContextTokens      int    `json:"totalContextTokens"`
		SupportsReasoningEffort bool   `json:"supportsReasoningEffort"`
		ReasoningEffort         string `json:"reasoningEffort"`
		ReasoningEfforts        []struct {
			ID      string `json:"id"`
			Value   string `json:"value"`
			Label   string `json:"label"`
			Default bool   `json:"default"`
		} `json:"reasoningEfforts"`
	} `json:"_meta"`
}

type grokACPConfigOption struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Category     string `json:"category"`
	Type         string `json:"type"`
	CurrentValue string `json:"currentValue"`
	Options      []struct {
		Value       string `json:"value"`
		Name        string `json:"name"`
		Description string `json:"description"`
	} `json:"options"`
}

// parseGrokACPModelCatalog parses a Grok ACP `session/new` (or `session/resume`) result payload.
// It extracts models from `models.availableModels` first (preserving per-model context windows and
// reasoning effort scales) and fills/falls back from `configOptions` (`model` and `reasoning_effort`).
func parseGrokACPModelCatalog(raw []byte) ([]ModelInfo, error) {
	var result struct {
		Models *struct {
			CurrentModelID  string                  `json:"currentModelId"`
			AvailableModels []grokACPAvailableModel `json:"availableModels"`
		} `json:"models"`
		ConfigOptions []grokACPConfigOption `json:"configOptions"`
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return nil, errors.New("grok catalog: ACP response is not valid JSON")
	}

	var configLevels []string
	var configDefaultLevel string
	var configModels []ModelInfo
	for _, opt := range result.ConfigOptions {
		if opt.Type != "select" {
			continue
		}
		switch {
		case opt.ID == "model" || opt.Category == "model":
			for _, item := range opt.Options {
				val := strings.TrimSpace(item.Value)
				if val == "" {
					continue
				}
				label := strings.TrimSpace(item.Name)
				if label == "" {
					label = val
				}
				configModels = append(configModels, ModelInfo{Value: val, Label: label})
			}
		case opt.ID == "reasoning_effort" || opt.Category == "thought_level":
			for _, item := range opt.Options {
				val := strings.TrimSpace(item.Value)
				if val == "" {
					continue
				}
				configLevels = append(configLevels, val)
				if val == opt.CurrentValue {
					configDefaultLevel = val
				}
			}
		}
	}

	var models []ModelInfo
	seen := map[string]bool{}
	if result.Models != nil {
		for _, m := range result.Models.AvailableModels {
			id := strings.TrimSpace(m.ModelID)
			if id == "" || seen[id] {
				continue
			}
			seen[id] = true
			label := strings.TrimSpace(m.Name)
			if label == "" {
				label = id
			}
			info := ModelInfo{
				Value:         id,
				Label:         label,
				ContextWindow: m.Meta.TotalContextTokens,
			}
			if len(m.Meta.ReasoningEfforts) > 0 {
				for _, eff := range m.Meta.ReasoningEfforts {
					v := firstNonEmpty(strings.TrimSpace(eff.Value), strings.TrimSpace(eff.ID))
					if v == "" {
						continue
					}
					info.ReasoningLevels = append(info.ReasoningLevels, v)
					if eff.Default && info.DefaultReasoningLevel == "" {
						info.DefaultReasoningLevel = v
					}
				}
				if info.DefaultReasoningLevel == "" && strings.TrimSpace(m.Meta.ReasoningEffort) != "" {
					info.DefaultReasoningLevel = strings.TrimSpace(m.Meta.ReasoningEffort)
				}
			} else if len(configLevels) > 0 {
				info.ReasoningLevels = append([]string(nil), configLevels...)
				info.DefaultReasoningLevel = configDefaultLevel
			}
			models = append(models, info)
		}
	}
	for _, cm := range configModels {
		if seen[cm.Value] {
			continue
		}
		seen[cm.Value] = true
		if len(configLevels) > 0 {
			cm.ReasoningLevels = append([]string(nil), configLevels...)
			cm.DefaultReasoningLevel = configDefaultLevel
		}
		models = append(models, cm)
	}
	if len(models) == 0 {
		return nil, errors.New("grok catalog: ACP returned no models")
	}
	return models, nil
}

var grokModelIDRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$`)

// parseGrokCLIModels parses the text (or JSON) output of `grok models`.
// Per P0:
//   - On an unauthenticated home, `grok models` prints "You are not authenticated." and lists only
//     `default`. That returns errGrokSignedOut so callers do not cache an unauthenticated placeholder.
//   - With XAI_API_KEY, it prints "You are using XAI_API_KEY." and lists models such as `grok-4.6`
//     (default) and `grok-4.5`.
func parseGrokCLIModels(out []byte) ([]ModelInfo, error) {
	text := strings.TrimSpace(stripANSI(string(out)))
	if text == "" {
		return nil, errors.New("grok catalog: `grok models` returned empty output")
	}

	// Support JSON output if a newer CLI emits structured JSON.
	if strings.HasPrefix(text, "{") || strings.HasPrefix(text, "[") {
		if models, err := parseGrokCLIModelsJSON([]byte(text)); err == nil && len(models) > 0 {
			return models, nil
		}
	}

	unauthenticated := strings.Contains(strings.ToLower(text), "not authenticated")
	var models []ModelInfo
	seen := map[string]bool{}

	for _, rawLine := range strings.Split(text, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		lower := strings.ToLower(line)
		if strings.HasPrefix(lower, "you are ") ||
			strings.HasPrefix(lower, "available models") ||
			strings.HasPrefix(lower, "default model") ||
			strings.HasPrefix(lower, "run ") ||
			strings.HasPrefix(lower, "model ") && strings.Contains(lower, "description") ||
			strings.Trim(line, "-=_ ") == "" {
			continue
		}
		// Strip leading bullet markers (`- `, `* `, `• `, `> `).
		line = strings.TrimSpace(strings.TrimLeft(line, "-*•> "))
		if line == "" {
			continue
		}

		var id, label string
		if left, right, ok := strings.Cut(line, " - "); ok {
			id = strings.TrimSpace(left)
			label = strings.TrimSpace(right)
		} else {
			fields := strings.Fields(line)
			if len(fields) == 0 {
				continue
			}
			id = fields[0]
			if len(fields) > 1 {
				rest := strings.TrimSpace(strings.Join(fields[1:], " "))
				rest = strings.TrimSpace(strings.TrimSuffix(rest, "(default)"))
				rest = strings.TrimSpace(strings.TrimSuffix(rest, "[default]"))
				if rest != "" && !strings.EqualFold(rest, "(current)") {
					label = rest
				}
			}
		}
		id = strings.TrimSuffix(id, ":")
		id = strings.Trim(id, "`\"'")
		if !grokModelIDRe.MatchString(id) || seen[id] {
			continue
		}
		// Avoid accidentally accepting prose lines as model IDs: accept `default` or anything
		// containing a hyphen/digit/slash (e.g. grok-4.6, grok-4.5, grok-code-fast-1).
		if id != "default" && !strings.ContainsAny(id, "-0123456789/") {
			continue
		}
		seen[id] = true
		if label == "" {
			if id == "default" {
				label = "Auto"
			} else {
				label = id
			}
		}
		models = append(models, ModelInfo{Value: id, Label: label})
	}

	if unauthenticated && (len(models) == 0 || (len(models) == 1 && models[0].Value == "default")) {
		return nil, errGrokSignedOut
	}
	if len(models) == 0 {
		return nil, errors.New("grok catalog: no models parsed from `grok models`")
	}
	return models, nil
}

func parseGrokCLIModelsJSON(raw []byte) ([]ModelInfo, error) {
	var arr []struct {
		ID      string `json:"id"`
		ModelID string `json:"modelId"`
		Value   string `json:"value"`
		Name    string `json:"name"`
		Label   string `json:"label"`
	}
	if err := json.Unmarshal(raw, &arr); err != nil {
		var wrapper struct {
			Models []struct {
				ID      string `json:"id"`
				ModelID string `json:"modelId"`
				Value   string `json:"value"`
				Name    string `json:"name"`
				Label   string `json:"label"`
			} `json:"models"`
			Data []struct {
				ID      string `json:"id"`
				ModelID string `json:"modelId"`
				Value   string `json:"value"`
				Name    string `json:"name"`
				Label   string `json:"label"`
			} `json:"data"`
		}
		if err2 := json.Unmarshal(raw, &wrapper); err2 != nil {
			return nil, err2
		}
		if len(wrapper.Models) > 0 {
			arr = wrapper.Models
		} else {
			arr = wrapper.Data
		}
	}
	var models []ModelInfo
	seen := map[string]bool{}
	for _, item := range arr {
		id := firstNonEmpty(strings.TrimSpace(item.ModelID), strings.TrimSpace(item.ID), strings.TrimSpace(item.Value))
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		label := firstNonEmpty(strings.TrimSpace(item.Label), strings.TrimSpace(item.Name), id)
		models = append(models, ModelInfo{Value: id, Label: label})
	}
	if len(models) == 0 {
		return nil, errors.New("grok catalog: JSON model list is empty")
	}
	return models, nil
}

// fetchGrokModelCatalog probes live Grok Build models for runner heartbeat catalogs.
// It tries ACP `initialize` + `session/new` first to capture context windows and reasoning efforts,
// then falls back to `grok models`.
func fetchGrokModelCatalog(ctx context.Context) ([]ModelInfo, error) {
	exe, ok := lookEngine(providerGrok)
	if !ok {
		return nil, errors.New("grok CLI is not installed")
	}
	return fetchGrokModelCatalogWith(ctx, exe, os.Environ())
}

func fetchGrokModelCatalogWith(ctx context.Context, exe string, env []string) ([]ModelInfo, error) {
	models, acpErr := fetchGrokACPModelCatalog(ctx, exe, env)
	if acpErr == nil && len(models) > 0 {
		return models, nil
	}
	cliModels, cliErr := fetchGrokCLIModelCatalog(ctx, exe, env)
	if cliErr == nil && len(cliModels) > 0 {
		return cliModels, nil
	}
	if errors.Is(acpErr, errGrokSignedOut) || errors.Is(cliErr, errGrokSignedOut) {
		return nil, errGrokSignedOut
	}
	if acpErr != nil {
		return nil, acpErr
	}
	return nil, cliErr
}

func fetchGrokCLIModelCatalog(ctx context.Context, exe string, env []string) ([]ModelInfo, error) {
	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	cmd := engineCommandContext(cctx, exe, "--no-auto-update", "models")
	cmd.Env = env
	configureSessionProcessTree(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil && len(out) == 0 {
		return nil, fmt.Errorf("grok catalog: `grok models` failed: %w", err)
	}
	return parseGrokCLIModels(out)
}

// fetchGrokACPModelCatalog runs a short-lived `grok agent stdio` in a throwaway workspace to
// read `models.availableModels` and `configOptions` from `session/new`.
func fetchGrokACPModelCatalog(ctx context.Context, exe string, env []string) ([]ModelInfo, error) {
	workspace, err := os.MkdirTemp("", "orbit-grok-catalog-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(workspace)

	cctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()

	args := []string{"--no-auto-update", "agent"}
	if grokHasEnvAPIKey(env) {
		// Per P0, API-key routing activates when an explicit --model is passed on `grok agent`.
		args = append(args, "--model", grokDefaultAPIModel)
	}
	if baseURL := strings.TrimSpace(envValue(env, grokBaseURLVar)); baseURL != "" {
		args = append(args, "--xai-api-base-url", baseURL)
	}
	args = append(args, "stdio")

	cmd := engineCommandContext(cctx, exe, args...)
	configureSessionProcessTree(cmd)
	cmd.Dir = workspace
	probeEnv := append([]string(nil), env...)
	if grokHasEnvAPIKey(probeEnv) && strings.TrimSpace(envValue(probeEnv, "GROK_HOME")) == "" {
		probeEnv = append(probeEnv, "GROK_HOME="+workspace)
	}
	cmd.Env = probeEnv
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return nil, err
	}
	if err := startSessionProcess(cmd); err != nil {
		_ = stdin.Close()
		_ = stdout.Close()
		return nil, fmt.Errorf("grok catalog: starting ACP failed: %w", err)
	}
	defer func() {
		_ = stdin.Close()
		_ = askProcessToStop(cmd)
		exited := make(chan struct{})
		go func() {
			_, _ = io.Copy(io.Discard, stdout)
			_ = waitSessionProcessTree(cmd)
			close(exited)
		}()
		select {
		case <-exited:
		case <-time.After(3 * time.Second):
			cancel()
			<-exited
		}
	}()

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64*1024), 8*1024*1024)
	encoder := json.NewEncoder(stdin)

	call := func(id int, method string, params interface{}) (json.RawMessage, error) {
		if err := encoder.Encode(map[string]interface{}{
			"jsonrpc": "2.0",
			"id":      id,
			"method":  method,
			"params":  params,
		}); err != nil {
			return nil, fmt.Errorf("grok catalog: writing %s failed: %w", method, err)
		}
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" {
				continue
			}
			var message struct {
				JSONRPC string          `json:"jsonrpc"`
				ID      json.RawMessage `json:"id"`
				Method  string          `json:"method"`
				Result  json.RawMessage `json:"result"`
				Error   *struct {
					Code    int    `json:"code"`
					Message string `json:"message"`
				} `json:"error"`
			}
			if err := json.Unmarshal([]byte(line), &message); err != nil || message.JSONRPC != "2.0" {
				return nil, errors.New("grok catalog: CLI wrote non-JSON-RPC output")
			}
			if message.Method != "" {
				if len(message.ID) != 0 {
					return nil, fmt.Errorf("grok catalog: unexpected server request %s", message.Method)
				}
				continue
			}
			if string(message.ID) != fmt.Sprint(id) {
				continue
			}
			if message.Error != nil {
				if message.Error.Code == -32000 {
					return nil, errGrokSignedOut
				}
				return nil, fmt.Errorf("grok catalog: %s failed (%d %s)", method, message.Error.Code, firstLine(message.Error.Message))
			}
			if len(message.Result) == 0 {
				return nil, fmt.Errorf("grok catalog: %s returned no result", method)
			}
			return message.Result, nil
		}
		if err := cctx.Err(); err != nil {
			return nil, fmt.Errorf("grok catalog: %w", err)
		}
		return nil, fmt.Errorf("grok catalog: CLI exited before answering %s", method)
	}

	initialized, err := call(1, "initialize", grokInitializeParams())
	if err != nil {
		return nil, err
	}
	var handshake struct {
		ProtocolVersion int `json:"protocolVersion"`
	}
	if json.Unmarshal(initialized, &handshake) != nil || handshake.ProtocolVersion != 1 {
		return nil, errors.New("grok catalog: CLI speaks an unsupported ACP protocol version")
	}

	opened, err := call(2, "session/new", map[string]interface{}{
		"cwd":        workspace,
		"mcpServers": []interface{}{},
	})
	if err != nil {
		return nil, err
	}
	models, parseErr := parseGrokACPModelCatalog(opened)
	var openedSession struct {
		SessionID string `json:"sessionId"`
	}
	if json.Unmarshal(opened, &openedSession) == nil && openedSession.SessionID != "" {
		_, _ = call(3, "session/close", map[string]interface{}{"sessionId": openedSession.SessionID})
	}
	return models, parseErr
}

func grokInitializeParams() map[string]interface{} {
	return map[string]interface{}{
		"protocolVersion":    1,
		"clientCapabilities": map[string]interface{}{},
		"clientInfo":         map[string]interface{}{"name": "orbit", "version": version},
	}
}
