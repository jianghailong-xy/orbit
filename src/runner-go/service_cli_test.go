package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestServiceCLIOffInSessionRefuses(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv(envServices, "off")
	var out bytes.Buffer
	err := cmdServiceCLI([]string{"list"}, &out)
	if err == nil || !strings.Contains(err.Error(), servicesOffMessage) {
		t.Fatalf("expected servicesOffMessage when ORBIT_SERVICES=off, got %v", err)
	}
}

func TestServiceCLIForbidsExecAndCp(t *testing.T) {
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv(envServices, "on")
	for _, forbidden := range []string{"exec", "cp"} {
		var out bytes.Buffer
		err := cmdServiceCLI([]string{forbidden, "svc-1"}, &out)
		if err == nil || !strings.Contains(strings.ToLower(err.Error()), "forbid exec and cp") {
			t.Fatalf("orbit service %s should be explicitly refused, got %v", forbidden, err)
		}
	}
}

func TestServiceCLILogsAndSecretRequest(t *testing.T) {
	var seenLogsQuery string
	var seenSecretBody map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == "GET" && r.URL.Path == "/api/runner/services/svc-1/logs":
			seenLogsQuery = r.URL.RawQuery
			_, _ = w.Write([]byte(`{"startOffset":0,"nextOffset":18,"oldestOffset":0,"endOffset":18,"truncated":false,"hasMore":false,"data":"hello [redacted]\n"}`))
		case r.Method == "POST" && r.URL.Path == "/api/runner/services/svc-1/secret-requests":
			_ = json.NewDecoder(r.Body).Decode(&seenSecretBody)
			_, _ = w.Write([]byte(`{"requestId":"req-1","state":"PENDING","serviceId":"svc-1","names":["API_KEY"],"secrets":[{"name":"API_KEY","set":false}]}`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv(envServices, "on")

	var out bytes.Buffer
	if err := cmdServiceCLI([]string{"logs", "svc-1", "--tail", "50", "--limit", "4096"}, &out); err != nil {
		t.Fatalf("orbit service logs: %v", err)
	}
	if out.String() != "hello [redacted]\n" {
		t.Fatalf("unexpected logs output: %q", out.String())
	}
	if !strings.Contains(seenLogsQuery, "tail=50") || !strings.Contains(seenLogsQuery, "limit=4096") {
		t.Fatalf("unexpected logs query: %q", seenLogsQuery)
	}

	out.Reset()
	if err := cmdServiceCLI([]string{"secret-request", "svc-1", "--name", "API_KEY", "--why", "Needed for upstream calls", "--json"}, &out); err != nil {
		t.Fatalf("orbit service secret-request: %v", err)
	}
	if !strings.Contains(out.String(), `"requestId":"req-1"`) {
		t.Fatalf("unexpected secret-request output: %s", out.String())
	}
	if seenSecretBody["why"] != "Needed for upstream calls" {
		t.Fatalf("unexpected secret-request body: %#v", seenSecretBody)
	}
}
