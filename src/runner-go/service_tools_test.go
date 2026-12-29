package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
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

func TestServiceCreateDeleteAndGrowDiskAlwaysFileCardBeforeWriting(t *testing.T) {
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
		{
			tool:         "service_grow_disk",
			args:         map[string]interface{}{"id": "svc-1", "diskGiB": 16},
			wantCardTool: serviceGrowDiskApprovalToolName,
			wantRoute:    "POST /api/runner/services/svc-1/disk",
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

// The folders an app keeps reach the owner's card and the write as one list, an empty one included; a deploy that
// names none sends none, so the server keeps the list it has.
func TestServiceFoldersReachTheCardAndTheWrite(t *testing.T) {
	uploads := []interface{}{map[string]interface{}{"name": "uploads", "path": "/app/uploads"}}
	image := map[string]interface{}{"image": "example/app:2"}
	for name, tc := range map[string]struct {
		cli  []string
		tool string
		args map[string]interface{}
		want interface{}
	}{
		"create": {
			cli:  []string{"create", "--name", "app", "--from-image", "example/app:2", "--command", "serve", "--port", "8080", "--folder", "uploads=/app/uploads"},
			tool: "service_create", args: map[string]interface{}{"name": "app", "from": image, "command": "serve", "port": 8080, "folders": uploads}, want: uploads,
		},
		"deploy": {
			cli:  []string{"deploy", "svc-1", "--from-image", "example/app:2", "--folder", "uploads=/app/uploads"},
			tool: "service_deploy", args: map[string]interface{}{"id": "svc-1", "from": image, "folders": uploads}, want: uploads,
		},
		"deploy with none": {
			cli:  []string{"deploy", "svc-1", "--from-image", "example/app:2", "--no-folders"},
			tool: "service_deploy", args: map[string]interface{}{"id": "svc-1", "from": image, "folders": []interface{}{}}, want: []interface{}{},
		},
		"deploy as before": {
			cli:  []string{"deploy", "svc-1", "--from-image", "example/app:2"},
			tool: "service_deploy", args: map[string]interface{}{"id": "svc-1", "from": image}, want: nil,
		},
	} {
		t.Run(name, func(t *testing.T) {
			var card, body map[string]interface{}
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case strings.Contains(r.URL.Path, "/approvals/"):
					_, _ = w.Write([]byte(`{"id":"ap-1","status":"ALLOWED","decidedById":"owner-1"}`))
				case strings.HasSuffix(r.URL.Path, "/approvals"):
					card = nil
					_ = json.NewDecoder(r.Body).Decode(&card)
					_, _ = w.Write([]byte(`{"id":"ap-1","status":"PENDING"}`))
				default:
					body = nil
					_ = json.NewDecoder(r.Body).Decode(&body)
					if body["approvalId"] == nil {
						w.WriteHeader(http.StatusForbidden)
						_, _ = w.Write([]byte(`{"code":"SERVICE_APPROVAL_REQUIRED","message":"approval required"}`))
						return
					}
					_, _ = w.Write([]byte(`{"id":"svc-1","name":"app","state":"DEPLOYING"}`))
				}
			}))
			defer srv.Close()
			check := func(how string) {
				t.Helper()
				input, _ := card["input"].(map[string]interface{})
				if !reflect.DeepEqual(input["folders"], tc.want) || !reflect.DeepEqual(body["folders"], tc.want) {
					t.Fatalf("%s: the card has %#v and the write %#v, want %#v", how, input["folders"], body["folders"], tc.want)
				}
			}
			mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", servicesOn: true}
			if res := mcp.callTool(tc.tool, tc.args); res["isError"] == true {
				t.Fatalf("%s: %v", tc.tool, res["content"])
			}
			check("mcp")

			configureCLITestRunner(t, srv.URL)
			t.Setenv("ORBIT_SESSION_ID", "sess-1")
			t.Setenv(envServices, "on")
			if err := cmdServiceCLI(tc.cli, io.Discard); err != nil {
				t.Fatal(err)
			}
			check("cli")
		})
	}
	for _, bad := range [][]string{{"--folder", "/app/uploads"}, {"--folder", "=/app"}, {"--folder", "a=/a", "--no-folders"}} {
		if err := cmdServiceCLI(append([]string{"deploy", "svc-1", "--from-image", "x"}, bad...), io.Discard); err == nil {
			t.Errorf("%v was accepted", bad)
		}
	}
}

// The size of the disk reaches the card and the write alike, from the tool and from the command line, and a growth
// without one is refused before the owner is asked.
func TestServiceDiskReachesTheCardAndTheWrite(t *testing.T) {
	var card, body map[string]interface{}
	var path string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.Contains(r.URL.Path, "/approvals/"):
			_, _ = w.Write([]byte(`{"id":"ap-1","status":"ALLOWED","decidedById":"owner-1"}`))
		case strings.HasSuffix(r.URL.Path, "/approvals"):
			card = nil
			_ = json.NewDecoder(r.Body).Decode(&card)
			_, _ = w.Write([]byte(`{"id":"ap-1","status":"PENDING"}`))
		default:
			path, body = r.URL.Path, nil
			_ = json.NewDecoder(r.Body).Decode(&body)
			_, _ = w.Write([]byte(`{"id":"svc-1","name":"app","state":"DEPLOYING"}`))
		}
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv(envServices, "on")
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", servicesOn: true}
	image := map[string]interface{}{"image": "example/app:2"}
	for tool, tc := range map[string]struct {
		args map[string]interface{}
		cli  []string
		path string
	}{
		"service_create": {map[string]interface{}{"name": "app", "from": image, "command": "serve", "port": 8080, "diskGiB": 12},
			[]string{"create", "--name", "app", "--from-image", "example/app:2", "--command", "serve", "--port", "8080", "--disk", "12"}, "/api/runner/services"},
		"service_grow_disk": {map[string]interface{}{"id": "svc-1", "diskGiB": 12}, []string{"grow-disk", "svc-1", "--disk", "12"}, "/api/runner/services/svc-1/disk"},
	} {
		for how, call := range map[string]func() error{
			"mcp": func() error {
				if res := mcp.callTool(tool, tc.args); res["isError"] == true {
					return fmt.Errorf("%v", res["content"])
				}
				return nil
			},
			"cli": func() error { return cmdServiceCLI(tc.cli, io.Discard) },
		} {
			if err := call(); err != nil {
				t.Fatalf("%s %s: %v", tool, how, err)
			}
			input, _ := card["input"].(map[string]interface{})
			if input["diskGiB"] != 12.0 || body["diskGiB"] != 12.0 || body["approvalId"] != "ap-1" || path != tc.path {
				t.Errorf("%s %s: the card has %#v, and %s got %#v", tool, how, input, path, body)
			}
		}
	}
	card = nil
	for _, args := range []map[string]interface{}{{"id": "svc-1"}, {"id": "svc-1", "diskGiB": 4.5}} {
		if res := mcp.callTool("service_grow_disk", args); res["isError"] != true || card != nil {
			t.Errorf("%v: %v, and the card %v", args, res["content"], card)
		}
	}
	if err := cmdServiceCLI([]string{"grow-disk", "svc-1"}, io.Discard); err == nil {
		t.Error("grow-disk without --disk was accepted")
	}
}

// What a deploy keeps, and what a return leaves alone, are said where an agent decides them.
func TestServiceToolsSayWhatADeployKeeps(t *testing.T) {
	said := map[string]string{}
	for _, tool := range (&mcpServer{sessionID: "sess-1", servicesOn: true}).toolDescriptorsFor(false) {
		name, _ := tool["name"].(string)
		said[name], _ = tool["description"].(string)
	}
	for tool, want := range map[string]string{
		"service_create":    "It keeps by itself every folder the image declares with VOLUME",
		"service_deploy":    "Orbit returns the previous release and its data",
		"service_rollback":  "the app keeps the data and the secrets it has now",
		"service_delete":    "with the data in every folder it keeps",
		"service_grow_disk": "A disk can never shrink",
	} {
		if !strings.Contains(said[tool], want) {
			t.Errorf("%s does not say %q: %s", tool, want, said[tool])
		}
	}
}

// A whole app reaches the owner's one card and the write as the same list, from a tool or from a file.
func TestServiceComponentsReachTheCardAndTheWrite(t *testing.T) {
	var card, body map[string]interface{}
	var paths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.Contains(r.URL.Path, "/approvals/"):
			_, _ = w.Write([]byte(`{"id":"ap-1","status":"ALLOWED","decidedById":"owner-1"}`))
		case strings.HasSuffix(r.URL.Path, "/approvals"):
			card = nil
			_ = json.NewDecoder(r.Body).Decode(&card)
			_, _ = w.Write([]byte(`{"id":"ap-1","status":"PENDING"}`))
		default:
			paths = append(paths, r.URL.RequestURI())
			body = nil
			_ = json.NewDecoder(r.Body).Decode(&body)
			if r.Method == "POST" && !strings.HasSuffix(r.URL.Path, "/secret-requests") && body["approvalId"] == nil {
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"code":"SERVICE_APPROVAL_REQUIRED","message":"approval required"}`))
				return
			}
			_, _ = w.Write([]byte(`{"id":"svc-1","name":"shop","state":"PROVISIONING"}`))
		}
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv(envServices, "on")
	const list = `[{"name":"db","preset":"postgres"},{"name":"web","from":{"image":"example/shop:1"},"command":"serve","port":8080,"environment":{"LOG_LEVEL":"info"}}]`
	file := filepath.Join(t.TempDir(), "app.json")
	if err := os.WriteFile(file, []byte(list), 0o600); err != nil {
		t.Fatal(err)
	}
	var want interface{}
	_ = json.Unmarshal([]byte(list), &want)
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", servicesOn: true}
	for tool, tc := range map[string]struct {
		args map[string]interface{}
		cli  []string
	}{
		"service_create": {map[string]interface{}{"name": "shop", "components": want}, []string{"create", "--name", "shop", "--components", file}},
		"service_deploy": {map[string]interface{}{"id": "svc-1", "components": want}, []string{"deploy", "svc-1", "--components", file}},
	} {
		for how, call := range map[string]func() error{
			"mcp": func() error {
				if res := mcp.callTool(tool, tc.args); res["isError"] == true {
					return fmt.Errorf("%v", res["content"])
				}
				return nil
			},
			"cli": func() error { return cmdServiceCLI(tc.cli, io.Discard) },
		} {
			if err := call(); err != nil {
				t.Fatalf("%s %s: %v", tool, how, err)
			}
			input, _ := card["input"].(map[string]interface{})
			if !reflect.DeepEqual(input["components"], want) || !reflect.DeepEqual(body["components"], want) {
				t.Errorf("%s %s: the card has %#v and the write %#v", tool, how, input["components"], body["components"])
			}
		}
	}

	if err := cmdServiceCLI([]string{"deploy", "svc-1", "--from-image", "x", "--env", "A=1=2", "--env", "EMPTY=", "--user", "node", "--stop-signal", "SIGINT", "--secret", "KEY"}, io.Discard); err != nil {
		t.Fatal(err)
	}
	if got := map[string]interface{}{"A": "1=2", "EMPTY": ""}; !reflect.DeepEqual(body["environment"], got) {
		t.Errorf("--env sent %#v, want %#v", body["environment"], got)
	}
	if body["user"] != "node" || body["stopSignal"] != "SIGINT" || !reflect.DeepEqual(body["requiredSecrets"], []interface{}{"KEY"}) {
		t.Errorf("the deploy sent %#v", body)
	}
	if err := cmdServiceCLI([]string{"logs", "svc-1", "--component", "db"}, io.Discard); err != nil {
		t.Fatal(err)
	}
	if got := paths[len(paths)-1]; got != "/api/runner/services/svc-1/logs?component=db" {
		t.Errorf("logs asked %s", got)
	}
	if err := cmdServiceCLI([]string{"secret-request", "svc-1", "--component", "worker", "--name", "KEY", "--why", "x"}, io.Discard); err != nil {
		t.Fatal(err)
	}
	if body["component"] != "worker" {
		t.Errorf("the secret request names %#v", body["component"])
	}

	bad := filepath.Join(t.TempDir(), "bad.json")
	_ = os.WriteFile(bad, []byte(`{"name":"web"}`), 0o600)
	for _, args := range [][]string{
		{"create", "--name", "shop", "--components", bad}, {"create", "--name", "shop", "--components", file + ".none"},
		{"create", "--name", "shop", "--from-image", "x", "--port", "8080"}, {"create", "--name", "shop", "--from-image", "x", "--command", "serve"},
		{"deploy", "svc-1"}, {"deploy", "svc-1", "--from-image", "x", "--env", "=1"},
	} {
		if err := cmdServiceCLI(args, io.Discard); err == nil {
			t.Errorf("%v was accepted", args)
		}
	}
}
