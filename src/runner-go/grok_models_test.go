package main

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func TestGrokModelsParseACPCatalog(t *testing.T) {
	// Exact P0 session/new result excerpt from docs/grok-build-runtime-contract.md.
	raw := []byte(`{
		"sessionId": "e918015d-b4d7-4625-8585-20b894c80ab3",
		"modes": {"currentModeId": "default", "availableModes": [{"id": "default", "name": "Agent"}, {"id": "plan", "name": "Plan"}, {"id": "ask", "name": "Ask"}]},
		"models": {
			"currentModelId": "grok-4.6",
			"availableModels": [
				{
					"modelId": "grok-4.6",
					"name": "Grok 4.6",
					"_meta": {
						"totalContextTokens": 500000,
						"supportsReasoningEffort": true,
						"reasoningEfforts": [
							{"id": "xhigh", "value": "xhigh", "label": "Extra High Effort", "default": false},
							{"id": "high", "value": "high", "label": "High Effort", "default": true},
							{"id": "medium", "value": "medium", "label": "Medium Effort", "default": false},
							{"id": "low", "value": "low", "label": "Low Effort", "default": false}
						],
						"reasoningEffort": "high"
					}
				},
				{
					"modelId": "grok-4.5",
					"name": "Grok 4.5",
					"_meta": {
						"totalContextTokens": 500000,
						"supportsReasoningEffort": true,
						"reasoningEfforts": [
							{"id": "high", "value": "high", "label": "High Effort", "default": true},
							{"id": "medium", "value": "medium", "label": "Medium Effort", "default": false},
							{"id": "low", "value": "low", "label": "Low Effort", "default": false}
						],
						"reasoningEffort": "high"
					}
				}
			]
		},
		"configOptions": [
			{"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": "grok-4.6", "options": [{"value": "grok-4.6", "name": "Grok 4.6"}, {"value": "grok-4.5", "name": "Grok 4.5"}]},
			{"id": "reasoning_effort", "name": "Reasoning Effort", "category": "thought_level", "type": "select", "currentValue": "high", "options": [{"value": "xhigh", "name": "Extra High Effort"}, {"value": "high", "name": "High Effort"}, {"value": "medium", "name": "Medium Effort"}, {"value": "low", "name": "Low Effort"}]}
		]
	}`)

	models, err := parseGrokACPModelCatalog(raw)
	if err != nil {
		t.Fatalf("parseGrokACPModelCatalog: %v", err)
	}
	if len(models) != 2 {
		t.Fatalf("len(models) = %d, want 2: %+v", len(models), models)
	}
	if models[0].Value != "grok-4.6" || models[0].Label != "Grok 4.6" || models[0].ContextWindow != 500000 {
		t.Errorf("models[0] = %+v", models[0])
	}
	if !reflect.DeepEqual(models[0].ReasoningLevels, []string{"xhigh", "high", "medium", "low"}) || models[0].DefaultReasoningLevel != "high" {
		t.Errorf("models[0] reasoning = %v default=%q", models[0].ReasoningLevels, models[0].DefaultReasoningLevel)
	}
	if models[1].Value != "grok-4.5" || !reflect.DeepEqual(models[1].ReasoningLevels, []string{"high", "medium", "low"}) {
		t.Errorf("models[1] = %+v", models[1])
	}
}

func TestGrokModelsParseACPConfigOptionsFallback(t *testing.T) {
	raw := []byte(`{
		"configOptions": [
			{"id": "model", "type": "select", "currentValue": "grok-4.6", "options": [{"value": "grok-4.6", "name": "Grok 4.6"}]},
			{"id": "reasoning_effort", "type": "select", "currentValue": "medium", "options": [{"value": "high", "name": "High"}, {"value": "medium", "name": "Medium"}]}
		]
	}`)
	models, err := parseGrokACPModelCatalog(raw)
	if err != nil {
		t.Fatalf("parseGrokACPModelCatalog fallback: %v", err)
	}
	if len(models) != 1 || models[0].Value != "grok-4.6" || models[0].DefaultReasoningLevel != "medium" {
		t.Fatalf("models = %+v", models)
	}
}

func TestGrokModelsParseCLIOutput(t *testing.T) {
	// Unauthenticated output from P0: only default + "You are not authenticated."
	unauth := "You are not authenticated.\nDefault model: default\nAvailable models:\n  default (default)\n"
	if _, err := parseGrokCLIModels([]byte(unauth)); err != errGrokSignedOut {
		t.Fatalf("unauth err = %v, want errGrokSignedOut", err)
	}

	// API-key output from P0: grok-4.6 (default) and grok-4.5.
	authed := "You are using XAI_API_KEY.\nAvailable models:\n  - grok-4.6 (default)\n  - grok-4.5 - Grok 4.5\n"
	models, err := parseGrokCLIModels([]byte(authed))
	if err != nil {
		t.Fatalf("authed parseGrokCLIModels: %v", err)
	}
	if len(models) != 2 || models[0].Value != "grok-4.6" || models[1].Value != "grok-4.5" || models[1].Label != "Grok 4.5" {
		t.Fatalf("models = %+v", models)
	}

	// JSON output support.
	jsonOut := `{"models":[{"modelId":"grok-4.6","name":"Grok 4.6"},{"modelId":"grok-4.5","name":"Grok 4.5"}]}`
	models, err = parseGrokCLIModels([]byte(jsonOut))
	if err != nil || len(models) != 2 {
		t.Fatalf("JSON models = %+v, err = %v", models, err)
	}
}

func TestGrokModelsContextWindowLookup(t *testing.T) {
	modelWindowMu.RLock()
	prev := modelWindows
	modelWindowMu.RUnlock()
	t.Cleanup(func() { publishModelCatalog(prev) })

	publishModelCatalog(&ModelCatalog{
		Grok: []ModelInfo{{Value: "grok-4.6", Label: "Grok 4.6", ContextWindow: 500000}},
	})
	if got := modelContextWindow(providerGrok, "grok-4.6"); got != 500000 {
		t.Fatalf("modelContextWindow(grok, grok-4.6) = %d, want 500000", got)
	}
	if got := modelContextWindow(providerGrok, "unknown-model"); got != 0 {
		t.Fatalf("modelContextWindow(grok, unknown) = %d, want 0", got)
	}
}

func TestGrokModelsACPProbeAndFallback(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell test fixture uses sh")
	}
	dir := t.TempDir()
	fakeGrok := filepath.Join(dir, "grok")
	script := `#!/bin/sh
if [ "$1" = "--no-auto-update" ]; then shift; fi
if [ "$1" = "models" ]; then
  echo "You are using XAI_API_KEY."
  echo "  grok-4.6 (default)"
  echo "  grok-4.5"
  exit 0
fi
if [ "$1" = "agent" ]; then
  while IFS= read -r line; do
    case "$line" in
      *'"method":"initialize"'*)
        echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true},"_meta":{"agentVersion":"2.0.13"}}}'
        ;;
      *'"method":"session/new"'*)
        if [ "$FAKE_GROK_NEW_AUTH_ERR" = "1" ]; then
          echo '{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Authentication required","data":"no auth method id provided"}}'
          exit 0
        fi
        echo '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s-probe","models":{"currentModelId":"grok-4.6","availableModels":[{"modelId":"grok-4.6","name":"Grok 4.6","_meta":{"totalContextTokens":500000,"reasoningEfforts":[{"value":"high","default":true},{"value":"low","default":false}]}}]},"configOptions":[{"id":"model","type":"select","currentValue":"grok-4.6","options":[{"value":"grok-4.6","name":"Grok 4.6"}]}]}}'
        ;;
      *'"method":"session/close"'*)
        echo '{"jsonrpc":"2.0","id":3,"result":{}}'
        exit 0
        ;;
    esac
  done
  exit 0
fi
`
	if err := os.WriteFile(fakeGrok, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	// Primary ACP probe succeeds with rich metadata.
	env := append(os.Environ(), "XAI_API_KEY=test-probe-key")
	models, err := fetchGrokModelCatalogWith(context.Background(), fakeGrok, env)
	if err != nil {
		t.Fatalf("ACP probe failed: %v", err)
	}
	if len(models) != 1 || models[0].Value != "grok-4.6" || models[0].ContextWindow != 500000 {
		t.Fatalf("ACP models = %+v", models)
	}

	// Fallback to `grok models` when ACP session/new returns -32000.
	fallbackEnv := append(env, "FAKE_GROK_NEW_AUTH_ERR=1")
	models, err = fetchGrokModelCatalogWith(context.Background(), fakeGrok, fallbackEnv)
	if err != nil {
		t.Fatalf("CLI fallback failed: %v", err)
	}
	if len(models) != 2 || models[0].Value != "grok-4.6" || models[1].Value != "grok-4.5" {
		t.Fatalf("fallback models = %+v", models)
	}
}

func TestGrokAuthProbeAndLoginProgress(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell test fixture uses sh")
	}
	dir := t.TempDir()
	home := filepath.Join(dir, "home")
	if err := os.MkdirAll(filepath.Join(home, ".grok"), 0o700); err != nil {
		t.Fatal(err)
	}

	// 1. Env API keys authenticate immediately without spawning whoami.
	for _, key := range []string{"XAI_API_KEY", "GROK_CODE_XAI_API_KEY"} {
		if got := probeGrokAuth(context.Background(), "/nonexistent/grok", []string{"HOME=" + home, key + "=xai-test"}); got != authYes {
			t.Errorf("probeGrokAuth(%s) = %v, want authYes", key, got)
		}
		if !hasInjectedCredentials(providerGrok, map[string]string{key: "xai-test"}) {
			t.Errorf("hasInjectedCredentials(%s) = false, want true", key)
		}
	}
	if hasInjectedCredentials(providerGrok, map[string]string{}) {
		t.Error("hasInjectedCredentials(empty) = true, want false")
	}

	// 2. Empty `{}` auth.json (from interrupted login per P0) + whoami "Not logged in" -> authNo.
	authFile := filepath.Join(home, ".grok", "auth.json")
	if err := os.WriteFile(authFile, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	if grokAuthFileHasCredentials(authFile) {
		t.Fatal("empty {} auth.json must not count as credentials")
	}
	fakeGrok := filepath.Join(dir, "grok")
	if err := os.WriteFile(fakeGrok, []byte("#!/bin/sh\necho \"$FAKE_WHOAMI\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := probeGrokAuth(context.Background(), fakeGrok, []string{"HOME=" + home, "FAKE_WHOAMI=Not logged in"}); got != authNo {
		t.Fatalf("whoami Not logged in = %v, want authNo", got)
	}
	if got := probeGrokAuth(context.Background(), fakeGrok, []string{"HOME=" + home, "FAKE_WHOAMI=Logged in as alice@example.com"}); got != authYes {
		t.Fatalf("whoami logged in = %v, want authYes", got)
	}

	// 3. Valid auth.json acts as fallback when whoami cannot execute.
	if err := os.WriteFile(authFile, []byte(`{"accessToken":"tok_123"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if !grokAuthFileHasCredentials(authFile) {
		t.Fatal("populated auth.json should count as credentials")
	}
	if got := probeGrokAuth(context.Background(), "/nonexistent/grok", []string{"HOME=" + home}); got != authYes {
		t.Fatalf("fallback auth.json = %v, want authYes", got)
	}

	// 4. Device login progress URL parsing (P0 output format).
	loginOut := "Open this URL in a browser to sign in:\nhttps://cursor.com/api/auth/login?challenge=xyz123\nWaiting for the sign-in to finish...\n"
	prog := grokLoginProgress(loginOut)
	if prog == nil || prog.Status != loginAwaitingApproval || prog.URL != "https://cursor.com/api/auth/login?challenge=xyz123" {
		t.Fatalf("grokLoginProgress = %+v", prog)
	}
	if progWithCode := grokLoginProgress("Open https://x.ai/device and enter code: ABCD-EFGH"); progWithCode == nil || progWithCode.UserCode != "ABCD-EFGH" {
		t.Fatalf("grokLoginProgress with code = %+v", progWithCode)
	}

	// 5. Login flow wiring.
	flow := loginFlowFor(providerGrok)
	if flow.engine != providerGrok || !strings.Contains(strings.Join(flow.argv, " "), "login --device-auth") {
		t.Fatalf("loginFlowFor(grok) = %+v", flow)
	}
}
