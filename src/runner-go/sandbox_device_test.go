package main

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestSandboxADBResumesWithoutReplayingAcceptedInput(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		ws := relayAccept(t, w, r)
		if ws == nil {
			return
		}
		defer ws.CloseNow()
		q := r.URL.Query()
		if n == 0 {
			relayControl(ws, map[string]any{"type": "started", "id": q.Get("id"), "offset": 0, "inputOffset": 0})
			_, b, err := ws.Read(ctx)
			if err != nil || string(b) != "\x00abcdef" {
				t.Errorf("first input %q %v", b, err)
				return
			}
			relaySend(ws, 1, "out")
			if _, _, err := ws.Read(ctx); err != nil {
				t.Error(err)
			}
			ws.Close(websocket.StatusServiceRestart, "handover")
			return
		}
		if q.Get("resume") != "1" || q.Get("offset") != "3" {
			t.Errorf("resume query %v", q)
		}
		relayControl(ws, map[string]any{"type": "started", "id": q.Get("id"), "offset": 3, "inputOffset": 4})
		_, b, err := ws.Read(ctx)
		if err != nil || string(b) != "\x00ef" {
			t.Errorf("resumed input %q %v", b, err)
		}
		relayControl(ws, map[string]any{"type": "exit", "code": 0})
	})
	c, _, _, _ := newTestExecClient(t, relay, nil)
	c.backoff = func(int) time.Duration { return 0 }
	local, peer := net.Pipe()
	defer local.Close()
	defer peer.Close()
	done := make(chan error, 1)
	go func() { done <- bridgeAndroid(ctx, c, local) }()
	peer.SetDeadline(time.Now().Add(6 * time.Second))
	if _, err := peer.Write([]byte("abcdef")); err != nil {
		t.Fatal(err)
	}
	b := make([]byte, 3)
	if _, err := io.ReadFull(peer, b); err != nil || string(b) != "out" {
		t.Fatalf("output %q %v", b, err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if relay.call(0).query.Get("id") != relay.call(1).query.Get("id") {
		t.Fatal("handover changed the device transport")
	}
}

func TestSandboxDeviceCreateProfile(t *testing.T) {
	args := map[string]any{"kind": "android", "profile": "api36-tablet", "purpose": "Test tablet layout"}
	_, _, body, err := sandboxRequest("sandbox_create", args)
	if err != nil || body["kind"] != "ANDROID" || body["profile"] != "api36-tablet" {
		t.Fatalf("create body %v error %v", body, err)
	}
	args["mount"] = "read-only"
	if _, _, _, err := sandboxRequest("sandbox_create", args); err == nil {
		t.Fatal("Android accepted Linux mount")
	}
}

func TestSandboxDeviceScreenshotRetriesTruncation(t *testing.T) {
	var pngBytes bytes.Buffer
	if err := png.Encode(&pngBytes, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "capture.png")
	if err := os.WriteFile(path, []byte("existing"), 0600); err != nil {
		t.Fatal(err)
	}
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		ws := relayAccept(t, w, r)
		defer ws.CloseNow()
		relayControl(ws, map[string]any{"type": "started"})
		if n == 0 {
			relaySend(ws, 1, pngBytes.String()[:10])
			ws.Close(websocket.StatusInternalError, "handover")
			return
		}
		before, err := os.ReadFile(path)
		if err != nil || string(before) != "existing" {
			t.Error("partial capture replaced the destination")
		}
		relaySend(ws, 1, pngBytes.String())
		relayControl(ws, map[string]any{"type": "exit", "code": 0})
	})
	c, _, _, _ := newTestExecClient(t, relay, nil)
	c.backoff = func(int) time.Duration { return 0 }
	err := retryAndroid(context.Background(), c, func(_ func()) (bool, error) {
		return captureOrReset(context.Background(), c, url.Values{"v": {"1"}, "op": {"emu-screenshot"}}, path)
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(got, pngBytes.Bytes()) {
		t.Fatal("capture did not contain the complete PNG")
	}
}

func TestSandboxResetKeepsIDAcrossHandover(t *testing.T) {
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		ws := relayAccept(t, w, r)
		defer ws.CloseNow()
		id := r.URL.Query().Get("id")
		if len(id) != 32 || r.URL.Query().Get("op") != "emu-reset" {
			t.Error("invalid reset query")
		}
		relayControl(ws, map[string]any{"type": "started", "id": id})
		if n == 0 {
			ws.Close(websocket.StatusServiceRestart, "handover")
			return
		}
		relayControl(ws, map[string]any{"type": "exit", "code": 0})
	})
	configureCLITestRunner(t, relay.srv.URL)
	if err := cmdSandboxAndroid("reset", []string{"sbx-1"}, io.Discard, io.Discard); err != nil {
		t.Fatal(err)
	}
	if relay.call(0).query.Get("id") != relay.call(1).query.Get("id") {
		t.Fatal("reset repeated with a fresh ID")
	}
}
