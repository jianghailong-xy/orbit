package agentlink

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"testing"
	"time"

	"orbit/vm-init/internal/wire"
)

// The agent channel is untrusted: what breaks its rules ends the machine with AGENT_PROTOCOL, and a restarted agent
// with AGENT_OFFLINE.
func TestAgentLinkRules(t *testing.T) {
	cases := map[string]struct {
		send   func(w io.Writer)
		reason string
	}{
		"malformed stream 0": {func(w io.Writer) {
			w.Write(wire.AppendFrame(nil, wire.Frame{Stream: 0, Kind: wire.KindControl, Payload: []byte("{")}))
		}, "AGENT_PROTOCOL"},
		"oversized control": {func(w io.Writer) {
			w.Write(wire.AppendFrame(nil, wire.Frame{Stream: 0, Kind: wire.KindControl, Payload: bytes.Repeat([]byte(" "), wire.MaxControlPayload+1)}))
		}, "AGENT_PROTOCOL"},
		"unopened stream": {func(w io.Writer) {
			w.Write(wire.AppendFrame(nil, wire.Frame{Stream: 7, Kind: wire.KindStdout, Payload: []byte("x")}))
		}, "AGENT_PROTOCOL"},
		"restarted agent": {func(w io.Writer) {
			b, _ := json.Marshal(wire.Agent{Hello: &wire.Hello{Proto: 1, Profile: "win11-dev"}})
			w.Write(wire.AppendFrame(nil, wire.Frame{Stream: 0, Kind: wire.KindControl, Payload: b}))
		}, "AGENT_OFFLINE"},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			pid1, guest := net.Pipe()
			defer guest.Close()
			go io.Copy(io.Discard, guest)
			l := New(pid1, "s1")
			defer l.Close()
			hello, _ := json.Marshal(wire.Agent{Hello: &wire.Hello{Proto: 1, Profile: "win11-dev", Session: "s1"}})
			guest.Write(wire.AppendFrame(nil, wire.Frame{Stream: 0, Kind: wire.KindControl, Payload: hello}))
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if _, err := l.Greet(ctx, "win11-dev", true); err != nil {
				t.Fatal(err)
			}
			c.send(guest)
			select {
			case <-l.Broken():
			case <-l.Done():
			case <-ctx.Done():
				t.Fatal("the link did not end")
			}
			var f *Failure
			if err := l.Classify(); !errors.As(err, &f) || f.Reason != c.reason {
				t.Fatalf("%s: %v", c.reason, err)
			}
		})
	}
}
