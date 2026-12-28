//go:build !windows

package macchannel

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"orbit/vm-init/internal/wire"
)

// TestLabChannel is the acceptance on a real Mac: it is the client of an orbit-mac-channel that runs there, from another
// machine of the mesh. It is skipped without ORBIT_MAC_CHANNEL_URL, whose token is in the file ORBIT_MAC_CHANNEL_TOKEN.
func TestLabChannel(t *testing.T) {
	base := os.Getenv("ORBIT_MAC_CHANNEL_URL")
	if base == "" {
		t.Skip("ORBIT_MAC_CHANNEL_URL names no channel")
	}
	bearer, err := ReadToken(os.Getenv("ORBIT_MAC_CHANNEL_TOKEN"))
	if err != nil {
		t.Fatal(err)
	}
	do := func(token, method, path, body string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(method, base+path, strings.NewReader(body))
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		start := time.Now()
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		with := map[bool]string{true: "with the token", false: "without it"}[token == bearer]
		t.Logf("%s %s %s: %d in %s %s", method, path, with, resp.StatusCode, time.Since(start).Round(time.Millisecond), b)
		return resp.StatusCode, string(b)
	}
	want := func(status int, code, token, method, path, body string) string {
		t.Helper()
		got, b := do(token, method, path, body)
		if got != status || !strings.Contains(b, code) {
			t.Fatalf("want %d %s", status, code)
		}
		return b
	}
	const row, other = "5e0f3a52-6c1d-4a57-9d3b-0a1b2c3d4e5f", "5e0f3a52-6c1d-4a57-9d3b-0a1b2c3d4e60"
	name := "/v1/machines/ms-" + row
	create := body(row, "macos26-dev")

	want(200, `"baked":true`, bearer, "GET", "/v1/info", "")
	for _, bad := range []string{"", "not-the-token-but-as-long-as-one-is"} {
		want(401, "UNAUTHENTICATED", bad, "PUT", name, create)
	}
	want(200, `"machines":[]`, bearer, "GET", "/v1/machines", "")

	want(201, `"ready":true`, bearer, "PUT", name, create)
	defer do(bearer, "DELETE", name+"?uid="+row, "")
	want(429, "MACHINE_LIMIT", bearer, "PUT", "/v1/machines/ms-"+other, body(other, "macos26-dev"))

	run := argv("run", "--frames")
	if _, resp, err := dial(t, http.DefaultClient, base, "", "ms-"+row, run, execProtocol); err == nil || resp.StatusCode != 401 {
		t.Fatalf("an exec without the token: %v", err)
	}
	t.Log("exec without the token: 401")
	if _, resp, err := dial(t, http.DefaultClient, base, bearer, "ms-"+row, argv("/bin/sh", "-c", "id"), execProtocol); err == nil || resp.StatusCode != 403 {
		t.Fatalf("an exec of a shell: %v", err)
	}
	t.Log("exec of /bin/sh with the token: 403")

	exec := func(query string, stdin []byte) ended {
		t.Helper()
		conn, _, err := dial(t, http.DefaultClient, base, bearer, "ms-"+row, query, execProtocol)
		if err != nil {
			t.Fatal(err)
		}
		for len(stdin) > 0 {
			n := min(len(stdin), 32<<10)
			send(t, conn, chStdin, stdin[:n])
			stdin = stdin[n:]
		}
		e := finish(t, conn)
		status, _ := json.Marshal(e.status)
		t.Logf("%d bytes of stdout, stderr %q, close %d, status %s", len(e.stdout), e.stderr, e.close, status)
		return e
	}
	request, _ := json.Marshal(wire.RunRequest{Argv: []string{"/bin/bash", "-c", `cat; sw_vers -productVersion; echo "to stderr" >&2; exit 7`}})
	stdin := append(frame(wire.KindControl, string(request)), frame(wire.KindStdin, "from the client's stdin\n")...)
	e := exec(run, append(stdin, frame(wire.KindStdin, "")...))
	t.Logf("run: %q", e.stdout)
	if e.status["reason"] != "NonZeroExitCode" || !strings.Contains(string(mustJSON(e.status)), `"message":"7"`) ||
		!bytes.Contains(e.stdout, []byte("from the client's stdin")) || !bytes.Contains(e.stdout, []byte("to stderr")) {
		t.Fatal("the command's stdin, output or exit code did not come through")
	}
	if e := exec(argv("screenshot"), nil); !bytes.HasPrefix(e.stdout, []byte("\x89PNG")) || e.status["status"] != "Success" {
		t.Fatal("no screenshot")
	}

	want(401, "UNAUTHENTICATED", "", "DELETE", name+"?uid="+row, "")
	want(200, `"ready":true`, bearer, "GET", name, "")
	want(204, "", bearer, "DELETE", name+"?uid="+row, "")
	want(404, "NOT_FOUND", bearer, "GET", name, "")
}

func mustJSON(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}
