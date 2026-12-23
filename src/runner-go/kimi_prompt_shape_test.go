package main

import (
	"bytes"
	"compress/zlib"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"os"
	"strings"
	"testing"
	"time"
)

var kimiSixJgrImageSizes = []int{110965, 64561, 146420, 85457, 114275, 66525, 150390, 87865}

func makeSizedTestPNG(t *testing.T, targetSize int, seed byte) []byte {
	t.Helper()
	chunk := func(tag string, data []byte) []byte {
		var buf bytes.Buffer
		_ = binary.Write(&buf, binary.BigEndian, uint32(len(data)))
		buf.WriteString(tag)
		buf.Write(data)
		crc := crc32.ChecksumIEEE(append([]byte(tag), data...))
		_ = binary.Write(&buf, binary.BigEndian, crc)
		return buf.Bytes()
	}

	const w, h = 1, 1
	var rawRows bytes.Buffer
	for y := 0; y < h; y++ {
		rawRows.WriteByte(0)
		for x := 0; x < w*3; x++ {
			rawRows.WriteByte(seed + byte((x+y)&0xff))
		}
	}
	var compressed bytes.Buffer
	zw, err := zlib.NewWriterLevel(&compressed, zlib.NoCompression)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = zw.Write(rawRows.Bytes())
	_ = zw.Close()

	var ihdr bytes.Buffer
	_ = binary.Write(&ihdr, binary.BigEndian, uint32(w))
	_ = binary.Write(&ihdr, binary.BigEndian, uint32(h))
	ihdr.Write([]byte{8, 2, 0, 0, 0})

	var head bytes.Buffer
	head.WriteString("\x89PNG\r\n\x1a\n")
	head.Write(chunk("IHDR", ihdr.Bytes()))
	head.Write(chunk("IDAT", compressed.Bytes()))
	tail := chunk("IEND", nil)

	pad := targetSize - head.Len() - len(tail) - 12
	if pad < 2 {
		t.Fatalf("targetSize %d too small for PNG header+IDAT+IEND (%d)", targetSize, head.Len()+len(tail)+14)
	}
	textPayload := make([]byte, pad)
	textPayload[0] = 'c'
	textPayload[1] = 0
	for i := 2; i < len(textPayload); i++ {
		textPayload[i] = 'x'
	}

	var out bytes.Buffer
	out.Write(head.Bytes())
	out.Write(chunk("tEXt", textPayload))
	out.Write(tail)
	if out.Len() != targetSize {
		t.Fatalf("generated PNG size = %d, want %d", out.Len(), targetSize)
	}
	return out.Bytes()
}

func exactKimiTextForBodyBytes(t *testing.T, promptID string, targetBodyBytes int, withInstructions bool) string {
	t.Helper()
	var ledger *kimiInstructionLedger
	if withInstructions {
		ledger = newKimiInstructionLedger("", "")
	}
	prepared := prepareKimiServerPrompt(
		context.Background(),
		nil,
		&ClaimedSession{
			SessionID: "kimi-proto-test",
			Provider:  providerKimi,
			Agent:     AgentExecConfig{Provider: providerKimi, PermissionMode: "auto"},
		},
		&RunInboxResponse{TurnID: promptID, Kind: "message", Content: "a"},
		nil,
		ledger,
	)
	body := map[string]interface{}{
		"content":   prepared.content,
		"prompt_id": promptID,
	}
	base, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	need := targetBodyBytes - len(base) + 1
	if need < 1 {
		t.Fatalf("targetBodyBytes %d smaller than 1-char body %d", targetBodyBytes, len(base))
	}
	return strings.Repeat("a", need)
}

func countImageURLParts(req kimiMockChatReq) int {
	n := 0
	for _, m := range req.Messages {
		var parts []struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(m.Content, &parts) == nil {
			for _, p := range parts {
				if p.Type == "image_url" {
					n++
				}
			}
		}
	}
	return n
}

func TestKimiServerEightImagesByPath(t *testing.T) {
	fake := newFakeKimiEngine(t, map[string]interface{}{
		"sessionUpdate": "agent_message_chunk",
		"content":       map[string]interface{}{"type": "text", "text": "EIGHT_OK"},
	})
	h := startFakeKimiServerHarness(t, fake, "auto")
	defer h.endAndWait()

	atts := make([]TurnAttachment, 0, len(kimiSixJgrImageSizes))
	expectedBytes := map[string][]byte{}
	for i, sz := range kimiSixJgrImageSizes {
		id := fmt.Sprintf("img-%d", i)
		name := fmt.Sprintf("shot-%d.png", i)
		data := makeSizedTestPNG(t, sz, byte(i+1))
		h.setAttachment(id, data)
		expectedBytes[name] = data
		atts = append(atts, TurnAttachment{ID: id, FileName: name, MimeType: "image/png"})
	}

	promptText := strings.Repeat("t", 8590)
	h.inbox <- RunInboxResponse{
		TurnID:      "turn-8img",
		Kind:        "message",
		Content:     promptText,
		Attachments: atts,
	}
	c := h.waitCompletion(10 * time.Second)
	if c.TurnID != "turn-8img" || c.Status != stSucceeded {
		t.Fatalf("completion = %+v, want succeeded", c)
	}

	bodies := fake.promptBodies()
	if len(bodies) != 1 {
		t.Fatalf("promptBodies count = %d, want 1", len(bodies))
	}
	raw := bodies[0]
	if len(raw) >= 64*1024+len(promptText) {
		t.Fatalf("request size = %d bytes, want < %d", len(raw), 64*1024+len(promptText))
	}
	if strings.Contains(raw, `"base64"`) {
		t.Fatal("request unexpectedly contains base64 image data")
	}

	var parsed struct {
		Content []struct {
			Type   string `json:"type"`
			Source struct {
				Kind string `json:"kind"`
				Path string `json:"path"`
			} `json:"source"`
		} `json:"content"`
	}
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		t.Fatal(err)
	}
	pathCount := 0
	for _, part := range parsed.Content {
		if part.Type == "image" {
			if part.Source.Kind != "path" || part.Source.Path == "" {
				t.Fatalf("unexpected image source: %+v", part.Source)
			}
			got, err := os.ReadFile(part.Source.Path)
			if err != nil {
				t.Fatalf("saved image unreadable at %q: %v", part.Source.Path, err)
			}
			if len(got) != kimiSixJgrImageSizes[pathCount] {
				t.Fatalf("image %d file size = %d, want %d", pathCount, len(got), kimiSixJgrImageSizes[pathCount])
			}
			pathCount++
		}
	}
	if pathCount != len(kimiSixJgrImageSizes) {
		t.Fatalf("path image count = %d, want %d", pathCount, len(kimiSixJgrImageSizes))
	}
}

func TestKimiServerImagePathFallback(t *testing.T) {
	fake := newFakeKimiEngine(t, map[string]interface{}{
		"sessionUpdate": "agent_message_chunk",
		"content":       map[string]interface{}{"type": "text", "text": "FALLBACK_OK"},
	}).withRejectImagePath()
	h := startFakeKimiServerHarness(t, fake, "auto")
	defer h.endAndWait()

	h.setAttachment("att-1", makeSizedTestPNG(t, 4096, 1))
	h.setAttachment("att-2", makeSizedTestPNG(t, 4096, 2))
	h.inbox <- RunInboxResponse{
		TurnID:  "turn-fb",
		Kind:    "message",
		Content: "describe these",
		Attachments: []TurnAttachment{
			{ID: "att-1", FileName: "one.png", MimeType: "image/png"},
			{ID: "att-2", FileName: "two.png", MimeType: "image/png"},
		},
	}
	c := h.waitCompletion(10 * time.Second)
	if c.TurnID != "turn-fb" || c.Status != stSucceeded {
		t.Fatalf("completion = %+v, want succeeded after fallback", c)
	}

	bodies := fake.promptBodies()
	if len(bodies) != 2 {
		t.Fatalf("promptBodies count = %d, want 2 (path attempt + text fallback)", len(bodies))
	}
	if !strings.Contains(bodies[0], `"kind":"path"`) {
		t.Fatalf("first body = %s, want path image", bodies[0])
	}
	if strings.Contains(bodies[1], `"type":"image"`) {
		t.Fatalf("fallback body = %s, want no image blocks", bodies[1])
	}
	if !strings.Contains(bodies[1], "one.png") || !strings.Contains(bodies[1], "two.png") {
		t.Fatalf("fallback body = %s, want both image paths named in text", bodies[1])
	}
}

// A moved session's record leads the prompt sent again with file paths when Kimi refuses its images by path.
func TestKimiServerImagePathFallbackKeepsTheHandoff(t *testing.T) {
	const fact = "The ledger is called Blue Finch."
	job := &ClaimedSession{SeedFromRecord: &SessionHandoffSeed{Workspace: "source"}, MaxSeq: 1}
	fake := newFakeKimiEngine(t).withRejectImagePath()
	h := startFakeKimiServerClaim(t, fake, "auto", t.TempDir(), job, []StoredEvent{ev(1, evUser, map[string]interface{}{"text": fact})}, true)
	defer h.endAndWait()
	h.setAttachment("img", makeSizedTestPNG(t, 1024, 1))
	h.inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "What is this?",
		Attachments: []TurnAttachment{{ID: "img", FileName: "shot.png", MimeType: "image/png"}}}
	if c := h.waitCompletion(10 * time.Second); c.Status != stSucceeded {
		t.Fatalf("completion = %+v, want succeeded", c)
	}
	bodies := fake.promptBodies()
	if len(bodies) != 2 {
		t.Fatalf("%d prompts sent, want 2", len(bodies))
	}
	for i, body := range bodies {
		if strings.Count(body, fact) != 1 {
			t.Errorf("prompt %d does not carry the record once: %s", i+1, body)
		}
	}
	if job.SeedFromRecord != nil {
		t.Error("Kimi took the record but the claim still seeds")
	}
}

func TestKimiServerMidTurnSteerWithImages(t *testing.T) {
	t.Run("path images", func(t *testing.T) {
		fake := newFakeKimiEngine(t,
			map[string]interface{}{
				"sessionUpdate": "tool_call", "toolCallId": "call_1", "title": "Bash",
				"rawInput": map[string]interface{}{"command": "sleep 1"},
			},
			map[string]interface{}{"waitSteerMs": 2000},
			map[string]interface{}{
				"sessionUpdate": "tool_call_update", "toolCallId": "call_1",
				"status": "completed", "rawOutput": "tool done",
			},
		)
		h := startFakeKimiServerHarness(t, fake, "auto")
		defer h.endAndWait()

		h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "start work"}
		h.waitForEvent(5*time.Second, func(_ string, typ string, p map[string]interface{}) bool {
			return typ == evToolUse && p["name"] == "Bash"
		})

		h.setAttachment("s-img", makeSizedTestPNG(t, 4096, 7))
		h.inbox <- RunInboxResponse{
			TurnID:       "steer-img",
			Kind:         "steer",
			Content:      "look at this screenshot",
			TargetTurnID: "turn-1",
			SteerRequeue: true,
			Attachments:  []TurnAttachment{{ID: "s-img", FileName: "steer.png", MimeType: "image/png"}},
		}
		cSteer := h.waitCompletion(5 * time.Second)
		if cSteer.TurnID != "steer-img" || cSteer.Status != stSucceeded || cSteer.Subtype != subtypeSteer {
			t.Fatalf("steer completion = %+v, want succeeded steer", cSteer)
		}
		cBase := h.waitCompletion(5 * time.Second)
		if cBase.TurnID != "turn-1" || cBase.Status != stSucceeded {
			t.Fatalf("base completion = %+v, want succeeded", cBase)
		}
		steers := fake.steerBodies()
		if len(steers) != 1 {
			t.Fatalf("steerBodies count = %d, want 1", len(steers))
		}
		if !strings.Contains(steers[0], `"kind":"path"`) || strings.Contains(steers[0], `"base64"`) {
			t.Fatalf("steer body = %s, want path image and no base64", steers[0])
		}
	})

	t.Run("path fallback on steer", func(t *testing.T) {
		fake := newFakeKimiEngine(t,
			map[string]interface{}{
				"sessionUpdate": "tool_call", "toolCallId": "call_1", "title": "Bash",
				"rawInput": map[string]interface{}{"command": "sleep 1"},
			},
			map[string]interface{}{"waitSteerMs": 2000},
			map[string]interface{}{
				"sessionUpdate": "tool_call_update", "toolCallId": "call_1",
				"status": "completed", "rawOutput": "tool done",
			},
		).withRejectImagePath()
		h := startFakeKimiServerHarness(t, fake, "auto")
		defer h.endAndWait()

		h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "start work"}
		h.waitForEvent(5*time.Second, func(_ string, typ string, p map[string]interface{}) bool {
			return typ == evToolUse && p["name"] == "Bash"
		})

		h.setAttachment("s-img-fb", makeSizedTestPNG(t, 4096, 9))
		h.inbox <- RunInboxResponse{
			TurnID:       "steer-fb",
			Kind:         "steer",
			Content:      "check this",
			TargetTurnID: "turn-1",
			SteerRequeue: true,
			Attachments:  []TurnAttachment{{ID: "s-img-fb", FileName: "fb.png", MimeType: "image/png"}},
		}
		cSteer := h.waitCompletion(5 * time.Second)
		if cSteer.TurnID != "steer-fb" || cSteer.Status != stSucceeded || cSteer.Subtype != subtypeSteer {
			t.Fatalf("steer completion = %+v, want succeeded steer after fallback", cSteer)
		}
		_ = h.waitCompletion(5 * time.Second)

		steers := fake.steerBodies()
		if len(steers) != 2 {
			t.Fatalf("steerBodies count = %d, want 2", len(steers))
		}
		if strings.Contains(steers[1], `"type":"image"`) || !strings.Contains(steers[1], "fb.png") {
			t.Fatalf("fallback steer body = %s, want image named in text", steers[1])
		}
	})
}

func TestKimiServerPromptSizeLimit(t *testing.T) {
	t.Run("exact 1 MiB is sent", func(t *testing.T) {
		fake := newFakeKimiEngine(t, map[string]interface{}{
			"sessionUpdate": "agent_message_chunk",
			"content":       map[string]interface{}{"type": "text", "text": "MAX_OK"},
		})
		h := startFakeKimiServerHarness(t, fake, "auto")
		defer h.endAndWait()

		text := exactKimiTextForBodyBytes(t, "turn-exact", kimiServerMaxPromptBytes, true)
		h.inbox <- RunInboxResponse{TurnID: "turn-exact", Kind: "message", Content: text}
		c := h.waitCompletion(10 * time.Second)
		if c.TurnID != "turn-exact" || c.Status != stSucceeded {
			t.Fatalf("completion = %+v, want succeeded", c)
		}
		bodies := fake.promptBodies()
		if len(bodies) != 1 {
			t.Fatalf("promptBodies = %d, want 1", len(bodies))
		}
		if len(bodies[0]) != kimiServerMaxPromptBytes {
			t.Fatalf("sent body size = %d, want %d", len(bodies[0]), kimiServerMaxPromptBytes)
		}
	})

	t.Run("1 MiB + 1 byte is refused before sending", func(t *testing.T) {
		fake := newFakeKimiEngine(t)
		h := startFakeKimiServerHarness(t, fake, "auto")
		defer h.endAndWait()

		text := exactKimiTextForBodyBytes(t, "turn-over", kimiServerMaxPromptBytes+1, true)
		h.inbox <- RunInboxResponse{TurnID: "turn-over", Kind: "message", Content: text}
		c := h.waitCompletion(10 * time.Second)
		if c.TurnID != "turn-over" || c.Status != stFailed {
			t.Fatalf("completion = %+v, want failed", c)
		}
		if got := len(fake.promptBodies()); got != 0 {
			t.Fatalf("promptBodies = %d, want 0 (fake must receive nothing)", got)
		}
		wantErr := "This message is 1.0 MB. Kimi Code accepts up to 1 MB per message. Shorten the text or attach it as a file."
		if c.Error != wantErr {
			t.Fatalf("error = %q, want %q", c.Error, wantErr)
		}
		if c.Failure == nil || c.Failure.Kind != failureRequestRefused || c.Failure.Scope != failureScopeRequest {
			t.Fatalf("failure = %+v, want REQUEST_REFUSED / request", c.Failure)
		}
		if c.Admission == nil || !*c.Admission {
			t.Fatalf("admission = %v, want true", c.Admission)
		}
	})

	t.Run("50001 from server is treated the same way", func(t *testing.T) {
		fake := newFakeKimiEngine(t).withBodyLimit(500)
		h := startFakeKimiServerHarness(t, fake, "auto")
		defer h.endAndWait()

		h.inbox <- RunInboxResponse{TurnID: "turn-50001", Kind: "message", Content: strings.Repeat("x", 600)}
		c := h.waitCompletion(10 * time.Second)
		if c.TurnID != "turn-50001" || c.Status != stFailed {
			t.Fatalf("completion = %+v, want failed", c)
		}
		if !strings.Contains(c.Error, "Kimi Code accepts up to 1 MB per message. Shorten the text or attach it as a file.") {
			t.Fatalf("error = %q, want T2 message", c.Error)
		}
		if c.Failure == nil || c.Failure.Kind != failureRequestRefused {
			t.Fatalf("failure = %+v, want REQUEST_REFUSED", c.Failure)
		}
	})

	t.Run("mid-turn steer at 1 MiB and 1 MiB + 1", func(t *testing.T) {
		fake := newFakeKimiEngine(t,
			map[string]interface{}{
				"sessionUpdate": "tool_call", "toolCallId": "call_1", "title": "Bash",
				"rawInput": map[string]interface{}{"command": "sleep 1"},
			},
			map[string]interface{}{"waitSteerMs": 2000},
			map[string]interface{}{
				"sessionUpdate": "tool_call_update", "toolCallId": "call_1",
				"status": "completed", "rawOutput": "tool done",
			},
		)
		h := startFakeKimiServerHarness(t, fake, "auto")
		defer h.endAndWait()

		h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "start"}
		h.waitForEvent(5*time.Second, func(_ string, typ string, p map[string]interface{}) bool {
			return typ == evToolUse && p["name"] == "Bash"
		})

		overText := exactKimiTextForBodyBytes(t, "steer-over", kimiServerMaxPromptBytes+1, false)
		h.inbox <- RunInboxResponse{
			TurnID:       "steer-over",
			Kind:         "steer",
			Content:      overText,
			TargetTurnID: "turn-1",
			SteerRequeue: true,
		}
		cOver := h.waitCompletion(5 * time.Second)
		if cOver.TurnID != "steer-over" || cOver.Status != stFailed {
			t.Fatalf("steer-over completion = %+v, want failed", cOver)
		}
		if len(fake.steerBodies()) != 0 {
			t.Fatalf("steerBodies = %d, want 0 for oversized steer", len(fake.steerBodies()))
		}
		if !strings.Contains(cOver.Result, "Kimi Code accepts up to 1 MB per message. Shorten the text or attach it as a file.") {
			t.Fatalf("steer-over result = %q, want T2 message", cOver.Result)
		}

		exactText := exactKimiTextForBodyBytes(t, "steer-exact", kimiServerMaxPromptBytes, false)
		h.inbox <- RunInboxResponse{
			TurnID:       "steer-exact",
			Kind:         "steer",
			Content:      exactText,
			TargetTurnID: "turn-1",
			SteerRequeue: true,
		}
		cExact := h.waitCompletion(5 * time.Second)
		if cExact.TurnID != "steer-exact" || cExact.Status != stSucceeded {
			t.Fatalf("steer-exact completion = %+v, want succeeded", cExact)
		}
		if len(fake.steerBodies()) != 1 {
			t.Fatalf("steerBodies = %d, want 1", len(fake.steerBodies()))
		}
		_ = h.waitCompletion(5 * time.Second)
	})
}

func TestKimiServerRealImagesByPath(t *testing.T) {
	t.Run("eight images from 6jgrUKTNeJxsv0B9exKeoy", func(t *testing.T) {
		llm := newKimiMockLLMServer(t)
		llm.push(kimiMockTextReply("REAL_EIGHT_OK", ""))
		h := startRealKimiServerHarness(t, llm, t.TempDir(), t.TempDir(), "", "auto")
		defer h.endAndWait()

		atts := make([]TurnAttachment, 0, len(kimiSixJgrImageSizes))
		for i, sz := range kimiSixJgrImageSizes {
			id := fmt.Sprintf("real-img-%d", i)
			h.setAttachment(id, makeSizedTestPNG(t, sz, byte(i+1)))
			atts = append(atts, TurnAttachment{ID: id, FileName: fmt.Sprintf("img-%d.png", i), MimeType: "image/png"})
		}

		h.inbox <- RunInboxResponse{
			TurnID:      "real-8img",
			Kind:        "message",
			Content:     strings.Repeat("t", 8590),
			Attachments: atts,
		}
		c := h.waitCompletion(30 * time.Second)
		if c.Status != stSucceeded || c.Result != "REAL_EIGHT_OK" {
			t.Fatalf("completion = %+v, want succeeded REAL_EIGHT_OK", c)
		}
		if llm.callCount() == 0 {
			t.Fatal("mock LLM received no calls")
		}
		if got := countImageURLParts(llm.call(0)); got != len(kimiSixJgrImageSizes) {
			t.Fatalf("mock LLM image_url count = %d, want %d", got, len(kimiSixJgrImageSizes))
		}
	})

	t.Run("one 2 MB image", func(t *testing.T) {
		llm := newKimiMockLLMServer(t)
		llm.push(kimiMockTextReply("REAL_2MB_OK", ""))
		h := startRealKimiServerHarness(t, llm, t.TempDir(), t.TempDir(), "", "auto")
		defer h.endAndWait()

		h.setAttachment("real-2mb", makeSizedTestPNG(t, 2_000_000, 99))
		h.inbox <- RunInboxResponse{
			TurnID:  "real-2mb-turn",
			Kind:    "message",
			Content: "inspect this 2MB image",
			Attachments: []TurnAttachment{
				{ID: "real-2mb", FileName: "big.png", MimeType: "image/png"},
			},
		}
		c := h.waitCompletion(30 * time.Second)
		if c.Status != stSucceeded || c.Result != "REAL_2MB_OK" {
			t.Fatalf("completion = %+v, want succeeded REAL_2MB_OK", c)
		}
		if llm.callCount() == 0 {
			t.Fatal("mock LLM received no calls")
		}
		if got := countImageURLParts(llm.call(0)); got != 1 {
			t.Fatalf("mock LLM image_url count = %d, want 1", got)
		}
	})
}
