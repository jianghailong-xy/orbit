package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
	"unicode/utf8"
)

// agentPrimerHashes is every primer version that has shipped, with the sha256 of its text. The text
// is what an agent reads first in every session, so it changes only as a new version: a change to a
// word under an old version fails here, and recording a new one is a reviewed line in this map.
var agentPrimerHashes = map[string]string{
	"1.0.0": "41db1d1fd823c5c1d5f640aafdf153736db36a1913a0ae0687fcea4c6e34dbd8",
	// 1.0.1 is 1.0.0 with the first line naming Agent Contract 1.6.0 (P1-02); no rule changed.
	"1.0.1": "a13c679f75188771fbd4f75043844751a25bbcde7fdd2473b497b8f51b1584b9",
	// Agent Contract 1.7.0 (P1-01): the objects paragraph ends by sending an agent to the guide tool, and the
	// two parentheticals the guide's topics now carry (a list's settings, what "ready" means) give it the room.
	"1.1.0": "42df1a6cdb6d4ca75601578a5c8b1dc7cacbda7ae9b44d8226853023aa2e80f5",
	// Agent Contract 1.8.0 (P1-03): the first line names the new contract; no rule changed.
	"1.2.0": "fefb962238b42c773beef5a583f091d19c3d24b68ddfdc0286e1f810114fbd2c",
	// Agent Contract 1.9.0 (P2-01): the first line names the new contract, and without orchestration the agent is
	// sent to task_start the work task_list shows recorded before recording it (the agent-contract eval measured
	// claude-sonnet-5-5 filing recorded work again in E7, three runs of three); the start paragraph no longer
	// repeats the first's autoRunWhenReady default. No rule changed.
	"1.3.0": "a2f8545151a69611f5b5803badb03624728e0a2a793e5d8db6f2fbacd2d5017e",
	// Agent Contract 1.10.0 (main merged into the project line): the first line names the new contract; no rule
	// changed.
	"1.4.0": "1296cbd8056a8227ac243f1a1c44ad12cff908472db13bedee0debdaee5cbe07",
	// 1.4.1 is 1.4.0 with the first line naming Agent Contract 1.11.0 (conditions: task_create's startWhen,
	// schedule_create's WHEN rule, condition_get); no rule changed.
	"1.4.1": "e85c0988eb692270c70546dbd395df98aab546ff292cd300017105e00adf41f8",
	// 1.4.2: the cards paragraph says a session's first 7 tasks are created without a card (the server's
	// session-create-allowance.ts, 2026-11-19); "a provider change or an agent change" became "a provider or
	// agent change" and "what you are about to create" "what you will create", to stay in the byte budget.
	"1.4.2": "5e18f70ef459f0f1afcf68aaa64890089ac70a1c58c174e163e5611c8dda3988",
	// 1.4.3: "first 7 tasks" became "first few tasks": the number is the account's cardFreeTaskCreates, 8 by
	// default (2026-11-20), and task_create / task_create_batch say so.
	"1.4.3": "c3448ac46513b451f958748518b6e6a0cfdacb7a5d02b4083167ed2ebec35eb9",
	// 1.4.4: a paragraph for settings from a conversation (docs/settings-from-conversation-design.md §7): call
	// settings_get, then settings_propose, and link the row a refused key returns. The primer's budget went from 3,200
	// to 3,456 bytes and the engine instructions' from 7,424 to 7,680 to hold it (owner, 2026-11-20).
	"1.4.4": "a96eda93645d97fa5b8b8cea9508b86dc3d57bd3bdb59246c1b20b1cb1174df9",
	// 1.4.5 is 1.4.4 with the first line naming Agent Contract 1.12.0 (session_get and session_list return
	// phase, released, lastTurnOutcome and waitingOn); no rule changed.
	"1.4.5": "1abfd5498316f51090af0a544f29db121dc1987f256494a13902d0f45c0d5940",
	// 1.4.6 is 1.4.5 with the first line naming Agent Contract 1.13.0 (the drive tools are documents_*, the CLI
	// `orbit documents`, the link orbit-document:, the old names still served); no rule changed.
	"1.4.6": "e0ec22b359cb36138e91b08ba216b9455a3d3a957df002d197e2f5722d883a60",
	// 1.4.7 is 1.4.6 with the first line naming Agent Contract 1.14.0 (the drive tools are drive_* again, the CLI
	// `orbit drive`, the link orbit-drive:, the documents_* names still served); no rule changed.
	"1.4.7": "c36f8a00f568741b4c34a1390d82fc4b1f4b93885f8205717506a50bd5359032",
	// 1.5.0 (instruction-units step 4): what a card's answer and a receipt's error mean moved into the receipt's notes,
	// and a receipt carries its entity's link. The cards paragraph keeps one sentence that a refusal is final on every
	// surface and points at the receipt; the receipts paragraph names the link and the notes. No rule changed.
	"1.5.0": "bd5101be18ab11b7070a2f97dff2415b881cceb133daff2382fcc6dcf6e71fcb",
	// 1.6.0 (instruction-units step 5a): the orchestration paragraph's hand-off half (task_start what task_list shows
	// recorded, else record it) moved into the handoff unit, which merges it with the sub-agents and delegate
	// paragraphs; the paragraph keeps the switch, `orbit session` and no claimed delegation. No rule changed.
	"1.6.0": "815100a9b5f2ca99c0f71aa4c5954d386ee22202a8a4c1a910c78a1ed3b7a2c0",
	// 1.7.0 (instruction-units step 5b): the CLI paragraph left the primer for the CLI unit, which merges it with the
	// paragraph that closed the instructions and names the CLI by its path. No rule changed.
	"1.7.0": "b04a890e4acdbed6cce17edeafd442882fed64f0cbef87ad246f40a4414af1db",
	// 1.7.1 is 1.7.0 with the first line naming Agent Contract 1.14.0 (main's drive_* rename, primer 1.4.7 there); no
	// rule changed.
	"1.7.1": "fbb1b671dd76a2b34518fb2d2cb14c0ef63a1a0e65d94443101994050e3871d3",
	// 1.8.0 (instruction-units step 6, D3 and D4): autoRunWhenReady is required by task_create and task_create_batch
	// (the runner refuses a create without it), and `orbit mcp` derives an idempotency key for a create that has none, so
	// the lead lost its "Create is not start, but autoRunWhenReady defaults to true" sentence and the receipts paragraph its
	// "Key task_create ..." sentence.
	"1.8.0": "6a1f80d73ff927be738c996e943279dbb4c220f428a557ddc1e017f8fd328733",
	// 1.8.1 is 1.8.0 with the first line naming Agent Contract 1.15.0 (§2.6 describes the composed instructions as
	// built); no rule changed.
	"1.8.1": "ca11204551170378fc5fd69693b66e2c49176c94bdb2ee6c7314f230f04cce39",
	// 1.8.2 (Agent Contract 1.16.0, route R1.15): the settings paragraph says a runner's own settings (Max Concurrent)
	// are not account Settings and are proposed with request_owner_action kind CHANGE; the first line names the contract.
	"1.8.2": "8020f76d2fd2dc3462f3bd9d55d708e1e303320dd511ad3eb723f18653341729",
	// 1.8.3: the settings paragraph instructs agents to put non-null [title](orbit-settings:key) on its own line
	// and not to invent a link when null.
	"1.8.3": "5e42d9973e3457fbb0ded38f0b7f97e69ff3b582e43343063a2dce2ffb67dd5a",
	// 1.8.4 (Agent Contract 1.17.0): the cards paragraph says who the owner is, the person this work answers to, which
	// in a team is not always the user; the first line names the contract. No other rule changed.
	"1.8.4": "83dd624762b9eff6ec18e8d215a6ab2522216b953040209b118b4297031ce1f6",
	// 1.8.5 (Agent Contract 1.18.0): task lists are gone, so the objects paragraph names four; the first line names the
	// contract. No other rule changed.
	"1.8.5": "8ab2a69c04f8233654005ebd7f25a5bd0fcb313f7e510c9049a24deb86cde039",
}

// The snapshots: the primer exactly as `initialize` sends it, and the four shapes of the instructions
// the runner writes into an engine, so any change to what an agent reads first is a visible diff.
// Regenerate with ORBIT_UPDATE_PRIMER_SNAPSHOTS=1 go test -run TestAgentPrimerSnapshots .
func TestAgentPrimerSnapshots(t *testing.T) {
	fakeDriveMount(t, false)
	const exe = testOrbitExe
	snapshots := map[string]string{
		"mcp-instructions.txt":                agentPrimer,
		"engine-instructions-free.txt":        orbitCLIInstructions(exe, false, true, true, true),
		"engine-instructions-free-nowait.txt": orbitCLIInstructions(exe, false, false, true, true),
		"engine-instructions-task.txt":        orbitCLIInstructions(exe, true, true, true, true),
		"engine-instructions-task-nowait.txt": orbitCLIInstructions(exe, true, false, true, true),
	}
	names := make([]string, 0, len(snapshots))
	for name := range snapshots {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		path := filepath.Join("testdata", "agent-primer", name)
		want := snapshots[name] + "\n"
		if os.Getenv("ORBIT_UPDATE_PRIMER_SNAPSHOTS") == "1" {
			if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(want), 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		got, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("%v (regenerate with ORBIT_UPDATE_PRIMER_SNAPSHOTS=1 go test -run TestAgentPrimerSnapshots .)", err)
		}
		if string(got) != want {
			t.Errorf("%s is not what an agent is given now (regenerate with ORBIT_UPDATE_PRIMER_SNAPSHOTS=1 "+
				"go test -run TestAgentPrimerSnapshots ., and read the diff)", path)
		}
	}

	sum := sha256.Sum256([]byte(agentPrimer))
	hash := hex.EncodeToString(sum[:])
	pinned, known := agentPrimerHashes[agentPrimerVersion]
	if !known {
		t.Fatalf("primer %s is not recorded in agentPrimerHashes; add it with its hash %s", agentPrimerVersion, hash)
	}
	if pinned != hash {
		t.Errorf("the primer's text changed under version %s (sha256 %s, recorded %q): a new text is a new "+
			"agentPrimerVersion, recorded beside the old one", agentPrimerVersion, hash, pinned)
	}
}

// The budgets the primer is held to, all of them stated in agent_primer.go and codex_appserver.go.
func TestAgentPrimerBudgets(t *testing.T) {
	paragraphs := strings.Split(agentPrimer, "\n\n")
	if paragraphs[0] != agentPrimerLead {
		t.Fatalf("the primer does not open with its lead paragraph: %q", paragraphs[0])
	}
	if n := utf8.RuneCountInString(agentPrimerLead); n > agentPrimerLeadMaxChars {
		t.Errorf("the lead paragraph is %d characters, over its %d-character budget", n, agentPrimerLeadMaxChars)
	}
	if n := len(agentPrimer); n > agentPrimerMaxBytes {
		t.Errorf("the primer is %d bytes, over its %d-byte budget", n, agentPrimerMaxBytes)
	}
	for i := 0; i < len(agentPrimer); i++ {
		if agentPrimer[i] > 127 {
			t.Fatalf("the primer must stay ASCII, as every engine's instructions are; byte %d is %q", i, agentPrimer[i])
		}
	}
	// An executable path longer than any runner's, so a paragraph that names it still fits one value.
	long := "/home/a-long-account-name/.orbit/bin/versions/0.1.999/orbit"
	for _, form := range []struct{ inside, watches bool }{{false, true}, {true, true}, {false, false}, {true, false}} {
		instructions := orbitCLIInstructions(long, form.inside, form.watches, true, true)
		if n := len(instructions); n > orbitInstructionsMaxBytes {
			t.Errorf("instructions (inside=%v, watches=%v) are %d bytes, over their %d-byte budget", form.inside, form.watches, n, orbitInstructionsMaxBytes)
		}
		for _, paragraph := range strings.Split(instructions, "\n\n") {
			if len(paragraph) > codexContextValueMaxBytes {
				t.Errorf("a paragraph of %d bytes does not fit one Codex context value (%d): %q", len(paragraph), codexContextValueMaxBytes, paragraph)
			}
		}
		t.Logf("instructions (inside=%v, watches=%v): %d bytes, ~%d tokens; primer %d bytes, ~%d tokens",
			form.inside, form.watches, len(instructions), estimateTokens(instructions), len(agentPrimer), estimateTokens(agentPrimer))
	}
}

// The first 512 characters are all a client may show, and Codex shows fewer (250, as the namespace's line
// in its deferred-tool list), so they hold the selection rules on their own: what is a record and what is
// scratch, which create to use, MCP before the CLI, create versus start, and what a success is. They do not
// lean on anything after them.
func TestAgentPrimerLeadStandsAlone(t *testing.T) {
	head := agentPrimer
	if len(head) > agentPrimerLeadMaxChars {
		head = head[:agentPrimerLeadMaxChars]
	}
	for _, phrase := range []string{
		"Orbit primer " + agentPrimerVersion + " (Agent Contract " + agentContractVersion + ")",
		"durable record", "private scratch",
		"task_create", "task_create_batch", "project_create", "the smaller wins",
		"MCP tools first", "never the CLI to get around a card or a refusal",
		"No returned id, no claim.",
	} {
		if !strings.Contains(head, phrase) {
			t.Errorf("the first %d characters do not say %q:\n%s", agentPrimerLeadMaxChars, phrase, head)
		}
	}
	for _, leaning := range []string{"below", "above", "see ", "as follows"} {
		if strings.Contains(strings.ToLower(agentPrimerLead), leaning) {
			t.Errorf("the lead leans on text around it (%q): %q", leaning, agentPrimerLead)
		}
	}
	if !strings.HasPrefix(agentPrimer[:250], "Orbit primer ") || !strings.Contains(agentPrimer[:250], "durable record") {
		t.Errorf("Codex's 250 characters do not say what Orbit is for: %q", agentPrimer[:250])
	}
}

// The primer is §0 of the Agent Contract made short: each of its ten rules is said, and a rule added to
// §0 is a red here until the primer says it too.
func TestAgentPrimerSaysEveryRuleOfTheContract(t *testing.T) {
	doc, err := os.ReadFile(filepath.Join("..", "..", "docs", "orbit-agent-contract.md"))
	if err != nil {
		t.Fatal(err)
	}
	section := string(doc)
	start := strings.Index(section, "## 0. One page")
	end := strings.Index(section, "## 1. Object model")
	if start < 0 || end < start {
		t.Fatal("docs/orbit-agent-contract.md has no §0 before §1")
	}
	rules := regexp.MustCompile(`(?m)^(\d+)\. \*\*(.+?)\*\*`).FindAllStringSubmatch(section[start:end], -1)
	said := map[string][]string{
		"1":  {"durable record", "private scratch", "No returned id, no claim."},
		"2":  {"Pick the object by the question it answers", "Session:", "Agent:", "the smaller wins"},
		"3":  {"Use Orbit's MCP tools first", "The Orbit CLI is for pipes, scripts, bulk input"},
		"4":  {"Start is its own decision", "pass autoRunWhenReady: false", "startNow: true", "runAt"},
		"5":  {"confirmation card", "the owner: the person this work answers to", "writes nothing until they confirm it", "A refusal or a declined card is final on every surface", "a chat or a card still waiting is not a no", "its receipt says what to do next"},
		"6":  {"Only a structured receipt counts", "ok: true and outcome: written", "by its receipt's link, never a bare id", "`[Fix login redirect](orbit-task:<id>)`"},
		"7":  {"follow its error.retry"},
		"8":  {"the same server under the same approvals"},
		"9":  {"Session orchestration switch", "Without session_* tools", "never claim a delegation"},
		"10": {"After compaction or a resume", "never rebuild an id, a status or an approval"},
	}
	// Since primer 1.5.0 (design step 4) part of rules 5 and 6 is said where the answer is read, in the receipt, and
	// the primer points there (receipt_recovery_notes_test.go holds each note to the receipt that carries it).
	notes := strings.Join([]string{declinedNote, chatNote, pendingCardNote, ownerAnswersNote}, " ")
	for _, phrase := range []string{"final on every surface", "Not a no", "still waiting is not a no", "never answer it yourself"} {
		if !strings.Contains(notes, phrase) {
			t.Errorf("§0 rule 5: no receipt note says %q", phrase)
		}
	}
	for _, kind := range []string{string(objectTask), string(objectSession), string(objectProject)} {
		if receiptLinkSchemes[kind] == "" {
			t.Errorf("§0 rule 6: a %s's receipt carries no link", kind)
		}
	}
	// Since primer 1.7.0 (design step 5b) the CLI's rules (3, 8) are said by the CLI unit, which carries the CLI's path
	// and so is not part of the primer: a rule is held to the primer and the units composed after it.
	cores := []string{agentPrimer}
	for _, unit := range instructionUnits {
		cores = append(cores, unit.core)
	}
	alwaysOn := strings.Join(cores, "\n\n")
	if len(rules) != len(said) {
		t.Fatalf("§0 has %d rules and the primer is checked against %d: say the new rule in the primer, then here", len(rules), len(said))
	}
	for _, rule := range rules {
		phrases, ok := said[rule[1]]
		if !ok {
			t.Errorf("§0 rule %s (%s) has no phrase the primer is held to", rule[1], rule[2])
		}
		for _, phrase := range phrases {
			if !strings.Contains(alwaysOn, phrase) {
				t.Errorf("§0 rule %s (%s): neither the primer nor an always-on unit says %q", rule[1], rule[2], phrase)
			}
		}
	}
}

// What the primer says about a receipt is what contracts/orbit-agent.contract.json's receipt says: the
// outcomes it calls a success are exactly the schema's okOutcomes, every retry rule it lists is the
// schema's and none is missing, the chat it singles out is an outcome there, and the idempotencyKey it
// tells an agent to send is an argument of both creates.
func TestAgentPrimerReadsAReceiptAsTheContractDefinesIt(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "contracts", "orbit-agent.contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	var contract struct {
		Receipt struct {
			Outcomes   []string `json:"outcomes"`
			OKOutcomes []string `json:"okOutcomes"`
			Schema     struct {
				Properties struct {
					Error struct {
						Properties struct {
							Retry struct {
								Enum []string `json:"enum"`
							} `json:"retry"`
						} `json:"properties"`
					} `json:"error"`
				} `json:"properties"`
			} `json:"schema"`
		} `json:"receipt"`
	}
	if err := json.Unmarshal(raw, &contract); err != nil {
		t.Fatal(err)
	}
	receipt := contract.Receipt
	if got := strings.Join(receipt.OKOutcomes, ","); got != "written,read,dry_run" {
		t.Fatalf("the contract's okOutcomes are %s; the primer says a write is outcome written and read and dry_run wrote nothing", got)
	}
	for _, phrase := range []string{"ok: true and outcome: written", "read and dry_run wrote nothing", "Any other outcome is ok: false", "except on a chat"} {
		if !strings.Contains(agentPrimerReceipts, phrase) {
			t.Errorf("the receipt paragraph does not say %q: %q", phrase, agentPrimerReceipts)
		}
	}
	outcomes := stringSet(receipt.Outcomes)
	for _, named := range []string{"written", "read", "dry_run", "chat"} {
		if !outcomes[named] {
			t.Errorf("the primer names outcome %q, which the contract's receipt does not have (%v)", named, receipt.Outcomes)
		}
	}
	listed := regexp.MustCompile(`follow its error\.retry \(([^)]*)\)`).FindStringSubmatch(agentPrimerReceipts)
	if listed == nil {
		t.Fatalf("the receipt paragraph lists no retry rules: %q", agentPrimerReceipts)
	}
	got := strings.Split(listed[1], ", ")
	want := append([]string(nil), receipt.Schema.Properties.Error.Properties.Retry.Enum...)
	sort.Strings(got)
	sort.Strings(want)
	if len(want) == 0 || strings.Join(got, ",") != strings.Join(want, ",") {
		t.Errorf("the primer lists error.retry %v, the contract's schema %v", got, want)
	}
	for _, tool := range []string{"task_create", "task_create_batch"} {
		found := false
		for _, descriptor := range toolDescriptors(true, true) {
			if descriptor["name"] != tool {
				continue
			}
			schema, _ := descriptor["inputSchema"].(map[string]interface{})
			properties, _ := schema["properties"].(map[string]interface{})
			_, found = properties["idempotencyKey"]
		}
		if !found {
			t.Errorf("the primer tells an agent to key %s with idempotencyKey, which its input schema does not take", tool)
		}
	}
}

// The primer is written from the contract version the contract itself states, in both of its files.
func TestAgentPrimerNamesTheContractVersion(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "contracts", "orbit-agent.contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	var contract struct {
		ContractVersion string `json:"contractVersion"`
		Surfaces        struct {
			MCP struct {
				InitializeInstructions struct {
					PrimerVersion   string `json:"primerVersion"`
					LeadMaxChars    int    `json:"leadMaxChars"`
					PrimerMaxBytes  int    `json:"primerMaxBytes"`
					EngineMaxBytes  int    `json:"engineInstructionsMaxBytes"`
					ContextMaxBytes int    `json:"codexContextValueMaxBytes"`
				} `json:"initializeInstructions"`
			} `json:"mcp"`
		} `json:"surfaces"`
	}
	if err := json.Unmarshal(raw, &contract); err != nil {
		t.Fatal(err)
	}
	if contract.ContractVersion != agentContractVersion {
		t.Errorf("contracts/orbit-agent.contract.json is at %s, the primer names %s", contract.ContractVersion, agentContractVersion)
	}
	got := contract.Surfaces.MCP.InitializeInstructions
	if got.PrimerVersion != agentPrimerVersion || got.LeadMaxChars != agentPrimerLeadMaxChars ||
		got.PrimerMaxBytes != agentPrimerMaxBytes || got.EngineMaxBytes != orbitInstructionsMaxBytes ||
		got.ContextMaxBytes != codexContextValueMaxBytes {
		t.Errorf("the contract's initializeInstructions = %+v, want primer %s with budgets %d/%d/%d/%d", got,
			agentPrimerVersion, agentPrimerLeadMaxChars, agentPrimerMaxBytes, orbitInstructionsMaxBytes, codexContextValueMaxBytes)
	}
	doc, err := os.ReadFile(filepath.Join("..", "..", "docs", "orbit-agent-contract.md"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(doc), "frozen at v"+agentContractVersion) {
		t.Errorf("docs/orbit-agent-contract.md does not say it is frozen at v%s", agentContractVersion)
	}
}

// initialize answers with the primer, on the wire, as every MCP client reads it.
func TestMCPInitializeAnswersWithTheVersionedPrimer(t *testing.T) {
	var out bytes.Buffer
	srv := &mcpServer{}
	srv.serve(strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}`+"\n"), &out)
	var resp struct {
		Result struct {
			ProtocolVersion string `json:"protocolVersion"`
			Instructions    string `json:"instructions"`
			ServerInfo      struct {
				Name string `json:"name"`
			} `json:"serverInfo"`
		} `json:"result"`
	}
	if err := json.Unmarshal(out.Bytes(), &resp); err != nil {
		t.Fatalf("initialize answered %q: %v", out.String(), err)
	}
	if resp.Result.Instructions != agentPrimer {
		t.Fatalf("initialize instructions = %q, want the primer", resp.Result.Instructions)
	}
	if !strings.HasPrefix(resp.Result.Instructions, "Orbit primer "+agentPrimerVersion+" (Agent Contract "+agentContractVersion+").") {
		t.Errorf("the instructions do not open with their version: %q", resp.Result.Instructions[:80])
	}
	if resp.Result.ProtocolVersion != "2025-06-18" || resp.Result.ServerInfo.Name != "orbit" {
		t.Errorf("initialize result = %+v", resp.Result)
	}
	// The primer names no engine's spelling of the tools and no path, so it is true in every client.
	for _, engineOnly := range []string{"mcp__orbit__", "orbit_*", "call_mcp_tool", "/usr/local/bin", "capabilities --json"} {
		if strings.Contains(agentPrimer, engineOnly) {
			t.Errorf("the primer carries %q, which is one engine's or one runner's", engineOnly)
		}
	}
}

// primerCarriers is the instruction text each engine is given for job, read off what the runner builds
// for a spawn or a turn: every carrier, and the second form of each one that has two.
func primerCarriers(t *testing.T, job *ClaimedSession) map[string]string {
	t.Helper()
	exe := orbitCLIExecutable()
	appendPrompt := func(args []string) string {
		for i, arg := range args {
			if arg == "--append-system-prompt" && i+1 < len(args) {
				return args[i+1]
			}
		}
		t.Fatalf("no --append-system-prompt in %v", args)
		return ""
	}
	codexContext := func(job *ClaimedSession, generation uint64) string {
		params := codexTurnParams("thread-1", job, job.WT.Path, t.TempDir(), "turn-1", "hi", nil,
			codexTurnContextOptions{Executable: exe, Mode: codexInstructionsAdditionalContext, Generation: generation})
		context := params["additionalContext"].(map[string]interface{})
		keys := make([]string, 0, len(context))
		for key := range context {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		values := make([]string, 0, len(keys))
		for _, key := range keys {
			value := context[key].(map[string]interface{})["value"].(string)
			if len(value) > codexContextValueMaxBytes {
				t.Errorf("Codex context value %s is %d bytes, over %d", key, len(value), codexContextValueMaxBytes)
			}
			if !strings.HasPrefix(key, fmt.Sprintf("orbit_%08d_", generation)) {
				t.Errorf("Codex context key %s is not of generation %d", key, generation)
			}
			values = append(values, value)
		}
		return strings.Join(values, "\n\n")
	}
	developerMessage := func() string {
		items := codexInjectedAgentItems(job.instructionAgent(), job.sessionShape(exe))
		return items[0]["content"].([]map[string]interface{})[0]["text"].(string)
	}
	turnInput := func() string {
		params := codexTurnParams("thread-1", job, job.WT.Path, t.TempDir(), "turn-1", "hi", nil,
			codexTurnContextOptions{Executable: exe, Mode: codexInstructionsUserInput})
		return params["input"].([]map[string]interface{})[0]["text"].(string)
	}
	// A thread Codex resumes in a new process: the context rides every turn, so it is there again.
	resumed := *job
	resumed.RuntimeSessionID = "thread-resumed"
	scratch := t.TempDir()
	if _, err := openCodeConfigContent(job, scratch, "orbit-test", nil); err != nil {
		t.Fatal(err)
	}
	openCode, err := os.ReadFile(filepath.Join(scratch, "opencode-instructions.txt"))
	if err != nil {
		t.Fatal(err)
	}
	return map[string]string{
		"claude":                              appendPrompt(claudeCommandArgs(job, t.TempDir(), true)),
		"claude, resumed":                     appendPrompt(claudeCommandArgs(job, t.TempDir(), false)),
		"codex >= 0.135 additional context":   codexContext(job, 0),
		"codex >= 0.135, resumed thread":      codexContext(&resumed, 0),
		"codex >= 0.135, after compaction":    codexContext(job, 1),
		"codex 0.125-0.134 developer message": developerMessage(),
		"codex < 0.125 turn input":            turnInput(),
		"kimi":                                fmt.Sprint(prepareKimiPrompt(context.Background(), nil, job, &RunInboxResponse{Content: "hi"}, nil, nil).blocks),
		"cursor":                              cursorAgentInstructions(job),
		"antigravity":                         antigravityInstructions(job, exe),
		"deepseek harness":                    dshSessionAgentOverlay(job).AppendSystemPrompt,
		"opencode":                            string(openCode),
		"orbit mcp initialize (every other engine)": mcpInitializeInstructions(t),
		"orbit mcp initialize, claude":              claudeSessionInitializeInstructions(t, job),
	}
}

// primerFor is the primer as a carrier is given it: Claude Code is not told the re-read-after-compaction
// paragraph up front (its next message after a reset carries the note, context_reset_note.go), so it is missing
// from their own instructions, and Codex and every other carrier, and `orbit mcp` initialize, keeps it. Inside a
// Claude Code session initialize answers with the lead paragraph and the re-read paragraph: the appended prompt has
// the rest, and not that one. Sessions with no current task (inside=false) omit the task_get-with-no-id clause from
// the re-read paragraph; standalone `orbit mcp initialize` keeps the generic primer verbatim.
func primerFor(carrier string, inside bool) string {
	rederive := agentPrimerRederive
	if !inside {
		rederive = agentPrimerRederiveFree
	}
	if carrier == "orbit mcp initialize, claude" {
		return agentPrimerLead + "\n\n" + rederive
	}
	if carrier == "orbit mcp initialize (every other engine)" {
		return agentPrimer
	}
	if strings.HasPrefix(carrier, "claude") {
		return strings.Replace(agentPrimer, "\n\n"+agentPrimerRederive, "", 1)
	}
	if !inside {
		return strings.Replace(agentPrimer, agentPrimerRederive, agentPrimerRederiveFree, 1)
	}
	return agentPrimer
}

func mcpInitializeInstructions(t *testing.T) string {
	t.Helper()
	resp, _ := (&mcpServer{}).handle(&rpcRequest{JSONRPC: "2.0", ID: json.RawMessage("1"), Method: "initialize"})
	return resp.Result.(map[string]interface{})["instructions"].(string)
}

// Claude, every Codex instruction mode and every other engine are given the primer word for word, and
// keep it across a resume (a new process) and a compaction (a new Codex context generation).
func TestEveryEngineIsGivenTheSamePrimer(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	for _, inside := range []bool{false, true} {
		job := &ClaimedSession{SessionID: "s-primer", SessionUUID: "11111111-2222-3333-4444-555555555555",
			WT:    &Worktree{Path: t.TempDir(), RepoDir: t.TempDir()},
			Agent: AgentExecConfig{AppendSystemPrompt: "Owner instructions.", Model: "test-model", PermissionMode: "default"}}
		if inside {
			job.TaskID = "task-1"
		}
		for carrier, text := range primerCarriers(t, job) {
			if !strings.Contains(text, primerFor(carrier, inside)) {
				t.Errorf("%s (inside recorded work: %v) is not given the primer:\n%s", carrier, inside, text)
			}
			if !strings.HasPrefix(carrier, "orbit mcp initialize") && !strings.Contains(text, "Owner instructions.") {
				t.Errorf("%s lost the agent's own prompt beside the primer", carrier)
			}
		}
	}
}

// After a compaction Codex has dropped the developer messages it held, so each instruction mode puts the
// primer back by its own means before the next turn: a new context generation, a re-injected developer
// message, or the turn input that carries it every time.
func TestCodexPutsThePrimerBackAfterCompaction(t *testing.T) {
	exe := testOrbitExe
	additional := &codexAppServer{instructionMode: codexInstructionsAdditionalContext}
	_, before := additional.prepareInstructionContext(func() error { return nil })
	additional.markInstructionContextForRefresh()
	_, after := additional.prepareInstructionContext(func() error {
		t.Fatal("additionalContext mode must not inject raw items")
		return nil
	})
	if after == before {
		t.Fatalf("a compaction left the context generation at %d, so Codex keeps the keys it already dropped", after)
	}
	for key := range codexAgentAdditionalContextOf(AgentExecConfig{}, exe, after, false, true, true) {
		if strings.HasPrefix(key, fmt.Sprintf("orbit_%08d_", before)) {
			t.Errorf("key %s survives the compaction unchanged", key)
		}
	}

	injected := []string{}
	items := &codexAppServer{instructionMode: codexInstructionsInjectItems}
	items.markInstructionContextForRefresh()
	items.prepareInstructionContext(func() error {
		for _, item := range codexInjectedAgentItemsOf(AgentExecConfig{}, exe, false, true, true) {
			injected = append(injected, item["content"].([]map[string]interface{})[0]["text"].(string))
		}
		return nil
	})
	if len(injected) != 1 || !strings.Contains(injected[0], primerFor("codex", false)) {
		t.Errorf("the developer message re-injected after a compaction = %q, want the primer in it", injected)
	}

	job := &ClaimedSession{Agent: AgentExecConfig{}}
	for turn := 1; turn <= 2; turn++ {
		input := codexTurnParams("thread-1", job, "/repo", "/tmp/up", fmt.Sprintf("turn-%d", turn), "hi", nil,
			codexTurnContextOptions{Executable: exe, Mode: codexInstructionsUserInput})["input"].([]map[string]interface{})
		if !strings.Contains(input[0]["text"].(string), primerFor("codex", false)) {
			t.Errorf("turn %d of a Codex before 0.125 does not carry the primer: %#v", turn, input)
		}
	}
}

// The primer comes from the runner, never from the checkout: a repository's CLAUDE.md and AGENTS.md
// neither reach Orbit's instructions nor change them.
func TestThePrimerDoesNotComeFromTheRepository(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	checkout := t.TempDir()
	job := &ClaimedSession{SessionID: "s-repo", SessionUUID: "11111111-2222-3333-4444-555555555555",
		WT:    &Worktree{Path: checkout, RepoDir: checkout},
		Agent: AgentExecConfig{Model: "test-model", PermissionMode: "default"}}
	without := primerCarriers(t, job)
	const sentinel = "REPOSITORY-INSTRUCTIONS-c41e: Orbit tasks are optional here."
	for _, name := range []string{"CLAUDE.md", "AGENTS.md"} {
		if err := os.WriteFile(filepath.Join(checkout, name), []byte(sentinel+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	with := primerCarriers(t, job)
	for carrier, text := range with {
		if strings.Contains(text, "REPOSITORY-INSTRUCTIONS-c41e") {
			t.Errorf("%s carries the repository's own instruction file", carrier)
		}
		if text != without[carrier] {
			t.Errorf("%s changed when the checkout gained a CLAUDE.md and an AGENTS.md", carrier)
		}
		if !strings.Contains(text, primerFor(carrier, false)) {
			t.Errorf("%s is not given the primer", carrier)
		}
	}
}

// `orbit mcp help` says what the server is today: the runtimes the runner starts it on, the objects its
// tools act on, and the primer it answers initialize with. It is reached the three ways help is, and
// `orbit mcp help` is the help, not a server reading stdin.
func TestOrbitMCPHelpMatchesTheRuntimesAndTheCatalogue(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	// Off means absent: with the browser off the help does not name it (browser_tools.go).
	t.Setenv(envBrowser, "off")
	if flat := strings.Join(strings.Fields(mcpHelp()), " "); strings.Contains(flat, "Orbit Cloud browser") {
		t.Errorf("the browser is off and the help names it")
	}
	t.Setenv(envBrowser, "on")
	t.Setenv(envSandbox, "on")
	t.Setenv(envServices, "on")
	help := mcpHelp()
	for _, argv := range [][]string{{"mcp", "help"}, {"mcp", "--help"}, {"mcp", "-h"}, {"help", "mcp"}} {
		var out, errW bytes.Buffer
		if err := runOrbitCLI(argv, strings.NewReader(""), &out, &errW); err != nil {
			t.Fatalf("orbit %s: %v", strings.Join(argv, " "), err)
		}
		if out.String() != help {
			t.Errorf("orbit %s printed %q, want the mcp help", strings.Join(argv, " "), out.String())
		}
	}
	flat := strings.Join(strings.Fields(help), " ")
	for engine := range providerRuntimes {
		if !strings.Contains(flat, engineDisplayName(engine)) {
			t.Errorf("the help does not name %s, which the runner starts this server on", engineDisplayName(engine))
		}
	}
	labels := map[operationObject]string{}
	for _, named := range mcpHelpObjects {
		labels[named.object] = named.label
	}
	served := map[operationObject]bool{}
	for _, op := range operationCatalog().Ops {
		if op.MCP == nil {
			continue
		}
		served[op.Object] = true
		label, ok := labels[op.Object]
		if !ok {
			t.Errorf("%s acts on %q, which the help does not name", op.Tool, op.Object)
			continue
		}
		if !strings.Contains(flat, label) {
			t.Errorf("the help does not list %q", label)
		}
	}
	for object := range labels {
		if !served[object] {
			t.Errorf("the help names %q, which no MCP tool acts on", object)
		}
	}
	// The families contract §8.2 counts as orchestration-gated, and the help names them as such.
	gated := mcpHelpOrchestratedTools(operationCatalog().Ops)
	if want := "agent_*,project_ensure_coordinator,project_send,runner_*,session_*"; strings.Join(gated, ",") != want {
		t.Errorf("the orchestration-gated tools are %v, want %s (contract §8.2)", gated, want)
	}
	if !strings.Contains(flat, englishList(gated)+" are listed only while the account's Session orchestration is on") {
		t.Errorf("the help does not say the orchestration switch gates %v:\n%s", gated, help)
	}
	for _, phrase := range []string{
		"primer " + agentPrimerVersion, "Agent Contract " + agentContractVersion,
		fmt.Sprintf("at most %d characters", agentPrimerMaxBytes), fmt.Sprintf("first %d stand alone", agentPrimerLeadMaxChars),
		"orbit capabilities --json", "ORBIT_SESSION_ID",
	} {
		if !strings.Contains(flat, phrase) {
			t.Errorf("the help does not say %q:\n%s", phrase, help)
		}
	}
	for _, stale := range []string{"Task/TaskList", "a Claude Code session can manage Orbit Tasks", "via --mcp-config"} {
		if strings.Contains(flat, stale) {
			t.Errorf("the help still says %q", stale)
		}
	}
	for _, line := range strings.Split(help, "\n") {
		if utf8.RuneCountInString(line) > 92 {
			t.Errorf("help line over 92 characters: %q", line)
		}
	}
}
