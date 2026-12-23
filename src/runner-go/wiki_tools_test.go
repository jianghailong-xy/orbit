package main

import (
	"encoding/json"
	"flag"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// wikiContract is contracts/wiki.contract.json, the file the TypeScript halves read as well: the
// tool names, the ops, the limits and the description agents are given are all in there, and this
// side is held to it rather than trusted to have copied it correctly.
func wikiContract(t *testing.T) map[string]interface{} {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "contracts", "wiki.contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	var contract map[string]interface{}
	if err := json.Unmarshal(raw, &contract); err != nil {
		t.Fatal(err)
	}
	return contract
}

func wikiSurface(t *testing.T) map[string]interface{} {
	t.Helper()
	return wikiContract(t)["agentSurface"].(map[string]interface{})
}

// wikiJSONNames is the names a struct's fields are serialized under, in the order they are declared.
func wikiJSONNames(typ reflect.Type) []string {
	var names []string
	for i := 0; i < typ.NumField(); i++ {
		name, _, _ := strings.Cut(typ.Field(i).Tag.Get("json"), ",")
		names = append(names, name)
	}
	return names
}

func wikiDescriptor(t *testing.T, name string) map[string]interface{} {
	t.Helper()
	for _, tool := range toolDescriptors(false, false) {
		if tool["name"] == name {
			return tool
		}
	}
	t.Fatalf("no %s among the tools this binary offers", name)
	return nil
}

func wikiToolText(t *testing.T, result map[string]interface{}) string {
	t.Helper()
	content, _ := result["content"].([]map[string]interface{})
	if len(content) == 0 {
		t.Fatalf("tool result has no content: %#v", result)
	}
	text, _ := content[0]["text"].(string)
	return text
}

// wikiRequest is one request the wiki door was sent.
type wikiRequest struct {
	method, uri, session string
	body                 map[string]interface{}
}

// wikiDoor is a runner wiki door that records every request and answers each with status and reply.
func wikiDoor(t *testing.T, status int, reply string) (*httptest.Server, *[]wikiRequest) {
	t.Helper()
	var requests []wikiRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		request := wikiRequest{method: r.Method, uri: r.URL.RequestURI(), session: r.Header.Get("X-Orbit-Session-Id")}
		if raw, _ := io.ReadAll(r.Body); len(raw) > 0 {
			if err := json.Unmarshal(raw, &request.body); err != nil {
				t.Errorf("%s %s sent a body that is not JSON: %s", r.Method, r.URL.Path, raw)
			}
		}
		requests = append(requests, request)
		w.Header().Set("content-type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(reply))
	}))
	t.Cleanup(srv.Close)
	return srv, &requests
}

func wikiMCP(t *testing.T, serverURL string) *mcpServer {
	t.Helper()
	t.Setenv("ORBIT_HOME", t.TempDir())
	return &mcpServer{t: NewTransport(serverURL, "runner-token"), sessionID: "caller-session"}
}

const wikiNoteReply = `{"noted":true,"noteId":"n1","created":true,"readBy":"the next maintenance run"}`

const wikiSearchReply = `{"q":"trgm index","semantic":false,"hits":[` +
	`{"id":"34UuAT2stjMI2hEFUKr9X","kind":"decision","title":"pg_trgm over ILIKE","summary":"The keyword leg uses the trigram index.",` +
	`"trust":"confirmed","anchorState":"verified","match":["keyword"],"score":0.032787,` +
	`"recordedAt":"2026-10-03T11:39:54.768Z","changedAt":"2026-10-05T08:00:12.001Z",` +
	`"anchorCheckedRef":"7de4f86bcf1c01d2fcff6d154a039e5c54961df8","anchorCheckedAt":"2026-10-10T06:46:16.532Z"}]}`

// ── The surface ─────────────────────────────────────────────────────────────────────────────────

// Six tools, and no more: the contract names them, the CLI has a command per tool (the parity test
// walks that), and the two halves of this file — tool descriptors and capability specs — are here.
// A sixth tool added on one side is caught by whichever table the other side did not grow. The
// fifth, wiki_draft, and the sixth, wiki_read, joined with the binary that serves them (contract
// `agentSurface.chat.draft.arrival`, `agentSurface.chat.read.arrival`).
func TestWikiAgentSurfaceIsTheContracts(t *testing.T) {
	surface := wikiSurface(t)
	tools := surface["tools"].([]interface{})
	if len(tools) != len(wikiToolNames) {
		t.Errorf("this binary serves %d wiki tools, the contract names %d", len(wikiToolNames), len(tools))
	}
	names := map[string]bool{}
	for _, raw := range tools {
		name := raw.(string)
		names[name] = true
		if !wikiToolNames[name] {
			t.Errorf("the contract names %s, and no tool is served under that name", name)
		}
	}
	for name := range wikiToolNames {
		if !names[name] {
			t.Errorf("this binary serves %s, which the contract does not name", name)
		}
	}

	// The risk split, which is the whole reason there are six tools: the contract says which are
	// read-only and whether the ones that write destroy anything, and the annotations say it to the
	// engine that decides whether to ask a human first.
	specs := surface["toolSpecs"].(map[string]interface{})
	for _, name := range []string{"wiki_search", "wiki_get", "wiki_propose", "wiki_note", "wiki_draft", "wiki_read"} {
		spec := specs[name].(map[string]interface{})
		annotations, _ := wikiDescriptor(t, name)["annotations"].(map[string]interface{})
		if annotations == nil {
			t.Errorf("%s carries no annotations, so nothing tells the engine what it does", name)
			continue
		}
		if got, _ := annotations["readOnlyHint"].(bool); got != spec["readOnly"].(bool) {
			t.Errorf("%s declares readOnlyHint=%v here and readOnly=%v in the contract", name, got, spec["readOnly"])
		}
		if destructive, named := spec["destructive"]; named {
			if got := annotations["destructiveHint"]; destructive.(bool) == false && got != nil && got.(bool) != false {
				t.Errorf("%s is not destructive in the contract and says %v here", name, got)
			}
		}
		if _, present := wikiDescriptor(t, name)["outputSchema"]; !present {
			t.Errorf("%s has no outputSchema, so every answer is prose", name)
		}
	}

	// The parameters an agent is told it may send are the contract's own list, verb by name: a
	// parameter added to the server and forgotten here is a capability nobody can reach.
	params := map[string][]string{
		"wiki_search":  {"query", "kinds", "topic", "paths", "limit", "includeChallenged"},
		"wiki_get":     {"ids", "include"},
		"wiki_propose": {"ops", "rationale", "idempotencyKey", "dryRun", "replaces"},
		"wiki_note":    {"text", "paths", "corrects", "replaces"},
		"wiki_draft":   {"kind", "sections", "change", "reason", "replaces", "idempotencyKey"},
		"wiki_read":    {"q", "doc", "section", "draft", "more"},
	}
	for name, want := range params {
		// And the contract's own list for the tool, name for name: a parameter in one and not the other is caught here.
		contractParams := sortedParamNames(specs[name].(map[string]interface{})["params"].(map[string]interface{}))
		sortedWant := append([]string(nil), want...)
		sort.Strings(sortedWant)
		if !reflect.DeepEqual(contractParams, sortedWant) {
			t.Errorf("the contract gives %s the params %v, this binary %v", name, contractParams, sortedWant)
		}
		schema := wikiDescriptor(t, name)["inputSchema"].(map[string]interface{})
		props, _ := schema["properties"].(map[string]interface{})
		for _, param := range want {
			if _, present := props[param]; !present {
				t.Errorf("%s has no %s parameter", name, param)
			}
		}
		if len(props) != len(want) {
			t.Errorf("%s offers %v, the contract names %v", name, sortedParamNames(props), want)
		}
	}

	// The closed sets live in the contract, and an enum spelled differently here is a request the
	// server refuses for a reason the tool description never mentioned. Only the PHASE 1 kinds are
	// offered: `assumption` is the contract's reserved phase-3 kind, and an agent proposing one would
	// be writing a kind the server refuses.
	kinds := wikiContract(t)["kinds"].(map[string]interface{})
	for kind, raw := range kinds {
		if !contains(wikiEntryKinds, kind) {
			if raw.(map[string]interface{})["phase"].(float64) != 1 {
				continue
			}
			t.Errorf("the contract has a phase-1 %s kind this binary does not offer", kind)
		}
	}
	for _, kind := range wikiEntryKinds {
		if _, present := kinds[kind]; !present {
			t.Errorf("this binary offers the %s kind, which the contract does not name", kind)
		}
	}
	if contains(wikiEntryKinds, "assumption") {
		t.Error("the reserved phase-3 kind `assumption` is offered as one an agent may propose")
	}
	ops := wikiContract(t)["ops"].(map[string]interface{})
	for op := range ops {
		if !contains(wikiOpNames, op) {
			t.Errorf("the contract has an %s op this binary does not offer", op)
		}
	}
	if len(ops) != len(wikiOpNames) {
		t.Errorf("this binary offers ops %v, the contract has %d", wikiOpNames, len(ops))
	}
	matches := wikiContract(t)["searchMatches"].(map[string]interface{})
	for match := range matches {
		if !contains(wikiSearchMatches, match) {
			t.Errorf("the contract has a %s match this binary cannot report", match)
		}
	}
	// Trust is an ordered list in the contract, and a hit's trust is one of it: the review modes' `auto`
	// and `unreviewed` included, or a search that found one would answer outside its own schema.
	var trust []string
	for _, value := range wikiContract(t)["trust"].(map[string]interface{})["values"].([]interface{}) {
		trust = append(trust, value.(string))
	}
	if !reflect.DeepEqual(trust, wikiTrustLevels) {
		t.Errorf("this binary names trust %v, the contract %v", wikiTrustLevels, trust)
	}
	hits := wikiDescriptor(t, "wiki_search")["outputSchema"].(map[string]interface{})["properties"].(map[string]interface{})["hits"]
	hitTrust := hits.(map[string]interface{})["items"].(map[string]interface{})["properties"].(map[string]interface{})["trust"]
	if got := hitTrust.(map[string]interface{})["enum"]; !reflect.DeepEqual(got, wikiTrustLevels) {
		t.Errorf("wiki_search's hits say trust is one of %v, the contract %v", got, wikiTrustLevels)
	}

	// A hit is the contract's `hit`, field for field and in its order. The struct is all that reaches the
	// engine — structuredContent and `orbit wiki search --json` are it serialized — so a field the server
	// sends and the struct does not name never reaches the agent; and the outputSchema is what an engine
	// holds structuredContent to. This is where a new hit field is first missed (age, 2026-11-06).
	searchSpec := specs["wiki_search"].(map[string]interface{})
	var hitFields []string
	for _, field := range searchSpec["hit"].([]interface{}) {
		hitFields = append(hitFields, field.(string))
	}
	if got := wikiJSONNames(reflect.TypeOf(wikiSearchHit{})); !reflect.DeepEqual(got, hitFields) {
		t.Errorf("wikiSearchHit serializes %v, the contract's hit is %v", got, hitFields)
	}
	declared := sortedParamNames(hits.(map[string]interface{})["items"].(map[string]interface{})["properties"].(map[string]interface{}))
	sortedHit := append([]string(nil), hitFields...)
	sort.Strings(sortedHit)
	if !reflect.DeepEqual(declared, sortedHit) {
		t.Errorf("wiki_search's outputSchema declares %v, the contract's hit is %v", declared, hitFields)
	}
	for field := range searchSpec["age"].(map[string]interface{}) {
		if field != "why" && !contains(hitFields, field) {
			t.Errorf("the contract's age describes %s, which its hit does not carry", field)
		}
	}

	// The limits a schema states are the contract's, or the tool promises a request the server
	// refuses with a code the caller was never warned about.
	limits := wikiContract(t)["limits"].(map[string]interface{})
	for _, bound := range []struct {
		name string
		got  int
		want float64
	}{
		{"searchLimitMax", wikiSearchLimitMax, limits["searchLimitMax"].(float64)},
		{"getIdsMax", wikiGetIDsMax, limits["getIdsMax"].(float64)},
		{"opsPerTurn", wikiOpsPerTurn, limits["opsPerTurn"].(float64)},
	} {
		if float64(bound.got) != bound.want {
			t.Errorf("%s = %d here, %v in the contract", bound.name, bound.got, bound.want)
		}
	}

	// And the CLI half: the same verb, named by the contract.
	cli := surface["cli"].(map[string]interface{})
	for tool, command := range cli {
		var argv []string
		for _, spec := range wikiCLICapabilities {
			if spec.Tool == tool {
				argv = spec.Argv
			}
		}
		if argv == nil {
			t.Errorf("the contract maps %s to %q, and this binary has no command for it", tool, command)
			continue
		}
		if got := strings.Join(argv, " "); got != command.(string) {
			t.Errorf("%s is %q here and %q in the contract", tool, got, command)
		}
	}

	// The ops an agent may propose, and the one thing it may never do.
	notTools, _ := surface["notTools"].(string)
	if notTools == "" || !strings.Contains(notTools, "decide") {
		t.Errorf("the contract stopped saying what an agent cannot do: %q", notTools)
	}
	if !wikiToolNames["wiki_propose"] || !wikiToolNames["wiki_note"] || wikiToolNames["wiki_decide"] || wikiToolNames["wiki_accept"] {
		t.Errorf("the wiki tools = %v, and deciding is not one of them", wikiToolNames)
	}
}

// The precondition, word for word, and before the mechanics. This is the copy that decides whether
// a session tells its user it saved something: a description that leads with ops[] and rationale
// reads as a write that happened, and the sentence that says otherwise is the one it skims past.
func TestWikiProposeDescriptionIsAPrecondition(t *testing.T) {
	contract := wikiSurface(t)["proposeDescription"].(string)
	if contract == "" {
		t.Fatal("the contract lost agentSurface.proposeDescription")
	}
	if wikiProposePrecondition != contract {
		t.Fatalf("the precondition this binary ships is not the contract's:\n here: %q\n there: %q", wikiProposePrecondition, contract)
	}
	description, _ := wikiDescriptor(t, "wiki_propose")["description"].(string)

	// Every sentence of it, verbatim: a paraphrase is how "never call a pending op saved" becomes
	// "the owner will see it" and the reader starts treating the write as done.
	for _, sentence := range strings.Split(contract, ". ") {
		sentence = strings.TrimSpace(sentence)
		if sentence == "" {
			continue
		}
		if !strings.Contains(description, sentence) {
			t.Errorf("the description does not carry the contract's own sentence %q", sentence)
		}
	}
	// Before the mechanics, not after them: the first thing the caller reads is the bar it has to
	// clear, and only then how to send it.
	at := strings.Index(description, wikiProposePrecondition)
	ops := strings.Index(description, "ops[]")
	if at < 0 || ops < 0 || at > ops {
		t.Errorf("the precondition is not stated before ops[] (precondition at %d, ops[] at %d)", at, ops)
	}
	if strings.Index(description, "wiki_propose") > 0 {
		t.Errorf("the description names itself before it states the precondition")
	}

	// The three claims, each as words rather than as the shape they might be worded into.
	for _, phrase := range []string{
		"Record only what someone could not read from the code",
		"a decision and what was rejected",
		"a pitfall and its fix, a convention",
		"Cite the turns or records it came from",
		"a claim you cannot cite is not ready",
		"Whether it takes effect depends on the space's review mode",
		"what has taken effect other sessions can find in a search",
		"never call a pending op saved",
		// What each status means in each mode (contract `reviewModes.effect`).
		"applied: it is live now, and other sessions of this space can find it",
		"in a Tiered space most adds and amends",
		"In a Manual space it waits for the owner in Review",
		"in an Automatic space a verification reads the sources it cites and its verdict decides",
		"a supersede or a retire waits for the owner in every mode",
		// And what the caller may not do with it: there is no tool. A model that believes it can
		// confirm will offer to.
		"You cannot accept, confirm or delete an entry",
	} {
		if !strings.Contains(description, phrase) {
			t.Errorf("the wiki_propose description does not say %q", phrase)
		}
	}
	// What it said until 2026-11, true of a Manual space alone: in a Tiered space an add is live and
	// searchable at once, and an Automatic space's verdict decides with no owner involved. So each of
	// these told a session something false about where what it wrote had gone.
	for _, phrase := range []string{
		"waits for the owner's review",
		"nothing here reached any other session",
		"nothing here is knowledge",
		"PROPOSAL either way",
		"the owner's decision is the only door",
	} {
		if strings.Contains(description, phrase) {
			t.Errorf("the wiki_propose description still says %q, which holds in a Manual space alone", phrase)
		}
	}
	// Both halves of the copy the memory rule is about: ask first, and say what happens next.
	for _, word := range []string{"cite", "proposal", "owner"} {
		if !containsWord(description, word) {
			t.Errorf("the description never says %q", word)
		}
	}
	// And the two tools that only read do NOT carry it: a precondition about writing on a search
	// tool is noise, and noise is what makes the reader skim the real one.
	for _, name := range []string{"wiki_search", "wiki_get"} {
		text, _ := wikiDescriptor(t, name)["description"].(string)
		if strings.Contains(text, "never call a pending op saved") {
			t.Errorf("%s carries the proposal precondition", name)
		}
	}
}

// ── What the tools send ─────────────────────────────────────────────────────────────────────────

func TestWikiToolsSendWhatWasAskedToTheirRoutes(t *testing.T) {
	cases := []struct {
		name  string
		args  map[string]interface{}
		uri   string
		reply string
		body  map[string]interface{}
	}{
		{
			name: "wiki_search",
			args: map[string]interface{}{
				"query": "trgm index",
				"kinds": []interface{}{"decision", "pitfall"},
				"topic": "search",
				"paths": []interface{}{"src/apiserver/src/wiki"},
				"limit": float64(3),
			},
			// url.Values sorts its keys, so this is the wire order rather than the order written.
			uri:   "/api/runner/wiki/search?kind=decision&kind=pitfall&limit=3&paths=src%2Fapiserver%2Fsrc%2Fwiki&q=trgm+index&topic=search",
			reply: wikiSearchReply,
		},
		{
			name:  "wiki_search: a path with no words is a query of its own",
			args:  map[string]interface{}{"paths": []interface{}{"src/runner-go"}},
			uri:   "/api/runner/wiki/search?paths=src%2Frunner-go",
			reply: wikiSearchReply,
		},
		{
			name:  "wiki_get: the door's default carries the sources",
			args:  map[string]interface{}{"ids": []interface{}{"e1"}},
			uri:   "/api/runner/wiki/entries/e1",
			reply: `{"id":"e1","kind":"pitfall","anchors":[]}`,
		},
		{
			name:  "wiki_get: history is the door's include=all",
			args:  map[string]interface{}{"ids": []interface{}{"e1"}, "include": []interface{}{"history"}},
			uri:   "/api/runner/wiki/entries/e1?include=all",
			reply: `{"id":"e1","kind":"pitfall","anchors":[]}`,
		},
		{
			name:  "wiki_get: none reads the entry alone",
			args:  map[string]interface{}{"ids": []interface{}{"e1"}, "include": []interface{}{"none"}},
			uri:   "/api/runner/wiki/entries/e1?include=none",
			reply: `{"id":"e1","kind":"pitfall","anchors":[]}`,
		},
		{
			name: "wiki_propose",
			args: map[string]interface{}{
				"ops":            []interface{}{map[string]interface{}{"op": "reinforce", "entryId": "e1", "sources": []interface{}{map[string]interface{}{"kind": "turn", "session": "self"}}}},
				"rationale":      "the fix is in the code now",
				"idempotencyKey": " t5-1 ",
				"dryRun":         true,
			},
			uri: "/api/runner/wiki/changesets",
			body: map[string]interface{}{
				"ops":            []interface{}{map[string]interface{}{"op": "reinforce", "entryId": "e1", "sources": []interface{}{map[string]interface{}{"kind": "turn", "session": "self"}}}},
				"rationale":      "the fix is in the code now",
				"idempotencyKey": "t5-1",
				"dryRun":         true,
			},
			reply: `{"changesetId":null,"replayed":false,"ops":[{"seq":0,"status":"applied","revision":2,"entryId":"e1"}]}`,
		},
		{
			name: "wiki_note",
			args: map[string]interface{}{
				"text":     "  release.sh next tags at once.\n",
				"paths":    []interface{}{" scripts/release.sh ", "scripts/release.sh", "docs/release-process.md"},
				"corrects": " e1 ",
			},
			uri: "/api/runner/wiki/notes",
			body: map[string]interface{}{
				"text":     "release.sh next tags at once.",
				"paths":    []interface{}{"scripts/release.sh", "docs/release-process.md"},
				"corrects": "e1",
			},
			reply: wikiNoteReply,
		},
		{
			name:  "wiki_note: a claim alone sends nothing else",
			args:  map[string]interface{}{"text": "release.sh next tags at once."},
			uri:   "/api/runner/wiki/notes",
			body:  map[string]interface{}{"text": "release.sh next tags at once."},
			reply: wikiNoteReply,
		},
		{
			name: "wiki_note: in a wiki chat, the card a corrects replaces",
			args: map[string]interface{}{"text": "The lease is two minutes now.", "corrects": "e1", "replaces": " d1 "},
			uri:  "/api/runner/wiki/notes",
			body: map[string]interface{}{"text": "The lease is two minutes now.", "corrects": "e1", "replaces": "d1"},
			reply: `{"noted":true,"noteId":"n1","created":true,"readBy":"the next maintenance run",` +
				`"challenged":{"status":"draft","draftId":"d2","entryId":"e1"}}`,
		},
		{
			name: "wiki_propose: in a wiki chat, the card it replaces",
			args: map[string]interface{}{
				"ops":            []interface{}{map[string]interface{}{"op": "retire", "entryId": "e1", "baseRevision": float64(2), "reason": "gone"}},
				"rationale":      "the owner says it is gone",
				"idempotencyKey": "chat-2",
				"replaces":       "d1",
			},
			uri: "/api/runner/wiki/changesets",
			body: map[string]interface{}{
				"ops":            []interface{}{map[string]interface{}{"op": "retire", "entryId": "e1", "baseRevision": float64(2), "reason": "gone"}},
				"rationale":      "the owner says it is gone",
				"idempotencyKey": "chat-2",
				"replaces":       "d1",
			},
			reply: `{"status":"draft","draftId":"d2","replayed":false,"ops":[{"seq":0,"status":"draft","entryId":"e1"}],"similar":[],"rewrites":[]}`,
		},
		{
			name: "wiki_draft",
			args: map[string]interface{}{
				"kind":           " Rewrite ",
				"sections":       []interface{}{map[string]interface{}{"doc": " sessions-runtime ", "section": "leases"}},
				"reason":         " The lease moved to two minutes on main. ",
				"idempotencyKey": " draft-1 ",
				"replaces":       "d1",
			},
			uri: "/api/runner/wiki/drafts",
			body: map[string]interface{}{
				"kind":           "rewrite",
				"sections":       []interface{}{map[string]interface{}{"doc": "sessions-runtime", "section": "leases"}},
				"reason":         "The lease moved to two minutes on main.",
				"idempotencyKey": "draft-1",
				"replaces":       "d1",
			},
			reply: `{"status":"draft","draftId":"d2","kind":"rewrite","replayed":false,"rewrites":[{"doc":"sessions-runtime","key":"leases","where":"1.1 §3","title":"Leases"}]}`,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv, requests := wikiDoor(t, http.StatusOK, tc.reply)
			name := strings.SplitN(tc.name, ":", 2)[0]
			result := wikiMCP(t, srv.URL).callTool(name, tc.args)
			if result["isError"] == true {
				t.Fatalf("%s failed: %s", name, wikiToolText(t, result))
			}
			if len(*requests) != 1 {
				t.Fatalf("requests = %#v, want one", *requests)
			}
			got := (*requests)[0]
			if got.uri != tc.uri || got.session != "caller-session" {
				t.Fatalf("request = %s %s (session %q), want %s from caller-session", got.method, got.uri, got.session, tc.uri)
			}
			wantMethod := http.MethodGet
			if name == "wiki_propose" || name == "wiki_note" || name == "wiki_draft" {
				wantMethod = http.MethodPost
			}
			if got.method != wantMethod {
				t.Fatalf("method = %s, want %s", got.method, wantMethod)
			}
			if tc.body != nil && !reflect.DeepEqual(got.body, tc.body) {
				t.Fatalf("body = %#v\nwant %#v", got.body, tc.body)
			}
			// Every one of them is a control-plane call the engine can see the answer of: the
			// structured content is what an outputSchema promises, and the text is the fallback.
			if _, ok := result["structuredContent"]; !ok {
				t.Errorf("%s answered without structuredContent, which its outputSchema promises", name)
			}
		})
	}
}

// wiki_get reads several ids in one call, one request each, and the answer keeps the order it was
// asked in: an id that is missing does not silently renumber the rest.
func TestWikiGetReadsEachIdOnItsOwnRoute(t *testing.T) {
	srv, requests := wikiDoor(t, http.StatusOK, `{"id":"e1","kind":"pitfall","anchors":[]}`)
	result := wikiMCP(t, srv.URL).callTool("wiki_get", map[string]interface{}{"ids": []interface{}{"e1", "e2", "e1"}})
	if result["isError"] == true {
		t.Fatalf("wiki_get failed: %s", wikiToolText(t, result))
	}
	want := []string{"/api/runner/wiki/entries/e1", "/api/runner/wiki/entries/e2"}
	if len(*requests) != len(want) {
		t.Fatalf("requests = %#v, want %d", *requests, len(want))
	}
	for i, uri := range want {
		if (*requests)[i].uri != uri {
			t.Errorf("request %d = %s, want %s", i, (*requests)[i].uri, uri)
		}
	}
}

func TestWikiToolsRefuseMalformedRequestsWithoutSendingThem(t *testing.T) {
	srv, requests := wikiDoor(t, http.StatusOK, wikiSearchReply)
	mcp := wikiMCP(t, srv.URL)
	oneID := []interface{}{"e1"}
	tooMany := []interface{}{"e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8", "e9", "e10", "e11"}
	tooManyOps := []interface{}{}
	for i := 0; i < wikiOpsPerTurn+1; i++ {
		tooManyOps = append(tooManyOps, map[string]interface{}{"op": "add"})
	}
	cases := []struct {
		tool string
		args map[string]interface{}
		says string
	}{
		{"wiki_search", map[string]interface{}{}, "query is required"},
		{"wiki_search", map[string]interface{}{"query": "x", "kinds": []interface{}{"assumption"}}, "kinds[0] must be one of"},
		{"wiki_search", map[string]interface{}{"query": "x", "limit": float64(50)}, "limit must be an integer from 1 to 10"},
		{"wiki_search", map[string]interface{}{"query": "x", "limit": "many"}, "limit must be an integer from 1 to 10"},
		{"wiki_get", map[string]interface{}{}, "ids is required"},
		{"wiki_get", map[string]interface{}{"ids": tooMany}, "at most 10"},
		{"wiki_get", map[string]interface{}{"ids": []interface{}{"../sessions"}}, "single safe path segment"},
		{"wiki_get", map[string]interface{}{"ids": oneID, "include": []interface{}{"none", "history"}}, "cannot be combined"},
		{"wiki_get", map[string]interface{}{"ids": oneID, "include": []interface{}{"everything"}}, "include must name"},
		{"wiki_note", map[string]interface{}{}, "text is required"},
		{"wiki_note", map[string]interface{}{"text": "   "}, "text is required"},
		{"wiki_note", map[string]interface{}{"text": strings.Repeat("字", wikiNoteTextMaxChars+1)}, "at most 2000"},
		{"wiki_note", map[string]interface{}{"text": "x", "paths": []interface{}{"a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"}}, "at most 10"},
		{"wiki_propose", map[string]interface{}{}, "ops is required"},
		{"wiki_propose", map[string]interface{}{"ops": []interface{}{map[string]interface{}{"op": "delete", "entryId": "e1"}}, "rationale": "r", "idempotencyKey": "k"}, "ops[0].op must be one of"},
		{"wiki_propose", map[string]interface{}{"ops": []interface{}{"add"}, "rationale": "r", "idempotencyKey": "k"}, "ops[0] must be an object"},
		{"wiki_propose", map[string]interface{}{"ops": tooManyOps, "rationale": "r", "idempotencyKey": "k"}, "at most 5"},
		{"wiki_propose", map[string]interface{}{"ops": []interface{}{map[string]interface{}{"op": "add"}}, "idempotencyKey": "k"}, "rationale is required"},
		{"wiki_propose", map[string]interface{}{"ops": []interface{}{map[string]interface{}{"op": "add"}}, "rationale": "r"}, "idempotencyKey is required"},
		{"wiki_propose", map[string]interface{}{"ops": "ops.json", "rationale": "r", "idempotencyKey": "k"}, "ops must be a JSON array"},
	}
	for _, tc := range cases {
		result := mcp.callTool(tc.tool, tc.args)
		text := wikiToolText(t, result)
		if result["isError"] != true || !strings.Contains(text, tc.says) {
			t.Errorf("%s(%v) = %q (isError %v), want a refusal saying %q", tc.tool, tc.args, text, result["isError"], tc.says)
		}
	}
	if len(*requests) != 0 {
		t.Fatalf("a refused request reached the server: %#v", *requests)
	}
}

// ── What the caller is told ─────────────────────────────────────────────────────────────────────

func TestWikiProposeReportsAProposalNotASavedEntry(t *testing.T) {
	pending := `{"changesetId":"cs-1","replayed":false,"ops":[` +
		`{"seq":0,"status":"pending","opId":"o1","entryId":"e1","similar":[{"id":"e9","kind":"pitfall","title":"The same trap","status":"active","trust":"confirmed","score":0.4}]},` +
		`{"seq":1,"status":"applied","opId":"o2","entryId":"e2","revision":2}]}`
	srv, _ := wikiDoor(t, http.StatusOK, pending)
	args := map[string]interface{}{
		"ops": []interface{}{
			map[string]interface{}{"op": "add"},
			map[string]interface{}{"op": "reinforce", "entryId": "e2"},
		},
		"rationale":      "learned it fixing T5",
		"idempotencyKey": "t5-1",
	}
	result := wikiMCP(t, srv.URL).callTool("wiki_propose", args)
	if result["isError"] == true {
		t.Fatalf("wiki_propose failed: %s", wikiToolText(t, result))
	}
	text := wikiToolText(t, result)
	for _, phrase := range []string{
		"What is pending is a proposal for the owner's review",
		"It is not saved",
		"never as a saved entry",
		"What is applied is live now, and other sessions of this space can find it",
		"op 0 add: pending",
		"op 1 reinforce: applied (now revision 2)",
		"similar: e9 The same trap",
	} {
		if !strings.Contains(text, phrase) {
			t.Errorf("the answer does not say %q:\n%s", phrase, text)
		}
	}
	structured, _ := result["structuredContent"].(wikiProposeAnswer)
	if structured.ChangesetID != "cs-1" || len(structured.Ops) != 2 {
		t.Errorf("structuredContent = %#v, want the server's own answer", result["structuredContent"])
	}

	// Everything applied, as in a Tiered space: it is live, and the answer does not call it unsaved.
	allApplied := `{"changesetId":"cs-2","replayed":false,"ops":[{"seq":0,"status":"applied","opId":"o3","entryId":"e3","revision":1}]}`
	srv, _ = wikiDoor(t, http.StatusOK, allApplied)
	text = wikiToolText(t, wikiMCP(t, srv.URL).callTool("wiki_propose", map[string]interface{}{
		"ops":            []interface{}{map[string]interface{}{"op": "add"}},
		"rationale":      "learned it fixing T5",
		"idempotencyKey": "t5-applied",
	}))
	if !strings.Contains(text, "What is applied is live now") || !strings.Contains(text, "op 0 add: applied (now revision 1)") {
		t.Errorf("an applied op is not reported as live:\n%s", text)
	}
	for _, phrase := range []string{"not saved", "never as a saved entry", "owner's review", "no other session reads it"} {
		if strings.Contains(text, phrase) {
			t.Errorf("an answer whose every op applied says %q:\n%s", phrase, text)
		}
	}

	// A dry run records nothing, and says so before it says anything else — a model that reports
	// the per-op statuses of a dry run as if they had happened is the failure this copy prevents.
	dry := `{"changesetId":null,"replayed":false,"ops":[{"seq":0,"status":"applied","opId":null,"entryId":null,"revision":null}]}`
	srv, _ = wikiDoor(t, http.StatusOK, dry)
	dryArgs := map[string]interface{}{
		"ops":            []interface{}{map[string]interface{}{"op": "add"}},
		"rationale":      "learned it fixing T5",
		"idempotencyKey": "t5-2",
		"dryRun":         true,
	}
	text = wikiToolText(t, wikiMCP(t, srv.URL).callTool("wiki_propose", dryArgs))
	if !strings.HasPrefix(text, "Dry run: every op was checked, and NOTHING was recorded") {
		t.Errorf("a dry run does not lead with the fact that nothing was recorded:\n%s", text)
	}

	// A replayed key is not a second proposal, and the answer says which it is.
	replayed := `{"changesetId":"cs-1","replayed":true,"ops":[{"seq":0,"status":"pending","opId":"o1","entryId":"e1"}]}`
	srv, _ = wikiDoor(t, http.StatusOK, replayed)
	text = wikiToolText(t, wikiMCP(t, srv.URL).callTool("wiki_propose", args))
	if !strings.Contains(text, "already recorded under this idempotencyKey") {
		t.Errorf("a replayed answer does not say it is the recorded one:\n%s", text)
	}
}

// A batch none of whose ops was recorded answers with the first refusal's status AND every op's
// outcome in the body. That body is the answer — the per-op reasons, the current revision of a
// conflict — and reading the 4xx as a failed call throws away the only thing worth reading.
func TestWikiProposeReadsARefusedBatchAsAnAnswer(t *testing.T) {
	refused := `{"changesetId":null,"replayed":false,"ops":[` +
		`{"seq":0,"status":"refused","reasons":[{"code":"WIKI_SOURCE_UNRESOLVED","message":"the turn it cites is not yours"}]},` +
		`{"seq":1,"status":"conflict","entryId":"e2","baseRevision":3,"currentRevision":5,"current":{"title":"now"},"diff":"- old\n+ now"}]}`
	srv, _ := wikiDoor(t, http.StatusUnprocessableEntity, refused)
	result := wikiMCP(t, srv.URL).callTool("wiki_propose", map[string]interface{}{
		"ops": []interface{}{
			map[string]interface{}{"op": "reinforce", "entryId": "e1"},
			map[string]interface{}{"op": "amend", "entryId": "e2", "baseRevision": float64(3)},
		},
		"rationale":      "r",
		"idempotencyKey": "k",
	})
	if result["isError"] == true {
		t.Fatalf("a refused batch came back as a failed call, losing the per-op answer: %s", wikiToolText(t, result))
	}
	text := wikiToolText(t, result)
	for _, phrase := range []string{
		"Nothing was recorded: every op was refused",
		"op 0 reinforce: refused WIKI_SOURCE_UNRESOLVED: the turn it cites is not yours",
		"op 1 amend: conflict",
		"written against revision 3, which is now 5",
		"wiki_get",
	} {
		if !strings.Contains(text, phrase) {
			t.Errorf("the answer does not say %q:\n%s", phrase, text)
		}
	}

	// A refusal with no ops in it is not an answer: the wiki is off, this session is excluded from
	// knowledge work, or the space is not bound, and the caller has to be told which.
	excluded := `{"code":"WIKI_SESSION_EXCLUDED","message":"this session verifies work, and knowledge is not evidence"}`
	srv, _ = wikiDoor(t, http.StatusForbidden, excluded)
	result = wikiMCP(t, srv.URL).callTool("wiki_propose", map[string]interface{}{
		"ops":            []interface{}{map[string]interface{}{"op": "add"}},
		"rationale":      "r",
		"idempotencyKey": "k",
	})
	if result["isError"] != true || !strings.Contains(wikiToolText(t, result), "knowledge is not evidence") {
		t.Errorf("a request-level refusal was not carried to the caller: %v %s", result["isError"], wikiToolText(t, result))
	}
}

// A refusal names the field it is about: errors[] is where a WIKI_SCHEMA says which op's which
// source is wrong, and the answer an agent reads carries it. A dry run is refused with the status the
// request would be, and that is an answer too.
func TestWikiProposeNamesTheSourceARefusalIsAbout(t *testing.T) {
	refused := `{"changesetId":null,"replayed":false,"dryRun":true,"ops":[{"seq":0,"status":"refused","reasons":[` +
		`{"code":"WIKI_SCHEMA","message":"the op does not have the shape this contract gives it","errors":[` +
		`{"path":"ops[0].sources[1].ref","message":"names no task: a task source's ref is the task's id (an id is the UUID, or the short public id Orbit shows)"}]}]}],` +
		`"breaker":{"scope":"changeset","activeAtStart":0,"changed":0,"remaining":null}}`
	srv, _ := wikiDoor(t, http.StatusBadRequest, refused)
	result := wikiMCP(t, srv.URL).callTool("wiki_propose", map[string]interface{}{
		"ops":            []interface{}{map[string]interface{}{"op": "add"}},
		"rationale":      "r",
		"idempotencyKey": "k",
		"dryRun":         true,
	})
	if result["isError"] == true {
		t.Fatalf("a refused dry run came back as a failed call, losing the per-op answer: %s", wikiToolText(t, result))
	}
	text := wikiToolText(t, result)
	for _, phrase := range []string{
		"Dry run: every op was checked, and NOTHING was recorded",
		"op 0 add: refused WIKI_SCHEMA: the op does not have the shape this contract gives it; " +
			"ops[0].sources[1].ref names no task: a task source's ref is the task's id",
	} {
		if !strings.Contains(text, phrase) {
			t.Errorf("the answer does not say %q:\n%s", phrase, text)
		}
	}
}

// What a source's ref is, said where a source is filled in — the tool's schema and `orbit wiki
// propose --help` — for every kind the contract lists (contract `sourceInput.refs`). A tool_use_id
// where a row's id goes was a 500; telling the caller first is cheaper than refusing it.
func TestWikiProposeSaysWhatEachSourceKindTakesAsItsRef(t *testing.T) {
	input, _ := wikiContract(t)["sourceInput"].(map[string]interface{})
	refs, _ := input["refs"].(map[string]interface{})
	kinds, _ := wikiContract(t)["sourceKinds"].(map[string]interface{})
	if len(refs) == 0 || len(refs) != len(kinds) {
		t.Fatalf("the contract's sourceInput.refs (%d) does not say what each of its %d source kinds takes", len(refs), len(kinds))
	}
	schema, _ := wikiDescriptor(t, "wiki_propose")["inputSchema"].(map[string]interface{})
	ops, _ := schema["properties"].(map[string]interface{})["ops"].(map[string]interface{})
	item, _ := ops["items"].(map[string]interface{})
	sources, _ := item["properties"].(map[string]interface{})["sources"].(map[string]interface{})
	described, _ := sources["description"].(string)
	doors := map[string]string{"the wiki_propose sources schema": described, "orbit wiki propose --help": wikiActionHelp["propose"]}
	for door, text := range doors {
		for kind := range refs {
			// A whole word: task is not said by task_comment.
			if !regexp.MustCompile(`\b` + regexp.QuoteMeta(kind) + `\b`).MatchString(text) {
				t.Errorf("%s does not say what a %s source's ref is", door, kind)
			}
		}
		for _, phrase := range []string{
			"the short id Orbit shows",
			"the tool_use_id its engine gave the call (toolu_…",
			"this session's own call first",
			"the one session of the owner's that made it",
			"full sha",
			"cannot be cited yet",
			"A ref that names nothing is refused, naming the source as ops[i].sources[j].ref",
		} {
			if !strings.Contains(strings.Join(strings.Fields(text), " "), phrase) {
				t.Errorf("%s does not say %q", door, phrase)
			}
		}
	}
	if !strings.Contains(described, `{kind:"turn",session:"self"}`) || !strings.Contains(wikiActionHelp["propose"], `{"kind":"turn","session":"self"}`) {
		t.Errorf("a turn of this session is not shown as session self on both doors")
	}
	// The kinds whose ref is only ever a row's id are the ones both doors say take the record's id.
	rowIDKinds, _ := input["rowIdKinds"].([]interface{})
	said := regexp.MustCompile(`ref by kind: ([a-z_, ]+?) take the record's id`).FindStringSubmatch(described)
	if len(said) != 2 {
		t.Fatalf("the sources schema does not list the kinds that take a record's id: %q", described)
	}
	listed := strings.FieldsFunc(strings.ReplaceAll(said[1], " and ", ","), func(r rune) bool { return r == ',' || r == ' ' })
	want := []string{}
	for _, kind := range rowIDKinds {
		if kind != "owner_decision" {
			want = append(want, kind.(string))
		}
	}
	sortedListed, sortedWant := append([]string{}, listed...), append([]string{}, want...)
	sort.Strings(sortedListed)
	sort.Strings(sortedWant)
	if !reflect.DeepEqual(sortedListed, sortedWant) {
		t.Errorf("the schema says %v take the record's id, and the contract's rowIdKinds (bar owner_decision, said on its own) are %v", listed, want)
	}
}

// One id that cannot be read is an answer among several, and it says what the server said.
func TestWikiGetReportsIdsItCouldNotRead(t *testing.T) {
	missing := `{"message":"no such wiki entry","error":"Not Found","statusCode":404}`
	var calls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("content-type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/e2") {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(missing))
			return
		}
		_, _ = w.Write([]byte(`{"id":"e1","kind":"pitfall","anchors":[]}`))
	}))
	defer srv.Close()
	result := wikiMCP(t, srv.URL).callTool("wiki_get", map[string]interface{}{"ids": []interface{}{"e1", "e2"}})
	if result["isError"] == true {
		t.Fatalf("one unreadable id failed the whole call: %s", wikiToolText(t, result))
	}
	text := wikiToolText(t, result)
	if !strings.Contains(text, "1 entry read; 1 id could not be") || !strings.Contains(text, "no such wiki entry") {
		t.Errorf("the answer does not report the id it could not read:\n%s", text)
	}
	answer, _ := result["structuredContent"].(wikiGetAnswer)
	if len(answer.Entries) != 1 || len(answer.Errors) != 1 || answer.Errors[0].ID != "e2" {
		t.Errorf("structuredContent = %#v, want one entry and one error", result["structuredContent"])
	}
}

// The search result is a list an agent reads, with what each entry is and where it came from.
func TestWikiSearchAnswersWithEntriesAndTheirMatch(t *testing.T) {
	srv, _ := wikiDoor(t, http.StatusOK, wikiSearchReply)
	text := wikiToolText(t, wikiMCP(t, srv.URL).callTool("wiki_search", map[string]interface{}{"query": "trgm index"}))
	for _, phrase := range []string{
		"1 entry for \"trgm index\"",
		"keyword and path recall; semantic search is off",
		"34UuAT2stjMI2hEFUKr9X",
		"pg_trgm over ILIKE",
		"confirmed",
		"anchor verified",
		"matched: keyword",
		"recorded 2026-10-03 11:39Z",
		"wiki_get",
		"orbit-wiki:<id>",
	} {
		if !strings.Contains(text, phrase) {
			t.Errorf("the search answer does not say %q:\n%s", phrase, text)
		}
	}

	// Nothing matched is an answer too, and it does not send the caller off to propose noise.
	srv, _ = wikiDoor(t, http.StatusOK, `{"q":"nothing like it","semantic":false,"hits":[]}`)
	text = wikiToolText(t, wikiMCP(t, srv.URL).callTool("wiki_search", map[string]interface{}{"query": "nothing like it"}))
	if !strings.Contains(text, "No entry in this space matches") || !strings.Contains(text, "nothing was changed by this call") {
		t.Errorf("an empty search does not say what it means:\n%s", text)
	}
}

// Every field of a search hit is declared in the outputSchema: the answer is what the schema says it
// is, or an engine validating structuredContent rejects the call.
func TestWikiSearchStructuredContentMatchesItsSchema(t *testing.T) {
	schema := wikiDescriptor(t, "wiki_search")["outputSchema"].(map[string]interface{})
	props, _ := schema["properties"].(map[string]interface{})
	hits := props["hits"].(map[string]interface{})
	item := hits["items"].(map[string]interface{})
	hitProps, _ := item["properties"].(map[string]interface{})
	var answer wikiSearchAnswer
	if err := json.Unmarshal([]byte(wikiSearchReply), &answer); err != nil {
		t.Fatal(err)
	}
	if len(answer.Hits) == 0 {
		t.Fatal("the fixture lost its hits")
	}
	raw, _ := json.Marshal(answer.Hits[0])
	var decoded map[string]interface{}
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	for field := range decoded {
		if _, declared := hitProps[field]; !declared {
			t.Errorf("a hit carries %q, which the outputSchema does not declare: an engine validating it refuses the call", field)
		}
	}
	if _, ok := props["hits"]; !ok {
		t.Error("the search outputSchema does not declare hits")
	}

	// And the answer the tool actually builds conforms: the one field an engine checks first is
	// that structuredContent is an object.
	srv, _ := wikiDoor(t, http.StatusOK, wikiSearchReply)
	result := wikiMCP(t, srv.URL).callTool("wiki_search", map[string]interface{}{"query": "trgm index"})
	structured, ok := result["structuredContent"].(wikiSearchAnswer)
	if !ok {
		t.Fatalf("structuredContent = %#v, want a search answer", result["structuredContent"])
	}
	if len(structured.Hits) != 1 || structured.Hits[0].Kind != "decision" || structured.Hits[0].Match[0] != "keyword" {
		t.Errorf("structuredContent lost the answer: %#v", structured)
	}
}

// How old each entry is reaches the agent both ways (contract `agentSurface.toolSpecs.wiki_search.age`):
// in structuredContent as the server wrote it, and in the text on the line under its hit. A check not
// made yet, and a server that predates the fields, leave them out rather than claim an empty time.
func TestWikiSearchSaysHowOldEachEntryIs(t *testing.T) {
	search := func(reply string) (wikiSearchHit, map[string]interface{}, string) {
		t.Helper()
		srv, _ := wikiDoor(t, http.StatusOK, reply)
		result := wikiMCP(t, srv.URL).callTool("wiki_search", map[string]interface{}{"query": "x"})
		structured, ok := result["structuredContent"].(wikiSearchAnswer)
		if !ok || len(structured.Hits) != 1 {
			t.Fatalf("structuredContent = %#v, want one hit", result["structuredContent"])
		}
		// What the engine is sent: the struct serialized.
		raw, _ := json.Marshal(structured.Hits[0])
		var sent map[string]interface{}
		if err := json.Unmarshal(raw, &sent); err != nil {
			t.Fatal(err)
		}
		return structured.Hits[0], sent, wikiToolText(t, result)
	}

	hit, sent, text := search(wikiSearchReply)
	for field, want := range map[string]string{
		"recordedAt":       "2026-10-03T11:39:54.768Z",
		"changedAt":        "2026-10-05T08:00:12.001Z",
		"anchorCheckedRef": "7de4f86bcf1c01d2fcff6d154a039e5c54961df8",
		"anchorCheckedAt":  "2026-10-10T06:46:16.532Z",
	} {
		if sent[field] != want {
			t.Errorf("structuredContent says %s is %v, the server said %q: %#v", field, sent[field], want, hit)
		}
	}
	line := "    recorded 2026-10-03 11:39Z · current revision 2026-10-05 08:00Z · " +
		"anchors last checked at 7de4f86bcf1c on 2026-10-10 06:46Z\n"
	if !strings.Contains(text, "matched: keyword\n"+line) {
		t.Errorf("the text does not say how old the entry is, under its hit:\n%s", text)
	}

	// No check yet: the server's nulls are left out, and the text says nothing of a check — the hit's own
	// "anchor unchecked" already does.
	_, sent, text = search(`{"q":"x","semantic":false,"hits":[{"id":"e1","kind":"pitfall","title":"t","summary":"s",` +
		`"trust":"auto","anchorState":"unchecked","match":["path"],"score":0.016393,"recordedAt":"2026-11-05T00:51:02.000Z",` +
		`"changedAt":"2026-11-05T07:14:40.250Z","anchorCheckedRef":null,"anchorCheckedAt":null}]}`)
	for _, field := range []string{"anchorCheckedRef", "anchorCheckedAt"} {
		if value, present := sent[field]; present {
			t.Errorf("a check not made yet is sent as %s=%#v rather than left out", field, value)
		}
	}
	if !strings.Contains(text, "anchor unchecked") || !strings.Contains(text, "    recorded 2026-11-05 00:51Z · current revision 2026-11-05 07:14Z\n") {
		t.Errorf("an unchecked entry's age is not what the server said:\n%s", text)
	}

	// A server that predates the fields: nothing is made up, in either half.
	_, sent, text = search(`{"q":"x","semantic":false,"hits":[{"id":"e1","kind":"pitfall","title":"t","summary":"s",` +
		`"trust":"auto","anchorState":"verified","match":["keyword"],"score":0.016393}]}`)
	for _, field := range []string{"recordedAt", "changedAt", "anchorCheckedRef", "anchorCheckedAt"} {
		if value, present := sent[field]; present {
			t.Errorf("an older server's hit is sent with %s=%#v it never had", field, value)
		}
	}
	if strings.Contains(text, "recorded") || strings.Contains(text, "checked at") {
		t.Errorf("an older server's hit is given an age it never had:\n%s", text)
	}

	// A time or a ref that is not one is shown as it came.
	if got := describeWikiHitAge(wikiSearchHit{RecordedAt: "yesterday", AnchorCheckedRef: "origin/main"}); got != "recorded yesterday · anchors last checked at origin/main" {
		t.Errorf("describeWikiHitAge = %q", got)
	}
}

// ── Doors, versions and the switch ──────────────────────────────────────────────────────────────

func TestWikiToolsActOnlyForTheSessionTheyRunIn(t *testing.T) {
	unreachable := NewTransport("http://127.0.0.1:1", "runner-token")
	outside := &mcpServer{t: unreachable}
	for name := range wikiToolNames {
		result := outside.callTool(name, map[string]interface{}{"query": "x", "ids": []interface{}{"e1"}, "ops": []interface{}{map[string]interface{}{"op": "add"}}})
		if result["isError"] != true || !strings.Contains(wikiToolText(t, result), "session") {
			t.Errorf("%s ran with no session to act for: %s", name, wikiToolText(t, result))
		}
	}
	// Offered to every agent, unlike the session_* tools: reading what your own workspace shares and
	// proposing what you learned is not a power over anybody else's session.
	for name := range wikiToolNames {
		if !hasMCPTool(toolDescriptors(false, false), name) {
			t.Errorf("%s is withheld from an agent with no orchestration grant", name)
		}
	}
}

func TestWikiToolsSayPlainlyWhenTheServerHasNoWikiDoor(t *testing.T) {
	missingRoute := `{"message":"Cannot GET /api/runner/wiki/search","error":"Not Found","statusCode":404}`
	srv, _ := wikiDoor(t, http.StatusNotFound, missingRoute)
	text := wikiToolText(t, wikiMCP(t, srv.URL).callTool("wiki_search", map[string]interface{}{"query": "x"}))
	for _, phrase := range []string{"no wiki door", "Upgrade the Orbit server", "404 for /api/runner/wiki"} {
		if !strings.Contains(text, phrase) {
			t.Errorf("an older server's 404 does not say %q: %s", phrase, text)
		}
	}

	// The read door's own 404 is not a missing door: an id that names nothing this session may read
	// is an answer about that id.
	missingEntry := `{"message":"no such wiki entry","error":"Not Found","statusCode":404}`
	srv, _ = wikiDoor(t, http.StatusNotFound, missingEntry)
	text = wikiToolText(t, wikiMCP(t, srv.URL).callTool("wiki_get", map[string]interface{}{"ids": []interface{}{"e1"}}))
	if strings.Contains(text, "no wiki door") || !strings.Contains(text, "no such wiki entry") {
		t.Errorf("an entry this session cannot read reads as a missing door: %s", text)
	}

	// And a server that HAS the door and has the wiki switched off says so, rather than sending the
	// caller to upgrade the server it is already talking to.
	disabled := `{"code":"WIKI_DISABLED","message":"the wiki is off for this account"}`
	srv, _ = wikiDoor(t, http.StatusNotFound, disabled)
	text = wikiToolText(t, wikiMCP(t, srv.URL).callTool("wiki_search", map[string]interface{}{"query": "x"}))
	if strings.Contains(text, "no wiki door") || !strings.Contains(text, wikiDisabledCode) || !strings.Contains(text, "switch") {
		t.Errorf("a wiki that is off reads as a missing door: %s", text)
	}
}

// The rollout switch: a session spawned with ORBIT_WIKI=off has no wiki tools at all — not a tool
// that fails, but no tool — and `orbit capabilities` does not offer the commands either. Same shape
// as ORBIT_WATCHES (watch_rollout.go), because a session that cannot read the wiki must not be told
// to.
func TestWikiIsOffWhenTheFlagSaysSo(t *testing.T) {
	t.Setenv(envWiki, "off")
	if wikiEnabledFromEnv() {
		t.Fatal("ORBIT_WIKI=off reads as on")
	}
	srv, requests := wikiDoor(t, http.StatusOK, wikiSearchReply)
	off := wikiMCP(t, srv.URL)
	off.wikiOff = true
	for name := range wikiToolNames {
		result := off.callTool(name, map[string]interface{}{"query": "x", "ids": []interface{}{"e1"}, "ops": []interface{}{map[string]interface{}{"op": "add"}}})
		if result["isError"] != true || !strings.Contains(wikiToolText(t, result), "ORBIT_WIKI=off") {
			t.Errorf("%s with the wiki off = %s, want the refusal that names ORBIT_WIKI=off", name, wikiToolText(t, result))
		}
	}
	if len(*requests) != 0 {
		t.Fatalf("a call with the wiki off reached the server: %#v", *requests)
	}
	// Removed rather than refused: an agent that can see the tool asks for it, and a model told to
	// use what it learned has no way to know the refusal means "not here" rather than "not now".
	stripped := withoutWikiTools(toolDescriptors(false, true))
	for name := range wikiToolNames {
		if hasMCPTool(stripped, name) {
			t.Errorf("%s is still offered with the wiki off", name)
		}
	}
	for _, kept := range []string{"task_list", "watch_create", "project_get"} {
		if !hasMCPTool(stripped, kept) {
			t.Errorf("turning the wiki off dropped %s along with it", kept)
		}
	}

	// The capability document and the commands themselves, for the CLI half.
	t.Setenv("ORBIT_HOME", t.TempDir())
	t.Setenv("ORBIT_SESSION_ID", "caller-session")
	document := buildCLICapabilities("/usr/local/bin/orbit")
	if ids := capabilityIDs(document); contains(ids, "wiki_search") {
		t.Errorf("capabilities offer wiki_search with the wiki off: %v", ids)
	}
	t.Setenv(envWiki, "on")
	document = buildCLICapabilities("/usr/local/bin/orbit")
	for name := range wikiToolNames {
		if !contains(capabilityIDs(document), name) {
			t.Errorf("capabilities with the wiki on do not offer %s: %v", name, capabilityIDs(document))
		}
	}
}

func capabilityIDs(document cliCapabilitiesDocument) []string {
	ids := make([]string, 0, len(document.Capabilities))
	for _, capability := range document.Capabilities {
		ids = append(ids, capability.ID)
	}
	return ids
}

func TestWikiCommandsNeedASessionAndTheSwitch(t *testing.T) {
	var out strings.Builder
	t.Setenv(envWiki, "on")
	t.Setenv("ORBIT_SESSION_ID", "")
	err := cmdWikiCLI([]string{"search", "anything"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "ORBIT_SESSION_ID") {
		t.Errorf("orbit wiki search outside a session = %v, want the refusal that names ORBIT_SESSION_ID", err)
	}
	t.Setenv("ORBIT_SESSION_ID", "caller-session")
	t.Setenv(envWiki, "off")
	for _, command := range [][]string{{"search", "anything"}, {"get", "e1"}, {"propose", "--ops", "[]"}, {"verify", "--space", "s1"},
		{"import", "--from", "x", "--space", "s1"}} {
		err := cmdWikiCLI(command, strings.NewReader(""), &out)
		if err == nil || !strings.Contains(err.Error(), "ORBIT_WIKI=off") {
			t.Errorf("orbit wiki %s with the wiki off = %v, want the refusal that names ORBIT_WIKI=off", command[0], err)
		}
	}
	// The family's own help is reachable, which is what makes the per-action text worth writing:
	// a family missing from leafHelpFamilies still compiles and answers --help with the overview.
	if !ownsLeafHelp("wiki") || helpFor("wiki") != wikiHelp {
		t.Error("`orbit wiki --help` does not reach the family's own help")
	}
	if _, ok := cmdHelp["wiki"]; !ok || !strings.Contains(usage, "orbit wiki") {
		t.Error("`orbit` and `orbit help` do not list the wiki family")
	}
	for _, action := range []string{"search", "get", "propose", "verify", "import"} {
		var text strings.Builder
		if err := cmdWikiCLI([]string{action, "--help"}, strings.NewReader(""), &text); err != nil {
			t.Fatalf("orbit wiki %s --help: %v", action, err)
		}
		if text.String() != wikiActionHelp[action] {
			t.Errorf("orbit wiki %s --help does not print its own help", action)
		}
	}
}

// ── The CLI's half of the same arguments ────────────────────────────────────────────────────────

// The CLI runs the same tool as MCP, against a real door and a real runner config: the wiring is
// what this catches — a verb that reaches the tool under the wrong name answers "unknown wiki tool",
// and nothing about the shared runWikiTool would say so.
func TestWikiCLIRunsTheSameToolAsMCP(t *testing.T) {
	srv, requests := wikiDoor(t, http.StatusOK, wikiSearchReply)
	home := t.TempDir()
	// The credential is only read from storage an agent cannot read: the command refuses an
	// ORBIT_HOME anybody else could look into, so the fixture has to be private too.
	if err := os.Chmod(home, 0o700); err != nil {
		t.Fatal(err)
	}
	config := `{"serverUrl":` + strconv.Quote(srv.URL) + `,"runnerId":"r1","runnerToken":"runner-token","name":"test"}`
	if err := os.WriteFile(filepath.Join(home, "config.json"), []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ORBIT_HOME", home)
	t.Setenv("ORBIT_SESSION_ID", "caller-session")
	t.Setenv(envWiki, "on")

	var out strings.Builder
	if err := cmdWikiCLI([]string{"search", "trgm index", "--kind", "decision", "--limit", "2"}, strings.NewReader(""), &out); err != nil {
		t.Fatalf("orbit wiki search: %v", err)
	}
	if !strings.Contains(out.String(), "pg_trgm over ILIKE") {
		t.Errorf("the command did not print the answer: %q", out.String())
	}
	if len(*requests) != 1 || (*requests)[0].uri != "/api/runner/wiki/search?kind=decision&limit=2&q=trgm+index" {
		t.Fatalf("requests = %#v, want one search from the flags", *requests)
	}

	// get, whose ids come off the same line the query does.
	if err := cmdWikiCLI([]string{"get", "e1,e2", "--include", "history"}, strings.NewReader(""), &out); err != nil {
		t.Fatalf("orbit wiki get: %v", err)
	}
	if len(*requests) != 3 || (*requests)[1].uri != "/api/runner/wiki/entries/e1?include=all" || (*requests)[2].uri != "/api/runner/wiki/entries/e2?include=all" {
		t.Fatalf("requests = %#v, want one read per id with the history", *requests)
	}

	// --json prints the structured answer alone, which is what a script reads.
	var jsonOut strings.Builder
	if err := cmdWikiCLI([]string{"search", "trgm index", "--json"}, strings.NewReader(""), &jsonOut); err != nil {
		t.Fatalf("orbit wiki search --json: %v", err)
	}
	var decoded wikiSearchAnswer
	if err := json.Unmarshal([]byte(jsonOut.String()), &decoded); err != nil {
		t.Fatalf("--json printed something that is not the answer: %v (%q)", err, jsonOut.String())
	}
	if len(decoded.Hits) != 1 || decoded.Hits[0].ID == "" {
		t.Errorf("the structured answer lost its hits: %#v", decoded)
	}
	// With how old each entry is, under the contract's names: --json is the MCP door's struct serialized.
	var printed struct {
		Hits []map[string]interface{} `json:"hits"`
	}
	if err := json.Unmarshal([]byte(jsonOut.String()), &printed); err != nil || len(printed.Hits) != 1 {
		t.Fatalf("--json printed %q (%v)", jsonOut.String(), err)
	}
	for field, want := range map[string]string{
		"recordedAt":       "2026-10-03T11:39:54.768Z",
		"changedAt":        "2026-10-05T08:00:12.001Z",
		"anchorCheckedRef": "7de4f86bcf1c01d2fcff6d154a039e5c54961df8",
		"anchorCheckedAt":  "2026-10-10T06:46:16.532Z",
	} {
		if printed.Hits[0][field] != want {
			t.Errorf("orbit wiki search --json prints %s as %v, the server said %q", field, printed.Hits[0][field], want)
		}
	}

	// And a proposal goes the same way, with the answer the batch came back with.
	proposal := `{"changesetId":null,"replayed":false,"ops":[{"seq":0,"status":"pending","opId":null,"entryId":null}]}`
	srv.Close()
	srv, requests = wikiDoor(t, http.StatusOK, proposal)
	// The door moved, so the config the command reads has to move with it.
	if err := os.WriteFile(filepath.Join(home, "config.json"),
		[]byte(`{"serverUrl":`+strconv.Quote(srv.URL)+`,"runnerId":"r1","runnerToken":"runner-token","name":"test"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	ops := `[{"op":"add","entry":{"kind":"pitfall","title":"t","summary":"s","fields":{"trigger":{"paths":["a"]}}}}]`
	err := cmdWikiCLI([]string{"propose", "--ops", ops, "--rationale", "why", "--idempotency-key", "k1", "--dry-run"},
		strings.NewReader(""), &out)
	if err != nil {
		t.Fatalf("orbit wiki propose: %v", err)
	}
	if !strings.Contains(out.String(), "Dry run") || !strings.Contains(out.String(), "op 0 add: pending") {
		t.Errorf("the proposal answer was not reported: %q", out.String())
	}
	if len(*requests) != 1 || (*requests)[0].method != http.MethodPost || (*requests)[0].uri != "/api/runner/wiki/changesets" {
		t.Fatalf("requests = %#v, want one POST to the changeset door", *requests)
	}
	if (*requests)[0].body["dryRun"] != true || (*requests)[0].body["rationale"] != "why" {
		t.Errorf("the flags did not reach the body: %#v", (*requests)[0].body)
	}
}

// The CLI and the MCP tool read the same argument map through the same runWikiTool, so what is left
// to drift is the translation: flags into that map. It is asserted here rather than trusted.
func TestWikiCLIFlagsBecomeTheToolArguments(t *testing.T) {
	search, err := wikiSearchToolArgs([]string{"trgm", "index"}, stringList{"decision"}, "search", stringList{"src/wiki"}, 3, true, true)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]interface{}{
		"query":             "trgm index",
		"kinds":             []string{"decision"},
		"topic":             "search",
		"paths":             []string{"src/wiki"},
		"limit":             float64(3),
		"includeChallenged": true,
	}
	if !reflect.DeepEqual(search, want) {
		t.Errorf("search flags = %#v\nwant %#v", search, want)
	}
	// A path with no words is a query of its own — the path leg is the one that answers it — and
	// neither is nothing at all.
	if _, err := wikiSearchToolArgs(nil, nil, "", stringList{"src/runner-go"}, 0, false, false); err != nil {
		t.Errorf("a path-only search was refused: %v", err)
	}
	if _, err := wikiSearchToolArgs(nil, nil, "", nil, 0, false, false); err == nil {
		t.Error("a search with no query and no path was accepted")
	}
	if _, err := wikiSearchToolArgs([]string{"x"}, nil, "", nil, 0, true, false); err == nil || !strings.Contains(err.Error(), "--limit must be a whole number from 1 to 10") {
		t.Errorf("--limit 0 was accepted: %v", err)
	}

	get, err := wikiGetToolArgs([]string{"e1,e2", "e3"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(get, map[string]interface{}{"ids": []string{"e1", "e2", "e3"}}) {
		t.Errorf("get flags = %#v", get)
	}
	if _, err := wikiGetToolArgs(nil, nil); err == nil {
		t.Error("orbit wiki get with no ids was accepted")
	}
	if got, err := wikiGetToolArgs([]string{"e1"}, stringList{"history"}); err != nil || !reflect.DeepEqual(got["include"], []string{"history"}) {
		t.Errorf("--include did not reach the tool arguments: %#v %v", got, err)
	}

	// propose: the ops as an array, or as the whole body a file written for this command holds.
	// The flag set is registered and parsed the way the command does it — --ops marks itself set by
	// being parsed, not by being passed — so a command that read a flag nobody typed would show here.
	propose := func(argv []string, ops, rationale, key string) (map[string]interface{}, error) {
		fs := newCLIFlagSet("orbit wiki propose")
		fs.String("ops", "", "")
		fs.String("ops-file", "", "")
		fs.String("rationale", "", "")
		fs.String("rationale-file", "", "")
		fs.String("idempotency-key", "", "")
		fs.Bool("dry-run", false, "")
		if err := fs.Parse(argv); err != nil {
			t.Fatal(err)
		}
		return wikiProposeToolArgs(strings.NewReader(""), fs, ops, "", rationale, "", key, false)
	}
	body := `{"ops":[{"op":"add","entry":{"kind":"pitfall"}}],"rationale":"from the body","idempotencyKey":"k1","dryRun":true}`
	args, err := propose([]string{"--ops", body}, body, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if args["rationale"] != "from the body" || args["idempotencyKey"] != "k1" || args["dryRun"] != true {
		t.Errorf("a whole body did not carry its own rationale, key and dry run: %#v", args)
	}
	ops, _ := args["ops"].([]interface{})
	if len(ops) != 1 {
		t.Errorf("ops from a body = %#v", args["ops"])
	}
	bare := `[{"op":"retire"}]`
	array, err := propose([]string{"--ops", bare, "--rationale", "why", "--idempotency-key", "k2"}, bare, "why", "k2")
	if err != nil {
		t.Fatal(err)
	}
	if array["rationale"] != "why" || array["idempotencyKey"] != "k2" {
		t.Errorf("flags did not fill in a bare ops array: %#v", array)
	}
	if _, err := propose([]string{"--ops", bare}, bare, "", ""); err == nil || !strings.Contains(err.Error(), "--rationale is required") {
		t.Errorf("a proposal with no rationale was accepted: %v", err)
	}
	if _, err := propose([]string{"--ops", bare, "--rationale", "why"}, bare, "why", ""); err == nil || !strings.Contains(err.Error(), "--idempotency-key is required") {
		t.Errorf("a proposal with no idempotency key was accepted: %v", err)
	}
	if _, err := propose(nil, "", "", "k"); err == nil || !strings.Contains(err.Error(), "--ops or --ops-file - is required") {
		t.Errorf("a proposal with no ops was accepted: %v", err)
	}

	// A model that sends the ops as a JSON string is read the same way over MCP.
	srv, requests := wikiDoor(t, http.StatusOK, `{"changesetId":"cs-1","replayed":false,"ops":[]}`)
	result := wikiMCP(t, srv.URL).callTool("wiki_propose", map[string]interface{}{
		"ops":            `[{"op":"add","entry":{"kind":"pitfall"}}]`,
		"rationale":      "r",
		"idempotencyKey": "k",
	})
	if result["isError"] == true {
		t.Fatalf("ops as a JSON string was refused: %s", wikiToolText(t, result))
	}
	if len(*requests) != 1 {
		t.Fatalf("requests = %#v, want one", *requests)
	}
	sent, _ := (*requests)[0].body["ops"].([]interface{})
	if len(sent) != 1 {
		t.Errorf("the string was not forwarded as an array: %#v", (*requests)[0].body)
	}
}

// The description goes to the model word for word, and to whoever reads the help: this is the copy that keeps a
// session from telling its user a note is saved, and from noting progress instead of knowledge.
func TestWikiNoteDescriptionIsTheContracts(t *testing.T) {
	contract, _ := wikiSurface(t)["noteDescription"].(string)
	if contract == "" {
		t.Fatal("the contract lost agentSurface.noteDescription")
	}
	if wikiNoteDescription != contract {
		t.Fatalf("the description this binary ships is not the contract's:\n here: %q\n there: %q", wikiNoteDescription, contract)
	}
	if got, _ := wikiDescriptor(t, "wiki_note")["description"].(string); got != contract {
		t.Errorf("wiki_note's descriptor says %q", got)
	}
	if help := strings.Join(strings.Fields(wikiActionHelp["note"]), " "); !strings.Contains(help, contract) {
		t.Errorf("orbit wiki note --help does not say it: %q", wikiActionHelp["note"])
	}
	rules := wikiSurface(t)["note"].(map[string]interface{})["rules"].(map[string]interface{})
	for name, value := range map[string]int{"textMaxChars": wikiNoteTextMaxChars, "pathsMax": wikiNotePathsMax, "pathMaxChars": wikiNotePathMaxChars} {
		if int(rules[name].(float64)) != value {
			t.Errorf("the contract's %s is %v, this binary's %d", name, rules[name], value)
		}
	}
	routes := wikiSurface(t)["doors"].(map[string]interface{})["runner"].(map[string]interface{})["routes"].([]interface{})
	found := false
	for _, route := range routes {
		found = found || route == "POST /api/runner/wiki/notes"
	}
	if !found {
		t.Errorf("the runner door's routes do not name the note route: %v", routes)
	}
}

// What the answer tells the agent decides what it tells its user: kept, not knowledge, and who reads it, in the
// server's words so that a space with no maintenance is not promised a run. What it corrects is said apart.
func TestWikiNoteSaysItIsAClaimAndWhatBecameOfTheEntry(t *testing.T) {
	cases := []struct {
		name, reply string
		want, not   []string
	}{
		{
			name:  "a new note",
			reply: wikiNoteReply,
			want:  []string{"Noted as n1.", "not in the wiki yet and may never be", "Read by: the next maintenance run."},
			not:   []string{"flagged", "saved"},
		},
		{
			name:  "a text the space holds, from elsewhere",
			reply: `{"noted":true,"noteId":"n1","created":false,"readBy":"not this session's maintenance run: the space already holds this text from elsewhere"}`,
			want:  []string{"already holds this text as note n1", "nothing new was written", "Read by: not this session's maintenance run"},
			not:   []string{"Noted as"},
		},
		{
			name:  "maintenance off",
			reply: `{"noted":true,"noteId":"n1","created":true,"readBy":"no maintenance run yet: maintenance is off in this space"}`,
			want:  []string{"Read by: no maintenance run yet: maintenance is off in this space."},
		},
		{
			name:  "corrects, and the entry is flagged",
			reply: `{"noted":true,"noteId":"n1","created":true,"readBy":"the next maintenance run","challenged":{"status":"applied","changesetId":"cs1","opId":"op1","entryId":"e1"}}`,
			want:  []string{"Noted as n1.", "Entry e1 is flagged now", "the owner answers that in Review"},
			not:   []string{"NOT flagged"},
		},
		{
			name:  "corrects, and the entry is not",
			reply: `{"noted":true,"noteId":"n1","created":true,"readBy":"the next maintenance run","challenged":{"status":"refused","reasons":[{"message":"no such wiki entry"}]}}`,
			want:  []string{"Noted as n1.", "NOT flagged: no such wiki entry", "wiki_search", "writes no second note"},
			not:   []string{"flagged now"},
		},
		{
			name:  "corrects, and the flag is past a limit",
			reply: `{"noted":true,"noteId":"n1","created":false,"readBy":"the next maintenance run","challenged":{"status":"refused","reasons":[{"code":"WIKI_QUOTA","message":"a session records at most 15"}]}}`,
			want:  []string{"NOT flagged: WIKI_QUOTA a session records at most 15"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv, _ := wikiDoor(t, http.StatusOK, tc.reply)
			result := wikiMCP(t, srv.URL).callTool("wiki_note", map[string]interface{}{"text": "A claim."})
			text := wikiToolText(t, result)
			if result["isError"] == true {
				t.Fatalf("an answer read as a failure: %s", text)
			}
			for _, phrase := range tc.want {
				if !strings.Contains(text, phrase) {
					t.Errorf("does not say %q: %s", phrase, text)
				}
			}
			for _, phrase := range tc.not {
				if strings.Contains(text, phrase) {
					t.Errorf("says %q: %s", phrase, text)
				}
			}
			data, _ := result["structuredContent"].(wikiSessionNoteAnswer)
			if !data.Noted || data.NoteID != "n1" {
				t.Errorf("the structured answer lost the note: %#v", result["structuredContent"])
			}
		})
	}
}

// The server's refusals reach the agent as they are, with the code and the sentence.
func TestWikiNoteRelaysTheServersRefusals(t *testing.T) {
	for _, tc := range []struct {
		name, reply string
		status      int
		want        string
	}{
		{"a probe", `{"code":"WIKI_PROBE_REFUSED","message":"this reads as a tool probe: do not retry it"}`, 422, "do not retry"},
		{"past the session's notes", `{"code":"WIKI_QUOTA","message":"a session writes at most 15 notes"}`, 429, "at most 15 notes"},
		{"a session that judges work", `{"code":"WIKI_SESSION_EXCLUDED","message":"knowledge is not evidence"}`, 403, "WIKI_SESSION_EXCLUDED"},
		{"a workspace in no space", `{"code":"WIKI_SPACE_UNBOUND","message":"this workspace is bound to no wiki space"}`, 409, "bound to no wiki space"},
		{"a field that failed", `{"code":"WIKI_SCHEMA","message":"the note does not have the shape","errors":[{"path":"paths[0]","message":"must be a repo-relative path"}]}`, 400, "paths[0]"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv, requests := wikiDoor(t, tc.status, tc.reply)
			result := wikiMCP(t, srv.URL).callTool("wiki_note", map[string]interface{}{"text": "A claim."})
			text := wikiToolText(t, result)
			if result["isError"] != true || !strings.Contains(text, tc.want) {
				t.Errorf("isError %v, text %q: want an error saying %q", result["isError"], text, tc.want)
			}
			if strings.Contains(text, "too old") {
				t.Errorf("a refusal reads as a server that is too old: %s", text)
			}
			if len(*requests) != 1 {
				t.Errorf("%d requests: a refusal is an answer, and is not sent again", len(*requests))
			}
		})
	}
}

// A runner is often newer than its server. Nest answers a plain 404 for a route it does not have, and on a
// server with the rest of the wiki the note route's absence is not "no wiki door": the agent is told the server is too
// old and that nothing was recorded, through both doors, and nothing breaks.
func TestWikiNoteOnAnOlderServerSaysSo(t *testing.T) {
	missingRoute := `{"message":"Cannot POST /api/runner/wiki/notes","error":"Not Found","statusCode":404}`
	srv, requests := wikiDoor(t, http.StatusNotFound, missingRoute)
	result := wikiMCP(t, srv.URL).callTool("wiki_note", map[string]interface{}{"text": "A claim.", "corrects": "e1"})
	text := wikiToolText(t, result)
	if result["isError"] != true {
		t.Fatalf("an older server's 404 read as an answer: %s", text)
	}
	for _, phrase := range []string{"too old for wiki_note", "NOT recorded", "was not flagged", "Upgrade the Orbit server", "wiki_propose"} {
		if !strings.Contains(text, phrase) {
			t.Errorf("does not say %q: %s", phrase, text)
		}
	}
	if strings.Contains(text, "no wiki door") {
		t.Errorf("a server with the rest of the wiki is told it has none: %s", text)
	}
	if len(*requests) != 1 {
		t.Errorf("%d requests: a 404 is an answer, and is not sent again", len(*requests))
	}

	// The command says the same, as its error: `orbit` prints it and exits non-zero.
	home := t.TempDir()
	if err := os.Chmod(home, 0o700); err != nil {
		t.Fatal(err)
	}
	config := `{"serverUrl":` + strconv.Quote(srv.URL) + `,"runnerId":"r1","runnerToken":"runner-token","name":"test"}`
	if err := os.WriteFile(filepath.Join(home, "config.json"), []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ORBIT_HOME", home)
	t.Setenv("ORBIT_SESSION_ID", "caller-session")
	t.Setenv(envWiki, "on")
	var out strings.Builder
	err := cmdWikiCLI([]string{"note", "A claim."}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "too old for wiki_note") {
		t.Errorf("orbit wiki note on an older server = %v, printed %q", err, out.String())
	}

	// A wiki that is off is no older server: it is said as what it is.
	srv, _ = wikiDoor(t, http.StatusNotFound, `{"code":"WIKI_DISABLED","message":"the wiki is off for this account"}`)
	text = wikiToolText(t, wikiMCP(t, srv.URL).callTool("wiki_note", map[string]interface{}{"text": "A claim."}))
	if strings.Contains(text, "too old") || !strings.Contains(text, wikiDisabledCode) {
		t.Errorf("a wiki that is off reads as an older server: %s", text)
	}
}

func TestWikiNoteCLIFlagsBecomeTheToolArguments(t *testing.T) {
	srv, requests := wikiDoor(t, http.StatusOK, wikiNoteReply)
	home := t.TempDir()
	if err := os.Chmod(home, 0o700); err != nil {
		t.Fatal(err)
	}
	config := `{"serverUrl":` + strconv.Quote(srv.URL) + `,"runnerId":"r1","runnerToken":"runner-token","name":"test"}`
	if err := os.WriteFile(filepath.Join(home, "config.json"), []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ORBIT_HOME", home)
	t.Setenv("ORBIT_SESSION_ID", "caller-session")
	t.Setenv(envWiki, "on")

	for _, tc := range []struct {
		name  string
		args  []string
		stdin string
		body  map[string]interface{}
	}{
		{"words", []string{"note", "release.sh", "next", "tags"}, "", map[string]interface{}{"text": "release.sh next tags"}},
		{"quoted, with flags after", []string{"note", "release.sh next tags", "--path", "a.sh", "--path", "b.md", "--corrects", "e1"}, "",
			map[string]interface{}{"text": "release.sh next tags", "paths": []interface{}{"a.sh", "b.md"}, "corrects": "e1"}},
		{"--text, for words that start with a dash", []string{"note", "--text", "--force tags at once"}, "", map[string]interface{}{"text": "--force tags at once"}},
		{"--text-file -", []string{"note", "--text-file", "-", "--path", "a.sh"}, "A claim with `backticks` and \"quotes\".\n",
			map[string]interface{}{"text": "A claim with `backticks` and \"quotes\".", "paths": []interface{}{"a.sh"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			*requests = nil
			var out strings.Builder
			if err := cmdWikiCLI(tc.args, strings.NewReader(tc.stdin), &out); err != nil {
				t.Fatalf("orbit wiki %v: %v", tc.args, err)
			}
			if len(*requests) != 1 || (*requests)[0].method != http.MethodPost || (*requests)[0].uri != "/api/runner/wiki/notes" || (*requests)[0].session != "caller-session" {
				t.Fatalf("requests = %#v, want one POST to the note door from the session", *requests)
			}
			if !reflect.DeepEqual((*requests)[0].body, tc.body) {
				t.Errorf("body = %#v\nwant %#v", (*requests)[0].body, tc.body)
			}
			if !strings.Contains(out.String(), "Noted as n1.") {
				t.Errorf("the answer was not printed: %q", out.String())
			}
		})
	}

	*requests = nil
	var jsonOut strings.Builder
	if err := cmdWikiCLI([]string{"note", "A claim.", "--json"}, strings.NewReader(""), &jsonOut); err != nil {
		t.Fatalf("--json: %v", err)
	}
	var decoded wikiSessionNoteAnswer
	if err := json.Unmarshal([]byte(jsonOut.String()), &decoded); err != nil || decoded.NoteID != "n1" || decoded.ReadBy == "" {
		t.Errorf("--json printed %q (%v)", jsonOut.String(), err)
	}

	*requests = nil
	for _, tc := range []struct {
		args []string
		want string
	}{
		{[]string{"note"}, "text is required"},
		{[]string{"note", "  "}, "text is required"},
		{[]string{"note", "words", "--text", "more"}, "given twice"},
		{[]string{"note", "--text", "a", "--text-file", "-"}, "cannot be used together"},
		{[]string{"note", "--text-file", "notes.txt"}, "accepts only '-'"},
		{[]string{"note", "x", "--nonsense"}, "nonsense"},
	} {
		var out strings.Builder
		if err := cmdWikiCLI(tc.args, strings.NewReader(""), &out); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("orbit wiki %v = %v, want it to say %q", tc.args, err, tc.want)
		}
	}
	if len(*requests) != 0 {
		t.Errorf("a refused command reached the server: %#v", *requests)
	}

	// Outside a session, and with the wiki off, there is nothing to act for.
	t.Setenv("ORBIT_SESSION_ID", "")
	if err := cmdWikiCLI([]string{"note", "A claim."}, strings.NewReader(""), &strings.Builder{}); err == nil || !strings.Contains(err.Error(), "ORBIT_SESSION_ID") {
		t.Errorf("outside a session = %v", err)
	}
	t.Setenv("ORBIT_SESSION_ID", "caller-session")
	t.Setenv(envWiki, "off")
	if err := cmdWikiCLI([]string{"note", "A claim."}, strings.NewReader(""), &strings.Builder{}); err == nil || !strings.Contains(err.Error(), "ORBIT_WIKI=off") {
		t.Errorf("with the wiki off = %v", err)
	}
}

// wikiCLIOnlyCapabilities are the wiki verbs no MCP tool stands beside: verify waits for the server's
// verdicts (contract `agentSurface.verify.tool`).
var wikiCLIOnlyCapabilities = map[string]bool{"wiki_verify": true}

// The commands an agent is told about are the commands that exist, and the flags in the capability
// document are the flags the parsers take. cli_mcp_parity_test.go and
// cli_help_flag_coverage_test.go walk the tables; this checks the tables are about THIS family —
// that every advertised argument is one the parser accepts, so the document cannot describe a flag
// nobody wrote.
func TestWikiCapabilitiesDescribeTheFlagsTheParserTakes(t *testing.T) {
	for _, spec := range wikiCLICapabilities {
		if !wikiToolNames[spec.Tool] && !wikiCLIOnlyCapabilities[spec.Tool] {
			t.Errorf("capability %s is advertised and is not a wiki tool", spec.Tool)
		}
		// A verb with no tool beside it has no descriptor to take a description and a schema from.
		if wikiCLIOnlyCapabilities[spec.Tool] && (wikiToolNames[spec.Tool] || spec.Description == "" || spec.InputSchema == nil) {
			t.Errorf("capability %s is CLI only, and must carry its own description and schema and no tool", spec.Tool)
		}
		if spec.Argv[0] != "orbit" || spec.Argv[1] != "wiki" {
			t.Errorf("capability %s is %v, want `orbit wiki <verb>`", spec.Tool, spec.Argv)
		}
		if !spec.SessionOnly {
			t.Errorf("capability %s is advertised to a terminal outside a session, where it can only fail", spec.Tool)
		}
		documented := wikiActionHelp[spec.Argv[2]]
		verb := strings.Join(spec.Argv[2:], " ")
		for _, argument := range spec.Arguments {
			for _, flag := range strings.Fields(argument) {
				if !strings.HasPrefix(flag, "--") {
					continue
				}
				name := strings.TrimSuffix(strings.SplitN(strings.TrimPrefix(flag, "--"), "=", 2)[0], ",")
				if !strings.Contains(documented, "--"+name) {
					t.Errorf("`orbit wiki %s --help` does not document --%s, which capabilities advertises", verb, name)
				}
				if !writtenFlagIsParsed(verb, name) {
					t.Errorf("capabilities advertise --%s for `orbit wiki %s`, which its parser does not take", name, verb)
				}
			}
		}
	}
}

// writtenFlagIsParsed registers a command's flags the way the command does and reports whether the
// name is among them. action is the command after `orbit wiki`.
func writtenFlagIsParsed(action, name string) bool {
	fs := newCLIFlagSet("orbit wiki " + action)
	var list stringList
	switch action {
	case "search":
		fs.Var(&list, "kind", "")
		fs.Var(&list, "path", "")
		fs.String("topic", "", "")
		fs.Int("limit", 0, "")
		fs.Bool("include-challenged", false, "")
	case "get":
		fs.Var(&list, "include", "")
	case "note":
		fs.String("text", "", "")
		fs.String("text-file", "", "")
		fs.Var(&list, "path", "")
		fs.String("corrects", "", "")
		fs.String("replaces", "", "")
	case "propose":
		fs.String("ops", "", "")
		fs.String("ops-file", "", "")
		fs.String("rationale", "", "")
		fs.String("rationale-file", "", "")
		fs.String("idempotency-key", "", "")
		fs.Bool("dry-run", false, "")
		fs.String("replaces", "", "")
	case "draft":
		fs.String("kind", "", "")
		fs.Var(&list, "section", "")
		fs.String("reason", "", "")
		fs.String("idempotency-key", "", "")
		fs.String("replaces", "", "")
		fs.String("change", "", "")
	case "read":
		fs.String("q", "", "")
		fs.String("doc", "", "")
		fs.String("section", "", "")
		fs.String("draft", "", "")
		fs.String("more", "", "")
	case "verify":
		fs.String("space", "", "")
	default:
		return false
	}
	fs.Bool("json", false, "")
	found := false
	fs.VisitAll(func(flag *flag.Flag) {
		if flag.Name == name {
			found = true
		}
	})
	return found
}

// The agents that read the CLI's instructions are told to cite what they read, and a wiki entry is
// cited the way every other Orbit thing is: by a link the clients draw, not by a bare id.
func TestWikiInstructionsLinkEntriesAndPreApproveTheCommands(t *testing.T) {
	exe := "/usr/local/bin/orbit"
	instructions := orbitCLIInstructions(exe, true, true, true, true)
	if !strings.Contains(instructions, "orbit-wiki:<id>") {
		t.Errorf("the instructions do not tell an agent how to cite a wiki entry: %q", instructions)
	}
	if !strings.Contains(instructions, "`[title](orbit-wiki:<id>)`") {
		t.Errorf("the citation is not the link shape the clients draw: %q", instructions)
	}
	// Every form says where a known pitfall is looked up, and only for a session that has the tool.
	for _, form := range []struct{ inside, watches bool }{{false, true}, {true, true}, {false, false}, {true, false}} {
		got := orbitCLIInstructions(exe, form.inside, form.watches, true, true)
		if !strings.Contains(got, "Before changing a file, use wiki_search with its path to look up known pitfalls.") {
			t.Errorf("instructions (inside=%v, watches=%v) do not say to look a file up before changing it: %q", form.inside, form.watches, got)
		}
	}
	rules := strings.Join(orbitCLIAllowedTools(exe, false, false, sandboxToolsEnabledFromEnv()), "\n")
	for _, action := range []string{"search", "get", "propose", "verify", "import"} {
		if !strings.Contains(rules, "Bash("+exe+" wiki "+action+" *)") {
			t.Errorf("orbit wiki %s is advertised and pre-approved for nobody: %q", action, rules)
		}
	}
	// The commands of the Wiki maintenance runs the server no longer makes are gone, and so are their rules.
	for _, action := range []string{"dossier", "cursor", "anchors", "articles", "docs", "maintain", "check", "plan"} {
		if strings.Contains(rules, "Bash("+exe+" wiki "+action+" ") {
			t.Errorf("orbit wiki %s is pre-approved, and this build has no such command: %q", action, rules)
		}
	}
	// The entry links join the ones a receipt hands over ready-made (receiptLink, primer 1.5.0): the instructions
	// show the task form and send the agent to the receipt for the rest.
	if !strings.Contains(instructions, "orbit-task:<id>") || !strings.Contains(instructions, "by its receipt's link") {
		t.Errorf("the link paragraph lost the task link or the receipt's: %q", instructions)
	}
	for kind, scheme := range map[operationObject]string{objectTask: "orbit-task:", objectSession: "orbit-session:", objectProject: "orbit-project:", objectTaskList: "orbit-list:"} {
		if receiptLinkSchemes[string(kind)] != scheme {
			t.Errorf("a %s's receipt links it as %q, want %q", kind, receiptLinkSchemes[string(kind)], scheme)
		}
	}
}

// TestWikiRunReadIsTheOwnersAlone holds this side to the contract's one run read (criterion 8,
// `reviewModes.run`): it is a route of the owner's door, no runner door serves anything like it, and
// no tool this binary offers reads or takes back a run — an agent is handed entries, never how a
// review mode decided them.
func TestWikiRunReadIsTheOwnersAlone(t *testing.T) {
	contract := wikiContract(t)
	run := contract["reviewModes"].(map[string]interface{})["run"].(map[string]interface{})
	route := run["read"].(map[string]interface{})["route"].(string)
	if route != "GET /api/wiki/changesets/:id" {
		t.Fatalf("the contract's run read is %q", route)
	}
	doors := wikiSurface(t)["doors"].(map[string]interface{})
	onUserDoor := false
	for _, raw := range doors["user"].(map[string]interface{})["routes"].([]interface{}) {
		if raw.(string) == route {
			onUserDoor = true
		}
	}
	if !onUserDoor {
		t.Errorf("%s is not a route of the owner's door", route)
	}
	runner := doors["runner"].(map[string]interface{})
	for _, list := range []string{"routes", "maintenanceRoutes", "verificationRoutes", "importRoutes"} {
		routes, _ := runner[list].([]interface{})
		for _, raw := range routes {
			if strings.Contains(raw.(string), "/changesets/") {
				t.Errorf("the runner door's %s serve %s, a changeset by its id", list, raw)
			}
		}
	}
	if entry, _ := run["entry"].(string); !strings.Contains(entry, "runner door's read adds none of them") {
		t.Errorf("the contract no longer keeps how an entry was decided off the runner door: %q", entry)
	}
	for name := range wikiToolNames {
		if strings.Contains(name, "run") || strings.Contains(name, "revert") || strings.Contains(name, "changeset") {
			t.Errorf("this binary offers %s, a tool about runs", name)
		}
	}
}

func TestWikiSearchIncludeChallengedAndGetOpenChallenges(t *testing.T) {
	var seenQuery url.Values
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/runner/wiki/search":
			seenQuery = r.URL.Query()
			_, _ = w.Write([]byte(`{"q":"quarantine","semantic":false,"hits":[{"id":"e1","kind":"convention","title":"Confirmed rule","summary":"Still visible.","trust":"confirmed","anchorState":"verified","match":["keyword"],"score":0.016,"challenged":true,"challengeReason":"Anchor changed."}]}`))
		case "/api/runner/wiki/entries/e1":
			_, _ = w.Write([]byte(`{"id":"e1","title":"Confirmed rule","challenged":true,"openChallenges":[{"opId":"op1","reason":"Anchor changed.","createdAt":"2026-12-10T00:00:00.000Z"}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	res := wikiMCP(t, srv.URL).callTool("wiki_search", map[string]interface{}{
		"query":             "quarantine",
		"includeChallenged": true,
	})
	if seenQuery.Get("includeChallenged") != "true" {
		t.Fatalf("expected includeChallenged=true query param, got %v", seenQuery)
	}
	text := wikiToolText(t, res)
	if !strings.Contains(text, "CHALLENGED") || !strings.Contains(text, "challenged: Anchor changed.") {
		t.Fatalf("expected challenged indicator and reason in wiki_search text, got:\n%s", text)
	}

	getRes := wikiMCP(t, srv.URL).callTool("wiki_get", map[string]interface{}{"ids": []interface{}{"e1"}})
	getText := wikiToolText(t, getRes)
	if !strings.Contains(getText, "openChallenges") || !strings.Contains(getText, "op1") || !strings.Contains(getText, "Anchor changed.") {
		t.Fatalf("expected openChallenges in wiki_get output, got:\n%s", getText)
	}
}

func TestWikiProposePassesOnWhoReadsAPrivateSessionsEntry(t *testing.T) {
	notice := "This comes from a private session. Once accepted, it is visible to everyone in the team."
	pending := []map[string]interface{}{{"status": "pending", "op": "add"}}
	for _, answer := range []wikiProposeAnswer{
		{ChangesetID: "cs-1", Ops: pending, Notice: notice},
		{Status: "draft", DraftID: "d-1", Ops: pending, Notice: notice},
	} {
		if text := describeWikiPropose(answer, nil, false); !strings.Contains(text, notice) {
			t.Fatalf("the notice is not passed on: %s", text)
		}
		answer.Notice = ""
		if text := describeWikiPropose(answer, nil, false); strings.Contains(text, "private session") {
			t.Fatalf("a notice nobody sent: %s", text)
		}
	}
}
