package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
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
	// probing a runner heartbeat catalog.
	cmd := engineCommandContext(cctx, providerOpenCode, "--pure", "models", "--verbose")
	cmd.Dir = dir
	// Match session isolation so providers defined only in global config stay out of
	// the catalog. Keep the inherited data directory so auth-store sign-ins still work.
	cmd.Env = replaceEnv(os.Environ(), map[string]string{
		"OPENCODE_DISABLE_AUTOUPDATE":     "1",
		"OPENCODE_DISABLE_PROJECT_CONFIG": "1",
		"XDG_CONFIG_HOME":                 dir,
	})
	out, err := cmd.CombinedOutput()
	if err != nil {
		return nil, fmt.Errorf("opencode models --verbose: %w", err)
	}
	return parseOpenCodeModelCatalog(out)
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
