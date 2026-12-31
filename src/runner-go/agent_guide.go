package main

import (
	"encoding/json"
	"fmt"
	"io"
	"strings"
)

// The Orbit guide: the operation catalogue arranged by what a person asks for (docs/orbit-agent-contract.md
// §1.3, §2.5). It is one catalogued operation with two doors — the MCP tool `guide` and `orbit guide` — and
// both answer the same document:
//
//   - with no topic, the index: the five objects and the question each answers, the contract's intent
//     routes (R1.x) each with the operations and the topic that covers it, the routing rules, and the topics;
//   - with a topic, that topic's shortest recipe: its steps in order, each a catalogued operation with its
//     MCP tool and CLI argv, whether it is available here and why not, whether it writes and who must
//     approve, a minimal example on both surfaces and what proves it succeeded — and the rules that span
//     the tools, which the tools' own descriptions used to repeat.
//
// Everything a step says about its operation comes from the catalogue row; a topic adds only the order,
// why each step is there, and the arguments that make the generic example this recipe's. It is read-only
// and always listed, whatever the session's switches, so that an agent whose tools are missing can still
// learn why. The routes and objects are held to contracts/orbit-agent.contract.json by
// TestGuideRoutesAreTheContractsRoutes.

// agentGuideVersion is the version of the guide's content and shape. A topic added, removed or rewritten
// is a new version.
const agentGuideVersion = "1.5.0"

// guideObject is one of the contract's five objects (§1.1) and the question it answers.
type guideObject struct {
	ID       string `json:"id"`
	Question string `json:"question"`
}

var guideObjects = []guideObject{
	{"project", "What is the whole thing for, and what settles it?"},
	{"task", "What is the one piece of work?"},
	{"task_list", "How is this class of work dispatched?"},
	{"session", "What is running right now?"},
	{"agent", "Where does it run, and under which identity?"},
}

// guideRoute is one row of the contract's routing table (R1): what the person says, the object it
// belongs to, the operations that answer it, and the topic that walks through them. "none" is a valid
// object: not every request is an Orbit write.
type guideRoute struct {
	Route  string
	Intent string
	Object string
	Topic  string
	Ops    []string
}

var guideRoutes = []guideRoute{
	{"R1.1", "Remember this, file it, do it later, someone should fix it", "task", "task-create", []string{"task_create"}},
	{"R1.2", "Keep this plan: it is already worked out and counted", "task[]", "task-batch", []string{"task_create_batch"}},
	{"R1.3", "Set up this whole body of work, with its own goal and acceptance (3+ dependent steps, or several agents over days)", "project", "project-create", []string{"project_create"}},
	{"R1.4", "Run it now; it is already recorded", "task", "task-start", []string{"task_start"}},
	{"R1.5", "Run it now; it is not recorded yet", "task", "task-start", []string{"task_create"}},
	{"R1.6", "Do it at a set time", "task", "task-schedule", []string{"task_create", "task_update"}},
	{"R1.7", "Hand this to another agent as its own conversation", "session", "delegate", []string{"session_create"}},
	{"R1.8", "What is the state of this project, task or session?", "none", "inspect", []string{"project_get", "task_get", "task_list", "session_get"}},
	{"R1.9", "Wait for it to finish", "watch", "wait", []string{"task_await", "session_await", "watch_create"}},
	{"R1.10", "Remember this lesson or pitfall about a file or a pattern", "wiki", "wiki", []string{"wiki_search", "wiki_propose", "wiki_note"}},
	{"R1.11", "Keep this file, or read one back", "file", "files", []string{"file_upload", "file_fetch", "file_list", "drive_put", "drive_get", "drive_list", "drive_move", "drive_delete", "drive_sync"}},
	{"R1.12", "This class of work needs its own dispatch policy", "task_list", "task-list", []string{"tasklist_create", "tasklist_update"}},
	{"R1.13", "Which agent should run this, or change an agent's defaults", "agent", "agent", []string{"agent_list", "agent_create", "agent_update"}},
	{"R1.14", "Answer, explain, or edit code", "none", "", nil},
	{"R1.15", "Change a runner's capacity (its Max Concurrent)", "owner_request", "owner-request", []string{"runner_list", "request_owner_action"}},
	{"R1.16", "Preview a sandbox app, or host a persistent service on Orbit Cloud", "none", "service", []string{"sandbox_expose", "service_create", "service_deploy"}},
}

// guideRules are the contract's routing rules R2–R5, as contracts/orbit-agent.contract.json states them.
var guideRules = []string{
	"R2: The smaller object wins: one task beats a project; one task beats a batch of one.",
	"R3: Never double-record: not a task per step of the current task, not a task for the current task, not a session to do what this turn can do.",
	"R4: Read before write when the destination is uncertain: task_list --project-id, project_get, or task_create_batch dryRun.",
	"R5: An engine plan/todo is private scratch; never call it an Orbit record, never claim a task without its id, never refuse to record work because a private plan covers it.",
}

// The ways to show the user a web app from a sandbox. None seeds the checkout, which can carry a .env: the first two copy
// what a finished result needs, and live edits mount the worktree with its secret files left out.
const (
	staticPreviewRecipe = "Static app (plain files, or a build that outputs them): build it on this machine; sandbox_create with no seed; once it is RUNNING, copy only the build output, " +
		"such as `orbit sandbox cp dist <id>:/work`; then sandbox_expose with port 8080 and command `python3 -m http.server 8080 --directory /work/dist`. " +
		"With no build step, first put just the files the page loads in a folder of their own and copy that."
	serverPreviewRecipe = "App with a server or database: sandbox_create with no seed; put the source it needs in a folder outside the checkout, without .env and .git, " +
		"such as `mkdir -p /tmp/app && tar -c --exclude='.env*' --exclude=.git --exclude=node_modules . | tar -x -C /tmp/app`, and copy it with `orbit sandbox cp /tmp/app <id>:/work`; " +
		"install and build inside the sandbox with bg_run {sandbox}; write one start script there that starts the database, then runs the server in the foreground, and that can run again after a wake " +
		"(Postgres does not run as root: start it as the postgres user); then sandbox_expose with the server's port and that script as the command, such as `bash /work/app/start.sh`."
	liveEditRecipe = "Live edits let the user see changes as they are made. For a finished result use the recipes above. For live edits, " +
		"first look for secret files (not source code), ignored ones too: `find . -name node_modules -prune -o -type f -print | grep -iE '\\.env|secret|credential|token|npmrc|\\.(pem|key|p12)$'`. " +
		"sandbox_create with no seed; sandbox_mount with readOnly true, local [`APP/node_modules`] and exclude [`.env`, `.env.*`, `*.pem`, `*.key`] plus every other secret file found, by name; " +
		"install with bg_run {sandbox}: `cd /mnt/worktree/APP && npm ci`; sandbox_expose with port 5173, cwd `/mnt/worktree/APP` and command " +
		"`exec env CHOKIDAR_USEPOLLING=1 CHOKIDAR_INTERVAL=300 __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=.orbitd.app node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5173 --strictPort`. " +
		"No file events reach a mount, so the dev server must poll (interval 1000 for a large app). The allowed host and flags are Vite's: give another dev server its own polling and allowed-host settings, " +
		"and put its build folder in local too. For a plain page, install vite in /work/tools and run it from there, with a --config file there that sets cacheDir to /work/vite-cache. Never run `python3 -m http.server` on a mount: it serves every file."
	liveEditRecovery = "On Orbit Cloud runners, live edits survive failed runs. Start again reconnects the files at the same link. For older previews or other runners, use sandbox_wake if stopped, then the same sandbox_mount and sandbox_expose. " +
		"After an unmount, Start again needs the agent to mount read-only again."
)

// guideStep is one step of a recipe: a catalogued operation, why it is there, and the arguments that make
// the catalogue's minimal example this recipe's. A nil value leaves that field out of the example.
type guideStep struct {
	Op       string
	Why      string
	Optional bool
	Example  map[string]interface{}
}

type guideTopic struct {
	ID     string
	Intent string
	// Asks are things a person says that this topic answers, as they would say them: what lets an agent tie
	// the person's words to the recipe, and the examples the person's own guide shows (agent_tools_guide.go).
	Asks    []string
	Steps   []guideStep
	Rules   []string
	Done    string
	Related []string
}

var worktreeMountGuide = []string{
	mountAvailability,
	"`/mnt/worktree` is the session's worktree on its runner, read and written over the sandbox's connection. " +
		"Use it to read code, to edit a modest number of files, and to build and test with caches and outputs on the sandbox's volume.",
	"What this exposes. " + mountDisclosure,
	"The mount is slower than the sandbox's own disk; the sandbox_mount tool's description gives the lab figures. " +
		"A Cloud runner may carry the mount straight to the sandbox and falls back to the relay within about 5 s if that drops.",
	"Changes are written behind: the sandbox answers a change once it has queued it, and a process sees its own changes at once. " +
		"The mounting session's bg_run and orbit sandbox exec report a command's exit only once every change it made is on the runner, " +
		"and name in its output any change the runner refused (a read-only path, no space left, a cap) or could not apply; the sandbox_mount tool's description has the details.",
	mountGit,
	"Send bulk file generation and large writes to `/work`, `$HOME`, `$TMPDIR` or a worktree-relative directory backed by the sandbox's disk " +
		"(`mountLocal` on create, wake or bg_run, `local` on sandbox_mount). Use local directories for `node_modules/`, `.venv/`, `target/` or `dist/`. " +
		mountLocalAdvice + " Each local directory hides the runner's copy and is kept per worktree. Copy out what the session needs through the mount or with `orbit sandbox cp`.",
	"Keep Go's cache off the mount and use `go build -o /work/bin/app`. For Rust set `CARGO_TARGET_DIR=/work/target`. For Python use `python -m venv /work/venv`.",
	mountIgnoredAdvice,
	mountFreshness,
	"A runner update or restart, a dead daemon or a relay outage longer than 60 s ends the mount. " +
		"Programs with open files can get `EIO` or `ENOTCONN` and must reopen the files. While the run and session still live, a standing mount can recover " +
		"up to three times in ten minutes. A per-call mount ends when its last holder exits and has no automatic recovery. A run stop, the mounting session ending or an explicit unmount also ends the mount.",
	"Locks stay on the side that took them. Run a package manager on only one side at a time. " +
		"Extended attributes, new hard links, writes to multiply linked files, `fallocate`, `O_TMPFILE` and `RENAME_EXCHANGE` are refused. " +
		"`RENAME_NOREPLACE` checks the sandbox's view, so a name recently created on the runner can still be replaced. " +
		"Engine configuration, git hooks, hook managers' files and CI files are read-only. The worktree's own `.git` is read-only; nested repositories are hidden.",
}

// guideTopics is every topic, in the order the index lists them.
var guideTopics = []guideTopic{
	{
		ID:     "task-create",
		Asks:   []string{"File this for later: the staging API key needs rotating.", "Someone should fix the flaky watch test."},
		Intent: "Record one piece of work the user wants kept, followed up or done later.",
		Steps: []guideStep{
			{Op: "task_list", Optional: true, Why: "When the work may already be recorded, or you are not sure which project it belongs to, read before you write (R4).",
				Example: map[string]interface{}{"projectId": "<projectId>", "status": "OPEN"}},
			{Op: "task_create", Why: "Write it. The call puts a confirmation card in front of the user and waits for their answer; nothing is written if they decline. A session's first 8 tasks (or the number the account owner set) are answered at once, with no one asked."},
			{Op: "task_get", Optional: true, Why: "Read it back when the claim matters.", Example: map[string]interface{}{"taskId": "<taskId>"}},
		},
		Rules: []string{
			"Say in a sentence or two what you are about to file and why, then call. The card is the user's yes: a declined card (APPROVAL_DECLINED) is a refusal, so do not create it another way. A chat answer is not a no: answer the owner, then call again, changed as agreed.",
			"Newly discovered work belongs in one task by default. Several related tasks from a plan already worked out are task-batch, written with their edges in one atomic call. A project is worth proposing only for a plan of 3+ dependent steps, or work that plainly wants several agents over days (project-create); proposing one does not block this call, and if the answer is no, or you did not ask, a task is the right record.",
			"Creating is not starting, and autoRunWhenReady is required: true makes an assigned task start by itself once every prerequisite is DONE and, in a project, the project has started; false keeps it recorded until someone starts it, which is what to pass when the person said nothing should run until they say so. To run it now pass startNow: true (task-start); at a set time, runAt (task-schedule).",
			"Ask the person what would settle the task before you write it, and pass their answer as acceptanceCriteria: the observable result a reader who did not watch the work can verify, where description says what work to perform. If they have not said, ask and end your turn with the question; never file criteria they did not state. Where one command decides it, pass acceptanceCommand with acceptanceExpectedExitCode and the task settles itself; a task filed with neither leaves its run no legal way to finish (ATTEMPT_ENDED_WITHOUT_JUDGMENT_PATH).",
			"Declare completionCriterion every time. EVIDENCE_JUDGMENT is work a reviewer settles: outside a project each evidence revision its run submits reaches this session as an <orbit-evidence-review> message to decide with task_evidence_decide, and the owner is asked only if you have not decided within 30 minutes. OWNER_CONFIRMED in no project takes ownerConfirmationReason. VERIFICATION with completionPolicy VERIFICATION_PASSED is a pure gate: pass verification: {title, assigneeId} in the same call. If TASK_CRITERION_SHAPE_ADVICE questions the criterion, adopt its suggestedCriterion or retry with completionCriterionOverrideReason.",
			"projectId files the task under a project (what the work is for) and listId under a dispatch policy; the two are orthogonal. parentTaskId makes it a subtask of a task in the same project. Order work with dependsOnTaskIds naming the subject of the work, never with preconditions written into the description. codeless: true marks work that produces no code.",
			"Key the create with an idempotencyKey derived from the work, so a retry after a timeout or in a later turn answers with the first task instead of filing a second.",
		},
		Done:    "The task_create receipt reads ok: true and outcome: written, with the task's id and status. Name it to the user as [title](orbit-task:<id>).",
		Related: []string{"task-batch", "project-create", "task-start", "task-schedule"},
	},
	{
		ID:     "task-batch",
		Asks:   []string{"Keep that plan in Orbit, in order.", "File these four steps so they run one after another."},
		Intent: "Keep a plan that is already worked out: several tasks with their order and parts, in one call.",
		Steps: []guideStep{
			{Op: "task_create_batch", Optional: true, Why: "When you are not sure where the plan files, judge it first: a dry run writes nothing, asks nobody, and answers where every item would land.",
				Example: map[string]interface{}{"dryRun": true, "idempotencyKey": nil}},
			{Op: "task_create_batch", Why: "Write the whole plan. One card covers every item, and nothing is written unless every item is valid."},
			{Op: "task_list", Optional: true, Why: "See the filed plan.", Example: map[string]interface{}{"projectId": "<projectId>"}},
		},
		Rules: []string{
			"A plan already worked out and counted is one task_create_batch (at most 50 items), not a task_create per step; a plan of one item is one task (R2).",
			"A later item depends on an earlier one without knowing its id: give the earlier item a ref and list it in the later item's dependsOnRefs. parentRef names an earlier item as this item's parent, so the plan lands as a tree: dependsOnRefs is when an item may run, parentRef what it is part of. dependsOnTaskIds and parentTaskId still name tasks that already exist.",
			"Ask, per item, what would settle it, and put the person's answer in that item's acceptanceCriteria; if they have not said it for every item, ask and end your turn. An item a single command decides takes acceptanceCommand with acceptanceExpectedExitCode.",
			"Every item declares completionCriterion. A VERIFICATION item with completionPolicy VERIFICATION_PASSED is a pure gate, paired by a later item's verifiesRef in the same call.",
			"Items are only recorded, except one carrying startNow: true, which the server starts within the minute. autoRunWhenReady is required on every item: true starts it by itself once it is ready, false holds it until someone starts it.",
			"Key the batch with an idempotencyKey: the same key answers with the tasks the first send wrote, item for item.",
		},
		Done:    "The receipt reads ok: true and outcome: written, with every item's id and status in input order, each echoing its ref.",
		Related: []string{"task-create", "project-create"},
	},
	{
		ID:     "project-create",
		Asks:   []string{"Set up the billing migration as a project, with what settles it."},
		Intent: "Record a whole body of work with its own goal and acceptance, coordinated from this conversation.",
		Steps: []guideStep{
			{Op: "project_create", Why: "Propose it in a sentence or two first; the card is the user's answer, and a yes makes this conversation the project's coordinator.",
				Example: map[string]interface{}{
					"goal": "<what the work is trying to achieve>",
					"acceptanceCriteriaItems": []interface{}{
						map[string]interface{}{"text": "<what would settle it>", "verificationMethod": "<how a reader checks it>"},
					},
				}},
			{Op: "task_create_batch", Optional: true, Why: "File its worked-out plan under it: give every item the projectId the project's receipt returned."},
		},
		Rules: []string{
			"A project is the exception to the smaller object (R2): propose one only for a plan already worked out that comes to 3 or more dependent steps, or work that plainly wants several agents over days. If they decline, a task is the right record; do not propose the same body of work twice.",
			"Call project_create from this same session, so this conversation becomes its coordinator; do not switch or open a session for it.",
			"Its acceptance is its own: each acceptanceCriteriaItems entry carries text and verificationMethod, and a task names the criterion it serves with criterionKey.",
			"Inside a task run, newly discovered work is filed as a task, which lands under the same project by itself; a separate undertaking may be put in front of the user with project_create.",
		},
		Done:    "The project_create receipt reads ok: true and outcome: written, with the project's id. Name it as [title](orbit-project:<id>).",
		Related: []string{"task-batch", "task-create", "landing"},
	},
	{
		ID:     "landing",
		Asks:   []string{"How does this project's work get verified and landed?", "Land tasks A and B together."},
		Intent: "Verify and land a project's finished work by its landing policy (Agent-First Landing).",
		Steps: []guideStep{
			{Op: "project_get", Why: "Read landingPolicy first: the sealed policyText, authority, hardGuardrails and policyRevision the Policy Gate judges by, or null when the project has none yet."},
			{Op: "project_request_start", Optional: true, Why: "Before Start: suggest a landingPolicy with the start request; the owner reviews it on the card and seals it when they press Start.",
				Example: map[string]interface{}{"landingPolicy": map[string]interface{}{"policyText": "<what must be verified before work lands>", "authority": "ASK_OWNER"}}},
			{Op: "landing_policy_propose_change", Optional: true, Why: "After Start the policy is the owner's: propose a change with a reason, and nothing changes until they confirm it."},
			{Op: "landing_submit_candidate", Optional: true, Why: "Submit DONE tasks (or explicit commits) as one Landing Candidate. Orbit prepares the tree (PREPARE_CANDIDATE), the Policy Gate plans and runs the checks (LANDING_STEP_SHELL and agent checks), judges them, and lands it (LAND_CANDIDATE) or asks the owner first."},
			{Op: "landing_hold_request", Optional: true, Why: "When Orbit says the same landing started over twice because the branch moved: ask the owner to hold the branch for it. Nothing is held until they approve; end it early with landing_hold_release."},
			{Op: "project_landing_get", Optional: true, Why: "Follow a candidate: its state, Inspection Plan, each step's status and liveness, skipped checks, gate verdict and landed SHA, beside the landingPolicy."},
		},
		Rules: []string{
			"The landing policy replaces the retired v1 landing check: there is no landingCheckCommand to set. Say what must be verified in policyText, and put a check that must always pass in hardGuardrails.",
			"A long check declares its own limit: give the SHELL hard guardrail (or planned step) timeoutSeconds, up to the 3-hour default, rather than a timeout flag inside its command. A step stopped at its limit is reported as STEP_WALL_TIMEOUT, an infrastructure item for the coordinator, not a failed check.",
			"Only the account owner edits the policy or approves, declines or cancels a candidate, in the Orbit app; no tool or command does it for them.",
			"Under authority ASK_OWNER a candidate that passes waits in AWAITING_OWNER; under AUTOMATIC it lands. Wait for it with task_await or watch_create rather than polling project_landing_get.",
		},
		Done:    "project_landing_get shows the candidate LANDED with its landedSha, or a terminal state with the gate's summary saying why.",
		Related: []string{"project-create", "inspect", "wait"},
	},
	{
		ID:     "task-start",
		Asks:   []string{"Run the recorded migration task now.", "Fix this now: file it and start it."},
		Intent: "Run work now: recorded work on its assignee, or new work created and started on one card.",
		Steps: []guideStep{
			{Op: "task_start", Why: "Recorded work runs now on its assignee; its prerequisites must be DONE.", Example: map[string]interface{}{"taskId": "<taskId>"}},
			{Op: "task_create", Optional: true, Why: "Work not recorded yet: create and start it on one card with startNow: true, and do not call task_start after.",
				Example: map[string]interface{}{"startNow": true}},
			{Op: "task_await", Optional: true, Why: "Be woken when the run ends instead of polling; end your turn after it."},
		},
		Rules: []string{
			"Start is its own decision: task_start runs recorded work, startNow: true records and starts it in one approval, runAt schedules one start, and autoRunWhenReady: true starts an assigned task by itself once it is ready.",
			"After startNow do not ask the person a second time and do not call task_start; never start a task they said must wait.",
		},
		Done:    "task_start's receipt names the started (or resumed) session's id and status; a startNow create's receipt carries it as start.sessionId.",
		Related: []string{"task-create", "wait"},
	},
	{
		ID:     "task-schedule",
		Asks:   []string{"Run the release checklist at 09:00 tomorrow."},
		Intent: "Have the server start work once, at a set time.",
		Steps: []guideStep{
			{Op: "task_create", Why: "New work: create it with runAt.", Example: map[string]interface{}{"runAt": "<ISO 8601 date-time with zone>"}},
			{Op: "task_update", Optional: true, Why: "Recorded work: set its runAt.", Example: map[string]interface{}{"taskId": "<taskId>", "runAt": "<ISO 8601 date-time with zone>"}},
		},
		Rules: []string{
			"runAt is a one-time scheduled start, not a deadline (that is dueDate): the server's once-a-minute scan starts the task once the time has come. startNow and runAt are exclusive.",
			"Write the time in ISO 8601 with its zone, and say it back to the person in theirs.",
		},
		Done:    "The receipt reads ok: true and outcome: written, and the task carries runAt as written.",
		Related: []string{"task-create", "task-start"},
	},
	{
		ID:     "delegate",
		Asks:   []string{"Have another agent look into the failing deploy while we keep going."},
		Intent: "Hand work that should run now to another agent as its own conversation.",
		Steps: []guideStep{
			{Op: "session_create", Why: "Open the conversation on an agent; the sub-session follows its own permission mode."},
			{Op: "session_await", Optional: true, Why: "Be woken when it finishes a turn; end your turn after it."},
		},
		Rules: []string{
			"For a self-contained handoff whose result belongs in this conversation, use the delegate tool. It does not require Session orchestration. " + delegatePlacementGuide,
			"Session, agent and runner tools exist only while the account's Session orchestration switch is on. Without them do not try `orbit session`: record the work as a task (task-create), tell the user the switch is in Settings -> Session orchestration, and never claim a delegation.",
			"Never open a session for what this turn can do, or for work already recorded as this session's task (R3). Work the user wants tracked is a task first: a session is one execution and can end, the task outlives it.",
		},
		Done:    "session_create's receipt names the new session's id and status. Name it as [title](orbit-session:<id>).",
		Related: []string{"task-create", "wait"},
	},
	{
		ID:     "inspect",
		Asks:   []string{"What is still open in the agent-contract project?", "Where is that task now?"},
		Intent: "Read the state of a project, a task or a session before deciding anything.",
		Steps: []guideStep{
			{Op: "project_get", Optional: true, Why: "A project's goal, acceptance criteria, instructions, blockers, task counts and landingPolicy."},
			{Op: "task_get", Why: "One task in full, with its comments and sessions; with no id, the task this session runs.", Example: map[string]interface{}{"taskId": "<taskId>"}},
			{Op: "task_list", Optional: true, Why: "Tasks filtered by project, status, list or label, as compact rows.", Example: map[string]interface{}{"projectId": "<projectId>"}},
			{Op: "session_get", Optional: true, Why: "One session's record: over when `released`; failed when released with `lastTurnOutcome` FAILED and no endReason; working when `phase` is RUNNING; `waitingOn` names what holds it."},
		},
		Rules: []string{
			"After a compaction or a resume, read the object again: never rebuild an id, a status or an approval from memory or a summary.",
			"There is no project list: a project id comes from a task's projectId, the project's page, or the user.",
			"Reads ask nobody and are safe to retry.",
		},
		Done:    "The document the read returned; quote ids from it, not from memory.",
		Related: []string{"wait"},
	},
	{
		ID:     "wait",
		Asks:   []string{"Tell me when those three tasks are done."},
		Intent: "Wait for Orbit work to finish without holding the turn open.",
		Steps: []guideStep{
			{Op: "task_await", Why: "Tasks reaching a status: create the wait and end your turn; Orbit starts a new one when it holds."},
			{Op: "session_await", Optional: true, Why: "Sessions finishing a turn."},
			{Op: "watch_create", Optional: true, Why: "Any other condition on Orbit's own objects."},
		},
		Rules: []string{
			"Do not poll with sleep, Bash loops, background jobs or schedule_wakeup: create the wait and end your turn. Orbit holds it on the server and starts a turn in this session with a structured payload when it holds, even if this engine was recycled meanwhile.",
			"Give a wait an idempotencyKey, so a retry does not create a second one.",
		},
		Done:    "The await's receipt names the watch it created; the wake-up arrives as a new turn saying what changed.",
		Related: []string{"task-start", "delegate"},
	},
	{
		ID:     "wiki",
		Asks:   []string{"Remember this pitfall about the migration ledger."},
		Intent: "Find what is already known about a file or a pattern, and keep what you learned.",
		Steps: []guideStep{
			{Op: "wiki_search", Why: "Search by the file's path, or by words, before changing it or proposing: a near neighbour is better reinforced than duplicated."},
			{Op: "wiki_get", Optional: true, Why: "Read an entry in full, with the records it came from."},
			{Op: "wiki_propose", Optional: true, Why: "Record what you learned; the space's review mode decides, not you."},
			{Op: "wiki_note", Optional: true, Why: "Leave a claim for maintenance to check against the records."},
		},
		Rules: []string{
			"Before changing a file, search the wiki with its path for known pitfalls.",
			"Read an entry's sources before relying on it, and weigh an old one against the code.",
		},
		Done:    "wiki_propose answers with what the review mode did with the proposal, as its outputSchema states.",
		Related: []string{"files"},
	},
	{
		ID:     "files",
		Asks:   []string{"Keep this screenshot with the task."},
		Intent: "Keep a screenshot, report or log in Orbit instead of the repository, or read one back.",
		Steps: []guideStep{
			{Op: "file_upload", Why: "Keep a file from this session's checkout, uploads directory or a mounted Drive."},
			{Op: "file_list", Optional: true, Why: "What this task's sessions have uploaded."},
			{Op: "file_fetch", Optional: true, Why: "Read a file back by id."},
			{Op: "drive_put", Optional: true, Why: "Keep a local file on the owner's drive.", Example: map[string]interface{}{"localPath": "report.md", "path": "/reports/report.md"}},
			{Op: "drive_get", Optional: true, Why: "Download a drive file into session uploads.", Example: map[string]interface{}{"path": "/reports/report.md"}},
			{Op: "drive_list", Optional: true, Why: "List a folder on the owner's drive."},
			{Op: "drive_move", Optional: true, Why: "Move a drive entry.", Example: map[string]interface{}{"from": "/reports/report.md", "to": "/archive/report.md"}},
			{Op: "drive_delete", Optional: true, Why: "Move a drive entry to the owner's Trash.", Example: map[string]interface{}{"path": "/archive/report.md"}},
			{Op: "drive_sync", Optional: true, Why: "Copy a whole directory to the owner's Drive in the background.", Example: map[string]interface{}{"localPath": "out", "path": "/Reports/out"}},
		},
		Rules: []string{
			"A file linked in a reply reaches the user only from the working directory or this session's uploads directory: copy it there first, and keep files that do not belong in the repository out of the checkout.",
			"Cite an uploaded file in evidence as a FILE check, by the id file_upload returned. A drive path is refused as a FILE check: file_upload the drive file and cite that id.",
		},
		Done:    "file_upload answers the file's id, sha256, sizeBytes and an orbit-attachment: link to put in a reply.",
		Related: []string{"finish-task"},
	},
	{
		ID:     "task-list",
		Asks:   []string{"Run at most two of these at a time."},
		Intent: "Give a class of work its own dispatch policy: a concurrency cap, a pause, standing instructions.",
		Steps: []guideStep{
			{Op: "tasklist_list", Optional: true, Why: "The lists that exist."},
			{Op: "tasklist_create", Why: "A new list."},
			{Op: "tasklist_update", Optional: true, Why: "Its maxConcurrent, its pause, or the instructions spliced into each run's prompt."},
		},
		Rules: []string{
			"Most tasks need no list. A list decides when work may run, never what the work is: it is not a plan, a project or a folder.",
			"Pausing holds dispatch; it does not stop runs already in flight, and a paused list stays paused until someone unpauses it.",
		},
		Done:    "The receipt reads ok: true and outcome: written, with the list's id.",
		Related: []string{"task-create"},
	},
	{
		ID:     "agent",
		Asks:   []string{"Which agent should run this?"},
		Intent: "Choose where work runs and under which identity, or change an agent's defaults.",
		Steps: []guideStep{
			{Op: "agent_list", Why: "The agents (workspaces) there are, where each runs and under which identity."},
			{Op: "agent_update", Optional: true, Why: "Change one's defaults; the owner answers a card first."},
			{Op: "agent_create", Optional: true, Why: "A new agent; the owner answers a card first."},
		},
		Rules: []string{
			"The whole agent family needs Session orchestration; without it, assign tasks to the agents a task row already names.",
			"An agent holds no engine or provider of its own: a task or a session pins those.",
		},
		Done:    "The agent receipt's id and status, once the owner's card answer allowed it.",
		Related: []string{"delegate"},
	},
	{
		ID:     "sandbox",
		Asks:   []string{"Run the database tests as root on a clean Linux machine.", "Check this on a machine with Postgres.", "Build me a web app I can open on my phone.", "I want to see my changes as I edit."},
		Intent: "Run a check on cloud computing resources in an isolated Orbit Cloud sandbox, apart from this machine: untrusted code, root, another OS, a service such as Postgres, or a heavy check such as a full test suite. Cite the job. Or show the user a web app at a link they can open.",
		Steps: []guideStep{
			{Op: "sandbox_list", Optional: true, Why: "Look for a running or wakeable sandbox before creating one."},
			{Op: "sandbox_create", Why: "purpose is required: the owner's title. Answers RESOLVING; woken when RUNNING or FAILED. For a web app preview leave seed out. seed checkout copies into /work (C:\\work on Windows, /Users/orbit/work on macOS)."},
			{Op: "sandbox_wake", Optional: true, Why: "Bring a stopped sandbox back as it was; the wake does not reseed /work and does not restart its services."},
			{Op: "sandbox_mount", Optional: true, Why: "Expose this session's worktree at /mnt/worktree for the run. Choose readOnly, or use bg_run with mount for one command."},
			{Op: "bg_run", Why: "Run the check in it with the sandbox argument; the job is recorded like any other and is what evidence cites as a TOOL_CALL."},
			{Op: "sandbox_expose", Optional: true, Why: "Show the user a web app: expose a port (1024-65535) of a running Linux sandbox on an HTTPS preview URL, with the command that starts the app. The recipes are in the rules.",
				Example: map[string]interface{}{"id": "sbx_1", "port": 8080, "command": "python3 -m http.server 8080 --directory /work/dist"}},
			{Op: "sandbox_unexpose", Optional: true, Why: "Close an exposed preview port and tear down its active connections."},
			{Op: "sandbox_extend", Optional: true, Why: "A long run needs more time than its TTL (default 120 minutes), up to 8 hours per run."},
			{Op: "sandbox_unmount", Optional: true, Why: "End the mount while the sandbox keeps running."},
			{Op: "sandbox_stop", Why: "Stop it when you are done, but not while the user is to open its preview: stopping it stops the link. Linux files are kept until the purge date. Stopping one that has not run yet cancels it: nothing is kept and it cannot be woken. Android apps and data are discarded."},
			{Op: "sandbox_delete", Optional: true, Why: "Delete it and its storage when nothing in it is worth keeping."},
		},
		Rules: []string{
			"For Android, build the app and test APKs on the runner or in a Linux sandbox and copy them to the runner. Create with kind android and profile api36-phone or api36-tablet. When RUNNING, start orbit sandbox adb ID with bg_run on the runner. Use the printed serial with adb -s SERIAL install -r -t APP.apk, reverse tcp:8080 tcp:8080, shell am instrument -w PACKAGE/RUNNER, or exec-out screencap -p. Capture a PNG with orbit sandbox screenshot ID --out PATH. orbit sandbox reset ID restores the clean device. Reconnect and reinstall after reset. Stopping Android discards the device.",
			sandboxMacosGuide,
			"seed checkout copies whatever the checkout holds, a .env included, into the sandbox, and it stays there for up to 30 days after the sandbox stops. Seed only a checkout you would put there.",
			"A wake does not reseed: /work is as the sandbox left it, so copy newer changes in with `orbit sandbox cp`, and start its services again (Postgres included).",
			sandboxMemoryGuide,
			"Run services as root or on high ports: file capabilities are not kept.",
			staticPreviewRecipe,
			serverPreviewRecipe,
			liveEditRecipe,
			liveEditRecovery,
			"In every recipe bind any address including 127.0.0.1 and use a port 1024-65535 (not 7420 or 7421). Pass the command to sandbox_expose rather than starting the app with bg_run, which is stopped 10 minutes after its last client detaches: " +
				"Orbit keeps the exposed command running and starts it again after each wake. state LIVE says the app answers on its port; FAILED or PREVIEW_START_FAILED says why it does not. " +
				"STARTING after 60 seconds: it has 180 in all, so read sandbox_list until LIVE or FAILED. " +
				"To look inside, run `orbit sandbox exec <id> -- curl localhost:<port>`. " + previewCommandSecretAdvice,
			"Give the user the URL sandbox_expose returned, never a localhost link to an Orbit Cloud runner or a sandbox, and say who can open it: \"" + previewWhoCanOpen + "\" The link is owner-only. " + previewPublicAdvice,
			"sandbox_create and sandbox_wake are refused in Plan and Don't Ask modes. Where the tools are absent, this server has no sandboxes.",
			"The account's owner can turn sandboxes off in Settings. Then sandbox_create and sandbox_wake are refused SANDBOXES_TURNED_OFF, and a sandbox that was running stopped with the reason TURNED_OFF_IN_SETTINGS, its files kept as after any stop. Only the owner turns them on again, at [Sandboxes](orbit-settings:sandboxesEnabled): say so and do not retry. settings_propose can ask to turn them off, never on.",
			sandboxQueueAdvice + " A receipt that says QUEUED gives its position; nothing is stopped to make room. One too large for Orbit Cloud even with nothing else running says SANDBOX_NO_CAPACITY: a create ends FAILED with nothing kept, and a wake leaves it STOPPED with its files. Ask for less cpu.",
			sandboxKeptLimitNote,
			mountAvailability + " Mounts expose the session's worktree at `/mnt/worktree` (read-only or read-write); keep bulk writes, caches and binaries in `/work`, `$HOME`, `$TMPDIR` or `mountLocal` directories. See `sandbox_mount` for the full mount contract.",
		},
		Done:    "bg_run returned a job id for the check inside the sandbox, and the sandbox is stopped. For a web app: sandbox_expose returned a url with state LIVE, the user has that url, and the sandbox is left running.",
		Related: []string{"service", "finish-task"},
	},
	{
		ID:     "service",
		Asks:   []string{"Deploy this web app as a persistent hosted service.", "Check the logs or restart my hosted service."},
		Intent: "Run a persistent Orbit Cloud hosted service, of one program or several components such as a web server and its Postgres, with one HTTPS URL, write-only secrets, and redacted logs.",
		Steps: []guideStep{
			{Op: "service_list", Optional: true, Why: "Check existing hosted services first (an account is capped at 3 hosted services)."},
			{Op: "service_create", Why: "Create the service from a running Linux sandbox or a public OCI image. List the folders the app writes data to in `folders`, beside those its image declares, and choose the disk's size. Always files an owner confirmation card in every permission mode (standing compute cost).",
				Example: map[string]interface{}{"name": "photos", "from": map[string]interface{}{"image": "ghcr.io/example/photos:1"}, "command": "node server.js", "port": 8080, "diskGiB": 10,
					"folders": []interface{}{map[string]interface{}{"name": "uploads", "path": "/app/uploads"}}}},
			{Op: "service_create", Optional: true, Why: "An app with a database, on one card: list its components. web gets DATABASE_URL and reaches the database at db:5432; nothing outside the app does.",
				Example: map[string]interface{}{"name": "shop", "cpu": 0.5, "components": []interface{}{
					map[string]interface{}{"name": "db", "preset": "postgres"},
					map[string]interface{}{"name": "web", "from": map[string]interface{}{"image": "ghcr.io/example/shop:1"}, "command": "node server.js", "port": 8080,
						"environment": map[string]interface{}{"LOG_LEVEL": "info"}, "requiredSecrets": []interface{}{"STRIPE_KEY"}}}}},
			{Op: "service_secret_request", Optional: true, Why: "When the service needs credentials, file a write-only SECRET owner card, naming the component that gets them; values go straight into ManagedServiceSecret and supervisor RAM, and agents see names and set/missing only."},
			{Op: "service_get", Optional: true, Why: "Inspect state, URL, each component's health and variables, whether required secrets are set, how full the disk is and what fills it, and pendingChanges: what waits for the next start."},
			{Op: "service_logs", Optional: true, Why: "Read bounded, secret-redacted stdout/stderr logs, one component at a time."},
			{Op: "service_deploy", Optional: true, Why: "Deploy a new release. The app stops, its volume is cloned, and the release starts; if it is not healthy within 5 minutes, the previous release and its data come back. In an app of several components, name only those that change. Read service_get after it: RUNNING with lastDeployFailure set means the deploy failed."},
			{Op: "service_rollback", Optional: true, Why: "Run the previous version again when a release that did become healthy turns out wrong. It changes the code and its environment variables; the data and the secrets stay as they are now."},
			{Op: "service_restart", Optional: true, Why: "Restart every component on a fresh Pod, so that pendingChanges take effect."},
			{Op: "service_stop", Optional: true, Why: "Stop compute metering while keeping the volume and secrets."},
			{Op: "service_start", Optional: true, Why: "Start a stopped, failed, or crash-looped service again."},
			{Op: "service_grow_disk", Optional: true, Why: "Make the disk larger before it is full: the app restarts and its data stays. Always files an owner confirmation card in every permission mode.",
				Example: map[string]interface{}{"id": "svc-1", "diskGiB": 20}},
			{Op: "service_delete", Optional: true, Why: "Permanently delete the service, its volume with the data in it, route, and stored secrets. Always files an owner confirmation card in every permission mode."},
		},
		Rules: []string{
			serviceComponentsRule,
			serviceEnvironmentRule + " Variables belong to a version, so a return brings its own back; secrets do not, and keep their current values. A change to either waits for the next start.",
			serviceFoldersRule + " A folder listed for the first time takes the files the running release has there; one left out of a later deploy is no longer mounted, and its data stays on the disk.",
			serviceDiskRule + " The owner is told once when the disk is 85% full.",
			"Beta limits: hosted services run on a single node with no backups and a shared egress address. Treat them as best-effort rather than high-availability infrastructure.",
			"There is no exec or cp into a hosted service: develop, build, and test inside a Linux sandbox first, then promote it with `from: { sandboxId }` (or unpack a public OCI image). Inspect runtime output only with service_logs (bounded and secret-redacted).",
			"Capacity and metering: each account is capped at 3 hosted services, however many components each has, sized from 0.25 to 2 CPU cores in 0.25-core steps (1 GiB RAM and, by default, 4 GiB disk per 0.25 core), metered in core-hours until stopped or deleted.",
			"Owner cards and permission modes: service_create, service_grow_disk and service_delete always require an owner confirmation card in every permission mode; service_deploy, service_rollback, service_restart, service_stop, and service_start require a card in Default and Accept Edits and run directly in Auto and Bypass; all writes are refused in Plan and Don't Ask; service_list, service_get, and service_logs are read-only.",
			"Secrets are write-only: request them with service_secret_request (names and why only). No route or tool ever returns a secret value.",
			"Public visibility uses the Phase 1 owner confirmation card in every mode: requesting visibility public keeps the URL owner-only until the owner confirms the card.",
		},
		Done:    "service_get reports state RUNNING (or the requested stop/delete/secret-request completed) and service_logs confirms healthy startup.",
		Related: []string{"sandbox", "owner-request"},
	},
	{
		ID:     "owner-request",
		Asks:   []string{"I need the R2 access key ID and its secret from the owner.", "Ask the owner for the API token.", "Let this runner run 6 sessions at once."},
		Intent: "Ask the account owner for something only they can provide or do, such as a credential or a change to a runner's capacity, and get the outcome back as a turn.",
		Steps: []guideStep{
			{Op: "request_owner_action", Why: "File the request. kind SECRET for any credential: it says what is needed and where it goes, never the value, which the owner enters on the card.",
				Example: map[string]interface{}{"kind": "SECRET", "title": "Cloudflare R2 keys for the backup bucket", "why": "The nightly backup uploads to R2.",
					"secretSpecs": []interface{}{
						map[string]interface{}{"name": "Access key ID", "envVar": "R2_ACCESS_KEY_ID"},
						map[string]interface{}{"name": "Secret access key", "envVar": "R2_SECRET_ACCESS_KEY"},
					}}},
			{Op: "runner_list", Optional: true, Why: "To change a runner's capacity, read its id and current maxConcurrent first."},
			{Op: "request_owner_action", Optional: true, Why: "kind CHANGE proposes a runner's Max Concurrent: the owner applies it with one press. No tool writes a runner's settings, and settings_propose does not cover them.",
				Example: map[string]interface{}{"kind": "CHANGE", "title": "Let wikova run 6 sessions at once", "why": "Its queue has waited 40 minutes at 2.",
					"change": map[string]interface{}{"runnerId": "<runnerId>", "maxConcurrent": 6}}},
			{Op: "withdraw_owner_request", Optional: true, Why: "Withdraw it once you no longer need it, or release a delivered key."},
		},
		Rules: []string{
			"A credential that comes in parts (an access key ID and its secret) is ONE SECRET request: list every part in secretSpecs. Never file one request per part: the owner would answer twice and could give one part and decline the other.",
			"Each key in secretSpecs has its own name and its own envVar or filePath. They go to this session's runner, are delivered together or not at all, and are removed together when the task or session ends or after 7 days.",
			"An env-var key is never in your own environment. Once the outcome arrives, run the command that needs the keys as `orbit secret exec NAME1 NAME2 -- <command>` (or that line with bg_run).",
			"Never ask for a secret in chat, in notify or in a task comment.",
			"A runner's Max Concurrent is never yours to write, and it is never impossible: file kind CHANGE. A managed (Orbit Cloud) runner allows at most its memory's ceiling, one session per GiB; a number above it is refused OWNER_REQUEST_CHANGE_ABOVE_CEILING with the ceiling, and nothing is filed. When the outcome arrives, read applied, not requested: the owner may choose another number, and a managed runner stores at most its ceiling.",
		},
		Done:    "The outcome arrives as a turn in this conversation: DONE names each key and how to use it, or the applied value of a CHANGE; DECLINED carries the owner's reason.",
		Related: []string{"finish-task"},
	},
	{
		ID:     "finish-task",
		Asks:   []string{"Finish the task you are running and submit its evidence."},
		Intent: "Carry the task this session runs to its end: progress, checks and the evidence its criterion decides by.",
		Steps: []guideStep{
			{Op: "task_get", Why: "Read the task this session runs (no id needed), its acceptance criteria and its comments, before acting."},
			{Op: "task_progress_report", Why: "Report each change of phase or count; Orbit reads progress from this report alone.",
				Example: map[string]interface{}{"phase": "<phase>", "current": 1, "total": 3}},
			{Op: "bg_run", Optional: true, Why: "Run the checks you will cite as runner-hosted jobs, and cite each job id as a TOOL_CALL."},
			{Op: "task_evidence_submit", Why: "Submit claim, checks and gaps; the task's declared criterion decides DONE."},
			{Op: "task_comment", Optional: true, Why: "If the work failed or could not be finished, say why first, then set FAILED with task_update."},
		},
		Rules: []string{
			"A direct DONE is refused for everyone: the criterion the task declares (EXECUTABLE, VERIFICATION, EVIDENCE_JUDGMENT, OWNER_CONFIRMED) decides.",
			"Evidence cites what Orbit recorded for this task (a bg_run job id, a commit, an uploaded file's id); do not paste command output into it.",
			"Never leave a task you could not finish IN_PROGRESS: explain with task_comment, then task_update status FAILED.",
		},
		Done:    "task_evidence_submit's receipt echoes every citation with whether it resolved; at least one must.",
		Related: []string{"files", "wait"},
	},
}

func guideTopicByID(id string) *guideTopic {
	for i := range guideTopics {
		if guideTopics[i].ID == id {
			return &guideTopics[i]
		}
	}
	return nil
}

func guideTopicIDs() []string {
	ids := make([]string, len(guideTopics))
	for i, topic := range guideTopics {
		ids[i] = topic.ID
	}
	return ids
}

// ── the catalogue row ───────────────────────────────────────────────────────────────────────────

// guideToolDescriptor is the guide's MCP descriptor: always listed, with an outputSchema of its own because
// its answer is a document, not a receipt. It writes nothing, so the catalogue annotates it readOnlyHint
// (withCatalogAnnotations), which is what lets a client's Plan mode call it.
func guideToolDescriptor(obj func(map[string]interface{}, ...string) map[string]interface{}) map[string]interface{} {
	return map[string]interface{}{
		"name": "guide",
		"description": "Orbit's map of its own operations, read-only and always listed. With no arguments it " +
			"answers the objects and the intent routes: which object and operation each kind of request belongs " +
			"to, and the topic that covers it. With a topic it answers that topic's shortest recipe: each step's " +
			"tool and CLI argv, whether it is available in this session and why not, whether it writes and who " +
			"must approve, a minimal example and what proves it succeeded, plus the rules that span the tools. " +
			"Call it before a write you are unsure how to make, or when a tool you expected is missing.",
		"inputSchema": obj(map[string]interface{}{
			"topic": map[string]interface{}{
				"type": "string",
				"enum": guideTopicIDs(),
				"description": "The topic to answer; omit it for the index, which names every topic with " +
					"the request it covers.",
			}}),
		"outputSchema": map[string]interface{}{
			"title": "OrbitGuideV1",
			"type":  "object",
			"properties": map[string]interface{}{
				"view":           map[string]interface{}{"type": "string", "enum": []string{"guide", "guide-topic"}},
				"guideVersion":   map[string]interface{}{"type": "string"},
				"catalogVersion": map[string]interface{}{"type": "string"},
				"catalogHash":    map[string]interface{}{"type": "string"},
				"context":        map[string]interface{}{"type": "object"},
			},
			"required": []string{"view", "guideVersion", "catalogVersion", "context"},
		},
	}
}

// guideCLICapabilities is the guide's command: ungated like the tool, and offered in every context.
var guideCLICapabilities = []cliCapabilitySpec{{
	Tool:      "guide",
	Argv:      []string{"orbit", "guide"},
	Usage:     "orbit guide [TOPIC] [--json]",
	Arguments: []string{"[topic] (one of the topics the index lists; omit it for the index)", "--json"},
}}

// ── the document ────────────────────────────────────────────────────────────────────────────────

// guideContext is who asked and what this session can reach: the answers to "may I" that every step's
// availability is computed from.
type guideContext struct {
	Surface       string `json:"surface"`
	Actor         string `json:"actor"`
	SessionID     string `json:"sessionId,omitempty"`
	AgentID       string `json:"agentId,omitempty"`
	TaskID        string `json:"taskId,omitempty"`
	Orchestration bool   `json:"orchestration"`
	Watches       bool   `json:"watches"`
	Wiki          bool   `json:"wiki"`
	DocumentsOff  bool   `json:"documentsOff,omitempty"` // the server has Drive off: no drive tools (drive_switch.go)
}

// guideFacts is a guide's context plus what it reads availability from: the MCP server's own switches,
// and the CLI's offer when there is an executable to offer it from.
type guideFacts struct {
	context   guideContext
	onlyTools map[string]bool
	cli       *cliDiscovery
}

// guideRouteView is one route as the index answers it. mutates, approval and availability are its first
// operation's: the one the route sends a request to, of which the rest are alternatives.
type guideRouteView struct {
	Route             string            `json:"route"`
	Intent            string            `json:"intent"`
	Object            string            `json:"object"`
	Topic             string            `json:"topic,omitempty"`
	Operations        []string          `json:"operations"`
	Mutates           bool              `json:"mutates"`
	Approval          operationApproval `json:"approval,omitempty"`
	Available         bool              `json:"available"`
	UnavailableReason string            `json:"unavailableReason,omitempty"`
}

type guideTopicRef struct {
	Topic  string `json:"topic"`
	Intent string `json:"intent"`
}

// guideNext is how to ask the guide and the catalogue for more, on either surface.
type guideNext struct {
	Topic      guideCall `json:"topic"`
	Capability []string  `json:"capability,omitempty"`
	Summary    []string  `json:"summary,omitempty"`
}

type guideCall struct {
	MCP  map[string]interface{} `json:"mcp"`
	Argv []string               `json:"argv,omitempty"`
}

type guideIndexDocument struct {
	View           string           `json:"view"`
	GuideVersion   string           `json:"guideVersion"`
	CatalogVersion string           `json:"catalogVersion"`
	CatalogHash    string           `json:"catalogHash"`
	Context        guideContext     `json:"context"`
	Objects        []guideObject    `json:"objects"`
	Routes         []guideRouteView `json:"routes"`
	Rules          []string         `json:"rules"`
	Topics         []guideTopicRef  `json:"topics"`
	Next           guideNext        `json:"next"`
}

// guideSurface is one step on one surface: the tool or the argv, whether it runs here, and its example.
type guideSurface struct {
	Tool              string                 `json:"tool,omitempty"`
	Argv              []string               `json:"argv,omitempty"`
	Available         bool                   `json:"available"`
	UnavailableReason string                 `json:"unavailableReason,omitempty"`
	Arguments         map[string]interface{} `json:"arguments,omitempty"`
	Example           []string               `json:"example,omitempty"`
}

type guideStepView struct {
	Step        int               `json:"step"`
	ID          string            `json:"id"`
	Why         string            `json:"why"`
	Optional    bool              `json:"optional,omitempty"`
	Mutates     bool              `json:"mutates"`
	Approval    operationApproval `json:"approval"`
	ApprovalKey string            `json:"approvalKey,omitempty"`
	// What Plan mode does with the step (docs/orbit-agent-contract.md §4.1): runs, refused or own_gate.
	PlanMode        operationPlan `json:"planMode"`
	SuccessEvidence string        `json:"successEvidence"`
	MCP             *guideSurface `json:"mcp,omitempty"`
	CLI             *guideSurface `json:"cli,omitempty"`
}

type guideTopicDocument struct {
	View           string          `json:"view"`
	GuideVersion   string          `json:"guideVersion"`
	CatalogVersion string          `json:"catalogVersion"`
	CatalogHash    string          `json:"catalogHash"`
	Topic          string          `json:"topic"`
	Intent         string          `json:"intent"`
	Asks           []string        `json:"asks,omitempty"`
	Routes         []string        `json:"routes,omitempty"`
	Context        guideContext    `json:"context"`
	Steps          []guideStepView `json:"steps"`
	Rules          []string        `json:"rules"`
	Done           string          `json:"done"`
	Related        []string        `json:"related,omitempty"`
}

// mcpAvailability is whether op's MCP tool is served in this session, and why not.
func (f guideFacts) mcpAvailability(op *operation) (bool, string) {
	if op.MCP == nil {
		return false, "no MCP tool (" + op.MCPExempt + "); run its CLI command"
	}
	if f.onlyTools != nil && !f.onlyTools[op.Tool] {
		return false, op.Tool + " is not served in this session"
	}
	switch op.Gate {
	case gateOrchestration:
		if !f.context.Orchestration {
			return false, orchestrationOffMsg
		}
	case gatePermissionPrompt:
		return false, "the engine's own permission bridge, not for direct use"
	}
	if watchToolNames[op.Tool] && !f.context.Watches {
		return false, watchesOffMessage(op.Tool)
	}
	if wikiToolNames[op.Tool] && !f.context.Wiki {
		return false, wikiOffMessage(op.Tool)
	}
	if driveToolNames[op.Tool] && f.context.DocumentsOff {
		return false, documentsOffMessage(op.Tool)
	}
	return true, ""
}

func (f guideFacts) available(op *operation) (bool, string) {
	if f.context.Surface == "cli" && f.cli != nil {
		return f.cli.cliAvailability(op)
	}
	return f.mcpAvailability(op)
}

func (f guideFacts) exe() string {
	if f.cli == nil {
		return ""
	}
	return f.cli.exe
}

func guideCatalogIdentity(built *builtOperationCatalog) (string, string) {
	return operationCatalogVersion, built.Hash
}

func (f guideFacts) index(built *builtOperationCatalog) guideIndexDocument {
	version, hash := guideCatalogIdentity(built)
	doc := guideIndexDocument{
		View:           "guide",
		GuideVersion:   agentGuideVersion,
		CatalogVersion: version,
		CatalogHash:    hash,
		Context:        f.context,
		Objects:        guideObjects,
		Rules:          guideRules,
	}
	for _, route := range guideRoutes {
		view := guideRouteView{Route: route.Route, Intent: route.Intent, Object: route.Object, Topic: route.Topic,
			Operations: append([]string{}, route.Ops...), Available: true}
		if view.Operations == nil {
			view.Operations = []string{}
		}
		if len(route.Ops) > 0 {
			if op := built.ByTool[route.Ops[0]]; op != nil {
				view.Mutates, view.Approval = op.Mutates, op.Approval
				view.Available, view.UnavailableReason = f.available(op)
			}
		}
		doc.Routes = append(doc.Routes, view)
	}
	for _, topic := range guideTopics {
		doc.Topics = append(doc.Topics, guideTopicRef{Topic: topic.ID, Intent: topic.Intent})
	}
	doc.Next.Topic.MCP = map[string]interface{}{"tool": "guide", "arguments": map[string]interface{}{"topic": "<topic>"}}
	if exe := f.exe(); exe != "" {
		doc.Next.Topic.Argv = []string{exe, "guide", "<topic>", "--json"}
		doc.Next.Capability = []string{exe, "capabilities", "--id", "<id>", "--json"}
		doc.Next.Summary = []string{exe, "capabilities", "--summary", "--json"}
	}
	return doc
}

func (f guideFacts) topic(built *builtOperationCatalog, topic *guideTopic) guideTopicDocument {
	version, hash := guideCatalogIdentity(built)
	doc := guideTopicDocument{
		View:           "guide-topic",
		GuideVersion:   agentGuideVersion,
		CatalogVersion: version,
		CatalogHash:    hash,
		Topic:          topic.ID,
		Intent:         topic.Intent,
		Asks:           topic.Asks,
		Context:        f.context,
		Rules:          topic.Rules,
		Done:           topic.Done,
		Related:        topic.Related,
	}
	for _, route := range guideRoutes {
		if route.Topic == topic.ID {
			doc.Routes = append(doc.Routes, route.Route)
		}
	}
	if topic.ID == "files" && !f.context.DocumentsOff {
		doc.Rules = append(append([]string{}, doc.Rules...), orbitDriveGuide())
	}
	for i, step := range topic.Steps {
		op := built.ByTool[step.Op]
		if op == nil {
			continue
		}
		view := guideStepView{
			Step:            i + 1,
			ID:              op.Tool,
			Why:             step.Why,
			Optional:        step.Optional,
			Mutates:         op.Mutates,
			Approval:        op.Approval,
			ApprovalKey:     op.ApprovalKey,
			PlanMode:        op.Plan,
			SuccessEvidence: op.SuccessEvidence,
		}
		withStep := guideStepOperation(op, step.Example)
		available, reason := f.mcpAvailability(op)
		if op.MCP != nil || f.context.Surface == "mcp" {
			view.MCP = &guideSurface{Available: available, UnavailableReason: reason}
			if op.MCP != nil {
				view.MCP.Tool = op.Tool
				view.MCP.Arguments = catalogMCPExample(withStep)
			}
		}
		if exe := f.exe(); exe != "" {
			cliAvailable, cliReason := f.cli.cliAvailability(op)
			view.CLI = &guideSurface{Available: cliAvailable, UnavailableReason: cliReason}
			if op.CLI != nil {
				view.CLI.Argv = append([]string{exe}, op.CLI.Argv[1:]...)
				view.CLI.Example = catalogCLIExample(withStep, exe)
			}
		}
		doc.Steps = append(doc.Steps, view)
	}
	return doc
}

// guideStepOperation is op with this step's arguments layered over the row's declared example: what the
// generic example becomes in this recipe. A nil value takes the field out.
func guideStepOperation(op *operation, overrides map[string]interface{}) *operation {
	if len(overrides) == 0 {
		return op
	}
	example := make(map[string]interface{}, len(op.Example)+len(overrides))
	for key, value := range op.Example {
		example[key] = value
	}
	for key, value := range overrides {
		if value == nil {
			delete(example, key)
			continue
		}
		example[key] = value
	}
	copied := *op
	copied.Example = example
	return &copied
}

// guideAnswer is the guide's document for a topic, or the index for "".
func guideAnswer(f guideFacts, topic string) (interface{}, error) {
	built := operationCatalog()
	if topic == "" {
		return f.index(built), nil
	}
	t := guideTopicByID(topic)
	if t == nil {
		return nil, fmt.Errorf("no guide topic %q; the topics are %s", topic, strings.Join(guideTopicIDs(), ", "))
	}
	return f.topic(built, t), nil
}

// ── the MCP door ────────────────────────────────────────────────────────────────────────────────

func (s *mcpServer) guideFacts() guideFacts {
	actor := "runner_owner"
	if strings.TrimSpace(s.sessionID) != "" && strings.TrimSpace(s.agentID) != "" {
		actor = "agent"
	}
	f := guideFacts{
		context: guideContext{
			Surface:       "mcp",
			Actor:         actor,
			SessionID:     s.sessionID,
			AgentID:       s.agentID,
			TaskID:        s.taskID,
			Orchestration: s.orchestrationEnabled(),
			Watches:       !s.watchesOff,
			Wiki:          !s.wikiOff,
			DocumentsOff:  s.documentsOff,
		},
		onlyTools: s.onlyTools,
	}
	if exe := orbitCLIExecutable(); exe != "" {
		f.cli = newCLIDiscovery(exe)
	}
	return f
}

func (s *mcpServer) callGuide(args map[string]interface{}) map[string]interface{} {
	doc, err := guideAnswer(s.guideFacts(), strings.TrimSpace(getString(args, "topic")))
	if err != nil {
		return toolResult(err.Error(), true)
	}
	blob, err := json.Marshal(doc)
	if err != nil {
		return toolResult("guide: "+err.Error(), true)
	}
	// The structured content is the document itself, as its outputSchema says; the text is the same
	// document for a client that reads only text.
	var data map[string]interface{}
	if err := json.Unmarshal(blob, &data); err != nil {
		return toolResult("guide: "+err.Error(), true)
	}
	return toolResultWithData(string(blob), data, false)
}

// ── the CLI door ────────────────────────────────────────────────────────────────────────────────

func cliGuideFacts(executable string) guideFacts {
	d := newCLIDiscovery(executable)
	return guideFacts{
		context: guideContext{
			Surface:       "cli",
			Actor:         d.doc.Context.Actor,
			SessionID:     d.doc.Context.SessionID,
			AgentID:       d.doc.Context.AgentID,
			TaskID:        d.doc.Context.TaskID,
			Orchestration: d.facts.orchestration,
			Watches:       d.facts.watches,
			Wiki:          d.facts.wiki,
			DocumentsOff:  d.facts.documentsOff,
		},
		cli: d,
	}
}

func cmdGuideCLI(args []string, out io.Writer) error {
	topic, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit guide")
	jsonOut := fs.Bool("json", false, "emit JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	if topic == "" && fs.NArg() == 1 {
		topic = fs.Arg(0)
	} else if err := rejectTrailing(fs); err != nil {
		return err
	}
	executable := orbitCLIExecutable()
	if executable == "" {
		return fmt.Errorf("cannot resolve a safe absolute path to the Orbit executable")
	}
	doc, err := guideAnswer(cliGuideFacts(executable), topic)
	if err != nil {
		return err
	}
	if *jsonOut {
		enc := json.NewEncoder(out)
		enc.SetEscapeHTML(false)
		return enc.Encode(doc)
	}
	_, err = io.WriteString(out, guideText(doc))
	return err
}

// guideText is the guide for a person at a terminal: the same content, in lines.
func guideText(doc interface{}) string {
	var b strings.Builder
	switch d := doc.(type) {
	case guideIndexDocument:
		fmt.Fprintf(&b, "Orbit guide %s (operation catalog v%s)\n\nWhat the person asks for, and where it goes:\n", d.GuideVersion, d.CatalogVersion)
		for _, route := range d.Routes {
			topic := "-"
			if route.Topic != "" {
				topic = route.Topic
			}
			ops := strings.Join(route.Operations, ", ")
			if ops == "" {
				ops = "nothing to record"
			}
			fmt.Fprintf(&b, "  %-6s %-15s %s\n         %s\n", route.Route, topic, route.Intent, ops)
			if !route.Available {
				fmt.Fprintf(&b, "         not available here: %s\n", route.UnavailableReason)
			}
		}
		b.WriteString("\nRules:\n")
		for _, rule := range d.Rules {
			fmt.Fprintf(&b, "  %s\n", rule)
		}
		b.WriteString("\nRun 'orbit guide TOPIC' for a topic's recipe.\n")
	case guideTopicDocument:
		fmt.Fprintf(&b, "%s — %s\n", d.Topic, d.Intent)
		for _, ask := range d.Asks {
			fmt.Fprintf(&b, "  e.g. \"%s\"\n", ask)
		}
		for _, step := range d.Steps {
			optional := ""
			if step.Optional {
				optional = " (optional)"
			}
			fmt.Fprintf(&b, "\n%d. %s%s — %s\n", step.Step, step.ID, optional, step.Why)
			if step.CLI != nil && len(step.CLI.Example) > 0 {
				fmt.Fprintf(&b, "   %s\n", shellJoin(step.CLI.Example))
			}
			if step.CLI != nil && !step.CLI.Available {
				fmt.Fprintf(&b, "   not available here: %s\n", step.CLI.UnavailableReason)
			}
			fmt.Fprintf(&b, "   success: %s\n", step.SuccessEvidence)
		}
		b.WriteString("\nRules:\n")
		for _, rule := range d.Rules {
			fmt.Fprintf(&b, "  - %s\n", rule)
		}
		fmt.Fprintf(&b, "\nDone when: %s\n", d.Done)
	}
	return b.String()
}
