package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// landingCLIRequest is one request the Agent-First Landing CLI commands sent to the runner routes.
type landingCLIRequest struct {
	method, path, query, session string
	body                         map[string]interface{}
}

func landingCLIServer(t *testing.T, answer string) (*httptest.Server, *[]landingCLIRequest) {
	t.Helper()
	seen := &[]landingCLIRequest{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]interface{}
		_ = json.NewDecoder(r.Body).Decode(&body)
		*seen = append(*seen, landingCLIRequest{
			method: r.Method, path: r.URL.Path, query: r.URL.RawQuery,
			session: r.Header.Get("X-Orbit-Session-Id"), body: body,
		})
		w.Header().Set("content-type", "application/json")
		_, _ = w.Write([]byte(answer))
	}))
	t.Cleanup(srv.Close)
	return srv, seen
}

func TestProjectLandingCLICommandsCallTheRunnerRoutesAsTheSession(t *testing.T) {
	srv, seen := landingCLIServer(t, `{"ok":true}`)
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv("ORBIT_SERVICE_TOKEN", "")

	for _, tc := range []struct {
		args              []string
		stdin             string
		method, path, qry string
		body              map[string]interface{}
	}{
		{
			args:   []string{"landings", "proj-1", "--candidate-id", "cand-1", "--state", "LANDED"},
			method: http.MethodGet, path: "/api/runner/projects/proj-1/landings", qry: "candidateId=cand-1&state=LANDED",
		},
		{
			args:   []string{"landing-propose", "proj-1", "--policy-text-file", "-", "--reason", "Tighten UI checks", "--authority", "ASK_OWNER", "--hard-guardrails", `[{"kind":"REQUIRE_GITHUB_PR"}]`},
			stdin:  "  Run the web suite and a browser smoke check.\n",
			method: http.MethodPost, path: "/api/runner/projects/proj-1/landing-policy/propose-change",
			body: map[string]interface{}{
				"policyText": "Run the web suite and a browser smoke check.", "reason": "Tighten UI checks",
				"authority": "ASK_OWNER", "hardGuardrails": []interface{}{map[string]interface{}{"kind": "REQUIRE_GITHUB_PR"}},
			},
		},
		{
			args:   []string{"landing-submit", "proj-1", "--task-ids", "t1,t2,t1", "--note", "A and B land together"},
			method: http.MethodPost, path: "/api/runner/projects/proj-1/landings/candidates",
			body: map[string]interface{}{"taskIds": []interface{}{"t1", "t2"}, "note": "A and B land together"},
		},
		{
			args:   []string{"landing-submit", "proj-1", "--commits", `[{"sha":"` + strings.Repeat("a", 40) + `","taskId":"t1"}]`},
			method: http.MethodPost, path: "/api/runner/projects/proj-1/landings/candidates",
			body: map[string]interface{}{"commits": []interface{}{map[string]interface{}{"sha": strings.Repeat("a", 40), "taskId": "t1"}}},
		},
		{
			args:   []string{"landing-hold-request", "proj-1", "--candidate-id", "cand-1"},
			method: http.MethodPost, path: "/api/runner/projects/proj-1/landings/cand-1/hold/request",
		},
		{
			args:   []string{"landing-hold-release", "hold-1"},
			method: http.MethodPost, path: "/api/runner/landing-holds/hold-1/release",
		},
	} {
		before := len(*seen)
		var out bytes.Buffer
		if err := cmdProjectCLI(tc.args, strings.NewReader(tc.stdin), &out); err != nil {
			t.Fatalf("%v: %v", tc.args, err)
		}
		if len(*seen) != before+1 {
			t.Fatalf("%v sent %d requests", tc.args, len(*seen)-before)
		}
		got := (*seen)[before]
		if got.method != tc.method || got.path != tc.path || got.query != tc.qry || got.session != "sess-1" {
			t.Errorf("%v hit %s %s?%s as %q", tc.args, got.method, got.path, got.query, got.session)
		}
		if tc.body != nil && !reflect.DeepEqual(got.body, tc.body) {
			t.Errorf("%v sent %#v, want %#v", tc.args, got.body, tc.body)
		}
	}
}

func TestProjectLandingPolicyCLIReadsTheSummaryOffProjectGetInASession(t *testing.T) {
	srv, seen := landingCLIServer(t, `{"id":"proj-1","landingPolicy":{"policyRevision":2,"authority":"AUTOMATIC"}}`)
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv("ORBIT_SERVICE_TOKEN", "")

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"landing-policy", "proj-1", "--json"}, strings.NewReader(""), &out); err != nil {
		t.Fatal(err)
	}
	if got := (*seen)[0]; got.method != http.MethodGet || got.path != "/api/runner/projects/proj-1" {
		t.Fatalf("landing-policy hit %s %s", got.method, got.path)
	}
	if !sameJSONText(t, out.String(), `{"policyRevision":2,"authority":"AUTOMATIC"}`) {
		t.Fatalf("landing-policy printed %q, want the project's landingPolicy alone", out.String())
	}
}

func TestProjectLandingCLISessionCommandsRefuseWithoutASession(t *testing.T) {
	srv, seen := landingCLIServer(t, `{}`)
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "")
	t.Setenv("ORBIT_SERVICE_TOKEN", "")
	for _, args := range [][]string{
		{"landings", "proj-1"},
		{"landing-propose", "proj-1", "--policy-text", "x", "--reason", "y"},
		{"landing-submit", "proj-1", "--task-ids", "t1"},
		{"landing-hold-request", "proj-1", "--candidate-id", "cand-1"},
		{"landing-hold-release", "hold-1"},
	} {
		err := cmdProjectCLI(args, strings.NewReader(""), &bytes.Buffer{})
		if err == nil || !strings.Contains(err.Error(), "ORBIT_SESSION_ID") {
			t.Errorf("%v without a session: %v", args, err)
		}
	}
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	for _, args := range [][]string{
		{"landing-propose", "proj-1", "--reason", "y"},
		{"landing-propose", "proj-1", "--policy-text", "x", "--reason", "y", "--authority", "SOMETIMES"},
		{"landing-submit", "proj-1"},
		{"landing-submit", "proj-1", "--commits", "{"},
		{"landing-hold-request", "proj-1"},
		{"landing-hold-release"},
	} {
		if err := cmdProjectCLI(args, strings.NewReader(""), &bytes.Buffer{}); err == nil {
			t.Errorf("%v was accepted", args)
		}
	}
	if len(*seen) != 0 {
		t.Fatalf("refused commands still sent %d requests", len(*seen))
	}
}

func TestProjectRequestStartCLIReadsTheLandingPolicyFromAFileOrStdin(t *testing.T) {
	srv, seen := startRequestServer(t, http.StatusCreated, startRequestFiledBody)
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv("ORBIT_SERVICE_TOKEN", "")

	policy := `{"policyText":"Run the unit suite before landing.","authority":"AUTOMATIC"}`
	path := filepath.Join(t.TempDir(), "policy.json")
	if err := os.WriteFile(path, []byte(policy), 0o600); err != nil {
		t.Fatal(err)
	}
	base := []string{"request-start", "proj-1", "--line", "MAIN", "--max-concurrent-tasks", "2", "--why", "ready"}
	for _, tc := range []struct {
		flag, stdin string
	}{{path, ""}, {"-", policy}} {
		before := len(*seen)
		if err := cmdProjectCLI(append(append([]string{}, base...), "--landing-policy-file", tc.flag), strings.NewReader(tc.stdin), &bytes.Buffer{}); err != nil {
			t.Fatalf("--landing-policy-file %s: %v", tc.flag, err)
		}
		sent, _ := (*seen)[before].body["landingPolicy"].(map[string]interface{})
		if sent["policyText"] != "Run the unit suite before landing." || sent["authority"] != "AUTOMATIC" {
			t.Errorf("--landing-policy-file %s sent landingPolicy %#v", tc.flag, (*seen)[before].body["landingPolicy"])
		}
	}
	both := append(append([]string{}, base...), "--landing-policy", policy, "--landing-policy-file", path)
	if err := cmdProjectCLI(both, strings.NewReader(""), &bytes.Buffer{}); err == nil {
		t.Error("--landing-policy with --landing-policy-file was accepted")
	}
}
