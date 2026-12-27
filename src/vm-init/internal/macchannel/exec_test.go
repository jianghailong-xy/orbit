//go:build !windows

package macchannel

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"orbit/vm-init/internal/wire"
)

func dial(t *testing.T, client *http.Client, base, bearer, machine, query string, protocols ...string) (*websocket.Conn, *http.Response, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	h := http.Header{}
	if bearer != "" {
		h.Set("Authorization", "Bearer "+bearer)
	}
	conn, resp, err := websocket.Dial(ctx, base+"/v1/machines/"+machine+"/exec?"+query, &websocket.DialOptions{HTTPClient: client, HTTPHeader: h, Subprotocols: protocols})
	if conn != nil {
		conn.SetReadLimit(-1)
		t.Cleanup(func() { conn.CloseNow() })
	}
	return conn, resp, err
}

func argv(args ...string) string {
	q := url.Values{"command": args, "stdin": {"true"}, "stdout": {"true"}, "stderr": {"true"}}
	return q.Encode()
}

func (r *rig) open(query string) *websocket.Conn {
	r.t.Helper()
	conn, _, err := dial(r.t, r.client, r.url, token, "ms-"+row1, query, execProtocol)
	if err != nil {
		r.t.Fatal(err)
	}
	return conn
}

func send(t *testing.T, conn *websocket.Conn, ch byte, p []byte) {
	t.Helper()
	if err := conn.Write(context.Background(), websocket.MessageBinary, append([]byte{ch}, p...)); err != nil {
		t.Fatal(err)
	}
}

type ended struct {
	stdout, stderr []byte
	status         map[string]any
	close          websocket.StatusCode
	largest        int
}

// finish reads an exec to its end.
func finish(t *testing.T, conn *websocket.Conn) (e ended) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	for {
		_, p, err := conn.Read(ctx)
		if err != nil {
			e.close = websocket.CloseStatus(err)
			return e
		}
		e.largest = max(e.largest, len(p))
		switch p[0] {
		case chStdout:
			e.stdout = append(e.stdout, p[1:]...)
		case chStderr:
			e.stderr = append(e.stderr, p[1:]...)
		case chStatus:
			if err := json.Unmarshal(p[1:], &e.status); err != nil {
				t.Fatal(err)
			}
		default:
			t.Fatalf("channel %d", p[0])
		}
	}
}

func TestExecRefusesEverythingButTheCtlVerbs(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	r.create(row1)
	id, reset := strings.Repeat("ab", 8), strings.Repeat("cd", 16)
	for _, args := range [][]string{
		nil, {""}, {"sh"}, {"/bin/sh", "-c", "id"}, {"bash", "-lc", "status"}, {"tart", "exec"}, {"ctl", "status"},
		{"/usr/local/bin/orbit-mac-agent", "ctl", "status"}, {"serve"}, {"--help"}, {"-h"}, {"status;id"}, {"$(id)"}, {"STATUS"}, {"status\n"},
		{"status", "x"}, {"status", "--vm", "orbit-spike-1"}, {"run"}, {"run", "id"}, {"run", "--frames", "id"},
		{"attach"}, {"attach", "--frames", id}, {"attach", "--frames", "xyz", "0"}, {"attach", "--frames", id, "-1"}, {"attach", id, "0"},
		{"kill"}, {"kill", "1"}, {"kill", id, id}, {"kill", "-9"}, {"tar-in"}, {"tar-in", "relative"}, {"tar-in", "/a\x00b"}, {"tar-in", "/a", "/b"},
		{"tar-out"}, {"tar-out", "--help"}, {"screenshot", "/tmp/x"}, {"reset"}, {"reset", "x"}, {"reset", reset, reset},
		{"set-time", "2026-12-22T08:00:00Z"}, {"check-network"},
	} {
		if status, code, _ := r.call(token, "GET", "/v1/machines/ms-"+row1+"/exec?"+argv(args...), ""); status != 403 || code != "ARGV_REFUSED" {
			t.Errorf("%q: %d %s", args, status, code)
		}
		if conn, resp, err := dial(t, r.client, r.url, token, "ms-"+row1, argv(args...), execProtocol); err == nil || resp.StatusCode != 403 {
			t.Errorf("%q over a WebSocket: %v, %v", args, conn, err)
		}
	}
	if len(r.d.execs) != 0 {
		t.Errorf("a refused exec reached the guest: %v", r.d.execs)
	}
	for _, args := range [][]string{{"status"}, {"run", "--frames"}, {"attach", "--frames", id, "0"}, {"kill", id}, {"tar-in", "/Users/orbit/work"},
		{"tar-out", "/Users/orbit/a b"}, {"screenshot"}, {"reset", reset}} {
		if !allowed(args) {
			t.Errorf("%q is refused", args)
		}
	}
}

func TestExecRefusesOtherRequests(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	r.create(row1)
	path := "/v1/machines/ms-" + row1 + "/exec?"
	r.want(426, "UPGRADE_REQUIRED", "GET", path+"command=status", "")
	for _, extra := range []string{"container=x", "tty=true", "stdin=1", "stdout=true&stdout=true", "env=A", "vm=orbit-spike-1"} {
		r.want(400, "PARAMETER_REFUSED", "GET", path+"command=status&"+extra, "")
	}
	for _, protocols := range [][]string{nil, {"v4.channel.k8s.io"}, {"v5.channel.k8s.io.evil"}} {
		if _, resp, err := dial(t, r.client, r.url, token, "ms-"+row1, argv("status"), protocols...); err == nil || resp.StatusCode != 400 {
			t.Errorf("%v: %v", protocols, err)
		}
	}
	for _, bearer := range []string{"", "wrong"} {
		if _, resp, err := dial(t, r.client, r.url, bearer, "ms-"+row1, argv("status"), execProtocol); err == nil || resp.StatusCode != 401 {
			t.Errorf("token %q: %v", bearer, err)
		}
	}
	if len(r.d.execs) != 0 {
		t.Errorf("a refused exec reached the guest: %v", r.d.execs)
	}
}

func frame(kind byte, p string) []byte {
	var b bytes.Buffer
	_ = wire.WriteRecord(&b, kind, []byte(p))
	return b.Bytes()
}

func TestExecStreamsAndExitCode(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	r.create(row1)
	conn := r.open(argv("run", "--frames"))
	if conn.Subprotocol() != execProtocol {
		t.Errorf("subprotocol %q", conn.Subprotocol())
	}
	large := strings.Repeat("x", 3<<20) // one message over any default limit
	in := append(frame(wire.KindControl, `{"argv":["cat"]}`), frame(wire.KindStdin, large)...)
	send(t, conn, chStdin, in[:7]) // records and messages do not line up
	send(t, conn, chStdin, in[7:])
	send(t, conn, chStdin, nil)
	send(t, conn, chClose, []byte{chStdin})
	e := finish(t, conn)
	if !bytes.Equal(e.stdout, in) || string(e.stderr) != "to stderr" || e.close != websocket.StatusNormalClosure {
		t.Errorf("%d bytes back of %d, stderr %q, close %d", len(e.stdout), len(in), e.stderr, e.close)
	}
	if e.largest > outputChunk+1 {
		t.Errorf("a message of %d bytes", e.largest)
	}
	cause := e.status["details"].(map[string]any)["causes"].([]any)[0].(map[string]any)
	if e.status["status"] != "Failure" || e.status["reason"] != "NonZeroExitCode" || cause["reason"] != "ExitCode" || cause["message"] != "7" {
		t.Errorf("status %v", e.status)
	}
	if want := [][]string{{"run", "--frames"}}; !slices.EqualFunc(r.d.execs, want, slices.Equal) {
		t.Errorf("the guest ran %q", r.d.execs)
	}

	if e := finish(t, r.open(argv("tar-out", "/x"))); len(e.stdout) != 320<<10 || e.status["status"] != "Success" {
		t.Errorf("tar-out: %d bytes, %v", len(e.stdout), e.status)
	}
	if e := finish(t, r.open("command=tar-out&command=/x")); len(e.stdout) != 0 || e.status["status"] != "Success" {
		t.Errorf("tar-out without a stdout: %d bytes, %v", len(e.stdout), e.status)
	}
	if e := finish(t, r.open(argv("screenshot"))); string(e.stdout) != "\x89PNG" || string(e.stderr) != "it may be incomplete" || e.status["status"] != "Success" {
		t.Errorf("screenshot: %q, stderr %q, %v", e.stdout, e.stderr, e.status)
	}
	if e := finish(t, r.open(argv("kill", strings.Repeat("ab", 8)))); e.status["reason"] != "InternalError" || e.status["code"] != 500.0 {
		t.Errorf("a call that was lost: %v", e.status)
	}
}

func TestAResizeGoesBetweenTwoRecords(t *testing.T) {
	t.Parallel()
	size := func(w, h int) []byte { return fmt.Appendf(nil, `{"Width":%d,"Height":%d}`, w, h) }
	r := newRig(t, 1)
	r.create(row1)
	conn := r.open(argv("run", "--frames"))
	send(t, conn, chResize, size(80, 24)) // before the request record, which comes first
	request, typed := frame(wire.KindControl, `{"tty":true}`), frame(wire.KindStdin, "ls -l\n")
	send(t, conn, chStdin, request[:3])
	send(t, conn, chStdin, append(slices.Clone(request[3:]), typed[:8]...))
	send(t, conn, chResize, size(90, 30))
	send(t, conn, chResize, size(101, 33)) // the last one counts
	send(t, conn, chStdin, typed[8:])
	send(t, conn, chResize, size(120, 40))
	send(t, conn, chClose, []byte{chStdin})
	resize := func(rows, cols int) string {
		return string(frame(wire.KindControl, fmt.Sprintf(`{"resize":{"rows":%d,"cols":%d}}`, rows, cols)))
	}
	want := string(request) + resize(24, 80) + string(typed) + resize(33, 101) + resize(40, 120)
	if e := finish(t, conn); string(e.stdout) != want {
		t.Errorf("the guest read\n%q, want\n%q", e.stdout, want)
	}

	conn = r.open(argv("tar-in", "/x"))
	send(t, conn, chStdin, []byte("archive"))
	send(t, conn, chResize, size(80, 24)) // nothing has a terminal here
	send(t, conn, chClose, []byte{chStdin})
	if e := finish(t, conn); e.status["status"] != "Success" || r.d.stdin["tar-in"] != "archive" {
		t.Errorf("%v, %q", e.status, r.d.stdin["tar-in"])
	}
}

func TestRecordsInAnyPieces(t *testing.T) {
	t.Parallel()
	var in, want bytes.Buffer
	resize := frame(wire.KindControl, `{"resize":{"rows":1,"cols":2}}`)
	for i, p := range []string{"", "a", strings.Repeat("b", 300), "", "cd"} {
		b := frame(byte(i%4), p)
		in.Write(b)
		want.Write(b)
		want.Write(resize)
	}
	// Byte by byte, with a resize inside every record: each waits for its record's end.
	var got bytes.Buffer
	r := &records{w: &got}
	for i := range in.Len() {
		if len(r.head) == 1 {
			r.resize(1, 2)
		}
		if n, err := r.Write(in.Bytes()[i : i+1]); n != 1 || err != nil {
			t.Fatal(n, err)
		}
	}
	if !bytes.Equal(got.Bytes(), want.Bytes()) {
		t.Fatalf("with resizes: %q", got.Bytes())
	}
	for size := 1; size <= in.Len(); size++ {
		got.Reset()
		r := &records{w: &got}
		for p := range slices.Chunk(in.Bytes(), size) {
			if n, err := r.Write(p); n != len(p) || err != nil {
				t.Fatal(n, err)
			}
		}
		if !bytes.Equal(got.Bytes(), in.Bytes()) || !r.between() {
			t.Fatalf("in pieces of %d: %q", size, got.Bytes())
		}
	}
	bad := &records{w: io.Discard}
	head := make([]byte, wire.RecordHeader)
	binary.BigEndian.PutUint32(head[1:], 1<<32-1) // the guest refuses it; here it must only not break
	if n, err := bad.Write(append(head, 1, 2, 3)); n != 8 || err != nil || bad.between() {
		t.Error(n, err)
	}
}

func TestAClientThatGoesEndsTheCall(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	r.create(row1)
	conn := r.open(argv("tar-in", "/x"))
	send(t, conn, chStdin, []byte("half an arch"))
	eventually(t, "it runs", func() bool { n := 0; r.d.set(func() { n = len(r.d.execs) }); return n == 1 })
	conn.CloseNow()
	eventually(t, "the call ends", func() bool { return strings.Contains(r.log.String(), "exec ms-"+row1+" tar-in") })
	if got, whole := r.d.stdin["tar-in"]; whole {
		t.Errorf("the guest saw the end of a copy that was cut short: %q", got)
	}
	// The machine goes on.
	if e := finish(t, r.open(argv("status"))); e.status["status"] != "Success" || !strings.Contains(string(e.stdout), `"baked"`) {
		t.Errorf("status afterwards: %v, %s", e.status, e.stdout)
	}
}

func TestAMessageOutsideTheProtocolEndsTheCall(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	r.create(row1)
	for name, msg := range map[string][]byte{"stdout from the client": {chStdout, 'x'}, "another channel": {9}, "closing stdout": {chClose, chStdout},
		"no size": append([]byte{chResize}, "{}"...), "a long control message": append([]byte{chResize}, bytes.Repeat([]byte(" "), 2000)...)} {
		conn := r.open(argv("attach", "--frames", strings.Repeat("ab", 8), "0"))
		if err := conn.Write(context.Background(), websocket.MessageBinary, msg); err != nil {
			t.Fatal(err)
		}
		if e := finish(t, conn); e.close != websocket.StatusPolicyViolation || e.status != nil {
			t.Errorf("%s: close %d, status %v", name, e.close, e.status)
		}
	}
	conn := r.open(argv("attach", "--frames", strings.Repeat("ab", 8), "0"))
	_ = conn.Write(context.Background(), websocket.MessageText, []byte("hello"))
	if e := finish(t, conn); e.close != websocket.StatusPolicyViolation {
		t.Errorf("text: close %d", e.close)
	}
}

func TestResetAndDeleteEndLiveCalls(t *testing.T) {
	t.Parallel()
	r := newRig(t, 1)
	r.create(row1)
	attach := argv("attach", "--frames", strings.Repeat("ab", 8), "0")
	live := func() (*websocket.Conn, chan ended) {
		conn, done := r.open(attach), make(chan ended, 1)
		if _, p, err := conn.Read(context.Background()); err != nil || string(p) != "\x01attached" {
			t.Fatalf("%q, %v", p, err)
		}
		go func() { done <- finish(t, conn) }()
		return conn, done
	}
	_, call := live()
	id := strings.Repeat("cd", 16)
	if e := finish(t, r.open(argv("reset", id))); e.status["status"] != "Success" {
		t.Fatalf("reset: %v, %s", e.status, e.stderr)
	}
	if e := <-call; e.status["reason"] != "SANDBOX_RESET" || e.status["code"] != 410.0 {
		t.Errorf("a call under a reset: %v", e.status)
	}
	if v := r.want(200, "", "GET", "/v1/machines/ms-"+row1, ""); v["ready"] != true || v["resetId"] != id {
		t.Errorf("after the reset: %v", v)
	}
	if e := finish(t, r.open(argv("reset", id))); e.status["status"] != "Success" { // the same one again
		t.Errorf("reset again: %v", e.status)
	}

	// A reset that is asked for again while it runs waits for it; another one is refused.
	gate := make(chan struct{})
	r.d.set(func() { r.d.gate = gate })
	next := strings.Repeat("ef", 16)
	first := r.open(argv("reset", next))
	eventually(t, "it resets", func() bool { return r.want(200, "", "GET", "/v1/machines/ms-"+row1, "")["phase"] == "resetting" })
	if e := finish(t, r.open(argv("reset", id[:31]+"0"))); !strings.Contains(string(e.stderr), "MACOS_RESET_IN_PROGRESS") || !strings.Contains(fmt.Sprint(e.status), "125") {
		t.Errorf("another reset meanwhile: %v, %s", e.status, e.stderr)
	}
	again := r.open(argv("reset", next))
	r.d.set(func() { r.d.gate = nil })
	close(gate)
	for _, conn := range []*websocket.Conn{first, again} {
		if e := finish(t, conn); e.status["status"] != "Success" {
			t.Errorf("reset: %v, %s", e.status, e.stderr)
		}
	}

	r.set(func() { r.locked = true })
	if e := finish(t, r.open(argv("reset", strings.Repeat("01", 16)))); !strings.Contains(string(e.stderr), "CONSOLE_LOCKED") || !strings.Contains(fmt.Sprint(e.status), "125") {
		t.Errorf("a reset on a locked Mac: %v, %s", e.status, e.stderr)
	}

	_, call = live()
	r.want(204, "", "DELETE", "/v1/machines/ms-"+row1+"?uid="+row1, "")
	if e := <-call; e.status["reason"] != "SANDBOX_STOPPED" {
		t.Errorf("a call under a delete: %v", e.status)
	}
}
