package main

import (
	"encoding/json"
	"strings"
	"testing"
)

// The validator on its own, over a schema written the way the catalogue writes them: every keyword
// it checks, and the semantics it gives null, integers, nested paths and exclusive groups.
func TestToolArgumentValidatorJudgesTheCataloguesSubset(t *testing.T) {
	schema := closedObjectSchemas(map[string]interface{}{
		"type": "object",
		"properties": map[string]interface{}{
			"title":    map[string]interface{}{"type": "string", "minLength": 1, "maxLength": 5},
			"count":    map[string]interface{}{"type": "integer", "minimum": 1, "maximum": 3},
			"kind":     map[string]interface{}{"type": "string", "enum": []string{"A", "B"}},
			"hint":     map[string]interface{}{"type": []string{"string", "null"}, "enum": []interface{}{"S", "M"}},
			"labels":   map[string]interface{}{"type": "array", "items": map[string]interface{}{"type": "string"}, "maxItems": 2},
			"env":      map[string]interface{}{"type": "object", "additionalProperties": map[string]interface{}{"type": "string"}},
			"free":     map[string]interface{}{"type": "object"},
			"startNow": map[string]interface{}{"type": "boolean"},
			"runAt":    map[string]interface{}{"type": []string{"string", "null"}},
			"items": map[string]interface{}{"type": "array", "items": map[string]interface{}{
				"type": "object", "required": []string{"name"},
				"properties": map[string]interface{}{"name": map[string]interface{}{"type": "string"}, "ref": map[string]interface{}{"type": "string"}, "parent": map[string]interface{}{"type": "string"}},
			}},
		},
		"required": []string{"title"},
	})
	op := &operation{Tool: "probe", MCP: &operationMCP{InputSchema: schema},
		Exclusive: [][]string{{"startNow", "runAt"}, {"items[].ref", "items[].parent"}}}
	judge := func(raw string) map[string]string {
		var args map[string]interface{}
		if err := json.Unmarshal([]byte(raw), &args); err != nil {
			t.Fatal(err)
		}
		out := map[string]string{}
		for _, v := range validateToolArguments(op, args) {
			out[v.Path] = v.Problem
		}
		return out
	}
	for _, tc := range []struct {
		args string
		want map[string]string
	}{
		{`{"title":"ok"}`, map[string]string{}},
		{`{}`, map[string]string{"title": violationMissingRequired}},
		{`{"title":"ok","titel":"x"}`, map[string]string{"titel": violationUnknownField}},
		{`{"title":7}`, map[string]string{"title": violationWrongType}},
		{`{"title":""}`, map[string]string{"title": violationTooShort}},
		{`{"title":"toolong"}`, map[string]string{"title": violationTooLong}},
		{`{"title":"ok","count":2.0}`, map[string]string{}},
		{`{"title":"ok","count":1.5}`, map[string]string{"count": violationWrongType}},
		{`{"title":"ok","count":"2"}`, map[string]string{"count": violationWrongType}},
		{`{"title":"ok","count":0}`, map[string]string{"count": violationBelowMinimum}},
		{`{"title":"ok","count":4}`, map[string]string{"count": violationAboveMaximum}},
		{`{"title":"ok","kind":"C"}`, map[string]string{"kind": violationNotInEnum}},
		{`{"title":"ok","kind":null}`, map[string]string{"kind": violationWrongType}},
		{`{"title":"ok","hint":null}`, map[string]string{}},
		{`{"title":"ok","hint":"XL"}`, map[string]string{"hint": violationNotInEnum}},
		{`{"title":"ok","labels":"bug"}`, map[string]string{"labels": violationWrongType}},
		{`{"title":"ok","labels":["a",1]}`, map[string]string{"labels[1]": violationWrongType}},
		{`{"title":"ok","labels":["a","b","c"]}`, map[string]string{"labels": violationTooManyItems}},
		{`{"title":"ok","env":{"A":"1","B":2}}`, map[string]string{"env.B": violationWrongType}},
		{`{"title":"ok","free":{"anything":[1,{"goes":true}]}}`, map[string]string{}},
		{`{"title":"ok","items":[{"name":"a"},{"nam":"b"}]}`, map[string]string{"items[1].nam": violationUnknownField, "items[1].name": violationMissingRequired}},
		{`{"title":"ok","startNow":true,"runAt":"2026-12-01T09:00:00Z"}`, map[string]string{"startNow": violationMutuallyExclusive}},
		{`{"title":"ok","startNow":true,"runAt":null}`, map[string]string{}},
		{`{"title":"ok","startNow":false,"runAt":"2026-12-01T09:00:00Z"}`, map[string]string{}},
		{`{"title":"ok","startNow":true,"runAt":"  "}`, map[string]string{}},
		{`{"title":"ok","items":[{"name":"a","ref":"r","parent":"p"}]}`, map[string]string{"items[0].ref": violationMutuallyExclusive}},
	} {
		got := judge(tc.args)
		if len(got) != len(tc.want) {
			t.Errorf("%s: violations %v, want %v", tc.args, got, tc.want)
			continue
		}
		for path, problem := range tc.want {
			if got[path] != problem {
				t.Errorf("%s: violations %v, want %v", tc.args, got, tc.want)
			}
		}
	}
}

// A misspelling is answered with the declared name it most plausibly meant, and only then.
func TestNearestFieldSuggestsOnlyAPlausibleName(t *testing.T) {
	props := map[string]interface{}{"status": nil, "labels": nil, "entryId": nil, "taskId": nil, "projectId": nil, "note": nil}
	for key, want := range map[string]string{
		"statuss": "status", "Status": "status", "lables": "labels", "task_id": "taskId",
		"entry": "entryId", "reason": "", "id": "", "timeout": "", "notes": "note",
	} {
		if got := nearestField(key, props); got != want {
			t.Errorf("nearestField(%q) = %q, want %q", key, got, want)
		}
	}
	if got := nearestField("id", map[string]interface{}{"entryId": nil, "include": nil}); got != "entryId" {
		t.Errorf(`"id" beside one *Id field = %q, want entryId`, got)
	}
	if !strings.Contains(unknownFieldMessage("statuss", "statuss", props), `did you mean "status"`) {
		t.Error("the unknown-field message does not carry the suggestion")
	}
}

// Wrong-type violations echo safe scalar values (numbers and booleans) so a caller whose payload
// was collapsed in transit sees what actually arrived, while never echoing string contents.
func TestWrongTypeMessageEchoesSafeScalarsOnly(t *testing.T) {
	schema := closedObjectSchemas(map[string]interface{}{
		"type": "object",
		"properties": map[string]interface{}{
			"count": map[string]interface{}{"type": "integer"},
			"tasks": map[string]interface{}{"type": "array", "items": map[string]interface{}{"type": "object"}},
		},
	})
	op := &operation{Tool: "task_create_batch", MCP: &operationMCP{InputSchema: schema}}

	var args map[string]interface{}
	if err := json.Unmarshal([]byte(`{"count":"top-secret-token","tasks":[-1,1.5,true,null,"secret-str"]}`), &args); err != nil {
		t.Fatal(err)
	}
	byPath := map[string]string{}
	for _, v := range validateToolArguments(op, args) {
		byPath[v.Path] = v.Message
	}
	for path, want := range map[string]string{
		"count":    `"count" must be an integer, not a string`,
		"tasks[0]": `"tasks[0]" must be an object, not a number (-1)`,
		"tasks[1]": `"tasks[1]" must be an object, not a fractional number (1.5)`,
		"tasks[2]": `"tasks[2]" must be an object, not a boolean (true)`,
		"tasks[3]": `"tasks[3]" must be an object, not null`,
		"tasks[4]": `"tasks[4]" must be an object, not a string`,
	} {
		if byPath[path] != want {
			t.Errorf("%s: got %q, want %q", path, byPath[path], want)
		}
	}
	for path, msg := range byPath {
		if strings.Contains(msg, "secret") {
			t.Errorf("%s echoed string content: %q", path, msg)
		}
	}
}

// When an array of objects arrives holding only scalars (e.g. tasks: [-1]), the invalid-arguments
// receipt tells the caller the transport dropped the payload and names the stdin CLI workaround.
func TestInvalidArgumentsReceiptFlagsCollapsedObjectArray(t *testing.T) {
	batchOp := catalogOperation("task_create_batch")
	if batchOp == nil {
		t.Fatal("task_create_batch not in catalogue")
	}
	var batchArgs map[string]interface{}
	if err := json.Unmarshal([]byte(`{"tasks":[-1]}`), &batchArgs); err != nil {
		t.Fatal(err)
	}
	r := invalidArgumentsReceipt(batchOp, batchArgs, validateToolArguments(batchOp, batchArgs))
	if !strings.Contains(r.Error.Message, "not a number (-1)") {
		t.Fatalf("error message = %q, want scalar echo", r.Error.Message)
	}
	if len(r.Notes) != 1 || !strings.Contains(r.Notes[0], "--tasks-file -") || !strings.Contains(r.Notes[0], "transport dropped") {
		t.Fatalf("notes = %v, want collapsed-payload CLI workaround note", r.Notes)
	}

	// Another tool expecting an array of objects gets the generic transport-drop note.
	projOp := catalogOperation("project_create")
	if projOp == nil {
		t.Fatal("project_create not in catalogue")
	}
	var projArgs map[string]interface{}
	if err := json.Unmarshal([]byte(`{"title":"x","goal":"y","acceptanceCriteriaItems":[1,2]}`), &projArgs); err != nil {
		t.Fatal(err)
	}
	pr := invalidArgumentsReceipt(projOp, projArgs, validateToolArguments(projOp, projArgs))
	if len(pr.Notes) != 1 || !strings.Contains(pr.Notes[0], `"acceptanceCriteriaItems"`) {
		t.Fatalf("project_create notes = %v, want generic collapsed-array note", pr.Notes)
	}

	// Normal object validation failure does not trigger the collapsed-array note.
	var normalArgs map[string]interface{}
	if err := json.Unmarshal([]byte(`{"tasks":[{"title":"ok"}]}`), &normalArgs); err != nil {
		t.Fatal(err)
	}
	nr := invalidArgumentsReceipt(batchOp, normalArgs, validateToolArguments(batchOp, normalArgs))
	if len(nr.Notes) != 0 {
		t.Fatalf("normal missing-field failure got unexpected notes: %v", nr.Notes)
	}
}
