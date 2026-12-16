package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// A copy whose connection drops mid-stream says why — an apiserver stopping for a deploy closes 1012, which
// reads "the server restarted" — and the error is the kind the seed retries (copyConnectionLost). A refusal
// and a non-zero exit in the sandbox name their own cause and are not that kind.
func TestCopyLostConnectionNamesTheCause(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	// The first chunk goes out, then the copy takes a moment: the relay's close lands while the copy is under
	// way, as a deploy's handover lands mid-stream.
	write := func(w io.Writer) error {
		if _, err := w.Write([]byte("first")); err != nil {
			return err
		}
		time.Sleep(500 * time.Millisecond)
		_, err := w.Write([]byte("rest"))
		return err
	}
	stream := func(t *testing.T, relay *fakeRelay) error {
		t.Helper()
		c, _, _, _ := newTestExecClient(t, relay, nil)
		return streamIntoSandbox(context.Background(), c, "/work", write)
	}
	t.Run("the server restarted", func(t *testing.T) {
		relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
			c := relayAccept(t, w, r)
			_, _, _ = c.Read(context.Background())
			_ = c.Close(websocket.StatusServiceRestart, "The apiserver is stopping: reattach")
		})
		err := stream(t, relay)
		var lost *copyConnectionLost
		if !errors.As(err, &lost) {
			t.Fatalf("err = %v, want a lost connection the seed retries", err)
		}
		want := "the server restarted during the copy (close 1012: The apiserver is stopping: reattach)"
		if err.Error() != want {
			t.Errorf("err = %q, want %q", err, want)
		}
	})
	t.Run("closed without a reason", func(t *testing.T) {
		relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
			c := relayAccept(t, w, r)
			_, _, _ = c.Read(context.Background())
			_ = c.Close(websocket.StatusInternalError, "")
		})
		err := stream(t, relay)
		var lost *copyConnectionLost
		if !errors.As(err, &lost) {
			t.Fatalf("err = %v, want a lost connection the seed retries", err)
		}
		if got := err.Error(); !strings.Contains(got, "(close 1011)") {
			t.Errorf("err = %q, want the close code named", got)
		}
	})
	t.Run("the network went", func(t *testing.T) {
		relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
			c := relayAccept(t, w, r)
			_, _, _ = c.Read(context.Background())
			_ = c.CloseNow()
		})
		err := stream(t, relay)
		var lost *copyConnectionLost
		if !errors.As(err, &lost) {
			t.Fatalf("err = %v, want a lost connection the seed retries", err)
		}
		if got := err.Error(); !strings.HasPrefix(got, "connection to the sandbox lost during the copy: ") || len(got) <= len("connection to the sandbox lost during the copy: ") {
			t.Errorf("err = %q, want the underlying error named after the colon", got)
		}
	})
	t.Run("failed in the sandbox is not retried", func(t *testing.T) {
		relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
			c := relayAccept(t, w, r)
			relayControl(c, map[string]interface{}{"type": "exit", "code": 2})
			_ = c.Close(websocket.StatusNormalClosure, "")
		})
		err := stream(t, relay)
		var lost *copyConnectionLost
		if errors.As(err, &lost) {
			t.Fatalf("err = %v: a non-zero exit in the sandbox is not a lost connection", err)
		}
		if got := err.Error(); !strings.Contains(got, "the copy failed in the sandbox (exit 2)") {
			t.Errorf("err = %q", got)
		}
	})
	t.Run("refused is not retried", func(t *testing.T) {
		relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
			relayRefuse(w, http.StatusServiceUnavailable, "", "The apiserver is stopping: try again")
		})
		err := stream(t, relay)
		var lost *copyConnectionLost
		if errors.As(err, &lost) {
			t.Fatalf("err = %v: a refusal is not a lost connection", err)
		}
		if got := err.Error(); !strings.Contains(got, "The apiserver is stopping: try again") {
			t.Errorf("err = %q, want the refusal's own message", got)
		}
	})
}

// `orbit sandbox exec`: a connection the server closed 1012 in a deploy is said to be lost because the server
// restarted, with the server's own words, when the command is not reattached to in the end.
func TestSandboxExecSaysTheServerRestartedWhenItClosed1012(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		if n == 0 {
			c := relayAccept(t, w, r)
			// Lost before the command was named: nothing to reattach to, so the close's own words are all there is.
			_ = c.Close(websocket.StatusServiceRestart, "The apiserver is stopping: reattach")
			return
		}
		relayDrop(w)
	})
	c, _, errb, _ := newTestExecClient(t, relay, strings.NewReader(""))
	if code := runTestExec(t, c, "true"); code != 255 {
		t.Fatalf("exit %d, want 255", code)
	}
	want := "connection to the sandbox lost; the command's state is unknown (the server restarted: The apiserver is stopping: reattach)"
	if strings.TrimSpace(errb.String()) != "orbit sandbox exec: "+want {
		t.Errorf("stderr = %q", errb.String())
	}
	if relay.count() != 1 {
		t.Errorf("%d connections, want the one that was closed", relay.count())
	}
}

// An exit 0 from the sandbox while the tar is still being written is not a finished copy.
func TestCopyEndedBeforeItWasAllSentFails(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "")
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		c := relayAccept(t, w, r)
		_, _, _ = c.Read(context.Background())
		relayControl(c, map[string]interface{}{"type": "exit", "code": 0})
		_ = c.Close(websocket.StatusNormalClosure, "")
	})
	c, _, _, _ := newTestExecClient(t, relay, nil)
	release := make(chan struct{})
	defer close(release)
	err := streamIntoSandbox(context.Background(), c, "/work", func(w io.Writer) error {
		_, err := w.Write([]byte("first"))
		<-release
		return err
	})
	if err == nil || err.Error() != "the sandbox ended the copy before it was all sent" {
		t.Fatalf("err = %v, want the early end named", err)
	}
}
