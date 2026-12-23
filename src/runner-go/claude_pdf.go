package main

import (
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// claudeSupportsBase64PDF reports whether a `claude` process spawned with agentEnv layered over
// this process's environment talks to an endpoint that accepts Anthropic inline base64 PDF
// `document` blocks: Anthropic's own API (unset ANTHROPIC_BASE_URL or *.anthropic.com), AWS
// Bedrock, or GCP Vertex.
//
// Third-party Anthropic-compatible endpoints (such as DeepSeek's /anthropic shim, Ollama, vLLM, and
// gateways) reject or mishandle inline base64 PDF document blocks — DeepSeek answers 400
// "only `file` and `text` document sources are supported". For those endpoints Orbit saves PDF
// uploads to disk and guards Claude Code's built-in Read tool against reading PDFs (which also
// produces a base64 `document` block in tool_result).
func claudeSupportsBase64PDF(agentEnv map[string]string) bool {
	return claudeLookupSupportsBase64PDF(claudeEnvLookup(agentEnv))
}

// claudeHookSupportsBase64PDF is claudeSupportsBase64PDF as seen from inside a `claude` hook
// subprocess (`orbit hook bg-guard`): `claude` has already applied the session's env onto the
// hook's process environment, so os.LookupEnv wins over settings.json in CLAUDE_CONFIG_DIR.
func claudeHookSupportsBase64PDF() bool {
	var settings map[string]string
	if dir, err := claudeSessionAccountDir(nil, ""); err == nil {
		settings = claudeSettingsEnv(dir)
	}
	return claudeLookupSupportsBase64PDF(func(key string) string {
		if v, ok := os.LookupEnv(key); ok {
			return v
		}
		return settings[key]
	})
}

func claudeLookupSupportsBase64PDF(lookup func(string) string) bool {
	if claudeEnvTruthy(lookup("CLAUDE_CODE_USE_BEDROCK")) || claudeEnvTruthy(lookup("CLAUDE_CODE_USE_VERTEX")) {
		return true
	}
	base := strings.TrimSpace(lookup("ANTHROPIC_BASE_URL"))
	return base == "" || isAnthropicHost(base)
}

// isPDFReadInput reports whether a Claude Code Read tool call targets a PDF file, which causes
// Claude Code to emit a base64 `document` block in tool_result.
func isPDFReadInput(input map[string]interface{}) bool {
	if path, ok := input["file_path"].(string); ok {
		if strings.EqualFold(filepath.Ext(strings.TrimSpace(path)), ".pdf") {
			return true
		}
	}
	// `pages` is Claude Code's PDF-only Read parameter.
	if pages, ok := input["pages"].(string); ok && strings.TrimSpace(pages) != "" {
		return true
	}
	return false
}

const (
	// claudeMaxInlineImageBytes is the raw-byte ceiling for one inline image block:
	// (5 << 20) / 4 * 3 = 3,932,160 raw bytes, which base64-encodes to Anthropic's exact 5 MiB (5,242,880-byte) limit.
	claudeMaxInlineImageBytes = (5 << 20) / 4 * 3
	// claudeMaxInlinePDFBytes caps inline base64 PDFs at 4 MiB raw (~5.33 MiB base64).
	claudeMaxInlinePDFBytes = 4 << 20
	// claudeMaxInlineTurnBytes caps cumulative inline media at 8 MiB raw (~10.67 MiB base64) per turn,
	// keeping the user frame safely inside the 16 MiB stdout bufio.Scanner cap.
	claudeMaxInlineTurnBytes = 8 << 20
)

// claudeAttachmentResult is the assembled attachment payload for one Claude Code user turn.
type claudeAttachmentResult struct {
	Content      []map[string]interface{}
	AttRefs      []map[string]interface{}
	WrittenPaths []string
	WrittenPDFs  bool
	Failed       []string
}

func defaultAttachmentExt(mimeType string) string {
	switch mimeType {
	case "application/pdf":
		return ".pdf"
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	default:
		return ""
	}
}

// buildClaudeAttachmentContent dispatches one turn's attachments for a Claude Code session.
// Supported images and PDFs (when inlinePDF is true) are inlined as base64 blocks up to per-file
// and per-turn raw-byte limits; oversized or unsupported attachments spill to disk via writeUpload.
func buildClaudeAttachmentContent(
	sessionID string,
	attachments []TurnAttachment,
	inlinePDF bool,
	fetch func(attID string) ([]byte, error),
) claudeAttachmentResult {
	res := claudeAttachmentResult{Content: []map[string]interface{}{}}
	inlinedBytes := 0
	for _, att := range attachments {
		data, ferr := fetch(att.ID)
		if ferr != nil {
			logln("attachment fetch failed for", sessionID, att.ID+":", ferr)
			res.Failed = append(res.Failed, attachmentFailureName(att))
			continue
		}
		isSupportedImage := att.MimeType == "image/png" || att.MimeType == "image/jpeg" ||
			att.MimeType == "image/webp" || att.MimeType == "image/gif"
		switch {
		// Only the media types Claude accepts as image blocks; other image/* (svg,
		// bmp, tiff) and every non-image, non-PDF type fall through to disk.
		case isSupportedImage && len(data) <= claudeMaxInlineImageBytes && inlinedBytes+len(data) <= claudeMaxInlineTurnBytes:
			res.Content = append(res.Content, map[string]interface{}{
				"type": "image",
				"source": map[string]interface{}{
					"type":       "base64",
					"media_type": att.MimeType,
					"data":       base64.StdEncoding.EncodeToString(data),
				},
			})
			inlinedBytes += len(data)
		case att.MimeType == "application/pdf" && inlinePDF && len(data) <= claudeMaxInlinePDFBytes && inlinedBytes+len(data) <= claudeMaxInlineTurnBytes:
			res.Content = append(res.Content, map[string]interface{}{
				"type": "document",
				"source": map[string]interface{}{
					"type":       "base64",
					"media_type": att.MimeType,
					"data":       base64.StdEncoding.EncodeToString(data),
				},
			})
			inlinedBytes += len(data)
		default:
			name := att.FileName
			if strings.TrimSpace(name) == "" {
				if ext := defaultAttachmentExt(att.MimeType); ext != "" {
					name = att.ID + ext
				}
			}
			abs, werr := writeUpload(sessionID, name, att.ID, data)
			if werr != nil {
				logln("attachment write failed for", sessionID, att.ID+":", werr)
				res.Failed = append(res.Failed, attachmentFailureName(att))
				continue
			}
			res.WrittenPaths = append(res.WrittenPaths, abs)
			// Only flag WrittenPDFs on !inlinePDF endpoints so Anthropic/Bedrock/Vertex
			// size-spilled PDFs still get the standard upload note allowing Read/Bash tools.
			if att.MimeType == "application/pdf" && !inlinePDF {
				res.WrittenPDFs = true
			}
		}
		res.AttRefs = append(res.AttRefs, map[string]interface{}{"id": att.ID, "mime": att.MimeType, "name": att.FileName})
	}
	return res
}

// claudeUploadNote formats the prompt preamble naming files written to the session's uploads dir.
// When a PDF was saved to disk because the endpoint rejects inline base64 PDFs, it also instructs
// the model to extract text with a shell tool instead of calling Claude Code's Read tool.
func claudeUploadNote(writtenPaths []string, hasPDF bool) string {
	if len(writtenPaths) == 0 {
		return ""
	}
	if hasPDF {
		return fmt.Sprintf("[The user uploaded %d file(s), saved at: %s - do not use the Read tool on PDF files (this model endpoint does not support inline base64 PDF documents); extract their text with a shell tool such as pdftotext or python3 instead.]",
			len(writtenPaths), strings.Join(writtenPaths, ", "))
	}
	return fmt.Sprintf("[The user uploaded %d file(s), saved at: %s - read or process them with your tools as needed.]",
		len(writtenPaths), strings.Join(writtenPaths, ", "))
}
