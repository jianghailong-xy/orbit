package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestServiceToolsAbsentWhenSwitchOff(t *testing.T) {
	for _, env := range []string{"", "off", "false", "0"} {
		t.Setenv(envServices, env)
		s := &mcpServer{sessionID: "sess-1", servicesOn: serviceToolsEnabledFromEnv()}
		listed := map[string]bool{}
		for _, tool := range s.toolDescriptorsFor(false) {
			if name, _ := tool["name"].(string); name != "" {
				listed[name] = true
			}
		}
		for name := range serviceToolNames {
			if listed[name] {
				t.Errorf("ORBIT_SERVICES=%q: %s must be absent from tools/list", env, name)
			}
		}
	}

	t.Setenv(envServices, "on")
	s := &mcpServer{sessionID: "sess-1", servicesOn: serviceToolsEnabledFromEnv()}
	listed := map[string]bool{}
	for _, tool := range s.toolDescriptorsFor(false) {
		if name, _ := tool["name"].(string); name != "" {
			listed[name] = true
		}
	}
	for name := range serviceToolNames {
		if !listed[name] {
			t.Errorf("ORBIT_SERVICES=on: %s missing from tools/list", name)
		}
	}

	// Stray call with servicesOn=false refuses without hitting the server.
	hit := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit = true
		w.WriteHeader(200)
	}))
	defer srv.Close()
	off := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", servicesOn: false}
	res := off.callTool("service_list", map[string]interface{}{})
	if res["isError"] != true || hit {
		t.Fatalf("expected refusal without network hit when services off: res=%#v hit=%v", res, hit)
	}
}

func TestServicesEnvInEngineSpawn(t *testing.T) {
	if servicesEnv(true) != "on" || servicesEnv(false) != "off" {
		t.Fatalf("servicesEnv: %q %q", servicesEnv(true), servicesEnv(false))
	}
	onPairs := strings.Join(codexOrbitSessionEnv(&ClaimedSession{ServicesEnabled: true}), "\n")
	if !strings.Contains(onPairs, envServices+"=on") {
		t.Errorf("claim with ServicesEnabled=true missing %s=on", envServices)
	}
	offPairs := strings.Join(codexOrbitSessionEnv(&ClaimedSession{}), "\n")
	if !strings.Contains(offPairs, envServices+"=off") {
		t.Errorf("claim with ServicesEnabled=false missing %s=off", envServices)
	}
}

func TestServiceCreateAndDeleteAlwaysFileCardBeforeWriting(t *testing.T) {
	for _, tc := range []struct {
		tool         string
		args         map[string]interface{}
		wantCardTool string
		wantRoute    string
	}{
		{
			tool: "service_create",
			args: map[string]interface{}{
				"name": "webhook", "from": map[string]interface{}{"image": "postgres:17"},
				"command": "serve", "port": 8080, "visibility": "public",
			},
			wantCardTool: serviceCreateApprovalToolName,
			wantRoute:    "POST /api/runner/services",
		},
		{
			tool:         "service_delete",
			args:         map[string]interface{}{"id": "svc-1"},
			wantCardTool: serviceDeleteApprovalToolName,
			wantRoute:    "DELETE /api/runner/services/svc-1",
		},
	} {
		t.Run(tc.tool+"_allowed", func(t *testing.T) {
			var hits []string
			var filed map[string]interface{}
			var sentBody map[string]interface{}
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				hits = append(hits, r.Method+" "+r.URL.Path)
				switch {
				case strings.Contains(r.URL.Path, "/approvals/"):
					_, _ = w.Write([]byte(`{"id":"ap-1","status":"ALLOWED","decidedById":"owner-1"}`))
				case strings.HasSuffix(r.URL.Path, "/approvals"):
					_ = json.NewDecoder(r.Body).Decode(&filed)
					_, _ = w.Write([]byte(`{"id":"ap-1","status":"PENDING"}`))
				default:
					_ = json.NewDecoder(r.Body).Decode(&sentBody)
					_, _ = w.Write([]byte(`{"id":"svc-1","name":"webhook","state":"PROVISIONING","pendingPublicApproval":true}`))
				}
			}))
			defer srv.Close()

			mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", servicesOn: true}
			res := mcp.callTool(tc.tool, tc.args)
			if res["isError"] == true {
				t.Fatalf("%s returned error: %#v", tc.tool, res["content"])
			}
			if len(hits) < 3 || hits[0] != "POST /api/runner/sessions/sess-1/approvals" || hits[len(hits)-1] != tc.wantRoute {
				t.Fatalf("unexpected call order: %v", hits)
			}
			if filed["toolName"] != tc.wantCardTool {
				t.Fatalf("filed card toolName=%v want %s", filed["toolName"], tc.wantCardTool)
			}
			if sentBody["approvalId"] != "ap-1" {
				t.Fatalf("expected approvalId=ap-1 in write body, got %#v", sentBody)
			}
		})

		t.Run(tc.tool+"_denied_writes_nothing", func(t *testing.T) {
			var hits []string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				hits = append(hits, r.Method+" "+r.URL.Path)
				switch {
				case strings.Contains(r.URL.Path, "/approvals/"):
					_, _ = w.Write([]byte(`{"id":"ap-1","status":"DENIED","message":"not needed"}`))
				case strings.HasSuffix(r.URL.Path, "/approvals"):
					_, _ = w.Write([]byte(`{"id":"ap-1","status":"PENDING"}`))
				default:
					t.Errorf("write endpoint must not be called after decline: %s %s", r.Method, r.URL.Path)
				}
			}))
			defer srv.Close()

			mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", servicesOn: true}
			res := mcp.callTool(tc.tool, tc.args)
			if res["isError"] == true {
				t.Fatalf("declined card should return non-error refusal message, got %#v", res)
			}
			if !strings.Contains(fmt.Sprintf("%v", res["content"]), "not needed") {
				t.Fatalf("expected decline reason in content, got %v", res["content"])
			}
		})
	}
}

func TestServiceDeployRestartStopStartModeGated(t *testing.T) {
	t.Run("direct_in_auto_without_card", func(t *testing.T) {
		var hits []string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits = append(hits, r.Method+" "+r.URL.Path)
			_, _ = w.Write([]byte(`{"id":"svc-1","name":"api","state":"DEPLOYING"}`))
		}))
		defer srv.Close()

		mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", servicesOn: true}
		res := mcp.callTool("service_deploy", map[string]interface{}{
			"id": "svc-1", "from": map[string]interface{}{"image": "postgres:18"},
		})
		if res["isError"] == true {
			t.Fatalf("unexpected error: %#v", res)
		}
		if len(hits) != 1 || hits[0] != "POST /api/runner/services/svc-1/deploy" {
			t.Fatalf("expected direct write without approval card, got %v", hits)
		}
	})

	t.Run("card_required_in_default_mode", func(t *testing.T) {
		var hits []string
		attempts := 0
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits = append(hits, r.Method+" "+r.URL.Path)
			switch {
			case strings.Contains(r.URL.Path, "/approvals/"):
				_, _ = w.Write([]byte(`{"id":"ap-2","status":"ALLOWED","decidedById":"owner-1"}`))
			case strings.HasSuffix(r.URL.Path, "/approvals"):
				_, _ = w.Write([]byte(`{"id":"ap-2","status":"PENDING"}`))
			default:
				attempts++
				if attempts == 1 {
					w.WriteHeader(http.StatusForbidden)
					_, _ = w.Write([]byte(`{"code":"SERVICE_APPROVAL_REQUIRED","message":"approval required"}`))
					return
				}
				var body map[string]interface{}
				_ = json.NewDecoder(r.Body).Decode(&body)
				if body["approvalId"] != "ap-2" {
					t.Errorf("second attempt missing approvalId=ap-2: %#v", body)
				}
				_, _ = w.Write([]byte(`{"id":"svc-1","name":"api","state":"DEPLOYING"}`))
			}
		}))
		defer srv.Close()

		mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", servicesOn: true}
		res := mcp.callTool("service_restart", map[string]interface{}{"id": "svc-1"})
		if res["isError"] == true {
			t.Fatalf("unexpected error: %#v", res)
		}
		if len(hits) != 4 || hits[1] != "POST /api/runner/sessions/sess-1/approvals" || hits[3] != "POST /api/runner/services/svc-1/restart" {
			t.Fatalf("expected attempt -> card -> poll -> retry, got %v", hits)
		}
	})

	t.Run("plan_refusal_does_not_file_card", func(t *testing.T) {
		var hits []string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits = append(hits, r.Method+" "+r.URL.Path)
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"code":"SERVICE_REFUSED_IN_MODE","message":"refused in Plan mode"}`))
		}))
		defer srv.Close()

		mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", servicesOn: true}
		res := mcp.callTool("service_stop", map[string]interface{}{"id": "svc-1"})
		if res["isError"] != true {
			t.Fatalf("expected error in Plan mode, got %#v", res)
		}
		if len(hits) != 1 {
			t.Fatalf("Plan refusal must not file an approval card, got %v", hits)
		}
	})
}

func TestServiceGuideTopicStatesBetaLimitsAndNoExecOrCp(t *testing.T) {
	t.Setenv(envServices, "on")
	var found *guideTopic
	for i := range guideTopics {
		if guideTopics[i].ID == "service" {
			found = &guideTopics[i]
			break
		}
	}
	if found == nil {
		t.Fatal("missing `service` guide topic")
	}
	joined := strings.ToLower(strings.Join(found.Rules, "\n"))
	for _, want := range []string{"single node", "no backups", "shared egress address", "no exec or cp"} {
		if !strings.Contains(joined, want) {
			t.Errorf("service guide topic missing %q in rules:\n%s", want, joined)
		}
	}
}
