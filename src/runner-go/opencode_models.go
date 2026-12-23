package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

type openCodeModelMetadata struct {
	ID         string `json:"id"`
	ProviderID string `json:"providerID"`
	Name       string `json:"name"`
	Limit      struct {
		Context int `json:"context"`
	} `json:"limit"`
	Variants map[string]json.RawMessage `json:"variants"`
}

func openCodeCLIAvailable() bool {
	_, err := exec.LookPath(providerOpenCode)
	return err == nil
}

func fetchOpenCodeModelCatalog(ctx context.Context, dir string) ([]ModelInfo, error) {
	dir, err := filepath.Abs(expandTilde(dir))
	if err != nil {
		return nil, fmt.Errorf("resolve OpenCode model probe directory: %w", err)
	}
	// Reachable only from a background refresh, so the ceiling costs nobody a wait — and it has to
	// cover a cold start of a 214 MB binary: `opencode models --verbose` measured 17 s on a loaded
	// runner (2026-11-13), and the old 30 s ceiling was killing it mid-startup every hour, leaving
	// opencode's model list stale.
	cctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	// Model discovery is metadata-only; never execute project/global plugins while
	// probing a runner heartbeat catalog. OpenCode 2 has no --pure (the disabled project
	// config below keeps plugins out).
	binPath, err := exec.LookPath(providerOpenCode)
	if err != nil {
		binPath = providerOpenCode
	}
	// Match session isolation so providers defined only in global config stay out of
	// the catalog. Keep the inherited data directory so auth-store sign-ins still work.
	env := replaceEnv(os.Environ(), map[string]string{
		"OPENCODE_DISABLE_AUTOUPDATE":     "1",
		"OPENCODE_DISABLE_PROJECT_CONFIG": "1",
		"XDG_CONFIG_HOME":                 dir,
	})
	if openCodeMajorVersion(cctx, binPath) >= 2 {
		return fetchOpenCode2ModelCatalog(cctx, binPath, dir, env)
	}
	cmd := engineCommandContext(cctx, binPath, "--pure", "models", "--verbose")
	configureSessionProcessTree(cmd)
	cmd.Dir = dir
	cmd.Env = env
	out, err := cmd.CombinedOutput()
	if err != nil {
		return nil, fmt.Errorf("opencode models --verbose: %w", err)
	}
	return parseOpenCodeModelCatalog(out)
}

// openCode2ListenRe finds the address `opencode serve` prints as it starts:
// "server listening on http://127.0.0.1:46295".
var openCode2ListenRe = regexp.MustCompile(`http://127\.0\.0\.1:\d+`)

// openCode2ModelPoll is how often fetchOpenCode2ModelCatalog asks a starting server for its models.
var openCode2ModelPoll = 500 * time.Millisecond

// fetchOpenCode2ModelCatalog asks OpenCode 2 for its models with their names, context windows and
// variants. Its `models` command prints bare ids, and `api --standalone model.list` answers before
// the catalog has loaded (an empty list, every time, on 2.4.4), so this starts a private server of
// its own — on a free loopback port, behind a one-time password, with this probe's environment —
// asks it until the list is there and has stopped growing, and stops it. Measured on 2.4.4: the
// catalog starts loading on the first request and is complete about 5 s later.
func fetchOpenCode2ModelCatalog(ctx context.Context, binPath, dir string, env []string) ([]ModelInfo, error) {
	secret := make([]byte, 16)
	if _, err := rand.Read(secret); err != nil {
		return nil, fmt.Errorf("opencode serve password: %w", err)
	}
	password := hex.EncodeToString(secret)
	cmd := engineCommandContext(ctx, binPath, "serve", "--hostname", "127.0.0.1", "--port", "0")
	cmd.Dir = dir
	cmd.Env = openCodeServerAuthEnv(env, password)
	configureSessionProcessTree(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, fmt.Errorf("opencode serve: %w", err)
	}
	if err := startSessionProcessTree(cmd); err != nil {
		return nil, fmt.Errorf("opencode serve: %w", err)
	}
	listening := make(chan string, 1)
	drainDone := make(chan struct{})
	go func() {
		defer close(drainDone)
		scanner := bufio.NewScanner(stdout)
		for scanner.Scan() {
			if url := openCode2ListenRe.FindString(scanner.Text()); url != "" {
				select {
				case listening <- url:
				default:
				}
			}
		}
		// Keep reading to the end so the server never blocks on a full pipe.
		_, _ = io.Copy(io.Discard, stdout)
	}()
	defer func() {
		_ = terminateSessionProcessTree(cmd)
		select {
		case <-drainDone:
		case <-time.After(5 * time.Second):
		}
		_ = cmd.Wait()
	}()
	var base string
	select {
	case base = <-listening:
	case <-ctx.Done():
		return nil, fmt.Errorf("opencode serve did not start: %w", ctx.Err())
	}
	transport := &http.Transport{Proxy: nil}
	defer transport.CloseIdleConnections()
	client := &http.Client{Timeout: 5 * time.Second, Transport: transport}
	previous := -1
	for {
		models, err := openCode2Models(ctx, client, base+"/api/model", password)
		if err == nil && len(models) > 0 && len(models) == previous {
			rememberOpenCode2Catalog(models, openCode2DefaultModel(ctx, client, base+"/api/model/default", password))
			return models, nil
		}
		if err == nil {
			previous = len(models)
		}
		select {
		case <-ctx.Done():
			if previous > 0 {
				return nil, fmt.Errorf("opencode serve: model list still changing when the probe ran out of time")
			}
			return nil, fmt.Errorf("opencode serve returned no models: %w", ctx.Err())
		case <-time.After(openCode2ModelPoll):
		}
	}
}

// openCode2DefaultModel is the model OpenCode 2 runs when it is given none (GET /api/model/default),
// as provider/model; "" when it does not say.
func openCode2DefaultModel(ctx context.Context, client *http.Client, url, password string) string {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return ""
	}
	req.SetBasicAuth("opencode", password)
	resp, err := client.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	var body struct {
		Data *struct {
			ID         string `json:"id"`
			ProviderID string `json:"providerID"`
		} `json:"data"`
	}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(resp.Body).Decode(&body) != nil || body.Data == nil ||
		body.Data.ID == "" || body.Data.ProviderID == "" {
		return ""
	}
	return body.Data.ProviderID + "/" + body.Data.ID
}

// openCode2Models reads one answer of OpenCode 2's GET /api/model.
func openCode2Models(ctx context.Context, client *http.Client, url, password string) ([]ModelInfo, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.SetBasicAuth("opencode", password)
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("GET /api/model: %s", resp.Status)
	}
	var body struct {
		Data []struct {
			ID         string `json:"id"`
			ProviderID string `json:"providerID"`
			Name       string `json:"name"`
			Enabled    *bool  `json:"enabled"`
			Limit      struct {
				Context int `json:"context"`
			} `json:"limit"`
			Variants []struct {
				ID string `json:"id"`
			} `json:"variants"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return nil, fmt.Errorf("decode GET /api/model: %w", err)
	}
	var models []ModelInfo
	for _, m := range body.Data {
		if m.ID == "" || m.ProviderID == "" || (m.Enabled != nil && !*m.Enabled) {
			continue
		}
		label := strings.TrimSpace(m.Name)
		if label == "" {
			label = m.ID
		}
		variants := map[string]json.RawMessage{}
		for _, v := range m.Variants {
			variants[v.ID] = json.RawMessage(`{}`)
		}
		priority := len(models)
		models = append(models, ModelInfo{
			Value:           m.ProviderID + "/" + m.ID,
			Label:           m.ProviderID + " · " + label,
			Priority:        &priority,
			ContextWindow:   m.Limit.Context,
			ReasoningLevels: sortedOpenCodeVariants(variants),
		})
	}
	return models, nil
}

// OpenCode merges project config by walking up from the current directory. A runner heartbeat has
// no agent scope, so use a stable, empty directory beneath the runner's private machine home for
// both the working directory and config home. Never use the shared OS temp directory: another
// local account could plant an ancestor opencode.json there.
func fetchGlobalOpenCodeModelCatalog(ctx context.Context) ([]ModelInfo, error) {
	dir, err := privateProbeDir("opencode-model-catalog")
	if err != nil {
		return nil, err
	}
	return fetchOpenCodeModelCatalog(ctx, dir)
}

// parseOpenCodeModelCatalog parses the CLI's repeated pair format:
//
//	provider/model
//	{ ...pretty-printed model metadata... }
//
// json.Decoder.InputOffset lets this stay correct when metadata is multiline or
// contains braces inside strings. Unknown diagnostic lines are ignored.
func parseOpenCodeModelCatalog(out []byte) ([]ModelInfo, error) {
	var models []ModelInfo
	var pendingID string
	for offset := 0; offset < len(out); {
		for offset < len(out) && (out[offset] == ' ' || out[offset] == '\t' || out[offset] == '\r' || out[offset] == '\n') {
			offset++
		}
		if offset >= len(out) {
			break
		}
		if out[offset] != '{' {
			end := bytes.IndexByte(out[offset:], '\n')
			if end < 0 {
				end = len(out) - offset
			}
			line := strings.TrimSpace(string(out[offset : offset+end]))
			offset += end
			if offset < len(out) && out[offset] == '\n' {
				offset++
			}
			provider, model, hasSlash := strings.Cut(line, "/")
			if hasSlash && provider != "" && model != "" && !strings.Contains(provider, ":") && !strings.ContainsAny(line, " \t") {
				pendingID = line
			}
			continue
		}

		decoder := json.NewDecoder(bytes.NewReader(out[offset:]))
		var metadata openCodeModelMetadata
		if err := decoder.Decode(&metadata); err != nil {
			return nil, fmt.Errorf("decode metadata for %q: %w", pendingID, err)
		}
		offset += int(decoder.InputOffset())
		if pendingID == "" {
			continue
		}
		provider, _, _ := strings.Cut(pendingID, "/")
		label := strings.TrimSpace(metadata.Name)
		if label == "" {
			_, label, _ = strings.Cut(pendingID, "/")
		}
		if provider != "" {
			label = provider + " · " + label
		}
		priority := len(models)
		models = append(models, ModelInfo{
			Value:           pendingID,
			Label:           label,
			Priority:        &priority,
			ContextWindow:   metadata.Limit.Context,
			ReasoningLevels: sortedOpenCodeVariants(metadata.Variants),
		})
		pendingID = ""
	}
	if len(models) == 0 {
		return nil, fmt.Errorf("opencode models --verbose returned no models")
	}
	return models, nil
}

func sortedOpenCodeVariants(variants map[string]json.RawMessage) []string {
	if len(variants) == 0 {
		return nil
	}
	order := map[string]int{
		"none": 0, "minimal": 1, "low": 2, "medium": 3,
		"high": 4, "xhigh": 5, "max": 6,
	}
	levels := make([]string, 0, len(variants))
	for level, raw := range variants {
		var config struct {
			Disabled bool `json:"disabled"`
		}
		if json.Unmarshal(raw, &config) == nil && config.Disabled {
			continue
		}
		if level = strings.TrimSpace(level); level != "" {
			levels = append(levels, level)
		}
	}
	sort.SliceStable(levels, func(i, j int) bool {
		pi, iok := order[levels[i]]
		pj, jok := order[levels[j]]
		if iok != jok {
			return iok
		}
		if iok && pi != pj {
			return pi < pj
		}
		return levels[i] < levels[j]
	})
	return levels
}
