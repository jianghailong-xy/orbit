package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func failingAttachmentTransport(t *testing.T) *Transport {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "attachment missing", http.StatusNotFound)
	}))
	t.Cleanup(srv.Close)
	tr := NewTransport(srv.URL, "test-token")
	return tr
}

func collectNotices(events *[]map[string]interface{}) emitFn {
	return func(evType string, payload map[string]interface{}) {
		if evType != evSystem {
			return
		}
		*events = append(*events, payload)
	}
}

func assertOneAttachmentNotice(t *testing.T, notices []map[string]interface{}, wantFile string) {
	t.Helper()
	if len(notices) != 1 {
		t.Fatalf("expected 1 system notice, got %d: %#v", len(notices), notices)
	}
	notice, _ := notices[0]["notice"].(string)
	if !strings.Contains(notice, wantFile) {
		t.Fatalf("expected notice %q to name %q", notice, wantFile)
	}
}

func TestFailedAttachmentDownloadPerEngine(t *testing.T) {
	tr := failingAttachmentTransport(t)
	job := &ClaimedSession{SessionID: "sess-att-fail"}
	resp := &RunInboxResponse{
		TurnID:  "turn-1",
		Content: "please check the file",
		Attachments: []TurnAttachment{
			{ID: "att-1", FileName: "missing-report.pdf", MimeType: "application/pdf"},
		},
	}

	t.Run("claude", func(t *testing.T) {
		res := buildClaudeAttachmentContent(job.SessionID, resp.Attachments, true, func(attID string) ([]byte, error) {
			return nil, errors.New("not found")
		})
		note := attachmentFailurePromptNote(res.Failed)
		if !strings.Contains(note, "missing-report.pdf") {
			t.Fatalf("expected prompt note to name missing-report.pdf, got %q", note)
		}
		var notices []map[string]interface{}
		emitAttachmentFailureNotice(collectNotices(&notices), res.Failed)
		assertOneAttachmentNotice(t, notices, "missing-report.pdf")
	})

	t.Run("kimi_server", func(t *testing.T) {
		prepared := prepareKimiServerPrompt(context.Background(), tr, job, resp, nil, nil)
		var text string
		for _, block := range prepared.content {
			if block["type"] == "text" {
				text, _ = block["text"].(string)
			}
		}
		if !strings.Contains(text, "missing-report.pdf") {
			t.Fatalf("expected kimi_server prompt to name missing-report.pdf, got %q", text)
		}
		var notices []map[string]interface{}
		emitAttachmentFailureNotice(collectNotices(&notices), prepared.failed)
		assertOneAttachmentNotice(t, notices, "missing-report.pdf")
	})

	t.Run("kimi_acp", func(t *testing.T) {
		prepared := prepareKimiPrompt(context.Background(), tr, job, resp, nil, nil)
		var text string
		for _, block := range prepared.blocks {
			if block["type"] == "text" {
				text, _ = block["text"].(string)
			}
		}
		if !strings.Contains(text, "missing-report.pdf") {
			t.Fatalf("expected kimi_acp prompt to name missing-report.pdf, got %q", text)
		}
		var notices []map[string]interface{}
		emitAttachmentFailureNotice(collectNotices(&notices), prepared.failed)
		assertOneAttachmentNotice(t, notices, "missing-report.pdf")
	})

	t.Run("codex", func(t *testing.T) {
		prepared := prepareCodexTurn(context.Background(), tr, job, resp, nil)
		if !strings.Contains(prepared.Prompt, "missing-report.pdf") {
			t.Fatalf("expected codex prompt to name missing-report.pdf, got %q", prepared.Prompt)
		}
		var notices []map[string]interface{}
		emitAttachmentFailureNotice(collectNotices(&notices), prepared.FailedAttachments)
		assertOneAttachmentNotice(t, notices, "missing-report.pdf")
	})

	t.Run("opencode", func(t *testing.T) {
		prepared := prepareOpenCodeTurn(context.Background(), tr, job, resp, nil)
		if !strings.Contains(prepared.Prompt, "missing-report.pdf") {
			t.Fatalf("expected opencode prompt to name missing-report.pdf, got %q", prepared.Prompt)
		}
		var notices []map[string]interface{}
		emitAttachmentFailureNotice(collectNotices(&notices), prepared.FailedAttachments)
		assertOneAttachmentNotice(t, notices, "missing-report.pdf")
	})

	t.Run("text_only_antigravity_pi_dsh", func(t *testing.T) {
		var notices []map[string]interface{}
		text, _ := prepareTextOnlyPrompt(context.Background(), tr, job, resp, nil, collectNotices(&notices))
		if !strings.Contains(text, "missing-report.pdf") {
			t.Fatalf("expected text-only prompt to name missing-report.pdf, got %q", text)
		}
		assertOneAttachmentNotice(t, notices, "missing-report.pdf")
	})

	t.Run("cursor_acp", func(t *testing.T) {
		var notices []map[string]interface{}
		blocks, _ := prepareCursorPrompt(context.Background(), tr, job, resp, true, nil, "", collectNotices(&notices))
		var text string
		for _, block := range blocks {
			if block["type"] == "text" {
				text, _ = block["text"].(string)
			}
		}
		if !strings.Contains(text, "missing-report.pdf") {
			t.Fatalf("expected cursor_acp prompt to name missing-report.pdf, got %q", text)
		}
		assertOneAttachmentNotice(t, notices, "missing-report.pdf")
	})

	t.Run("grok_acp", func(t *testing.T) {
		var notices []map[string]interface{}
		blocks, _ := prepareGrokPrompt(context.Background(), tr, job, resp, true, nil, "", false, collectNotices(&notices))
		var text string
		for _, block := range blocks {
			if block["type"] == "text" {
				text, _ = block["text"].(string)
			}
		}
		if !strings.Contains(text, "missing-report.pdf") {
			t.Fatalf("expected grok_acp prompt to name missing-report.pdf, got %q", text)
		}
		assertOneAttachmentNotice(t, notices, "missing-report.pdf")
	})
}
