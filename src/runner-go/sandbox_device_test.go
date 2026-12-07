package main

import (
	"context"
	"io"
	"net"
	"net/http"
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
