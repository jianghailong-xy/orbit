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
		note := claudeUploadNote(res.WrittenPaths, res.WrittenPDFs, res.WrittenLargePDFs)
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
		if res.WrittenPDFs || res.WrittenLargePDFs {
			t.Fatalf("expected WrittenPDFs=false and WrittenLargePDFs=false for plain text")
		}
		note := claudeUploadNote(res.WrittenPaths, res.WrittenPDFs, res.WrittenLargePDFs)
		if strings.Contains(note, "do not use the Read tool") || !strings.Contains(note, "read or process them with your tools") {
			t.Fatalf("unexpected plain-text upload note: %q", note)
		}
	})

	t.Run("PDF size cap at 4 MiB inlines exact limit and spills +1 byte with paged-Read guidance", func(t *testing.T) {
		exactPDF := make([]byte, claudeMaxInlinePDFBytes)
		overPDF := make([]byte, claudeMaxInlinePDFBytes+1)
		sizeFetch := func(id string) ([]byte, error) {
			if id == "att-exact" {
				return exactPDF, nil
			}
			return overPDF, nil
		}

		res := buildClaudeAttachmentContent("sess-pdf-cap", []TurnAttachment{
			{ID: "att-exact", MimeType: "application/pdf", FileName: "exact.pdf"},
			{ID: "att-over", MimeType: "application/pdf", FileName: "over.pdf"},
		}, true, sizeFetch)

		if len(res.Content) != 1 || res.Content[0]["type"] != "document" {
			t.Fatalf("expected 1 inline document block, got %d", len(res.Content))
		}
		if len(res.WrittenPaths) != 1 || filepath.Base(res.WrittenPaths[0]) != "over.pdf" {
			t.Fatalf("expected over.pdf written to disk, got %v", res.WrittenPaths)
		}
		if res.WrittenPDFs {
			t.Fatalf("expected WrittenPDFs=false for size-spilled PDF on inlinePDF=true")
		}
		if !res.WrittenLargePDFs {
			t.Fatalf("expected WrittenLargePDFs=true for >4 MiB PDF on inlinePDF=true")
		}
		note := claudeUploadNote(res.WrittenPaths, res.WrittenPDFs, res.WrittenLargePDFs)
		if strings.Contains(note, "does not support inline base64 PDF documents") || !strings.Contains(note, "pages") || !strings.Contains(note, "pdftoppm") {
			t.Fatalf("unexpected upload note for size-spilled PDF: %q", note)
		}
	})

	t.Run("PNG size cap at 3932160 bytes inlines 5 MiB base64 and spills +1 byte with extension fallback", func(t *testing.T) {
		exactPNG := make([]byte, claudeMaxInlineImageBytes)
		overPNG := make([]byte, claudeMaxInlineImageBytes+1)
		sizeFetch := func(id string) ([]byte, error) {
			if id == "att-exact-png" {
				return exactPNG, nil
			}
			return overPNG, nil
		}

		res := buildClaudeAttachmentContent("sess-png-cap", []TurnAttachment{
			{ID: "att-exact-png", MimeType: "image/png", FileName: "exact.png"},
			{ID: "att-over-png", MimeType: "image/png", FileName: ""},
		}, true, sizeFetch)

		if len(res.Content) != 1 || res.Content[0]["type"] != "image" {
			t.Fatalf("expected 1 inline image block, got %d", len(res.Content))
		}
		src, _ := res.Content[0]["source"].(map[string]interface{})
		if b64, _ := src["data"].(string); len(b64) != 5<<20 {
			t.Fatalf("expected 5 MiB (5242880) base64 chars, got %d", len(b64))
		}
		if len(res.WrittenPaths) != 1 || filepath.Base(res.WrittenPaths[0]) != "att-over-png.png" {
			t.Fatalf("expected att-over-png.png written to disk, got %v", res.WrittenPaths)
		}
	})

	t.Run("cumulative per-turn cap inlines up to 8 MiB and spills excess", func(t *testing.T) {
		pdf3M := make([]byte, 3<<20)
		sizeFetch := func(id string) ([]byte, error) { return pdf3M, nil }

		res := buildClaudeAttachmentContent("sess-turn-cap", []TurnAttachment{
			{ID: "att-1", MimeType: "application/pdf", FileName: "one.pdf"},
			{ID: "att-2", MimeType: "application/pdf", FileName: "two.pdf"},
			{ID: "att-3", MimeType: "application/pdf", FileName: "three.pdf"},
		}, true, sizeFetch)

		if len(res.Content) != 2 {
			t.Fatalf("expected 2 inline document blocks (6 MiB <= 8 MiB), got %d", len(res.Content))
		}
		if len(res.WrittenPaths) != 1 || filepath.Base(res.WrittenPaths[0]) != "three.pdf" {
			t.Fatalf("expected three.pdf spilled to disk, got %v", res.WrittenPaths)
		}
		if res.WrittenPDFs || res.WrittenLargePDFs {
			t.Fatalf("expected WrittenPDFs=false and WrittenLargePDFs=false for <=4 MiB PDF spilled by turn cap, got writtenPDFs=%v writtenLargePDFs=%v", res.WrittenPDFs, res.WrittenLargePDFs)
		}
	})
}

func TestClaudeCommandArgsAlwaysInstallsReadHook(t *testing.T) {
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
	if !hasReadMatcher(t, claudeCommandArgs(anthropicJob, t.TempDir(), true)) {
		t.Fatalf("Anthropic session must install a Read PreToolUse hook to guard oversized unpaged PDF reads")
	}

	bedrockJob := claudeSpawnJob(t)
	bedrockJob.Agent.Env = map[string]string{"CLAUDE_CODE_USE_BEDROCK": "1", "ANTHROPIC_BASE_URL": "https://bedrock.internal"}
	if !hasReadMatcher(t, claudeCommandArgs(bedrockJob, t.TempDir(), true)) {
		t.Fatalf("Bedrock session must install a Read PreToolUse hook to guard oversized unpaged PDF reads")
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

	t.Run("Anthropic endpoint denies unpaged PDF Read over 4 MiB and leaves small, paged, or non-PDF Reads untouched", func(t *testing.T) {
		t.Setenv("ANTHROPIC_BASE_URL", "https://api.anthropic.com")
		dir := t.TempDir()
		smallPDF := filepath.Join(dir, "small.pdf")
		exactPDF := filepath.Join(dir, "exact.pdf")
		largePDF := filepath.Join(dir, "large.PDF")
		largeTxt := filepath.Join(dir, "large.txt")
		if err := os.WriteFile(smallPDF, make([]byte, 1024), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(exactPDF, make([]byte, claudeMaxInlinePDFBytes), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(largePDF, make([]byte, claudeMaxInlinePDFBytes+1), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(largeTxt, make([]byte, claudeMaxInlinePDFBytes+1), 0o644); err != nil {
			t.Fatal(err)
		}

		for _, mode := range everyMode {
			// Unpaged Read on >4 MiB PDF (absolute and relative via cwd) must be denied.
			for _, tc := range []hookInput{
				{ToolName: "Read", PermissionMode: mode, ToolInput: map[string]interface{}{"file_path": largePDF}},
				{ToolName: "Read", PermissionMode: mode, Cwd: dir, ToolInput: map[string]interface{}{"file_path": "large.PDF"}},
			} {
				out := bgGuardDecision(tc)
				hso, _ := out["hookSpecificOutput"].(map[string]interface{})
				if hso == nil || hso["permissionDecision"] != "deny" || hso["permissionDecisionReason"] != bgGuardLargePDFReadReason {
					t.Fatalf("mode=%q input=%v: got %v, want deny with bgGuardLargePDFReadReason", mode, tc.ToolInput, out)
				}
			}

			// Paged Read on >4 MiB PDF, unpaged Read on <=4 MiB PDF, missing PDF, and >4 MiB non-PDF
			// must all return no verdict ({}) so permissions stay untouched.
			untouched := []map[string]interface{}{
				{"file_path": largePDF, "pages": "1-5"},
				{"file_path": smallPDF},
				{"file_path": exactPDF},
				{"file_path": filepath.Join(dir, "missing.pdf")},
				{"file_path": largeTxt},
			}
			for _, input := range untouched {
				out := bgGuardDecision(hookInput{ToolName: "Read", PermissionMode: mode, ToolInput: input})
				if len(out) != 0 {
					t.Fatalf("mode=%q input=%v: got %v, want empty (no verdict)", mode, input, out)
				}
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
