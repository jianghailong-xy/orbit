package main

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestClaudeSupportsBase64PDF(t *testing.T) {
	t.Setenv("ANTHROPIC_BASE_URL", "")
	t.Setenv("CLAUDE_CODE_USE_BEDROCK", "")
	t.Setenv("CLAUDE_CODE_USE_VERTEX", "")
	t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())

	cases := []struct {
		name string
		env  map[string]string
		want bool
	}{
		{"unset base URL (direct Anthropic)", nil, true},
		{"explicit api.anthropic.com", map[string]string{"ANTHROPIC_BASE_URL": "https://api.anthropic.com"}, true},
		{"anthropic subdomain uppercase", map[string]string{"ANTHROPIC_BASE_URL": "https://US.API.ANTHROPIC.COM/"}, true},
		{"bedrock overrides custom base URL", map[string]string{"CLAUDE_CODE_USE_BEDROCK": "1", "ANTHROPIC_BASE_URL": "https://bedrock.internal"}, true},
		{"vertex overrides custom base URL", map[string]string{"CLAUDE_CODE_USE_VERTEX": "true", "ANTHROPIC_BASE_URL": "https://vertex.internal"}, true},
		{"deepseek anthropic shim", map[string]string{"ANTHROPIC_BASE_URL": "https://api.deepseek.com/anthropic"}, false},
		{"local ollama", map[string]string{"ANTHROPIC_BASE_URL": "http://127.0.0.1:11434"}, false},
		{"orbit anthropic gateway", map[string]string{"ANTHROPIC_BASE_URL": "https://orbit.example.com/api/gw/anthropic"}, false},
		{"look-alike host", map[string]string{"ANTHROPIC_BASE_URL": "https://anthropic.com.example.com"}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := claudeSupportsBase64PDF(tc.env); got != tc.want {
				t.Fatalf("claudeSupportsBase64PDF(%v) = %v, want %v", tc.env, got, tc.want)
			}
		})
	}

	// settings.json in CLAUDE_CONFIG_DIR is consulted when agentEnv does not set ANTHROPIC_BASE_URL,
	// and agentEnv overrides settings.json.
	cfgDir := t.TempDir()
	writeClaudeSettingsEnv(t, cfgDir, map[string]interface{}{"ANTHROPIC_BASE_URL": "https://api.deepseek.com/anthropic"})
	t.Setenv("CLAUDE_CONFIG_DIR", cfgDir)
	if claudeSupportsBase64PDF(nil) {
		t.Fatalf("expected false when CLAUDE_CONFIG_DIR settings.json points at DeepSeek")
	}
	if !claudeSupportsBase64PDF(map[string]string{"ANTHROPIC_BASE_URL": "https://api.anthropic.com"}) {
		t.Fatalf("expected agentEnv ANTHROPIC_BASE_URL to override settings.json")
	}
}

func TestBuildClaudeAttachmentContentPDFDispatch(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	pdfBytes := []byte("%PDF-1.7\nfake resume\n%%EOF\n")
	pngBytes := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}
	txtBytes := []byte("hello world")

	blobs := map[string][]byte{
		"att-pdf":      pdfBytes,
		"att-pdf-none": pdfBytes,
		"att-png":      pngBytes,
		"att-txt":      txtBytes,
	}
	fetch := func(id string) ([]byte, error) { return blobs[id], nil }

	t.Run("inlinePDF true keeps base64 document block", func(t *testing.T) {
		res := buildClaudeAttachmentContent("sess-anthropic", []TurnAttachment{
			{ID: "att-pdf", MimeType: "application/pdf", FileName: "Resume.pdf"},
		}, true, fetch)
		if len(res.WrittenPaths) != 0 || res.WrittenPDFs {
			t.Fatalf("expected no disk writes, got paths=%v writtenPDFs=%v", res.WrittenPaths, res.WrittenPDFs)
		}
		if len(res.Content) != 1 || res.Content[0]["type"] != "document" {
			t.Fatalf("expected 1 document block, got %v", res.Content)
		}
		src, _ := res.Content[0]["source"].(map[string]interface{})
		if src["type"] != "base64" || src["media_type"] != "application/pdf" || src["data"] != base64.StdEncoding.EncodeToString(pdfBytes) {
			t.Fatalf("unexpected document source: %v", src)
		}
		if len(res.AttRefs) != 1 || res.AttRefs[0]["id"] != "att-pdf" {
			t.Fatalf("unexpected attRefs: %v", res.AttRefs)
		}
	})

	t.Run("inlinePDF false writes PDF to disk and adds guidance", func(t *testing.T) {
		res := buildClaudeAttachmentContent("sess-deepseek", []TurnAttachment{
			{ID: "att-png", MimeType: "image/png", FileName: "shot.png"},
			{ID: "att-pdf", MimeType: "application/pdf", FileName: "Resume(use for transfer to Singapore).pdf"},
			{ID: "att-pdf-none", MimeType: "application/pdf", FileName: ""},
			{ID: "att-txt", MimeType: "text/plain", FileName: "notes.txt"},
		}, false, fetch)

		// Only the PNG is inlined; no document block reaches the API.
		if len(res.Content) != 1 || res.Content[0]["type"] != "image" {
			t.Fatalf("expected only 1 inline image block, got %v", res.Content)
		}
		if !res.WrittenPDFs {
			t.Fatalf("expected WrittenPDFs=true")
		}
		if len(res.WrittenPaths) != 3 {
			t.Fatalf("expected 3 written files (2 PDFs + 1 txt), got %v", res.WrittenPaths)
		}
		if filepath.Base(res.WrittenPaths[0]) != "Resume(use for transfer to Singapore).pdf" {
			t.Fatalf("first written path = %q", res.WrittenPaths[0])
		}
		// Nameless PDF gets a .pdf suffix so both tools and Read guard recognize it.
		if filepath.Base(res.WrittenPaths[1]) != "att-pdf-none.pdf" {
			t.Fatalf("nameless PDF path = %q, want att-pdf-none.pdf", res.WrittenPaths[1])
		}
		gotBytes, err := os.ReadFile(res.WrittenPaths[0])
		if err != nil || string(gotBytes) != string(pdfBytes) {
			t.Fatalf("written PDF mismatch: err=%v len=%d", err, len(gotBytes))
		}
		note := claudeUploadNote(res.WrittenPaths, res.WrittenPDFs)
		if !strings.Contains(note, "do not use the Read tool on PDF files") || !strings.Contains(note, "pdftotext") {
			t.Fatalf("unexpected PDF upload note: %q", note)
		}
		if len(res.AttRefs) != 4 {
			t.Fatalf("expected 4 attRefs, got %d", len(res.AttRefs))
		}
	})

	t.Run("non-PDF disk uploads keep standard note", func(t *testing.T) {
		res := buildClaudeAttachmentContent("sess-deepseek-txt", []TurnAttachment{
			{ID: "att-txt", MimeType: "text/plain", FileName: "notes.txt"},
		}, false, fetch)
		if res.WrittenPDFs {
			t.Fatalf("expected WrittenPDFs=false for plain text")
		}
		note := claudeUploadNote(res.WrittenPaths, res.WrittenPDFs)
		if strings.Contains(note, "do not use the Read tool") || !strings.Contains(note, "read or process them with your tools") {
			t.Fatalf("unexpected plain-text upload note: %q", note)
		}
	})
}

func TestClaudeCommandArgsReadHookOnlyOnNonAnthropicEndpoints(t *testing.T) {
	t.Setenv("ANTHROPIC_BASE_URL", "")
	t.Setenv("CLAUDE_CODE_USE_BEDROCK", "")
	t.Setenv("CLAUDE_CODE_USE_VERTEX", "")
	t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())

	hasReadMatcher := func(t *testing.T, args []string) bool {
		t.Helper()
		settings := settingsFileFrom(t, args)
		if settings == nil {
			t.Fatalf("missing --settings in %v", args)
		}
		raw, _ := json.Marshal(settings["hooks"])
		var hooks struct {
			PreToolUse []struct {
				Matcher string `json:"matcher"`
			} `json:"PreToolUse"`
		}
		if err := json.Unmarshal(raw, &hooks); err != nil {
			t.Fatalf("unmarshal hooks: %v", err)
		}
		for _, entry := range hooks.PreToolUse {
			if entry.Matcher == "Read" {
				return true
			}
		}
		return false
	}

	anthropicJob := claudeSpawnJob(t)
	if hasReadMatcher(t, claudeCommandArgs(anthropicJob, t.TempDir(), true)) {
		t.Fatalf("Anthropic session should not install a Read PreToolUse hook")
	}

	bedrockJob := claudeSpawnJob(t)
	bedrockJob.Agent.Env = map[string]string{"CLAUDE_CODE_USE_BEDROCK": "1", "ANTHROPIC_BASE_URL": "https://bedrock.internal"}
	if hasReadMatcher(t, claudeCommandArgs(bedrockJob, t.TempDir(), true)) {
		t.Fatalf("Bedrock session should not install a Read PreToolUse hook")
	}

	deepseekJob := claudeSpawnJob(t)
	deepseekJob.Agent.Env = map[string]string{"ANTHROPIC_BASE_URL": "https://api.deepseek.com/anthropic"}
	if !hasReadMatcher(t, claudeCommandArgs(deepseekJob, t.TempDir(), true)) {
		t.Fatalf("DeepSeek session must install a Read PreToolUse hook to guard against PDF reads")
	}
}

func TestBgGuardReadPDFDecisions(t *testing.T) {
	t.Setenv("CLAUDE_CODE_USE_BEDROCK", "")
	t.Setenv("CLAUDE_CODE_USE_VERTEX", "")
	t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())

	everyMode := []string{"default", "acceptEdits", "plan", "dontAsk", "auto", "bypassPermissions", ""}

	t.Run("non-Anthropic endpoint denies PDF Read and leaves other Reads untouched", func(t *testing.T) {
		t.Setenv("ANTHROPIC_BASE_URL", "https://api.deepseek.com/anthropic")

		pdfInputs := []map[string]interface{}{
			{"file_path": "/root/.orbit/uploads/s1/Resume.pdf"},
			{"file_path": "/tmp/SPEC.PDF"},
			{"file_path": "/tmp/noext", "pages": "1-3"},
		}
		for _, mode := range everyMode {
			for _, input := range pdfInputs {
				out := bgGuardDecision(hookInput{ToolName: "Read", PermissionMode: mode, ToolInput: input})
				hso, _ := out["hookSpecificOutput"].(map[string]interface{})
				if hso == nil || hso["permissionDecision"] != "deny" || hso["permissionDecisionReason"] != bgGuardPDFReadReason {
					t.Fatalf("mode=%q input=%v: got %v, want deny with bgGuardPDFReadReason", mode, input, out)
				}
			}

			// Non-PDF reads must return no verdict ({}) in every mode, including auto and
			// bypassPermissions, so the hook never widens Read permissions.
			for _, path := range []string{"/workspace/main.go", "/etc/passwd", "/tmp/notes.pdf.txt"} {
				out := bgGuardDecision(hookInput{
					ToolName:       "Read",
					PermissionMode: mode,
					ToolInput:      map[string]interface{}{"file_path": path},
				})
				if len(out) != 0 {
					t.Fatalf("mode=%q path=%q: got %v, want empty (no verdict)", mode, path, out)
				}
			}
		}
	})

	t.Run("Anthropic endpoint leaves PDF Read untouched", func(t *testing.T) {
		t.Setenv("ANTHROPIC_BASE_URL", "https://api.anthropic.com")
		for _, mode := range everyMode {
			out := bgGuardDecision(hookInput{
				ToolName:       "Read",
				PermissionMode: mode,
				ToolInput:      map[string]interface{}{"file_path": "/tmp/Resume.pdf"},
			})
			if len(out) != 0 {
				t.Fatalf("mode=%q: Anthropic PDF Read got %v, want empty (no verdict)", mode, out)
			}
		}
	})

	t.Run("process env overrides settings.json inside hook subprocess", func(t *testing.T) {
		cfgDir := t.TempDir()
		writeClaudeSettingsEnv(t, cfgDir, map[string]interface{}{"ANTHROPIC_BASE_URL": "https://api.anthropic.com"})
		t.Setenv("CLAUDE_CONFIG_DIR", cfgDir)
		t.Setenv("ANTHROPIC_BASE_URL", "https://api.deepseek.com/anthropic")

		out := bgGuardDecision(hookInput{
			ToolName:       "Read",
			PermissionMode: "auto",
			ToolInput:      map[string]interface{}{"file_path": "/tmp/Resume.pdf"},
		})
		hso, _ := out["hookSpecificOutput"].(map[string]interface{})
		if hso == nil || hso["permissionDecision"] != "deny" {
			t.Fatalf("expected process ANTHROPIC_BASE_URL to win over settings.json, got %v", out)
		}
	})
}
