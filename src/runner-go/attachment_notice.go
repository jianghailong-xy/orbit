package main

import (
	"fmt"
	"strings"
)

// attachmentFailureName returns the display name for an attachment that failed
// to download or save, falling back to its ID when FileName is blank.
func attachmentFailureName(att TurnAttachment) string {
	if name := strings.TrimSpace(att.FileName); name != "" {
		return name
	}
	return att.ID
}

// attachmentFailurePromptNote formats a prompt line telling the model which
// attachment(s) could not be downloaded or saved. Returns "" when failed is empty.
func attachmentFailurePromptNote(failed []string) string {
	if len(failed) == 0 {
		return ""
	}
	if len(failed) == 1 {
		return fmt.Sprintf("[Attachment could not be downloaded or saved: %s]", failed[0])
	}
	return fmt.Sprintf("[Attachments could not be downloaded or saved: %s]", strings.Join(failed, ", "))
}

// emitAttachmentFailureNotice emits one user-visible system notice when any
// attachment could not be downloaded or saved.
func emitAttachmentFailureNotice(emit emitFn, failed []string) {
	if emit == nil || len(failed) == 0 {
		return
	}
	var msg string
	if len(failed) == 1 {
		msg = fmt.Sprintf("Attachment could not be downloaded: %s", failed[0])
	} else {
		msg = fmt.Sprintf("Attachments could not be downloaded: %s", strings.Join(failed, ", "))
	}
	emit(evSystem, map[string]interface{}{"notice": msg})
}

// prependPromptNote prepends note before text when note is non-empty.
func prependPromptNote(note, text string) string {
	if note == "" {
		return text
	}
	if strings.TrimSpace(text) != "" {
		return note + "\n\n" + text
	}
	return note
}
