package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// A runner's capacity (its Max Concurrent) is changed by an owner request, request_owner_action kind CHANGE, which the
// owner applies (docs/design/owner-request-change.md, Agent Contract 1.16.0 route R1.15). An agent asked to raise it
// told the person it was impossible, because nothing it read pointed there. Every place an agent looks says so: the
// primer, runner_list's description, the guide's index and its owner-request topic, and settings_propose's refusal of a
// runner-like key. The exact words are pinned by the snapshots (testdata/agent-primer, docs/agent-tools-guide.md); this
// test holds each place to the route itself.

const changeRoute = "request_owner_action kind CHANGE"

func TestThePrimerSendsARunnersSettingsToChange(t *testing.T) {
	const want = "A runner's own settings (Max Concurrent) are not account Settings: propose them with " + changeRoute + "."
	if !strings.Contains(agentPrimer, want) {
		t.Fatalf("the primer does not say %q", want)
	}
}

func TestRunnerListSaysHowToChangeMaxConcurrent(t *testing.T) {
	description := ""
	for _, tool := range catalogToolDescriptors(true, true) {
		if tool["name"] == "runner_list" {
			description, _ = tool["description"].(string)
		}
	}
	const want = "No tool writes a runner's settings: to change its maxConcurrent, file " + changeRoute +
		" with change: { runnerId, maxConcurrent }, and the owner applies it with one press. It is not an account " +
		"setting, so settings_propose cannot change it."
	if !strings.HasSuffix(description, want) {
		t.Fatalf("runner_list's description does not end %q:\n%s", want, description)
	}
}

func TestTheGuideRoutesARunnersCapacityToChange(t *testing.T) {
	facts := guideFacts{context: guideContext{Surface: "mcp", Orchestration: true, Watches: true, Wiki: true}}
	answer, err := guideAnswer(facts, "")
	if err != nil {
		t.Fatal(err)
	}
	var route *guideRouteView
	for i, r := range answer.(guideIndexDocument).Routes {
		if r.Route == "R1.15" {
			route = &answer.(guideIndexDocument).Routes[i]
		}
	}
	if route == nil {
		t.Fatal("the guide's index has no route R1.15")
	}
	if route.Intent != "Change a runner's capacity (its Max Concurrent)" || route.Topic != "owner-request" ||
		strings.Join(route.Operations, ",") != "runner_list,request_owner_action" {
		t.Fatalf("R1.15 = %+v", *route)
	}

	answer, err = guideAnswer(facts, "owner-request")
	if err != nil {
		t.Fatal(err)
	}
	topic := answer.(guideTopicDocument)
	var change *guideStepView
	for i, step := range topic.Steps {
		if step.ID == "request_owner_action" && strings.HasPrefix(step.Why, "kind CHANGE") {
			change = &topic.Steps[i]
		}
	}
	if change == nil {
		t.Fatalf("the owner-request topic has no CHANGE step: %+v", topic.Steps)
	}
	if change.MCP == nil || change.MCP.Arguments["kind"] != "CHANGE" {
		t.Fatalf("the CHANGE step's example is not a CHANGE: %+v", change.MCP)
	}
	if got, _ := json.Marshal(change.MCP.Arguments["change"]); string(got) != `{"maxConcurrent":6,"runnerId":"\u003crunnerId\u003e"}` {
		t.Fatalf("the CHANGE step's change = %s", got)
	}
	rules := strings.Join(topic.Rules, "\n")
	for _, phrase := range []string{"A runner's Max Concurrent is never yours to write, and it is never impossible: file kind CHANGE.",
		"OWNER_REQUEST_CHANGE_ABOVE_CEILING", "read applied, not requested"} {
		if !strings.Contains(rules, phrase) {
			t.Errorf("the owner-request topic's rules do not say %q", phrase)
		}
	}
	if !strings.Contains(strings.Join(topic.Routes, ","), "R1.15") {
		t.Errorf("the owner-request topic does not name the route it answers: %v", topic.Routes)
	}
}

// The apiserver refuses a runner-like key with the way to propose it (owner-requests/settings-change.ts,
// RUNNER_SETTING_NOTE); the agent reads that refusal whole in the receipt, retry fix_input.
func TestSettingsProposeRefusalOfARunnerKeyNamesChange(t *testing.T) {
	fake, srv := newSettingsFakeServer(t)
	mcp := &mcpServer{t: NewTransport(srv.URL, "runner-token"), sessionID: "caller-session"}
	const message = "not a setting a conversation can propose: maxConcurrent. A runner's own settings, such as Max " +
		"Concurrent, are not account Settings: propose a runner's Max Concurrent with request_owner_action kind CHANGE, " +
		"change: { runnerId, maxConcurrent } (runner_list gives the id), and the owner applies it."
	body, _ := json.Marshal(map[string]interface{}{"statusCode": 400, "error": "Bad Request", "message": message})
	fake.refuse.status, fake.refuse.body = http.StatusBadRequest, string(body)
	res := mcp.invokeTool("settings_propose", map[string]interface{}{"changes": map[string]interface{}{"maxConcurrent": 6}, "why": "asked"})
	if res["isError"] != true {
		t.Fatalf("settings_propose did not fail: %#v", res)
	}
	r := settingsReceipt(t, res)
	if r.OK || r.Error == nil || r.Error.HTTPStatus != http.StatusBadRequest || r.Error.Retry != retryFixInput {
		t.Fatalf("receipt = ok %v error %+v", r.OK, r.Error)
	}
	if !strings.Contains(r.Error.Message, message) {
		t.Fatalf("the agent does not read the hint: %q", r.Error.Message)
	}
}
