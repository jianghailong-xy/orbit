package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
	"time"
)

// Task list paging, mirroring the apiserver's own page defaults. The endpoint used to return an
// owner's entire task history in one body; both callers now ask for a bounded page.
const (
	defaultTaskListLimit = 100
	maxTaskListLimit     = 200
)

const taskHelp = `orbit task — manage Orbit tasks

Usage:
  orbit task list [--status STATUS] [--list-id ID] [--project-id ID] [--label L] [--min-priority N] [--limit N | --all [--cursor C]] [--json]
  orbit task labels [--list-id ID] [--json]
  orbit task get [task-id] [--json]
  orbit task evidence-list [task-id] [--json]
  orbit task evidence-submit [task-id] (--evidence JSON | --evidence-file -) [--source-session-id ID] [--idempotency-key KEY] [--json]
  orbit task evidence-decide [task-id] --decision CONFIRM|SEND_BACK --evidence-revision N [--note TEXT] [--json]
  orbit task attribution [task-id] [--json]
  orbit task create --title TITLE [options]
  orbit task create-batch (--tasks JSON | --tasks-file -) [--dry-run] [--json]
  orbit task batch-pin (--task-id ID | --project ID | --list-id ID | --label L) (--engine E | --clear-engine) (--provider P | --clear-provider) (--model M | --clear-model) [--json]
  orbit task update [task-id] [options]
  orbit task reopen [task-id] [--json]
  orbit task delete [task-id] [--json]
  orbit task start [task-id] [--trigger-id ID] [--json]
  orbit task comment [task-id] (--body TEXT | --body-file -) [--json]
  orbit task request-confirmation [task-id] [--json]
  orbit task confirmation-review [task-id] (--input JSON | --input-file -) [--json]
  orbit task confirmation-return [task-id] (--input JSON | --input-file -) [--json]
  orbit task progress [task-id] [--phase TEXT] [--current N] [--total N] [--message TEXT] [--expected-revision N] [--json]
  orbit task dependency-graph [task-id] [--max-depth N] [--max-nodes N] [--json]
  orbit task dependency-add [task-id] --depends-on ID [--json]
  orbit task dependency-remove [task-id] --depends-on ID [--json]
  orbit task await --task-id ID[,ID...] [--until PRESET] [--ttl-seconds N] [--idempotency-key KEY] [--json]

When task-id is omitted, ORBIT_TASK_ID is used if this command is running inside
an Orbit task session. Run 'orbit task <command> --help' for command options.

Logged in as yourself ('orbit login', or ORBIT_USER_TOKEN), these commands call the
REST API with your personal access token and print what they print as the runner.
The ones that act for an Orbit session, or have no user route, are refused rather
than sent with the runner's credential: 'orbit api' calls any user route, and
'orbit capabilities --json' marks which commands run as you.
`

const taskListHelp = `orbit task-list — manage Orbit task lists

Usage:
  orbit task-list list [--json]
  orbit task-list create --title TITLE [--json]
  orbit task-list get LIST_ID [--json]
  orbit task-list update LIST_ID [options]
  orbit task-list propose-dag LIST_ID (--add A:B | --remove C:D)... [--apply] [--json]
  orbit task-list delete LIST_ID [--json]
`

// taskEnginePinProse is how a task's engine and provider pins combine (docs/provider-engine-contract.md
// §1.2, §3.5), said once for 'orbit task create --help'.
const taskEnginePinProse = `--engine and --provider pin a task's runs together: the CLI that runs them, and where their
credential comes from. Named together they must be a pair that runs (a provider names the engines
it can run; any other is refused with PROVIDER_ENGINE_INCOMPATIBLE). --provider alone pins the
engine that provider runs on by default as well — a key on its own protocol's CLI — which is what
a provider pin always meant. --engine alone leaves the credential to the run: that engine's own
sign-in, OpenCode's own configuration, or for DeepSeek Harness the account's first enabled DeepSeek
key. With neither, the task starts where its assignee's project last started.`

// What --auto-run-when-ready never does, in the sentence the MCP task tools' autoRunWhenReady says
// it in (mcp.go), so the two doors cannot disagree. No automatic starter selects a task in no
// project that has no prerequisites — the dependency sweep wants an edge, the independent release a
// project — and "all of its zero prerequisites are DONE" reads as ready to anybody not told.
const taskAutoRunUnfiledNoPrerequisites = "A task in no project that has no prerequisites is never started by this flag, however ready it looks: start it with task_start, or give it a runAt."

var taskActionHelp = map[string]string{
	"await": taskAwaitHelp,
	"dependency-graph": `orbit task dependency-graph — walk a task's dependency graph

Usage:
  orbit task dependency-graph [task-id] [--max-depth N] [--max-nodes N] [--json]

Prints the prerequisite/verification graph around this task: its edges, the tasks they
reach, and each node's status. task-id defaults to ORBIT_TASK_ID. --max-depth and
--max-nodes bound the walk (the server's own defaults when unset).
`,
	"dependency-add": `orbit task dependency-add — make one task wait for another

Usage:
  orbit task dependency-add [task-id] --depends-on ID [--json]

Adds ONE edge, taskId waits for --depends-on, and leaves every other edge in place —
unlike "orbit task update --depends-on", which replaces the whole set. Name the SUBJECT,
not its verification task: once anything checks that task the server holds the edge until
its latest check has PASSED, and an edge naming the check resolves to that same gate.
task-id defaults to ORBIT_TASK_ID; --depends-on is required.
`,
	"dependency-remove": `orbit task dependency-remove — remove one dependency edge

Usage:
  orbit task dependency-remove [task-id] --depends-on ID [--json]

Removes the single edge taskId->--depends-on and leaves the rest of the DAG intact.
Removing an absent edge is a no-op, matching the MCP tool. task-id defaults to
ORBIT_TASK_ID; --depends-on is required.
`,
	"progress":            taskProgressHelp,
	"reopen":              taskReopenHelp,
	"confirmation-review": taskConfirmationReviewHelp,
	"confirmation-return": taskConfirmationReturnHelp,
	"list": `orbit task list — list tasks

Usage:
  orbit task list [--status OPEN|IN_PROGRESS|DONE|CANCELLED|FAILED] [--list-id ID] [--project-id ID] [--label L] [--min-priority N] [--limit N | --all] [--cursor C] [--summary] [--json]

Returns the newest tasks first, without their descriptions (use ` + "`orbit task get`" + ` for one
task in full). --limit defaults to 100 and may not exceed 200.

--summary prints what the task_list tool answers by default: one compact row per task (id, title,
status, projectId, parentTaskId, assigneeId, listId, labels, priority, updatedAt) under 20,000
characters, 50 rows unless --limit says otherwise, after a first line naming the cursor of the next
page. Continue with --summary --cursor CURSOR and the same filters. Not with --all.

--min-priority keeps only the tasks whose priority is at least N: 1 is "the ones somebody raised"
with ` + "`orbit task update --priority`" + `, so --list-id L --status OPEN --min-priority 1 is the
list's raised queue in one request instead of an --all walk of the whole list. Every row carries
its priority either way. A negative floor reaches the tasks somebody lowered, and 0 includes
everything nobody touched.

--project-id narrows to the tasks filed under one project — the read a project coordinator
wants, since every other filter here answers across all of them. The id is the one in the web UI
URL (/projects/<id>); a raw UUID works too. A project that does not exist, or belongs to somebody
else, lists as empty like any other filter that matches nothing. Read ` + "`orbit project get`" + ` for what
the project is for; this is the work filed under it.

--label filters to tasks carrying ALL of the labels given (repeat the flag or comma-separate).
Labels are matched exactly, case included; ` + "`orbit task labels`" + ` lists the ones in use.

Filters combine: --project-id with --status OPEN answers "what is still open in this project".

--all returns every matching task instead of the newest page, walking the list one page at a
time — what you need to enumerate a list of thousands (to diff it against something else, say),
which no --limit can do. It can be a lot of output: scope it with --status/--list-id/--project-id,
and send it to a file or a pipe rather than into a conversation.

With --all the successful output is line-delimited JSON — one compact task per line. Without
--json, pages stream as they arrive and already printed pages stay printed on failure. With --json,
output is held until the walk succeeds; a failure discards partial pages and prints one recovery
JSON document on stdout. A failing page is retried for ~30s first; if it still fails the cursor to
resume from is printed to stderr. Continue with --cursor CURSOR and the same filters. Use ` + "`jq -s`" + ` if you want one array back.
`,
	"labels": `orbit task labels — per-label progress across every task

Usage:
  orbit task labels [--list-id ID] [--json]

Reports each label in use with its own status breakdown (total/open/inProgress/done/failed/
cancelled), counted over every task carrying it — not over a page. This is the read that
labels exist for: asking it once answers for all of them, where ` + "`orbit task list --label`" + `
answers for one. Also how to find out how a label is actually spelled before filtering on it.

Labels are ranked by size and capped server-side; the response says how many exist in total
and whether it was truncated.
`,
	"get": `orbit task get — get a task, its comments, and linked sessions

Usage:
  orbit task get [task-id] [--json]

task-id defaults to ORBIT_TASK_ID inside an Orbit task session.
`,
	"evidence-list": `orbit task evidence-list — list explicit completion-evidence revisions
Usage:
  orbit task evidence-list [task-id] [--summary [--before N]] [--revision N] [--json]

Returns every immutable revision in task-local order. This does not inspect task comments or
Session status. task-id defaults to ORBIT_TASK_ID inside an Orbit task session.

--summary prints what the task_evidence_list tool answers by default: the newest 10 revisions with
the claim and decision note shortened and checks and gaps counted, under 20,000 characters; --before N
is the page of revisions older than N. --revision N prints that one revision in full.
`,
	"evidence-submit": `orbit task evidence-submit — submit structured completion evidence

Usage:
  orbit task evidence-submit [task-id] (--evidence JSON | --evidence-file -) [--source-session-id ID] [--idempotency-key KEY] [--json]

Evidence must be one JSON object. --evidence-file accepts only '-' (stdin). The source Session
defaults to ORBIT_SESSION_ID and must execute this task; its lifecycle state is irrelevant.
--idempotency-key makes transport retries return the same revision. Equivalent object-key order,
Unicode composition and line endings share one stable digest; changed evidence makes a new revision.
This command does not change task status and does not add a comment.

The envelope is {"claim": ..., "checks": [...], "gaps": [...]}. It names no standard: Orbit records
the one the task is held to (its declared criterion, else its own acceptance criteria) with the
revision itself. A "criterion" an older client still sends is accepted and ignored.

Each gap is a plain sentence. When one leaves a clause of the task's standard unproven, add the
optional "gapClauses": [{"gap": <index into gaps>, "criterionClause": ..., "followUpTaskId": ...}].
The follow-up must be a task in the same project; while a marked gap has none, the evidence can be
sent back but not confirmed.

Each entry of checks is {"kind": ..., "ref": ...}, kind one of TOOL_CALL, COMMIT, ARTIFACT or FILE.
A screenshot or a report goes in as {"kind": "FILE", "ref": "<id>"}, the id 'orbit file upload'
printed for a file or a folder bundle kept in one of this task's sessions, or attached to the task.
A FILE that names none is refused whole. Orbit writes its sha256 into the check, so the evidence
digest binds those bytes; leave it out yourself. Whoever judges the evidence can fetch the file.
`,
	"evidence-decide": `orbit task evidence-decide — decide one version of a task's completion evidence

Usage:
  orbit task evidence-decide [task-id] --decision CONFIRM|SEND_BACK --evidence-revision N [--note TEXT] [--json]

Records THIS session's decision about one evidence revision as one row, plus the status that row
derives (a CONFIRM of an EVIDENCE_JUDGMENT task's current revision settles it DONE) — no comment,
no other session state. --evidence-revision is the revision you read, exactly
as evidence-list returns it, and it must still be the task's latest — an answer to a superseded
version is refused (EVIDENCE_JUDGMENT_EVIDENCE_SUPERSEDED). The criterion the evidence quotes must
still be worded the way the project states it today (EVIDENCE_JUDGMENT_CRITERION_MOVED), and the
deciding session must not have done the work (EVIDENCE_JUDGMENT_REQUIRES_INDEPENDENT_SESSION). A
session that acts for one project (its coordinator, a judgment session opened for it, a run of one
of its tasks) is refused for a task in another (EVIDENCE_JUDGMENT_TASK_IN_ANOTHER_PROJECT): a task's
evidence is decided from the project it is in now, and a task moved out takes its undecided
evidence with it, so the project it left can no longer decide it. A run of another task, or a
conversation a run opened, is refused unless the evidence is addressed to that session, as the
subject of the task it verifies or a task in no project it dispatched
(EVIDENCE_JUDGMENT_FROM_RUN_REFUSED). A CONFIRM is refused while a gap names a clause of the
task's standard in gapClauses without a followUpTaskId in the same project
(EVIDENCE_JUDGMENT_GAP_WITHOUT_FOLLOW_UP); plain-text gaps do not block it, and SEND_BACK is never
blocked by gaps.
--note is required for SEND_BACK: it is delivered to the run that submitted the revision as a
platform message, so it is what the next revision aims at. The deciding Session is ORBIT_SESSION_ID
and is not a flag.
`,
	"create": `orbit task create — create a task

Usage:
  orbit task create --title TITLE [options]

Options:
  --description TEXT
  --description-file -        Read the description from stdin; filesystem paths are rejected
  --assignee-id ID            Defaults to ORBIT_AGENT_ID inside an agent session
  --unassigned                Explicitly leave the task unassigned
  --list-id ID
  --project-id ID             File the task under this project, orthogonal to --list-id
  --fixes-open-item-id ID     Attach it as a concrete fix for an OPEN integration/TASK_FAILED item
  --handoff-reason TEXT       Declare that this create crosses into the --project-id it names, and
                              say why. Passing it IS the declaration; it needs a --project-id
  --parent-task-id TASK_ID    Create it as a subtask of this existing task
  --verifies-task-id TASK_ID  File it as a VERIFICATION of that existing task
  --verification-title TITLE  Create the verifier that settles this task, in the SAME call
  --verification-assignee-id ID
                              The workspace that runs that verifier
  --verification-description TEXT
                              What that verifier is asked to check
  --supersedes-task-id TASK_ID
                              Record, in this same write, that the new task REPLACES that
                              stopped attempt (CANCELLED or FAILED, same project, not
                              already replaced)
  --acceptance-criteria TEXT  What would settle that this task is done (max 4,000 characters)
  --acceptance-criteria-file -
                              Read the acceptance criteria from stdin; paths are rejected
  --criterion-key KEY         Which of the PROJECT's acceptance criteria this work serves — a
                              key from project_get. Required of a project's judgment session,
                              optional for everybody else
  --codeless[=BOOL]           This work produces no code (a rollout, a walkthrough, research):
                              it resolves no source and its run gets a checkout with
                              no branch until it has something to commit (see below)
  --landing-check-exempt[=BOOL]
                              Skip the project's landing check when this task lands on its
                              project branch; its own acceptance still runs. Needs
                              --landing-check-exempt-reason; project branch, coordinator or owner only
  --landing-check-exempt-reason TEXT
                              Why the landing check has nothing to say about it (max 280 characters)
  --completion-criterion EXECUTABLE|VERIFICATION|EVIDENCE_JUDGMENT|OWNER_CONFIRMED
				              Required for every runner-created task; EVIDENCE_JUDGMENT must be explicit.
				              OWNER_CONFIRMED is confirmed only by the account owner in the app, never by an agent
  --completion-criterion-override-reason TEXT
                              Why this task keeps a criterion after the server questions its shape
  --owner-confirmation-reason DEPLOY|IRREVERSIBLE|OWNER_DEVICE_OR_ACCOUNT|OWNER_TRADE_OFF
                              Why only the account owner can settle this OWNER_CONFIRMED task;
                              required outside an Automatic project (see below)
  --owner-confirmation-reason-note TEXT
                              One sentence beside that reason (max 500 characters)
  --acceptance-command SHELL  EXECUTABLE's one command; requires the expected exit code
  --acceptance-expected-exit-code N
                              Exit code that derives DONE; any other exit derives FAILED
  --acceptance-timeout-seconds N
                              How long that command may run, 1..86400. Omit for the one-hour
                              default; declare one to bound it tighter, or to buy longer
  --due-date ISO_DATE
  --run-at ISO_DATETIME       A one-time scheduled start, not a deadline: the server starts the
                              task by itself once this instant has come (see below)
  --start-now                 Start the task as soon as it is created: one approval covers the
                              create and the start (see below); not with --run-at
  --start-when JSON           Start it once, when something outside Orbit becomes true: a
                              condition with the baseline you read (see below); not with
                              --run-at or --start-now
  --idempotency-key KEY       Your name for this create: the same key sent again (after a
                              timeout, or in a later turn) answers with the first task instead
                              of writing another; the same key with a different title is refused
  --fork-from-session         Start the task from this session's work, uncommitted edits
                              included, on this machine in its own checkout
  --engine ENGINE             Pin the CLI the run uses: claude (Claude Code), codex (Codex),
                              kimi (Kimi Code), antigravity (Antigravity CLI), opencode
                              (OpenCode), dsh (DeepSeek Harness) or cursor (Cursor CLI)
  --provider SLUG             Pin where the run's credential comes from: an engine's own
                              sign-in, opencode, an account pool or an API key ('orbit provider
                              list'). Named alone, it pins the engine it runs on by default too
  --model MODEL               Pin the run to a model within that engine and provider's models
  --model-hint S|M|L|XL       Suggest the task's difficulty; distinct from --model's hard pin
  --model-hint-reason TEXT    One sentence explaining the tier (max 500 characters)
  --clear-model-hint         Explicitly leave both the tier and reason empty
  --depends-on ID[,ID...]     Repeatable prerequisite task ids; name the SUBJECT of the work,
                              not its verification task — a dependency on a verified task is
                              already held until that task's check PASSES
  --attachment-id ID[,ID...]  Repeatable ids of uploaded attachments you own; copy them as task
                              inputs while keeping the original attachments
  --label L[,L...]            Repeatable grouping label, orthogonal to --list-id
  --auto-run-when-ready[=BOOL]
                              Start it without a manual start once it is ready; on by default.
                              Never starts a task in no project with no prerequisites (see below)
  --completion-policy MANUAL|ALL_CHILDREN_DONE|VERIFICATION_PASSED
                              How this task's own completion is decided once it has subtasks
  --json

--model-hint: ` + taskModelHintDescription + `

` + taskEnginePinProse + `

--supersedes-task-id names the attempt this new task replaces, and records it in the SAME transaction
that creates the task: the predecessor keeps the CANCELLED or FAILED it ended with, and gains a
pointer to this task plus terminalReason SUPERSEDED. Prefer it over creating the replacement and
linking afterwards. Two calls leave a window, and the window is not theoretical — a fresh review
created in this project said "replacement for the earlier attempt" in its description, the second
call was never made, and months later the control loop dispatched the abandoned attempt again
because nothing structured said it had been replaced. Refused if the predecessor is still open,
belongs to another project or another owner, or has already been replaced (only one attempt can
take over from another, so two racing replacements produce one winner and one error).

--codeless declares that this task produces no code — a rollout, a walkthrough, a verification,
research — even though its project is bound to a codebase. It resolves no source and its run gets
a checkout with no branch until it has something to commit. It does not decide landing: Orbit
measures whether work lands from its commits. Declaring it here needs no reason; turning an existing task codeless later is 'orbit task update --codeless
--codeless-reason TEXT', which is refused for a task that already has commits of its own.

--project-id files the new task under a project you own — what a coordinator wants when the
work it is creating belongs to the goal it was given. It is orthogonal to --list-id: the
project says what the work is FOR, the list decides how it is dispatched, and a task can have
one of each, either, or neither. The id is the one in the web UI URL (/projects/<id>); a raw
UUID works too. Unlike ` + "`orbit task list --project-id`" + `, which narrows a read and answers empty
for an id nobody owns, this writes — an unknown project, or one belonging to somebody else, is
rejected by the server rather than silently filed nowhere.

--handoff-reason declares that this create crosses OUT of the project this session coordinates and
into the one --project-id names. Three things about it. It is meaningless on its own: a crossing has
to name where it is going, so passing it without --project-id is refused here, before any request.
It carries NO authority — it does not grant the crossing, it makes it askable, and the server files
the question against the crossing itself and refuses this write until somebody answers. And that
somebody is the ACCOUNT OWNER (or their standing policy when both projects are on AUTO): no agent
and no coordinator of either project can answer it, so read the row back with 'orbit project
crossings PROJECT_ID' and send this create again once it says APPROVED. Undeclared, the same write
is refused PROJECT_SCOPE_MISMATCH and retrying it changes nothing — which is the point, since "I did
not realise it was another project" and "I am asking to move work between two goals" must not arrive
as the same request. The account owner never needs it: §4 R1 exempts them from this contract.

--parent-task-id creates the task as a subtask of a task that ALREADY exists, which is how a
piece of work is broken into steps that stay attached to it. The parent must be yours and must
be in the SAME project as the new task, and the project is never inherited from it: a subtask
under a project's task normally passes both --project-id and --parent-task-id naming that same
project, while a parent filed under no project needs --project-id omitted here too. A parent
that is missing, somebody else's, or in another project is rejected by the server.

--acceptance-criteria records what would settle that this task is done: the observable,
verifiable result — a command that passes, a file that exists, a number that moved — stated so
somebody who did not do the work can check it. It answers a different question from
--description, which says what work to PERFORM, and from a project's own acceptance criteria
(` + "`orbit project get`" + `), which settles the whole goal rather than this one task. The server
accepts up to 4,000 characters. --acceptance-criteria-file reads it from stdin, accepting only
'-'; since --description-file reads the same stdin, the two file flags cannot be used together,
but passing one field inline and the other on stdin is fine.

--verification-title creates the verifier that settles this task, in the same call, and
--verification-assignee-id and --verification-description describe that verifier. A task declaring
--completion-criterion VERIFICATION with --completion-policy VERIFICATION_PASSED is a subject: it has
no work of its own to run, and only a PASS recorded by a separate verification task pointing at it
can settle it. Nothing files that task for it — no sweep, no coordinator-side default — so a subject
written on its own is refused (VERIFICATION_SUBJECT_NEEDS_VERIFIER, remedy
CREATE_THE_VERIFIER_IN_THE_SAME_CALL). Passing --verification-title is the whole remedy: both rows
are written in one transaction, the verifier points at this task and lands in its project, and the
receipt carries the verifier as verification.id. If this row does have work of its own to run, pass
--completion-policy MANUAL instead: it runs, and its check can be filed later.

--completion-criterion declares one of four peer outcomes, never an escalation order:
EXECUTABLE compares one command's exit code, VERIFICATION reads the verdict of an independent
verification task (with --completion-policy VERIFICATION_PASSED), EVIDENCE_JUDGMENT waits for one
an evidence judgment, and OWNER_CONFIRMED waits for the account owner to confirm the task in the
Orbit app. An agent cannot confirm an OWNER_CONFIRMED task, a coordinator included: only the owner
can. Runner task creation never infers EVIDENCE_JUDGMENT: every task must pass the flag.
Related verifier, executable, and completion-policy flags do not replace that declaration.

Declaring OWNER_CONFIRMED on a task in no project, or in a project whose Automatic is off, also
takes --owner-confirmation-reason: DEPLOY (a release, a deploy, a change to a live database),
IRREVERSIBLE (a DROP, deleting data), OWNER_DEVICE_OR_ACCOUNT (the owner's own device, account or
keys) or OWNER_TRADE_OFF (a trade-off only the owner can make), with an optional sentence in
--owner-confirmation-reason-note. Without one the create is refused 409
OWNER_CONFIRMATION_REASON_REQUIRED and nothing is written. Work a test or a reviewer can settle is
EVIDENCE_JUDGMENT instead: outside a project, each evidence revision its run submits is handed to
the session that filed the task, which decides it with 'orbit task evidence-decide', and the owner
is asked only if that session has not decided within 30 minutes or has ended. In an Automatic
project the criterion the task serves decides instead, and no reason is asked.

--completion-policy VERIFICATION_PASSED makes this row a pure gate, and a pure gate is NOT
dispatchable: a manual start is refused (409) and auto-dispatch passes it by, so a row that has
work of its own passes MANUAL. Nothing on the server files the verifier for you either — the
check has to come in the SAME call: the MCP task_create carries a "verification" sub-object beside
its subject, and 'orbit task create-batch' pairs two items with "verifiesRef".

Orbit conservatively compares acceptance-criteria wording with that choice. A mismatch returns
TASK_CRITERION_SHAPE_ADVICE with a suggestedCriterion and reason; it creates nothing. Either retry
with the suggested criterion, or deliberately keep the original one and pass a non-blank
--completion-criterion-override-reason. That explanation is stored on the task and returned by
task get; it is audit material, not completion evidence.

For EXECUTABLE, --acceptance-command and --acceptance-expected-exit-code must be passed together.
--acceptance-timeout-seconds is optional and bounds only that command; omitted, it runs under the
runner's one-hour default. Exceeding whichever budget applies kills the command and reports -1,
which derives FAILED like any other disagreeing code, so size it above a passing run.
After the execution turn, that same task session runs the command once and records its untrimmed
combined output and exit code. That exit code is compared with the declared expectation: equal
derives DONE, anything else derives FAILED. A run that never produced an exit code at all is not
distinguishable from one that failed. If one command is not enough, split the task instead of
encoding a workflow in the command fields. The exact cwd, environment, and PostgreSQL boundary are documented in
docs/task-completion-criteria.md.

--run-at schedules a one-time start: an ISO 8601 date-time (e.g. 2026-09-21T12:34:00Z) at or after
which the server starts the task by itself. It is not a deadline — --due-date is a date nothing
dispatches on. The server scans for due schedules once a minute and starts each task the way
'orbit task start' would, whether or not --auto-run-when-ready is set, and the run it starts clears
the schedule, so it fires once. A due task still starts only while it is OPEN, not held
(dispatchHold), with an assignee bound to a runner, every prerequisite satisfied and no session
already occupying it; until then the schedule is kept and every later scan tries again. A time
already past is started by the next scan. 'orbit task start' ignores the schedule and starts the
task now.

--start-now is for work the person wants run now: one approval covers the create and the start, so
do not ask them a second time and do not run 'orbit task start' after. It writes a --run-at of now
into the create, so the confirmation card says the task starts within the minute, and once the task
is written it is started the way 'orbit task start' starts one. If that start is refused, the task
is still created, a line on stderr says the start was deferred, and the server's once-a-minute scan
starts it as soon as it can. It cannot be combined with --run-at. It is not
--auto-run-when-ready, which is about prerequisites finishing.

--start-when starts the task once, when something outside Orbit becomes true, in place of --run-at:
a JSON object {text, command, compare, holdSeconds?, intervalSeconds?, timeoutSeconds?, unit?,
baseline}, the same startWhen task_create takes. The command is a read-only probe that prints a
number on its last line (or exits 0 under compare {"op": "EXIT_ZERO"}); the assignee's runner runs it
unattended every intervalSeconds, the card shows it to the owner verbatim, and no secret is ever
written into it. Run it once first and pass what it read as baseline ({"value": N}, or
{"exitCode": N} under EXIT_ZERO): a condition without one is refused. It needs an assignee.

--auto-run-when-ready, on by default, starts the task without a manual start once it is ready:
once all its prerequisites are DONE, and — for a task in a project — once the project has started,
even with no prerequisites at all. A task in no project that has no prerequisites is never started
by this flag, however ready it looks: start it with task_start, or give it a runAt. At a terminal
those are 'orbit task start' and --run-at.
`,
	"create-batch": `orbit task create-batch — create several tasks in one atomic call

Usage:
  orbit task create-batch (--tasks JSON | --tasks-file -) [--dry-run] [--json]

JSON is an array of task objects (or {"tasks": [...]}), each taking the same fields
as 'orbit task create': title (required), description, assigneeId, listId, projectId, fixesOpenItemId, handoff,
parentTaskId, verifiesTaskId, acceptanceCriteria, codeless, completionCriterion,
completionCriterionOverrideReason, ownerConfirmationReason, ownerConfirmationReasonNote, acceptanceCommand,
acceptanceExpectedExitCode, dueDate, runAt, startWhen, engine, provider, model, modelHint, modelHintReason, dependsOnTaskIds, attachmentIds,
autoRunWhenReady, completionPolicy. Nothing is written unless every item is valid.

Each item's "engine" and "provider" pin its runs as --engine and --provider do on
'orbit task create': the CLI (claude, codex, kimi, antigravity, opencode or dsh) and where its
credential comes from. An item naming only "provider" runs on the engine that provider runs on
by default, exactly as before engines could be named.

"attachmentIds" copies existing uploaded attachments you own into that item's task inputs;
the originals remain available. Each item chooses its own attachments.

Each item's "modelHint" is S/M/L/XL and "modelHintReason" is one sentence (max 500 characters).
Use null for either empty field. The tier is a suggestion; "model" is a hard pin, and it never
chooses the engine or the credential — "engine" and "provider" do. The tier meanings are as on
'orbit task create --model-hint'.

Every item must set "completionCriterion" explicitly. EVIDENCE_JUDGMENT remains available when it is
intended, but omission never selects it on a runner write. Related verifier, executable, and
completion-policy fields do not replace that declaration.

An item declaring OWNER_CONFIRMED in no project, or in a project whose Automatic is off, carries
"ownerConfirmationReason" (DEPLOY, IRREVERSIBLE, OWNER_DEVICE_OR_ACCOUNT or OWNER_TRADE_OFF) and
optionally "ownerConfirmationReasonNote", as on 'orbit task create'; without it the whole batch is
refused 409 OWNER_CONFIRMATION_REASON_REQUIRED, naming the item.

An item declaring "completionPolicy": "VERIFICATION_PASSED" is a pure gate, and a pure gate is NOT
dispatchable: a manual start is refused (409) and auto-dispatch passes it by, so an item that has
work of its own sets "completionPolicy": "MANUAL". Its verifier is the caller's to file, with the
"verifiesRef" below — the server never writes one for you.

"acceptanceCriteria" states per item what would settle that THAT task is done — the
observable result somebody else can check — where "description" says what work to
perform; the server accepts up to 4,000 characters each.

"acceptanceCommand" and "acceptanceExpectedExitCode" are the optional EXECUTABLE pair: one shell
command and the one exit code that derives DONE. Set both or neither. A different exit code
derives FAILED; needing several commands means the task should be split.

"runAt" is an item's one-time scheduled start, an ISO 8601 date-time, with the rules --run-at has
on 'orbit task create': the server's once-a-minute scan starts that task once the time has come,
and the run it starts clears it.

"startNow": true marks an item the person wants run now: the item's runAt becomes now, so the
batch's confirmation card counts it as starting within the minute and the server's scan starts it
after the create — items are not started one by one. The one approval of the batch covers it.
An item cannot carry both "startNow" and "runAt".

"startWhen" starts an item once, when something outside Orbit becomes true, as --start-when does on
'orbit task create'; it carries its baseline and cannot be combined with "runAt" or "startNow".

To make one item depend on another item of the same batch — whose id does not exist
yet — give the earlier item a "ref" and list it in the later item's "dependsOnRefs":

  [{"title":"Build","ref":"build"},
   {"title":"Deploy","dependsOnRefs":["build"]}]

A ref must name an EARLIER item; "dependsOnTaskIds" still takes ids of tasks that
already exist.

To make one item a PART OF another item of the same batch, name the earlier item's
ref in the later item's "parentRef" — how a plan lands as a tree in one call:

  [{"title":"Ship the importer","ref":"epic"},
   {"title":"Parse the feed","ref":"parse","parentRef":"epic"},
   {"title":"Backfill","parentRef":"epic","dependsOnRefs":["parse"]}]

The two ref fields answer different questions: "dependsOnRefs" is when an item may
run, "parentRef" is what it is a part of. "parentTaskId" is the same link to a task
that already exists, in the same project as the item carrying it; one item cannot
carry both, and a parentRef item must carry the same "projectId" as the item it
points at (the project is never inherited).

"verifiesRef" is the third ref, and the one that makes a phase and its check land in
ONE call — the later item VERIFIES the earlier one, which is what a
VERIFICATION_PASSED parent counts:

  [{"title":"Phase 1","ref":"p1","completionPolicy":"VERIFICATION_PASSED"},
   {"title":"Implement","parentRef":"p1"},
   {"title":"[VERIFY] Phase 1","verifiesRef":"p1"}]

"verifiesTaskId" is the same link to a subject that already exists; naming both is
rejected. Filed as two calls instead, the window between them is a parent that can
never complete — and nothing on the server files that verifier for you either, so this ref is
the whole pairing: a subject nothing points at in this same call waits forever. The single
door's "verification" sub-object is not an item field here: a batch item is paired by
verifiesRef, and an item carrying "verification" is refused rather than silently filed as the
unpaired subject it would be.

assigneeId defaults to ORBIT_AGENT_ID per item (pass null to leave
an item unassigned). --tasks-file accepts only '-' (stdin).

--dry-run judges the plan and writes none of it — not one task, and not even the
question a declared crossing would otherwise file. It answers with "plan": where every
item WOULD land (project id, title, status), "findings": every check
that refuses or warns, in a fixed order, and "wouldWrite": how many rows the real call
would add. Read it before a plan you cannot easily undo: a batch is the most
consequential thing an agent does here and the least visible — the request is fifty
titles, and the result is a graph of work filed against somebody's goals.

Every item is judged against task_create_batch's own schema before anything is sent: an unknown
field, a wrong type, a missing title or completionCriterion, and an item carrying both of startNow
and runAt, parentTaskId and parentRef, or verifiesTaskId and verifiesRef are refused, naming the item.

Options:
  --tasks JSON | --tasks-file -
  --dry-run                   Judge the plan and write nothing
  --idempotency-key KEY       Your name for this batch: the same key sent again answers with the
                              tasks the first send wrote instead of filing the plan twice
  --json
`,
	"attribution": `orbit task attribution — where this work counts, and everything that follows

Usage:
  orbit task attribution [task-id] [--json]

One read, four answers:

  owning       the project this work COUNTS TOWARDS — its title, its Base62 id and its
               status. The only authoritative attribution there is
  discovery    where the work was NOTICED: the project it was found in, the trigger event, the
               source task and the source session. Evidence, and labelled as evidence —
               finding work somewhere grants nothing about where it may be filed
  crossing     the declared cross-project crossing that touches this task, its state, and the
               stable code and required action a writer meeting it is given
  blocker      the attribution blocker holding this work up, with its code, its owner and the
               one sentence that would clear it

Every absent fact is null beside a reason — "nothing is holding this up" and "this build cannot
tell you" are different answers, and a missing field says neither.

The acceptance lane this read used to carry — which of the project's stated criteria cite the task,
and what each was judged to be — went with migration 0229. The criteria are still stated; nothing
judges them.

Read this BEFORE writing where you are not certain the work belongs. The alternative is learning
it from the refusal, which is after the decision has been made.

task-id defaults to ORBIT_TASK_ID.
`,
	"batch-pin": `orbit task batch-pin — re-pin many tasks in one request

Usage:
  orbit task batch-pin (--task-id ID | --project ID | --list-id ID | --label L)
                       (--engine ENGINE | --clear-engine) (--provider SLUG | --clear-provider)
                       (--model MODEL | --clear-model) [--json]

Sets engine, provider and/or model on every task a selector matches. This is the door for "change the
model of every task in this project": 'orbit task update --model' can only spell that as one call
per task, which for a project of a hundred thousand is a hundred thousand round trips and as many
non-HOT rewrites — of the rows whose model did not change included.

--task-id, --project, --list-id and --label all narrow rather than exclude: naming more than one
re-pins the intersection. At least one is required; without one the request would mean every task
this owner has, and that is refused rather than guessed at. --label matches tasks carrying ALL of
the labels given, exactly, case included ('orbit task labels' reports how each is spelled).

--engine/--provider/--model are as on 'orbit task update': a string pins, --clear-engine,
--clear-provider and --clear-model return the task to inheriting its assignee workspace's, and
omitting a pair leaves that pin alone. Naming none of engine, provider and model is refused — the
request would write nothing. A provider is checked once against the engine it is written with
(named alone, it pins the engine it runs on by default). An engine named alone keeps each task's
provider pin, so it is checked against every provider pin the selection holds, and the whole
batch is refused, naming them, when one of them cannot run on it.

A row already carrying the value being written is NOT written at all. That is the difference from
running 'orbit task update' once per row: the value is the same, and updated_at is not bumped. The
one reader of a task's updated_at is the project list's lastActivityAt, so this makes it more
accurate rather than less — a project stops reporting activity for a write that changed nothing.

Tasks with a run in flight are re-pinned like any other. The task row is what changes; a session
already holding the task keeps the model it started on, and the disagreement is reported when the
NEXT attempt starts, as TASK_RUN_PIN_CONFLICT.

Prints {"changed": N} — how many rows were actually written, which is how a caller sees the
difference between "the whole project moved" and "the whole project was already there".
`,
	"update": `orbit task update — update a task

Usage:
  orbit task update [task-id] [options]

Options:
  --title TITLE
  --description TEXT
  --description-file -        Read the description from stdin; filesystem paths are rejected
  --status OPEN|IN_PROGRESS|DONE|CANCELLED|FAILED
                              DONE is never a direct write; use the declared criterion instead
  --assignee-id ID | --clear-assignee
  --list-id ID | --clear-list
  --project PROJECT_ID        Re-file this task under that project. The ACCOUNT OWNER writes it
                              directly; a session acting under a project scope is refused
                              PROJECT_SCOPE_MISMATCH unless it asks for the move with
                              --handoff-reason. Asking moves nothing yet: it files a request and
                              answers CROSS_PROJECT_APPROVAL_REQUIRED or APPROVAL_PENDING, and the
                              owner's confirmation on the project page moves the task at once,
                              with nothing to send again. No agent, and no coordinator of either
                              project, confirms it. Read it with 'orbit project crossings'
  --no-project                Take this task out of every project: the membership goes, the task
                              and where it was noticed stay. The ACCOUNT OWNER's to make — a
                              session acting under a project scope is refused
                              UNMAPPED_PROJECT_WORK, because work under no goal is counted by
                              nothing, unless it asks with --handoff-reason; the owner's
                              confirmation then takes the task out
  --handoff-reason TEXT       Ask for the move --project or --no-project names, and say why.
                              Passing it IS the request; it needs one of those two and carries no
                              authority. The task stays where it is until the ACCOUNT OWNER
                              confirms the request, and their confirmation is the move. See below
                              for who may ask, what a request may carry and which moves are
                              refused
  --fixes-open-item-id ITEM_ID | --clear-fixes-open-item
                              Attach/detach the concrete fix link. The item must be OPEN, be an
                              integration/TASK_FAILED item in this task's project, and be assigned
                              to this owner or its coordinating session
  --parent-task-id TASK_ID | --clear-parent
                              Move this task under that task, or detach it
  --verifies-task-id TASK_ID | --clear-verifies
                              Point this task at the task it verifies, or detach it
  --due-date ISO_DATE | --clear-due-date
  --run-at ISO_DATETIME | --clear-run-at
                              Set or move this task's one-time scheduled start, or cancel it
  --engine ENGINE | --clear-engine
                              Pin the CLI the run uses (claude, codex, kimi, antigravity,
                              opencode or dsh), or clear only that pin. Named alone it keeps
                              the provider pin, which then has to run on it
  --provider SLUG | --clear-provider
                              Pin where the run's credential comes from, or clear only that
                              pin. Named alone, it pins the engine it runs on by default too
  --model MODEL | --clear-model
  --model-hint S|M|L|XL       Replace the difficulty suggestion; omission keeps it
  --model-hint-reason TEXT    Replace its reason verbatim (max 500 characters)
  --clear-model-hint         Clear both the suggestion and reason; cannot combine with either setter
  --acceptance-criteria TEXT  Replace what would settle that this task is done (max 4,000
                              characters)
  --acceptance-criteria-file -
                              Read the replacement criteria from stdin; paths are rejected
  --clear-acceptance-criteria Leave the task with no acceptance criteria
  --criterion-key KEY         Declare, or correct, which of the PROJECT's stated acceptance
                              criteria this task serves (a key from project_get). Re-sending
                              the same key re-records that criterion's CURRENT revision, which
                              is how work declared against wording that has since moved is
                              brought back up to date
  --clear-criterion-key       Take the declaration back; the task stays, the relation goes
  --codeless[=BOOL]           Declare (or, =false, take back) that this task produces no code,
                              so it resolves no source and its run gets a checkout with no branch
                              until it has something to commit; it does not decide landing.
                              Declaring it needs --codeless-reason, and is refused for a task with commits of its own
  --codeless-reason TEXT      Why this task produces no code; required with --codeless, and
                              stored on the task beside the declaration
  --landing-check-exempt[=BOOL]
                              Exempt this task from its project's landing check (=false takes it
                              back); its own acceptance still runs. Needs
                              --landing-check-exempt-reason; project branch, coordinator or owner only
  --landing-check-exempt-reason TEXT
                              Why the landing check has nothing to say about it (max 280
                              characters); alone, replaces the reason of an exempt task
  --completion-criterion EXECUTABLE|VERIFICATION|EVIDENCE_JUDGMENT
                              Replace the task's one normal completion criterion
  --completion-criterion-override-reason TEXT
                              Why this edit CHANGES that criterion. Required whenever the write
                              lands on a different criterion than the task already carries,
                              including when the change is derived rather than named. Stored
                              beside the criterion being left behind and read back by task get
  --owner-confirmation-reason DEPLOY|IRREVERSIBLE|OWNER_DEVICE_OR_ACCOUNT|OWNER_TRADE_OFF
                              Replace why only the account owner can settle this OWNER_CONFIRMED
                              task; asked when the write lands it on OWNER_CONFIRMED outside an
                              Automatic project (see 'orbit task create --help')
  --owner-confirmation-reason-note TEXT
                              Replace the sentence beside that reason (max 500 characters)
  --clear-owner-confirmation-reason
                              Clear the reason and its sentence; cannot combine with either setter
  --acceptance-command SHELL  Replace the one EXECUTABLE command
  --acceptance-expected-exit-code N
                              Replace the exit code that mechanically derives DONE
  --acceptance-timeout-seconds N
                              Replace that command's wall-clock budget, 1..86400
  --clear-acceptance-timeout  Return that command to the runner's one-hour default
  --clear-executable-acceptance
                              Clear the command and expected exit code together
  --depends-on ID[,ID...]     Replace all prerequisites; repeatable. Name the SUBJECT of the
                              work, not its verification task — a dependency on a verified
                              task is already held until that task's check PASSES
  --clear-dependencies        Remove all prerequisites
  --label L[,L...]            Replace all labels; repeatable
  --clear-labels              Remove all labels
  --auto-run-when-ready[=BOOL]
                              Whether it starts without a manual start once it is ready. Never
                              a task in no project with no prerequisites (see below)
  --priority N | --clear-priority
                              Where this task stands in its list's queue: when the list has more
                              ready tasks than free slots, higher is dispatched first. 0 is the
                              default, and --clear-priority returns the task to it
  --completion-policy MANUAL|ALL_CHILDREN_DONE|VERIFICATION_PASSED
                              How this task's completion is decided once it has subtasks
  --verdict PASS|FAIL|INCONCLUSIVE | --clear-verdict
                              This VERIFICATION task's conclusion about the task it verifies
  --superseded-by-task-id TASK_ID | --clear-superseded
                              Record that a later attempt replaced this one, or unlink it. Only a
                              CANCELLED or FAILED task may name a successor, and the successor must
                              be in the same project. It writes nothing to --status: what the
                              attempt did is the fact being kept, not the one being tidied away
  --terminal-reason SUPERSEDED|ABANDONED | --clear-terminal-reason
                              Why this task stopped, when its status alone does not say. A
                              successor IS SUPERSEDED and needs no second spelling; ABANDONED is
                              for the other case, a task dropped with nothing replacing it
  --json

task-id defaults to ORBIT_TASK_ID inside an Orbit task session.

--project with --handoff-reason ASKS for a move rather than making one. The server files a
MOVE_TASK request for the account owner and answers CROSS_PROJECT_APPROVAL_REQUIRED (filed now) or
APPROVAL_PENDING (a request for this task and project is already waiting; it comes back as it
stands, and to change it the owner refuses it and you ask again), and the task stays where it is.
When the ACCOUNT OWNER confirms the request on the project page, the task moves at once, as their
act: do not send the update again. What may be asked:
  - the project this session works in — the one a coordinator coordinates, or the project of the
    task an execution session runs — must be the move's source or its target; any other session
    is refused PROJECT_SCOPE_MISMATCH;
  - the request carries --project, --handoff-reason and optionally --criterion-key, a key of the
    TARGET project's criteria that the task declares once it has moved, and nothing else (another
    field is refused MOVE_TASK_EXTRA_FIELDS); what the task declares in its current project is
    withdrawn by the move;
  - out of a settled (DONE or CANCELLED) project, only a task that serves none of that project's
    acceptance criteria may be moved, and into a settled project nothing may
    (PROJECT_REOPEN_REQUIRED);
  - a task whose landing is queued or running is refused MOVE_TASK_LANDING_IN_FLIGHT until that job
    has ended.
--no-project with --handoff-reason asks the same way for the task to be taken out of every project:
only from the project it is in, with no --criterion-key, and the owner's confirmation files it under
none.
Undeclared, the same move is refused PROJECT_SCOPE_MISMATCH. The account owner never needs to ask:
§4 R1 lets them move a task directly, from a terminal outside any Orbit session.

--model-hint: ` + taskModelHintDescription + `

--codeless turns an existing task into one that produces no code: it resolves no source and its
run gets a checkout with no branch until it has something to commit. It does not decide landing:
Orbit measures that from commits. It needs --codeless-reason in the same call (stored
on the task, and returned by task get as codelessReason), and it is refused outright for a task
that already has commits of its own — a merge that moved a target, or a work session that
reported changes on its branch: that work lands. --codeless=false takes the declaration back
and needs no reason.

--run-at sets or moves the task's one-time scheduled start and --clear-run-at cancels it; passing
neither leaves the schedule as it is. The schedule means what it means on 'orbit task create': not
a deadline like --due-date, but the instant after which the server's once-a-minute scan starts the
task by itself, whether or not --auto-run-when-ready is set (a time already past, on the next scan),
and only while the task is OPEN, not held, with an assignee bound to a runner, its prerequisites
satisfied and no session occupying it. The run it starts clears the schedule.

--auto-run-when-ready means what it means on 'orbit task create': once the task is ready, it starts
without a manual start. A task in no project that has no prerequisites is never started by this
flag, however ready it looks: start it with task_start, or give it a runAt. At a terminal those are
'orbit task start' and --run-at.

--priority orders this task within its list's queue. When the list has more ready tasks than free
slots (its max concurrency), the server's automatic dispatch — the once-a-minute scan, and the
start that follows a prerequisite finishing — gives the next slot to the highest priority. Equal
priorities keep the order they already had, so a task nobody raises is dispatched as it always
was, and a negative value goes after everything left at 0. It starts nothing by itself and gets
past no gate: a paused list, unfinished prerequisites, a future --run-at and the list's cap all
still apply, and 'orbit task start' ignores it. --clear-priority returns the task to 0.

--acceptance-criteria records what would settle that this task is done: the observable,
verifiable result — a command that passes, a file that exists, a number that moved — stated so
somebody who did not do the work can check it. It answers a different question from
--description, which says what work to PERFORM, and from a project's own acceptance criteria
(` + "`orbit project get`" + `), which settle the whole goal rather than this one task; updating a task's
criteria never touches its project's. Expect to use it after the task was created — what proves
a task done is often only clear once the work is understood.

It replaces the whole field rather than appending to it. Omitting the flag leaves the criteria
the task already has untouched, passing text replaces them (` + "`--acceptance-criteria \"\"`" + ` records
that there are none worth stating), and --clear-acceptance-criteria removes them, so it cannot
be combined with either form. The server accepts up to 4,000 characters.
--acceptance-criteria-file reads the replacement from stdin, accepting only '-'; since
--description-file reads the same stdin, the two file flags cannot be used together, but passing
one field inline and the other on stdin is fine.

The completion criterion is one of EXECUTABLE, VERIFICATION, or EVIDENCE_JUDGMENT. They are peer
choices: EVIDENCE_JUDGMENT is not what happens when either other criterion fails. Omitting
--completion-criterion preserves the stored choice; it cannot be cleared.

No caller may write --status DONE. Satisfy the task's declared criterion instead: EXECUTABLE is
derived from the acceptance command's exit code, VERIFICATION from an independent verifier's PASS
verdict. EVIDENCE_JUDGMENT is satisfied by one CONFIRM of the task's latest evidence revision from a
session that did not do the work ('orbit task evidence-decide'); outside a project that is the
session that filed the task. FAILED remains writable by a run as its conservative self-report.

The executable acceptance declaration is --acceptance-command and --acceptance-expected-exit-code,
which must be set or cleared together; either flag may replace its stored half, while
--clear-executable-acceptance clears both. --acceptance-timeout-seconds is an optional third field
bounding how long that command may run, and --clear-acceptance-timeout returns it to the runner's
one-hour default; clearing the pair clears the budget with it. A budget buys wall-clock and
nothing else — a command killed at one reports -1, which derives FAILED like any other exit code
that disagrees with the declared expectation.

--parent-task-id moves this task under another task you own, and --clear-parent detaches it and
leaves it standing on its own; omitting both leaves the parent it already has alone. A
decomposition is usually understood after the tasks exist — a step turns out to belong under a
different piece of work — so this is how it is corrected, rather than deleting the task and
recreating it. The parent must be in the SAME project as this task (re-file one of them first if
they differ), and a task can be neither its own parent nor a subtask of one of its own subtasks:
both close a loop and are rejected. It says what this task is PART OF and nothing about when it
runs — that is --depends-on.
`,
	"delete": `orbit task delete — permanently delete a task

Usage:
  orbit task delete [task-id] [--json]

This cannot be undone. Comments and dependency edges are deleted; finished sessions
are retained and detached from the task, but a run still in flight is stopped — with
the task gone it has no way left to finish. Inside a task's run this deletes only a task
the run filed itself, one that serves no acceptance criterion of its project, is not a
verifier and has none (TASK_DELETE_FROM_RUN_REFUSED).

task-id defaults to ORBIT_TASK_ID inside an Orbit task session.
`,
	"start": `orbit task start — run a task on its assigned agent

Usage:
  orbit task start [task-id] [--trigger-id ID] [--json]

task-id defaults to ORBIT_TASK_ID inside an Orbit task session. --trigger-id only replays a start
whose answer was lost: pass the triggerId its answer or error named. Omitted, a new one is drawn
and printed.
`,
	"comment": `orbit task comment — add a comment to a task

Usage:
  orbit task comment [task-id] (--body TEXT | --body-file -) [--json]

--body-file accepts only '-' (stdin), so the CLI itself never opens an arbitrary
path. task-id defaults to ORBIT_TASK_ID inside an Orbit task session.
`,
	"request-confirmation": `orbit task request-confirmation — declare that this task's work is finished

Usage:
  orbit task request-confirmation [task-id] [--json]

Declares, as this run, that the task's work is done. It is the ONLY thing that asks an
OWNER_CONFIRMED task's owner: with no declaration there is no card, and the task can only be
confirmed from its detail panel. The question is put to the owner when this run has stopped
working — nothing queued behind the turn, no background job or sub-workspace of its own in
flight, no wake-up it asked for — over the report that turn ends on, so declaring while more
work is still coming asks nothing yet. Requires ORBIT_SESSION_ID and a turn in flight: the
declaration is taken only from the task's own execution session. Calling it twice in one turn
is one declaration. Confirming or sending back stays the owner's own act in the app.
`,
}

var taskListActionHelp = map[string]string{
	"propose-dag": `orbit task-list propose-dag — preview or apply dependency changes

Usage:
  orbit task-list propose-dag LIST_ID (--add TASK_ID:DEPENDS_ON_ID | --remove TASK_ID:DEPENDS_ON_ID)... [--note TEXT] [--apply] [--json]

Judges a batch of dependency edits as one change and, with --apply, writes it. Inside a
session --apply asks on the same approval card as the MCP tool and writes nothing before
the answer. The runner's machine credential has no card-free form of this write, so --apply
from a process in no session is refused (TASK_WRITE_NEEDS_OWNER_CARD); at a person's own
terminal, change edges one at a time with orbit task dependency-add / dependency-remove.
Without --apply it answers with what would be written and, more usefully, which tasks
change dependency state as a result.

Options:
  --add TASK_ID:DEPENDS_ON_ID       add an edge (repeatable)
  --remove TASK_ID:DEPENDS_ON_ID    remove an edge (repeatable)
  --note TEXT                       why — recorded with the change
  --apply                           write it instead of only previewing
  --json                            emit compact JSON
`,
	"list": `orbit task-list list — list task lists

Usage:
  orbit task-list list [--json]
`,
	"get": `orbit task-list get — one task list's dispatch policy and progress

Usage:
  orbit task-list get LIST_ID [--json]
`,
	"update": `orbit task-list update — change a task list's dispatch policy

Usage:
  orbit task-list update LIST_ID [options]

Options:
  --title TEXT                    rename the list (not recorded as a policy revision)
  --instructions TEXT             standing instructions spliced into every task run in this list
  --instructions-file -           read those instructions from stdin
  --paused true|false             hold or resume dispatch; runs already in flight are untouched
  --verify-on-done true|false     file a verification run when a task here reports DONE
  --max-concurrent N              cap this list's concurrently running tasks
  --clear-max-concurrent          remove that cap
  --foreman-workspace-id ID       workspace that runs this list's coordination when it stalls
  --foreman-stall-minutes N       minutes of no activity before a foreman is filed
  --clear-foreman                 stop filing a foreman for this list
  --note TEXT                     why — recorded on the revision this change creates
  --json                          emit compact JSON

Every policy change is recorded as a restorable revision. Only the flags you pass are
sent, so a partial edit never blanks the rest of the policy.
`,
	"create": `orbit task-list create — create a task list

Usage:
  orbit task-list create --title TITLE [--json]
`,
	"delete": `orbit task-list delete — delete a task list

Usage:
  orbit task-list delete LIST_ID [--json]

The list's tasks are not deleted: they are detached and become listless, keeping their
assignees, dependencies and sessions. What goes is the grouping, its standing
instructions, and its policy revisions — and that cannot be undone. To stop dispatch
without discarding any of it, use ` + "`orbit task-list update LIST_ID --paused true`" + `.
`,
}

// cmdTaskCLI is the native, agent-safe adapter for the Task subset of Orbit's
// built-in MCP tools. It calls Transport directly instead of piping JSON-RPC to
// `orbit mcp`, keeping CLI errors and output independent from the MCP envelope.
func cmdTaskCLI(args []string, in io.Reader, out io.Writer) error {
	if len(args) == 0 || args[0] == "--help" || args[0] == "-h" {
		_, err := fmt.Fprint(out, taskHelp)
		return err
	}
	if args[0] == "help" {
		if len(args) == 1 {
			_, err := fmt.Fprint(out, taskHelp)
			return err
		}
		h, ok := taskActionHelp[args[1]]
		if !ok {
			return fmt.Errorf("unknown command %q", args[1])
		}
		_, err := fmt.Fprint(out, h)
		return err
	}
	action := args[0]
	if wantsHelp(args[1:]) {
		h, ok := taskActionHelp[action]
		if !ok {
			return fmt.Errorf("unknown command %q", action)
		}
		_, err := fmt.Fprint(out, h)
		return err
	}
	if _, err := userModeGate("task " + action); err != nil {
		return err
	}

	switch action {
	case "list":
		return cliTaskList(args[1:], out)
	case "labels":
		return cliTaskLabels(args[1:], out)
	case "get":
		return cliTaskGet(args[1:], out)
	case "evidence-list":
		return cliTaskEvidenceList(args[1:], out)
	case "evidence-submit":
		return cliTaskEvidenceSubmit(args[1:], in, out)
	case "evidence-decide":
		return cliTaskEvidenceDecide(args[1:], out)
	case "attribution":
		return cliTaskAttributionRead(args[1:], out)
	case "create":
		return cliTaskCreate(args[1:], in, out)
	case "create-batch":
		return cliTaskCreateBatch(args[1:], in, out)
	case "batch-pin":
		return cliTaskBatchPin(args[1:], out)
	case "update":
		return cliTaskUpdate(args[1:], in, out)
	case "reopen":
		return cliTaskReopen(args[1:], out)
	case "delete":
		return cliTaskDelete(args[1:], out)
	case "start":
		return cliTaskStart(args[1:], out)
	case "comment":
		return cliTaskComment(args[1:], in, out)
	case "request-confirmation":
		return cliTaskRequestConfirmation(args[1:], out)
	case "confirmation-review", "confirmation-return":
		return cliTaskConfirmationAnswer(action, args[1:], in, out)
	case "progress":
		return cliTaskProgress(args[1:], out)
	case "dependency-graph":
		return cliTaskDependencyGraph(args[1:], out)
	case "dependency-add":
		return cliTaskDependencyAdd(args[1:], out)
	case "dependency-remove":
		return cliTaskDependencyRemove(args[1:], out)
	case "await":
		return cliTaskAwait(args[1:], out)
	default:
		return fmt.Errorf("unknown command %q\n\n%s", action, taskHelp)
	}
}

// cliTaskDependencyGraph mirrors the task_dependency_graph MCP tool: read the DAG a
// task sits in. --max-depth/--max-nodes default to 0, which the transport omits so the
// server applies its own caps — the same "unset means default" the MCP tool relies on.
func cliTaskDependencyGraph(args []string, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task dependency-graph")
	maxDepth := fs.Int("max-depth", 0, "max dependency depth to walk (server default when unset)")
	maxNodes := fs.Int("max-nodes", 0, "max nodes to return (server default when unset)")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveTaskCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	t, err := cliTaskTransport()
	if err != nil {
		return err
	}
	raw, err := t.taskDependencyGraph(id, *maxDepth, *maxNodes)
	if err != nil {
		return fmt.Errorf("get task dependency graph: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

// cliTaskDependencyAdd mirrors task_dependency_add: add one edge, taskId waits for the
// --depends-on prerequisite. The granular edit that preserves every other edge, unlike
// `task update --depends-on` which replaces the whole set.
func cliTaskDependencyAdd(args []string, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task dependency-add")
	dependsOn := fs.String("depends-on", "", "prerequisite task id this task waits for (required); name the SUBJECT, not its verification task — the server holds the edge until the subject's check PASSES")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveTaskCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	if strings.TrimSpace(*dependsOn) == "" {
		return fmt.Errorf("--depends-on is required")
	}
	t, err := cliTaskTransport()
	if err != nil {
		return err
	}
	raw, err := t.addTaskDependency(id, *dependsOn)
	if err != nil {
		return fmt.Errorf("add task dependency: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

// cliTaskDependencyRemove mirrors task_dependency_remove: drop one edge, leaving the
// rest of the DAG intact. Removing an absent edge is a no-op, matching the MCP tool.
func cliTaskDependencyRemove(args []string, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task dependency-remove")
	dependsOn := fs.String("depends-on", "", "prerequisite task id to detach (required)")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveTaskCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	if strings.TrimSpace(*dependsOn) == "" {
		return fmt.Errorf("--depends-on is required")
	}
	t, err := cliTaskTransport()
	if err != nil {
		return err
	}
	raw, err := t.removeTaskDependency(id, *dependsOn)
	if err != nil {
		return fmt.Errorf("remove task dependency: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cmdTaskListCLI(args []string, in io.Reader, out io.Writer) error {
	if len(args) == 0 || args[0] == "--help" || args[0] == "-h" {
		_, err := fmt.Fprint(out, taskListHelp)
		return err
	}
	if args[0] == "help" {
		if len(args) == 1 {
			_, err := fmt.Fprint(out, taskListHelp)
			return err
		}
		h, ok := taskListActionHelp[args[1]]
		if !ok {
			return fmt.Errorf("unknown command %q", args[1])
		}
		_, err := fmt.Fprint(out, h)
		return err
	}
	action := args[0]
	if wantsHelp(args[1:]) {
		h, ok := taskListActionHelp[action]
		if !ok {
			return fmt.Errorf("unknown command %q", action)
		}
		_, err := fmt.Fprint(out, h)
		return err
	}
	switch action {
	case "list":
		return cliTaskListList(args[1:], out)
	case "create":
		return cliTaskListCreate(args[1:], out)
	case "get":
		return cliTaskListGet(args[1:], out)
	case "update":
		return cliTaskListUpdate(args[1:], in, out)
	case "delete":
		return cliTaskListDelete(args[1:], out)
	case "propose-dag":
		return cliTaskListProposeDag(args[1:], out)
	default:
		return fmt.Errorf("unknown command %q\n\n%s", action, taskListHelp)
	}
}

// cliTransport is the machine's credential, which a session and a service token ride on too. It is
// never the person's stand-in (docs/personal-access-token-design.md §7.3): a command that gets here
// while the CLI acts as you has no form that runs as you, and is refused rather than sent as the runner.
func cliTransport() (*Transport, error) {
	if identity := resolveCLIIdentity(); identity.Kind == identityUser {
		return nil, refusedAsUser(identity, "", userModeUnported)
	}
	if err := configStoragePrivate(); err != nil {
		if os.IsNotExist(err) {
			return nil, fmt.Errorf("no runner config — run `orbit register` first")
		}
		return nil, fmt.Errorf("runner credential storage is not private (%v); restart the Orbit runner once to migrate it", err)
	}
	cfg := loadConfig()
	if cfg == nil {
		return nil, fmt.Errorf("no runner config — run `orbit register` first")
	}
	return newCallerTransport(cfg.ServerURL, cfg.RunnerToken, runnerCallerCLI), nil
}

func newCLIFlagSet(name string) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	return fs
}

func flagWasSet(fs *flag.FlagSet, name string) bool {
	set := false
	fs.Visit(func(f *flag.Flag) {
		if f.Name == name {
			set = true
		}
	})
	return set
}

func peelLeadingID(args []string) (string, []string) {
	if len(args) > 0 && args[0] != "-" && !strings.HasPrefix(args[0], "-") {
		return args[0], args[1:]
	}
	return "", args
}

func resolveTaskCLIId(leading string, trailing []string) (string, error) {
	if leading != "" && len(trailing) > 0 {
		return "", fmt.Errorf("unexpected arguments: %s", strings.Join(trailing, " "))
	}
	if leading == "" {
		if len(trailing) > 1 {
			return "", fmt.Errorf("expected at most one task id, got: %s", strings.Join(trailing, " "))
		}
		if len(trailing) == 1 {
			leading = trailing[0]
		}
	}
	if leading == "" {
		leading = strings.TrimSpace(os.Getenv("ORBIT_TASK_ID"))
	}
	if leading == "" {
		return "", fmt.Errorf("task id is required (or set ORBIT_TASK_ID inside a task session)")
	}
	if err := validatePathSegmentID(leading); err != nil {
		return "", fmt.Errorf("task %w", err)
	}
	return leading, nil
}

func rejectTrailing(fs *flag.FlagSet) error {
	if fs.NArg() > 0 {
		return fmt.Errorf("unexpected arguments: %s", strings.Join(fs.Args(), " "))
	}
	return nil
}

func validateTaskCLIStatus(status string) error {
	if status == "" {
		return nil
	}
	switch status {
	// FAILED is one of the five values `TaskStatus` has always had and the server has always
	// accepted; only this validator refused it, which made "put the task back the way the run left
	// it, and name what replaced it" a repair with no supported command behind it. A CLI that can
	// write four of five statuses forces the fifth through raw SQL, which is where an audit stops.
	case "OPEN", "IN_PROGRESS", "DONE", "CANCELLED", "FAILED":
		return nil
	default:
		return fmt.Errorf("status must be one of OPEN, IN_PROGRESS, DONE, CANCELLED, FAILED")
	}
}

func validateTaskCLICompletionPolicy(policy string) error {
	switch policy {
	case "MANUAL", "ALL_CHILDREN_DONE", "VERIFICATION_PASSED":
		return nil
	default:
		return fmt.Errorf("completion-policy must be one of MANUAL, ALL_CHILDREN_DONE, VERIFICATION_PASSED")
	}
}

func validateTaskCLIModelHint(hint string) error {
	switch hint {
	case "S", "M", "L", "XL":
		return nil
	default:
		return fmt.Errorf("--model-hint must be one of S, M, L, XL")
	}
}

func validateTaskCLIOwnerConfirmationReason(reason string) error {
	for _, known := range ownerConfirmationReasons {
		if reason == known {
			return nil
		}
	}
	return fmt.Errorf("--owner-confirmation-reason must be one of %s", strings.Join(ownerConfirmationReasons, ", "))
}

// ownerConfirmationReasonBody adds the reason and its sentence a create or an update was given.
// Both are refused locally when malformed — an unset shell variable arrives as "" — so the terminal
// says which flag was wrong instead of returning a request the caller has to decode.
func ownerConfirmationReasonBody(fs *flag.FlagSet, body map[string]interface{}, reason, note string) error {
	if flagWasSet(fs, "owner-confirmation-reason") {
		if err := validateTaskCLIOwnerConfirmationReason(reason); err != nil {
			return err
		}
		body["ownerConfirmationReason"] = reason
	}
	if flagWasSet(fs, "owner-confirmation-reason-note") {
		if strings.TrimSpace(note) == "" {
			return fmt.Errorf("--owner-confirmation-reason-note cannot be blank")
		}
		body["ownerConfirmationReasonNote"] = strings.TrimSpace(note)
	}
	return nil
}

func validateTaskCLICompletionCriterion(criterion string) error {
	switch criterion {
	case "EXECUTABLE", "VERIFICATION", "EVIDENCE_JUDGMENT", "OWNER_CONFIRMED":
		return nil
	default:
		return fmt.Errorf("completion-criterion must be one of EXECUTABLE, VERIFICATION, EVIDENCE_JUDGMENT, OWNER_CONFIRMED")
	}
}

func validateTaskCLIVerdict(verdict string) error {
	switch verdict {
	case "PASS", "FAIL", "INCONCLUSIVE":
		return nil
	default:
		return fmt.Errorf("verdict must be one of PASS, FAIL, INCONCLUSIVE")
	}
}

func writeCLIRawJSON(out io.Writer, raw json.RawMessage, compact bool) error {
	if len(raw) == 0 {
		_, err := fmt.Fprintln(out, "null")
		return err
	}
	var buf bytes.Buffer
	var err error
	if compact {
		err = json.Compact(&buf, raw)
	} else {
		err = json.Indent(&buf, raw, "", "  ")
	}
	if err != nil {
		return fmt.Errorf("server returned invalid JSON: %w", err)
	}
	buf.WriteByte('\n')
	_, err = out.Write(buf.Bytes())
	return err
}

func readCLIText(in io.Reader, direct string, directSet bool, file string, fileSet bool, field string) (string, bool, error) {
	if directSet && fileSet {
		return "", false, fmt.Errorf("--%s and --%s-file cannot be used together", field, field)
	}
	if !fileSet {
		return direct, directSet, nil
	}
	if file != "-" {
		return "", false, fmt.Errorf("--%s-file accepts only '-' (stdin)", field)
	}
	b, err := io.ReadAll(in)
	if err != nil {
		return "", false, fmt.Errorf("read %s from stdin: %w", field, err)
	}
	return string(b), true, nil
}

type csvFlag []string

func (v *csvFlag) String() string { return strings.Join(*v, ",") }
func (v *csvFlag) Set(s string) error {
	for _, item := range strings.Split(s, ",") {
		if item = strings.TrimSpace(item); item != "" {
			*v = append(*v, item)
		}
	}
	return nil
}

func uniqueStrings(in []string) []string {
	seen := make(map[string]bool, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		if s != "" && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}

// A walk of tens of thousands of tasks is hundreds of sequential requests over minutes, so it
// will sooner or later span a control-plane restart — a container recreate is ~10-30s of 502s.
// Retrying the page absorbs that; the budget below waits 2+4+8+16s across four retries. It is
// deliberately bounded rather than the transport's own retry-forever: a terminal command that
// hangs is worse than one that stops and says where to resume from.
const (
	taskListPageAttempts     = 5
	taskListRetryInitialWait = 2 * time.Second
)

func listTaskPageWithRetry(t taskTransport, status, listID, projectID string, labels []string, cursor string, minPriority *int) (json.RawMessage, string, error) {
	wait := taskListRetryInitialWait
	var err error
	for attempt := 1; ; attempt++ {
		var page json.RawMessage
		var next string
		page, next, err = t.listTaskPage(status, listID, projectID, labels, maxTaskListLimit, cursor, minPriority)
		if err == nil {
			return page, next, nil
		}
		// A 4xx will say the same thing however many times it is asked; only failures that can
		// clear on their own (timeout, 429, 5xx, a dropped connection) are worth another go.
		if attempt == taskListPageAttempts || !isRetryableTransportError(err) {
			return nil, "", err
		}
		time.Sleep(wait)
		wait *= 2
	}
}

// streamAllTasks walks every page of the filtered list, writing each task as its own line of
// JSON as it arrives. Line-delimited and streamed rather than one accumulated array, because
// both properties are what make a long walk survivable: a run killed at page 137 keeps the 136
// pages it already printed, and 27k rows never have to sit in memory waiting to be marshalled.
// `jq -s` puts them back into an array for anyone who wants one.
//
// Returns the cursor the walk died on, so the caller can tell the user where to resume.
func streamAllTasks(t taskTransport, status, listID, projectID string, labels []string, cursor string, minPriority *int, out io.Writer) (written int, failedAt string, err error) {
	encoder := json.NewEncoder(out)
	for {
		page, next, pageErr := listTaskPageWithRetry(t, status, listID, projectID, labels, cursor, minPriority)
		if pageErr != nil {
			return written, cursor, pageErr
		}
		var items []json.RawMessage
		if err := json.Unmarshal(page, &items); err != nil {
			return written, cursor, fmt.Errorf("server returned invalid JSON: %w", err)
		}
		for _, item := range items {
			// Encode compacts and appends the newline, which is exactly one NDJSON record.
			if err := encoder.Encode(item); err != nil {
				return written, cursor, err
			}
			written++
		}
		if next == "" {
			return written, "", nil
		}
		cursor = next
	}
}

func cliTaskList(args []string, out io.Writer) error {
	fs := newCLIFlagSet("orbit task list")
	status := fs.String("status", "", "task status")
	listID := fs.String("list-id", "", "task list id")
	projectID := fs.String("project-id", "", "only tasks filed under this project")
	var labels csvFlag
	fs.Var(&labels, "label", "only tasks carrying ALL of these labels (comma-separated, repeatable)")
	limit := fs.Int("limit", defaultTaskListLimit, "maximum tasks to return")
	all := fs.Bool("all", false, "fetch every matching task, paging until the list is exhausted")
	cursor := fs.String("cursor", "", "resume an interrupted --all walk from this cursor")
	minPriorityFlag := fs.Int("min-priority", 0, "only tasks whose priority is at least this (1 = the ones somebody raised)")
	summary := fs.Bool("summary", false, "one compact row per task, under the tool result budget, with the next page's cursor")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	if err := validateTaskCLIStatus(*status); err != nil {
		return err
	}
	if flagWasSet(fs, "status") && *status == "" {
		return fmt.Errorf("--status cannot be empty")
	}
	// Sent only when named: 0 is a floor a caller can mean, so the flag's zero value cannot stand
	// for "no floor".
	var minPriority *int
	if flagWasSet(fs, "min-priority") {
		if *minPriorityFlag < taskPriorityMin || *minPriorityFlag > taskPriorityMax {
			return fmt.Errorf("--min-priority must be between %d and %d", taskPriorityMin, taskPriorityMax)
		}
		minPriority = minPriorityFlag
	}
	// A cap on an answer that is by definition uncapped would only be ambiguous about which of
	// the two the caller meant.
	if *all && flagWasSet(fs, "limit") {
		return fmt.Errorf("--all and --limit are mutually exclusive: --all returns every matching task")
	}
	if !*all && (*limit < 1 || *limit > maxTaskListLimit) {
		return fmt.Errorf("--limit must be between 1 and %d", maxTaskListLimit)
	}
	if *summary && *all {
		return fmt.Errorf("--summary and --all are mutually exclusive: --summary pages, --all walks everything")
	}
	// A cursor names a position in a walk or a summary listing; without one there is nothing to resume.
	if *cursor != "" && !*all && !*summary {
		return fmt.Errorf("--cursor is only meaningful with --all or --summary")
	}
	t, err := cliTaskTransport()
	if err != nil {
		return err
	}
	if *summary {
		n := *limit
		if !flagWasSet(fs, "limit") {
			n = defaultTaskSummaryLimit
		}
		text, err := boundedTaskSummary(func(n int) (json.RawMessage, string, error) {
			return t.listTaskPage(*status, *listID, *projectID, labels, n, *cursor, minPriority)
		}, n)
		if err != nil {
			return fmt.Errorf("list tasks: %w", err)
		}
		_, err = fmt.Fprint(out, text)
		return err
	}
	if *all {
		written, failedAt, err := streamAllTasks(t, *status, *listID, *projectID, labels, *cursor, minPriority, out)
		if err != nil {
			// Whatever was already printed is on stdout and stays valid; stderr carries the one
			// thing needed to continue rather than start over.
			if failedAt != "" {
				fmt.Fprintf(os.Stderr,
					"orbit task list: stopped after %d task(s); resume with --cursor %s\n",
					written, failedAt)
			}
			return fmt.Errorf("list tasks: %w", err)
		}
		return nil
	}
	raw, err := t.listTasks(*status, *listID, *projectID, labels, *limit, minPriority)
	if err != nil {
		return fmt.Errorf("list tasks: %w", err)
	}
	// A full page is the one case where the answer is silently partial, and stdout has to stay
	// parseable — so say so on stderr instead.
	if countJSONArray(raw) >= *limit {
		fmt.Fprintf(os.Stderr, "orbit task list: showing the newest %d tasks; narrow with --status/--list-id/--project-id/--label/--min-priority, raise --limit, or pass --all for every match\n", *limit)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

// cliTaskLabels mirrors the task_labels MCP tool: every label in scope with its own status
// breakdown, in one request. The counts come from the server because they are over every task
// carrying the label, not over whatever page a client could afford to download.
func cliTaskLabels(args []string, out io.Writer) error {
	fs := newCLIFlagSet("orbit task labels")
	listID := fs.String("list-id", "", "only labels used by tasks in this list")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	t, err := cliTaskTransport()
	if err != nil {
		return err
	}
	raw, err := t.labelSummary(*listID)
	if err != nil {
		return fmt.Errorf("task labels: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliTaskGet(args []string, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task get")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveTaskCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	t, err := cliTaskTransport()
	if err != nil {
		return err
	}
	raw, err := t.getTask(id)
	if err != nil {
		return fmt.Errorf("get task: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliTaskEvidenceList(args []string, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task evidence-list")
	summary := fs.Bool("summary", false, "the newest revisions in summary form, under the tool result budget")
	before := fs.String("before", "", "with --summary: the page of revisions older than this one")
	revision := fs.String("revision", "", "one revision in full")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveTaskCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	t, err := cliTaskTransport()
	if err != nil {
		return err
	}
	if *before != "" && !*summary {
		return fmt.Errorf("--before is only meaningful with --summary")
	}
	raw, err := t.listTaskEvidence(id)
	if err != nil {
		return fmt.Errorf("list task evidence: %w", err)
	}
	if *summary || *revision != "" {
		text, err := renderEvidenceView(raw, strings.TrimSpace(*revision), strings.TrimSpace(*before))
		if err != nil {
			return err
		}
		_, err = fmt.Fprintln(out, text)
		return err
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliTaskEvidenceSubmit(args []string, in io.Reader, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task evidence-submit")
	evidenceText := fs.String("evidence", "", "completion evidence envelope as one JSON object: {claim, checks[], gaps[]}")
	evidenceFile := fs.String("evidence-file", "", "read evidence JSON from stdin (-)")
	sourceSessionID := fs.String("source-session-id", "", "source task Session (defaults to ORBIT_SESSION_ID)")
	idempotencyKey := fs.String("idempotency-key", "", "caller retry identity (max 200 characters)")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveTaskCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	rawEvidence, evidenceSet, err := readCLIText(in, *evidenceText, flagWasSet(fs, "evidence"), *evidenceFile, flagWasSet(fs, "evidence-file"), "evidence")
	if err != nil {
		return err
	}
	if !evidenceSet || strings.TrimSpace(rawEvidence) == "" {
		return fmt.Errorf("--evidence or --evidence-file - is required")
	}
	var evidence map[string]interface{}
	if err := json.Unmarshal([]byte(rawEvidence), &evidence); err != nil || evidence == nil {
		if err == nil {
			err = fmt.Errorf("root is not an object")
		}
		return fmt.Errorf("evidence must be one JSON object: %w", err)
	}
	if strings.TrimSpace(*sourceSessionID) == "" {
		*sourceSessionID = strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID"))
	}
	if *sourceSessionID == "" {
		return fmt.Errorf("--source-session-id or ORBIT_SESSION_ID is required")
	}
	body := map[string]interface{}{"evidence": evidence}
	if strings.TrimSpace(*idempotencyKey) != "" {
		body["idempotencyKey"] = *idempotencyKey
	}
	t, err := cliTaskTransport()
	if err != nil {
		return err
	}
	agentID, _ := cliTaskAttribution()
	raw, err := t.submitTaskEvidence(id, agentID, *sourceSessionID, body)
	if err != nil {
		return fmt.Errorf("submit task evidence: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliTaskEvidenceDecide(args []string, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task evidence-decide")
	decision := fs.String("decision", "", "CONFIRM or SEND_BACK")
	evidenceRevision := fs.String("evidence-revision", "", "the evidence revision being answered, as evidence-list returns it")
	note := fs.String("note", "", "what the next revision must show (required for SEND_BACK)")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveTaskCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	if *decision != "CONFIRM" && *decision != "SEND_BACK" {
		return fmt.Errorf("--decision must be CONFIRM or SEND_BACK")
	}
	if strings.TrimSpace(*evidenceRevision) == "" {
		return fmt.Errorf("--evidence-revision is required: name the revision you are answering")
	}
	// No --deciding-session-id flag, deliberately: what makes this row worth storing is that an
	// independent session made it, and a session id somebody types is not evidence of who did.
	sessionID := strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID"))
	if sessionID == "" {
		return fmt.Errorf("ORBIT_SESSION_ID is required: a decision is one session's judgment")
	}
	body := map[string]interface{}{
		"decision":         *decision,
		"evidenceRevision": strings.TrimSpace(*evidenceRevision),
	}
	if strings.TrimSpace(*note) != "" {
		body["note"] = *note
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	agentID, _ := cliTaskAttribution()
	raw, err := t.decideTaskEvidence(id, agentID, sessionID, body)
	if err != nil {
		return fmt.Errorf("decide task evidence: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

// cliTaskAttributionRead is unit L7's read at a terminal: where this work counts, where it was
// noticed, which acceptance criteria cite it, what is being asked about it and what is stopping it.
//
// Named `...Read` because `cliTaskAttribution` is already taken by the in-session identity helper
// that decides which agent and session a write is attributed TO. Two different senses of the word,
// and the older one is on the write path — renaming it here would be renaming it there.
func cliTaskAttributionRead(args []string, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task attribution")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveTaskCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	t, err := cliTaskTransport()
	if err != nil {
		return err
	}
	raw, err := t.getTaskAttribution(id)
	if err != nil {
		return fmt.Errorf("get task attribution: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliTaskCreate(args []string, in io.Reader, out io.Writer) error {
	fs := newCLIFlagSet("orbit task create")
	title := fs.String("title", "", "task title")
	description := fs.String("description", "", "task description")
	descriptionFile := fs.String("description-file", "", "read description from stdin (-)")
	assigneeID := fs.String("assignee-id", "", "assignee agent id")
	unassigned := fs.Bool("unassigned", false, "leave task unassigned")
	listID := fs.String("list-id", "", "task list id")
	projectID := fs.String("project-id", "", "file the task under this project, orthogonal to --list-id")
	fixesOpenItemID := fs.String("fixes-open-item-id", "", "attach this task as a concrete fix for an OPEN integration or TASK_FAILED item")
	handoffReason := fs.String("handoff-reason", "", "declare that this create crosses into the --project-id it names, and say why")
	parentTaskID := fs.String("parent-task-id", "", "make the new task a subtask of this existing task")
	verifiesTaskID := fs.String("verifies-task-id", "", "file the new task as a verification of this existing task")
	verificationTitle := fs.String("verification-title", "", "create the verifier that settles this task, in the same call")
	verificationAssigneeID := fs.String("verification-assignee-id", "", "workspace that runs the verifier named by --verification-title")
	verificationDescription := fs.String("verification-description", "", "what the verifier named by --verification-title is asked to check")
	supersedesTaskID := fs.String("supersedes-task-id", "", "record that this new task REPLACES that stopped attempt, in the same write")
	acceptanceCriteria := fs.String("acceptance-criteria", "", "what would settle that this task is done")
	acceptanceCriteriaFile := fs.String("acceptance-criteria-file", "", "read the acceptance criteria from stdin (-)")
	criterionKey := fs.String("criterion-key", "", "which of the project's acceptance criteria this work serves")
	codeless := fs.Bool("codeless", false, "this work produces no code, so it resolves no source and its run gets a checkout with no branch until it has something to commit")
	landingCheckExempt := fs.Bool("landing-check-exempt", false, "skip the project's landing check when this task lands on its project branch (needs --landing-check-exempt-reason)")
	landingCheckExemptReason := fs.String("landing-check-exempt-reason", "", "why the project's landing check has nothing to say about this task (at most 280 characters)")
	completionCriterion := fs.String("completion-criterion", "", "completion criterion (EXECUTABLE|VERIFICATION|EVIDENCE_JUDGMENT)")
	completionCriterionOverrideReason := fs.String("completion-criterion-override-reason", "", "why this task keeps a criterion after TASK_CRITERION_SHAPE_ADVICE")
	ownerConfirmationReason := fs.String("owner-confirmation-reason", "", "why only the account owner can settle this OWNER_CONFIRMED task (DEPLOY|IRREVERSIBLE|OWNER_DEVICE_OR_ACCOUNT|OWNER_TRADE_OFF)")
	ownerConfirmationReasonNote := fs.String("owner-confirmation-reason-note", "", "one sentence beside --owner-confirmation-reason")
	acceptanceCommand := fs.String("acceptance-command", "", "the one EXECUTABLE shell acceptance command")
	acceptanceExpectedExitCode := fs.Int("acceptance-expected-exit-code", 0, "exit code that mechanically derives DONE")
	acceptanceTimeoutSeconds := fs.Int("acceptance-timeout-seconds", 0, "wall-clock budget for that command (default one hour)")
	dueDate := fs.String("due-date", "", "ISO due date")
	runAt := fs.String("run-at", "", "one-time scheduled start: when the server starts this task by itself (ISO 8601 date-time)")
	startNow := fs.Bool("start-now", false, "start the task as soon as it is created: one approval covers the create and the start")
	startWhen := fs.String("start-when", "", "start the task once, when a condition outside Orbit holds (JSON, with its baseline)")
	idempotencyKey := fs.String("idempotency-key", "", "your name for this create: the same key sent again answers with the first task instead of writing another")
	forkFromSession := fs.Bool("fork-from-session", false, "start the task from this session's work, uncommitted edits included")
	engine := fs.String("engine", "", "run on this engine (the CLI) instead of the assignee's")
	provider := fs.String("provider", "", "run on this provider (the credential) instead of the assignee's")
	model := fs.String("model", "", "run on this model instead of the assignee's")
	modelHint := fs.String("model-hint", "", taskModelHintDescription)
	modelHintReason := fs.String("model-hint-reason", "", "one sentence explaining the suggested tier (max 500 characters)")
	clearModelHint := fs.Bool("clear-model-hint", false, "leave both the suggested tier and reason empty")
	var dependsOn csvFlag
	fs.Var(&dependsOn, "depends-on", "comma-separated prerequisite task ids (repeatable)")
	var attachmentIDs csvFlag
	fs.Var(&attachmentIDs, "attachment-id", "uploaded attachment ids to copy as task inputs (comma-separated, repeatable)")
	var labels csvFlag
	fs.Var(&labels, "label", "grouping label, orthogonal to --list-id (comma-separated, repeatable)")
	autoRun := fs.Bool("auto-run-when-ready", false, "start without a manual start once ready. "+taskAutoRunUnfiledNoPrerequisites)
	completionPolicy := fs.String("completion-policy", "", "how this task's completion is decided (MANUAL|ALL_CHILDREN_DONE|VERIFICATION_PASSED)")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	if strings.TrimSpace(*title) == "" {
		return fmt.Errorf("--title is required")
	}
	if *unassigned && flagWasSet(fs, "assignee-id") {
		return fmt.Errorf("--unassigned and --assignee-id cannot be used together")
	}
	if *clearModelHint && (flagWasSet(fs, "model-hint") || flagWasSet(fs, "model-hint-reason")) {
		return fmt.Errorf("--clear-model-hint cannot be used with --model-hint or --model-hint-reason")
	}
	if flagWasSet(fs, "model-hint") {
		if err := validateTaskCLIModelHint(*modelHint); err != nil {
			return err
		}
	}
	// The pair, refused locally so nothing reaches the server: a verifier is a task, and a task
	// with no title is not one; and one task is either the check or the subject, never both.
	verificationSet := flagWasSet(fs, "verification-title")
	if !verificationSet &&
		(flagWasSet(fs, "verification-assignee-id") || flagWasSet(fs, "verification-description")) {
		return fmt.Errorf("--verification-assignee-id and --verification-description describe the verifier, so they need --verification-title")
	}
	if verificationSet && strings.TrimSpace(*verificationTitle) == "" {
		return fmt.Errorf("--verification-title cannot be blank")
	}
	if verificationSet && flagWasSet(fs, "verifies-task-id") {
		return fmt.Errorf("--verification-title and --verifies-task-id cannot be used together: this task either IS the check or is the subject to be checked, never both")
	}
	commandSet := flagWasSet(fs, "acceptance-command")
	exitSet := flagWasSet(fs, "acceptance-expected-exit-code")
	if commandSet != exitSet {
		return fmt.Errorf("--acceptance-command and --acceptance-expected-exit-code must be used together")
	}
	if commandSet && strings.TrimSpace(*acceptanceCommand) == "" {
		return fmt.Errorf("--acceptance-command cannot be blank")
	}
	// A budget bounds a command, so there is nothing for it to bound on its own.
	if flagWasSet(fs, "acceptance-timeout-seconds") && !commandSet {
		return fmt.Errorf("--acceptance-timeout-seconds requires --acceptance-command")
	}
	if flagWasSet(fs, "completion-criterion") {
		if err := validateTaskCLICompletionCriterion(*completionCriterion); err != nil {
			return err
		}
	}
	// Two fields, one stdin. readCLIText sees a single field at a time, so nothing downstream can
	// notice that the first read drains the stream and the second gets an empty string — a create
	// that silently files blank criteria. Caught here, before either read and before any request:
	// one of the pair has to be passed inline. A direct value for one and stdin for the other is
	// unambiguous and stays legal.
	if flagWasSet(fs, "description-file") && flagWasSet(fs, "acceptance-criteria-file") {
		return fmt.Errorf("--description-file and --acceptance-criteria-file both read stdin and cannot be used together; pass one of them inline")
	}
	desc, descSet, err := readCLIText(in, *description, flagWasSet(fs, "description"), *descriptionFile, flagWasSet(fs, "description-file"), "description")
	if err != nil {
		return err
	}
	criteria, criteriaSet, err := readCLIText(in, *acceptanceCriteria, flagWasSet(fs, "acceptance-criteria"), *acceptanceCriteriaFile, flagWasSet(fs, "acceptance-criteria-file"), "acceptance-criteria")
	if err != nil {
		return err
	}
	body := map[string]interface{}{"title": *title}
	if descSet {
		body["description"] = desc
	}
	if *unassigned {
		body["assigneeId"] = nil
	} else if flagWasSet(fs, "assignee-id") {
		if strings.TrimSpace(*assigneeID) == "" {
			return fmt.Errorf("--assignee-id cannot be empty; use --unassigned")
		}
		body["assigneeId"] = *assigneeID
	} else if agentID := strings.TrimSpace(os.Getenv("ORBIT_AGENT_ID")); agentID != "" {
		body["assigneeId"] = agentID
	}
	if flagWasSet(fs, "list-id") {
		if strings.TrimSpace(*listID) == "" {
			return fmt.Errorf("--list-id cannot be empty")
		}
		body["listId"] = *listID
	}
	// Orthogonal to listId: the project states what the work is for, the list decides how it is
	// dispatched. Only sent when asked for, so a create that names no project is byte-for-byte the
	// request it was before this flag existed.
	if flagWasSet(fs, "project-id") {
		if strings.TrimSpace(*projectID) == "" {
			return fmt.Errorf("--project-id cannot be empty")
		}
		body["projectId"] = *projectID
	}
	if flagWasSet(fs, "fixes-open-item-id") {
		if strings.TrimSpace(*fixesOpenItemID) == "" {
			return fmt.Errorf("--fixes-open-item-id cannot be empty")
		}
		body["fixesOpenItemId"] = *fixesOpenItemID
	}
	// Passing this IS the declaration — there is no --handoff switch to forget beside it, because a
	// crossing declared without a word about why is a question a person is asked to answer with
	// nothing in front of them. The server's rule that it must name a destination is repeated
	// below, once the whole body is built.
	if flagWasSet(fs, "handoff-reason") {
		if strings.TrimSpace(*handoffReason) == "" {
			return fmt.Errorf("--handoff-reason cannot be blank: it is what whoever answers the crossing reads")
		}
		body["handoff"] = map[string]interface{}{"reason": *handoffReason}
	}
	// Which of the project's stated acceptance criteria this work serves. Only sent when asked
	// for: the server requires it of a project's judgment session and of nobody else, so a create
	// that omits it is byte-for-byte the request it was before this flag existed.
	if flagWasSet(fs, "criterion-key") {
		if strings.TrimSpace(*criterionKey) == "" {
			return fmt.Errorf("--criterion-key cannot be empty")
		}
		body["criterionKey"] = *criterionKey
	}
	// Only sent when passed, so a create that does not mention it is byte-for-byte the request it
	// was before the flag existed, and `--codeless=false` says the default out loud.
	if flagWasSet(fs, "codeless") {
		body["codeless"] = *codeless
	}
	// §12.15 P-C2, present-only like --codeless. Who may write it, the reason it needs and the line it
	// needs are the server's to judge; a blank reason is caught before the round trip.
	if flagWasSet(fs, "landing-check-exempt") {
		body["landingCheckExempt"] = *landingCheckExempt
	}
	if flagWasSet(fs, "landing-check-exempt-reason") {
		if strings.TrimSpace(*landingCheckExemptReason) == "" {
			return fmt.Errorf("--landing-check-exempt-reason cannot be blank")
		}
		body["landingCheckExemptReason"] = strings.TrimSpace(*landingCheckExemptReason)
	}
	// The server checks the parent against the projectId sent on THIS request and never infers one
	// from the parent, so a subtask of a project's task has to name both. Same present-only rule as
	// the flags above: absent leaves the body untouched, blank is caught before the round trip.
	if flagWasSet(fs, "parent-task-id") {
		if strings.TrimSpace(*parentTaskID) == "" {
			return fmt.Errorf("--parent-task-id cannot be empty")
		}
		body["parentTaskId"] = *parentTaskID
	}
	// What this task exists to CHECK. Distinct from --parent-task-id in the same way membership is
	// distinct from ordering: a verification is not part of its subject, it is a second opinion
	// about it, and the server refuses the shapes where that stops being true.
	if flagWasSet(fs, "verifies-task-id") {
		if strings.TrimSpace(*verifiesTaskID) == "" {
			return fmt.Errorf("--verifies-task-id cannot be empty")
		}
		body["verifiesTaskId"] = *verifiesTaskID
	}
	// The other half of the same relation, in the direction a SUBJECT needs it: the check is
	// written by this same call rather than named. Passing --verification-title IS the declaration;
	// the other two flags only describe the check it creates, and the server fills in the rest.
	if verificationSet {
		verification := map[string]interface{}{"title": *verificationTitle}
		if flagWasSet(fs, "verification-assignee-id") {
			if strings.TrimSpace(*verificationAssigneeID) == "" {
				return fmt.Errorf("--verification-assignee-id cannot be empty")
			}
			verification["assigneeId"] = *verificationAssigneeID
		}
		if flagWasSet(fs, "verification-description") {
			verification["description"] = *verificationDescription
		}
		body["verification"] = verification
	}
	// The attempt this new task REPLACES. One request creates the successor and records the
	// supersession together, which is the whole point: the two-call version leaves a window where
	// the replacement exists and nothing structured says what it replaced, and this deployment's
	// control loop later re-dispatched an abandoned attempt that had spent weeks in that window.
	if flagWasSet(fs, "supersedes-task-id") {
		if strings.TrimSpace(*supersedesTaskID) == "" {
			return fmt.Errorf("--supersedes-task-id cannot be empty")
		}
		body["supersedesTaskId"] = *supersedesTaskID
	}
	// Free text, not an id, so the blank-is-a-typo rule above does not apply: the server's DTO has
	// no MinLength, and `--acceptance-criteria ""` is a caller deliberately recording none. Sent
	// exactly as given; only omitting the flag omits the field.
	if criteriaSet {
		body["acceptanceCriteria"] = criteria
	}
	if flagWasSet(fs, "completion-criterion") {
		body["completionCriterion"] = *completionCriterion
	}
	if flagWasSet(fs, "completion-criterion-override-reason") {
		if strings.TrimSpace(*completionCriterionOverrideReason) == "" {
			return fmt.Errorf("--completion-criterion-override-reason cannot be blank")
		}
		body["completionCriterionOverrideReason"] = strings.TrimSpace(*completionCriterionOverrideReason)
	}
	if err := ownerConfirmationReasonBody(fs, body, *ownerConfirmationReason, *ownerConfirmationReasonNote); err != nil {
		return err
	}
	if commandSet {
		body["acceptanceCommand"] = *acceptanceCommand
		body["acceptanceExpectedExitCode"] = *acceptanceExpectedExitCode
	}
	if flagWasSet(fs, "acceptance-timeout-seconds") {
		body["acceptanceTimeoutSeconds"] = *acceptanceTimeoutSeconds
	}
	if flagWasSet(fs, "due-date") {
		if strings.TrimSpace(*dueDate) == "" {
			return fmt.Errorf("--due-date cannot be empty")
		}
		body["dueDate"] = *dueDate
	}
	// A trigger, not a deadline like --due-date: the server's once-a-minute sweep starts the task once
	// this instant has come, and the run it starts clears it.
	if flagWasSet(fs, "run-at") {
		if strings.TrimSpace(*runAt) == "" {
			return fmt.Errorf("--run-at cannot be empty")
		}
		body["runAt"] = *runAt
	}
	// task_create's startNow (task_start_now.go): runAt = now before the card, the start after the
	// create.
	if *startNow {
		if hasExplicitRunAt(body) {
			return fmt.Errorf("--start-now cannot be combined with --run-at: --start-now starts the task as soon as it is created, --run-at schedules its start for a set time. Pass one of them")
		}
		body["runAt"] = dueNow(time.Now())
	}
	// task_create's startWhen (condition_tools.go): the condition and the baseline the agent read.
	if flagWasSet(fs, "start-when") {
		condition, err := parseStartWhenFlag(*startWhen)
		if err != nil {
			return err
		}
		if _, set := body["runAt"]; set {
			return fmt.Errorf("--start-when cannot be combined with --run-at or --start-now: a task starts at a time or when its condition holds, not both")
		}
		body["startWhen"] = condition
	}
	// Absent unless named: a provider pinned alone takes the engine it runs on by default, which is
	// what a provider pin meant before engines could be named.
	if flagWasSet(fs, "engine") {
		if strings.TrimSpace(*engine) == "" {
			return fmt.Errorf("--engine cannot be empty")
		}
		body["engine"] = strings.TrimSpace(*engine)
	}
	if flagWasSet(fs, "provider") {
		if strings.TrimSpace(*provider) == "" {
			return fmt.Errorf("--provider cannot be empty")
		}
		body["provider"] = *provider
	}
	if flagWasSet(fs, "model") {
		if strings.TrimSpace(*model) == "" {
			return fmt.Errorf("--model cannot be empty")
		}
		body["model"] = *model
	}
	if *clearModelHint {
		body["modelHint"] = nil
		body["modelHintReason"] = nil
	} else {
		if flagWasSet(fs, "model-hint") {
			body["modelHint"] = *modelHint
		}
		if flagWasSet(fs, "model-hint-reason") {
			body["modelHintReason"] = *modelHintReason
		}
	}
	if deps := uniqueStrings(dependsOn); len(deps) > 0 {
		body["dependsOnTaskIds"] = deps
	}
	if ids := uniqueStrings(attachmentIDs); len(ids) > 0 {
		body["attachmentIds"] = ids
	}
	if labelSet := uniqueStrings(labels); len(labelSet) > 0 {
		body["labels"] = labelSet
	}
	if flagWasSet(fs, "auto-run-when-ready") {
		body["autoRunWhenReady"] = *autoRun
	}
	if flagWasSet(fs, "completion-policy") {
		if err := validateTaskCLICompletionPolicy(*completionPolicy); err != nil {
			return err
		}
		body["completionPolicy"] = *completionPolicy
	}
	if flagWasSet(fs, "idempotency-key") {
		key := strings.TrimSpace(*idempotencyKey)
		if key == "" || len([]rune(key)) > 200 {
			return fmt.Errorf("--idempotency-key must be 1 to 200 characters")
		}
		body["idempotencyKey"] = key
	}
	// The runner API intentionally keeps the user/JWT compatibility default out of agent writes.
	// Refuse locally too: the old server might still accept omission, and a CLI that knows the
	// invariant should never make an avoidable HTTP request that silently creates human work.
	if err := requireRunnerTaskCompletionDeclaration(body); err != nil {
		return err
	}
	if err := requireRunnerTaskAutoRunDeclaration(body); err != nil {
		return err
	}
	if err := requireHandoffNamesItsDestination(body); err != nil {
		return err
	}
	t, err := cliTaskTransport()
	if err != nil {
		return err
	}
	// Inside a session, attribute the task to the acting agent exactly as the MCP task tools do —
	// both read the same ORBIT_AGENT_ID, and the two write paths must not disagree on who created a
	// task. Passing the session also links the task to it and lets the server dedup a redelivered
	// turn's re-created tasks (see TasksService idempotency). ORBIT_AGENT_ID stays the default
	// assignee regardless.
	agentID, sessionID := cliTaskAttribution()
	// The snapshot the MCP door takes (design §2.2), at the start of the call and before the card.
	var fork *forkSnapshot
	if *forkFromSession {
		if fork, err = takeForkSnapshot(sessionID, *title); err != nil {
			return fmt.Errorf("--fork-from-session: %w", err)
		}
		body["fork"] = fork.payload()
	}
	// The same card the MCP tool raises: an agent that shells out to this command must not find a
	// door the tool keeps closed. Headless there is no session, and so nobody to ask — the server
	// refuses that write outright (task-write-approval.ts): the runner credential is the agent's,
	// and only a person's own credential (ORBIT_USER_TOKEN / orbit login) files work card-free.
	startAfterCreate := false
	if runner, ok := t.(*Transport); ok {
		declined, start, err := askBeforeTaskCreate(runner, sessionID, body)
		if err != nil {
			fork.release()
			return fmt.Errorf("create task: %w", err)
		} else if declined != nil {
			fork.release()
			// The same document the MCP tool hands back (`declinedCardRefusal`): the CLI carries it
			// as the command's error, so the exit code is non-zero and the reason survives.
			return errors.New(declinedCardRefusal(taskCreateApprovalToolName, "this task", declined))
		}
		startAfterCreate = start
	}
	// The owner's "Create and start" on the card, exactly as on the MCP tool.
	if startAfterCreate && !*startNow {
		body["runAt"] = dueNow(time.Now())
	}
	cliRecord().sentBody(body)
	raw, err := t.createTask(agentID, sessionID, body)
	if err != nil {
		if createRefused(err) {
			fork.release()
		}
		// Verbatim, plus how to ask when the refusal is the one whose own requiredAction offers a
		// handoff as the way through.
		return fmt.Errorf("create task: %w%s", err, crossProjectCrossingGuidance(err))
	}
	if !*startNow && !startAfterCreate {
		return writeCLIRawJSON(out, raw, *jsonOut)
	}
	// The created task stays the whole of stdout, so --json is still one document; what became of the
	// start is said beside it, and in the receipt's start (cli_receipt.go).
	started, deferred := startCreatedTask(t, raw)
	startedBy := "startNow"
	if !*startNow {
		startedBy = "owner"
	}
	cliRecord().setEntity(raw)
	cliRecord().startOutcome(startedBy, started, deferred)
	cliRecord().note(createStartNote(startedBy, started, deferred))
	if err := writeCLIRawJSON(out, raw, *jsonOut); err != nil {
		return err
	}
	if deferred != "" {
		fmt.Fprintln(cliNoticeOut, "orbit task create: "+deferred)
		return nil
	}
	if refusal := answerRefusal(started); refusal != nil {
		// A 2xx answer that says it started nothing (a skipped start) is not a start.
		fmt.Fprintln(cliNoticeOut, "orbit task create: created, but not started: "+refusal.Message)
		return nil
	}
	var compact bytes.Buffer
	if json.Compact(&compact, started) != nil {
		compact.Reset()
		compact.Write(started)
	}
	if startedBy == "owner" {
		fmt.Fprintln(cliNoticeOut, "orbit task create: the owner answered the card with Create and start, so it was "+
			"started at once; that is their decision, so do not clear its start or run 'orbit task start' for it: "+compact.String())
		return nil
	}
	fmt.Fprintln(cliNoticeOut, "orbit task create: started at once, as 'orbit task start' would have started it: "+compact.String())
	return nil
}

// cliNoticeOut is where a command says something beside its output, so stdout stays the result alone.
// A variable so a test can read it.
var cliNoticeOut io.Writer = os.Stderr

// cliTaskAttribution returns the (agentId, sessionId) a CLI write is attributed to. Inside a
// session the runner injects both, and the CLI claims agent authorship like the MCP server. A
// headless process (launchd/cron) has no ORBIT_SESSION_ID: for the writes that accept it, it keeps
// runner-owner attribution, because its runner credential is shared and must not let any script
// pose as an agent by setting an env var. It is NOT a card-free way to create work: the runner
// credential cannot write a task create, create-batch or DAG apply without a session and its
// answered card (task-write-approval.ts); a headless process acting for the owner uses
// ORBIT_USER_TOKEN or `orbit login` instead.
func cliTaskAttribution() (agentID, sessionID string) {
	sessionID = strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID"))
	if sessionID == "" {
		return "", ""
	}
	return strings.TrimSpace(os.Getenv("ORBIT_AGENT_ID")), sessionID
}

// cliCapabilityActor names who the mutating commands in the capability document will be recorded
// as. It reads the same resolution the writes use: with no agent id the server falls back to the
// owner even inside a session, so both halves of the pair must be present to claim agent
// authorship.
func cliCapabilityActor() string {
	if agentID, sessionID := cliTaskAttribution(); agentID != "" && sessionID != "" {
		return "agent"
	}
	// A personal access token's writes are the person's own, recorded with the token they used.
	if resolveCLIIdentity().Kind == identityUser {
		return "user"
	}
	return "runner_owner"
}

// cliTaskBatchPin re-pins many tasks in one request — the terminal door for "change the model of
// every task in this project".
//
// It exists because the loop it replaces is 109,875 of them: one `orbit task update --model` per
// task, each a round trip and a non-HOT rewrite of a row that in that project's case was often
// already carrying the value being written. The selection is a filter the server applies, and the
// write skips the rows already at the target, so both halves of that cost go.
func cliTaskBatchPin(args []string, out io.Writer) error {
	fs := newCLIFlagSet("orbit task batch-pin")
	var taskIDs csvFlag
	fs.Var(&taskIDs, "task-id", "re-pin only these tasks (comma-separated, repeatable)")
	projectID := fs.String("project", "", "re-pin every task filed under this project")
	listID := fs.String("list-id", "", "re-pin every task filed in this list")
	var labels csvFlag
	fs.Var(&labels, "label", "re-pin every task carrying ALL of these labels (comma-separated, repeatable)")
	engine := fs.String("engine", "", "run these tasks on this engine (the CLI) instead of the assignee's")
	clearEngine := fs.Bool("clear-engine", false, "inherit the assignee's engine again")
	provider := fs.String("provider", "", "run these tasks on this provider (the credential) instead of the assignee's")
	clearProvider := fs.Bool("clear-provider", false, "inherit the assignee's provider again")
	model := fs.String("model", "", "run these tasks on this model instead of the assignee's")
	clearModel := fs.Bool("clear-model", false, "inherit the assignee's model again")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	if *clearEngine && flagWasSet(fs, "engine") {
		return fmt.Errorf("--clear-engine and --engine cannot be used together")
	}
	if *clearProvider && flagWasSet(fs, "provider") {
		return fmt.Errorf("--clear-provider and --provider cannot be used together")
	}
	if *clearModel && flagWasSet(fs, "model") {
		return fmt.Errorf("--clear-model and --model cannot be used together")
	}
	// Both refusals are the server's own, repeated here for the same reason `--model cannot be
	// empty` is: at a terminal the mistake is a missing or mis-typed flag, and naming it beats
	// returning a request the caller has to decode. Neither is a substitute for the server's check.
	if !flagWasSet(fs, "task-id") && !flagWasSet(fs, "project") && !flagWasSet(fs, "list-id") &&
		!flagWasSet(fs, "label") {
		return fmt.Errorf("name at least one of --task-id, --project, --list-id or --label; a " +
			"batch pin with no selector would mean every task this owner has")
	}
	if !*clearEngine && !flagWasSet(fs, "engine") && !*clearProvider && !flagWasSet(fs, "provider") &&
		!*clearModel && !flagWasSet(fs, "model") {
		return fmt.Errorf("name --engine, --provider and/or --model; a batch pin that changes none of them writes nothing")
	}
	body := map[string]interface{}{}
	if ids := uniqueStrings(taskIDs); len(ids) > 0 {
		body["taskIds"] = ids
	}
	if flagWasSet(fs, "project") {
		if strings.TrimSpace(*projectID) == "" {
			return fmt.Errorf("--project cannot be empty")
		}
		body["projectId"] = strings.TrimSpace(*projectID)
	}
	if flagWasSet(fs, "list-id") {
		if strings.TrimSpace(*listID) == "" {
			return fmt.Errorf("--list-id cannot be empty")
		}
		body["listId"] = strings.TrimSpace(*listID)
	}
	if found := uniqueStrings(labels); len(found) > 0 {
		body["labels"] = found
	}
	if *clearEngine {
		body["engine"] = nil
	} else if flagWasSet(fs, "engine") {
		if strings.TrimSpace(*engine) == "" {
			return fmt.Errorf("--engine cannot be empty; use --clear-engine")
		}
		body["engine"] = strings.TrimSpace(*engine)
	}
	if *clearProvider {
		body["provider"] = nil
	} else if flagWasSet(fs, "provider") {
		if strings.TrimSpace(*provider) == "" {
			return fmt.Errorf("--provider cannot be empty; use --clear-provider")
		}
		body["provider"] = strings.TrimSpace(*provider)
	}
	if *clearModel {
		body["model"] = nil
	} else if flagWasSet(fs, "model") {
		if strings.TrimSpace(*model) == "" {
			return fmt.Errorf("--model cannot be empty; use --clear-model")
		}
		body["model"] = strings.TrimSpace(*model)
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	agentID, sessionID := cliTaskAttribution()
	raw, err := t.pinTasksBatch(agentID, sessionID, body)
	if err != nil {
		return fmt.Errorf("batch pin: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliTaskCreateBatch(args []string, in io.Reader, out io.Writer) error {
	fs := newCLIFlagSet("orbit task create-batch")
	tasks := fs.String("tasks", "", "JSON array of task objects")
	tasksFile := fs.String("tasks-file", "", "read the JSON array from stdin (-)")
	// Unit L7: judge the plan and write none of it. The most consequential thing an agent does
	// here is also the least visible — the request is fifty titles and the result is a graph of
	// work filed against somebody's goals — so this is the way to see WHERE those fifty land
	// before any of them exists.
	dryRun := fs.Bool("dry-run", false, "judge the plan and write nothing; report where each item would land")
	idempotencyKey := fs.String("idempotency-key", "", "your name for this batch: the same key sent again answers with the tasks the first send wrote")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	raw, rawSet, err := readCLIText(in, *tasks, flagWasSet(fs, "tasks"), *tasksFile, flagWasSet(fs, "tasks-file"), "tasks")
	if err != nil {
		return err
	}
	if !rawSet {
		return fmt.Errorf("--tasks or --tasks-file is required")
	}
	key := ""
	if flagWasSet(fs, "idempotency-key") {
		if key = strings.TrimSpace(*idempotencyKey); key == "" || len([]rune(key)) > 200 {
			return fmt.Errorf("--idempotency-key must be 1 to 200 characters")
		}
	}
	// The plan is judged against task_create_batch's own schema before any default is applied or
	// anything is sent: an unknown field in an item, a wrong type, a missing title or criterion, and
	// two fields of one exclusive pair are refused here exactly as over MCP.
	if err := validateTaskBatchPayload(raw, *dryRun, key); err != nil {
		return err
	}
	items, err := parseTaskBatchItems(raw)
	if err != nil {
		return err
	}
	t, err := cliTaskTransport()
	if err != nil {
		return err
	}
	// In-session agent attribution + session link, same as `orbit task create`.
	agentID, sessionID := cliTaskAttribution()
	// forkFromSession, as on the MCP tool: one snapshot for every item that asks, none for a dry run.
	var forking []int
	for i, item := range items {
		if fork, _ := item["forkFromSession"].(bool); fork {
			forking = append(forking, i)
		}
		delete(item, "forkFromSession")
	}
	var fork *forkSnapshot
	if len(forking) > 0 && !*dryRun {
		title, _ := items[forking[0]]["title"].(string)
		if len(forking) > 1 {
			title = fmt.Sprintf("%s (and %d more)", title, len(forking)-1)
		}
		if fork, err = takeForkSnapshot(sessionID, title); err != nil {
			return fmt.Errorf("create tasks: %w", err)
		}
		for _, i := range forking {
			items[i]["fork"] = fork.payload()
		}
	}
	body := map[string]interface{}{"tasks": items}
	verb := "create tasks"
	if *dryRun {
		body["dryRun"] = true
		verb = "preview plan"
	} else if key != "" {
		body["idempotencyKey"] = key
	}
	// A preview writes nothing, so only the real write is asked, exactly as on the MCP tool — and only
	// from a session, whose card rides the runner's routes, as `orbit task create`'s does.
	if runner, ok := t.(*Transport); ok && !*dryRun {
		if declined, err := askBeforeBatch(runner, agentID, sessionID, items); err != nil {
			fork.release()
			return fmt.Errorf("%s: %w", verb, err)
		} else if declined != nil {
			fork.release()
			return errors.New(declinedCardRefusal(batchApprovalToolName, "this batch", declined))
		}
	}
	if !*dryRun {
		cliRecord().sentBatch(items)
	}
	out2, err := t.createTasksBatch(agentID, sessionID, body)
	if err != nil {
		if createRefused(err) {
			fork.release()
		}
		return fmt.Errorf("%s: %w%s", verb, err, crossProjectCrossingGuidance(err))
	}
	return writeCLIRawJSON(out, out2, *jsonOut)
}

// validateTaskBatchPayload judges a --tasks document as the arguments of task_create_batch: its items
// against the tool's item schema and exclusive pairs. The request shape {"tasks": [...]} may carry
// nothing but tasks — --dry-run and --idempotency-key are flags, so a dryRun or idempotencyKey inside
// the document would be a second, silent answer to what the flags already said.
func validateTaskBatchPayload(raw string, dryRun bool, key string) error {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	var document interface{}
	if err := json.Unmarshal([]byte(trimmed), &document); err != nil {
		return nil // parseTaskBatchItems words the syntax error
	}
	args := map[string]interface{}{}
	switch v := document.(type) {
	case []interface{}:
		args["tasks"] = v
	case map[string]interface{}:
		var unknown []argumentViolation
		for name := range v {
			if name != "tasks" {
				unknown = append(unknown, argumentViolation{Path: name, Problem: violationUnknownField,
					Message: fmt.Sprintf("unknown field %q in the --tasks document: it carries tasks only (use --dry-run and --idempotency-key for the rest)", name)})
			}
		}
		if len(unknown) > 0 {
			return &cliInvalidArguments{tool: "task_create_batch", violations: unknown}
		}
		args["tasks"] = v["tasks"]
	default:
		return nil
	}
	if dryRun {
		args["dryRun"] = true
	}
	if key != "" {
		args["idempotencyKey"] = key
	}
	return validateCLIPayload("task_create_batch", args)
}

// parseTaskBatchItems accepts either a bare JSON array of task objects or the request
// shape {"tasks": [...]}, and applies the same per-item defaults as `orbit task create`.
func parseTaskBatchItems(raw string) ([]map[string]interface{}, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, fmt.Errorf("tasks is empty")
	}
	var items []map[string]interface{}
	if trimmed[0] == '{' {
		var wrapper struct {
			Tasks []map[string]interface{} `json:"tasks"`
		}
		if err := json.Unmarshal([]byte(trimmed), &wrapper); err != nil {
			return nil, fmt.Errorf("tasks must be a JSON array of task objects: %w", err)
		}
		items = wrapper.Tasks
	} else if err := json.Unmarshal([]byte(trimmed), &items); err != nil {
		return nil, fmt.Errorf("tasks must be a JSON array of task objects: %w", err)
	}
	if len(items) == 0 {
		return nil, fmt.Errorf("tasks must contain at least one task")
	}
	if len(items) > maxTaskBatchCreate {
		return nil, fmt.Errorf("tasks accepts at most %d items per call", maxTaskBatchCreate)
	}
	agentID := strings.TrimSpace(os.Getenv("ORBIT_AGENT_ID"))
	for i, item := range items {
		if item == nil {
			return nil, fmt.Errorf("tasks[%d] must be an object", i)
		}
		title, _ := item["title"].(string)
		if strings.TrimSpace(title) == "" {
			return nil, fmt.Errorf("tasks[%d]: title is required", i)
		}
		if _, ok := item["assigneeId"]; !ok && agentID != "" {
			item["assigneeId"] = agentID
		}
		// "startNow" as on task_create_batch: the item's runAt becomes now and the server's scan
		// starts it. The key itself is the runner's and goes no further — the server knows the schedule.
		if value, present := item["startNow"]; present {
			delete(item, "startNow")
			if on, _ := value.(bool); on {
				if err := applyStartNow(item, time.Now()); err != nil {
					return nil, fmt.Errorf("tasks[%d]: %w", i, err)
				}
			}
		}
		if err := requireRunnerTaskCompletionDeclaration(item); err != nil {
			return nil, fmt.Errorf("tasks[%d]: %w", i, err)
		}
		if err := requireRunnerTaskAutoRunDeclaration(item); err != nil {
			return nil, fmt.Errorf("tasks[%d]: %w", i, err)
		}
		if err := requireHandoffNamesItsDestination(item); err != nil {
			return nil, fmt.Errorf("tasks[%d]: %w", i, err)
		}
	}
	return items, nil
}

func cliTaskUpdate(args []string, in io.Reader, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task update")
	title := fs.String("title", "", "task title")
	description := fs.String("description", "", "task description")
	descriptionFile := fs.String("description-file", "", "read description from stdin (-)")
	status := fs.String("status", "", "task status")
	assigneeID := fs.String("assignee-id", "", "assignee agent id")
	clearAssignee := fs.Bool("clear-assignee", false, "clear assignee")
	listID := fs.String("list-id", "", "task list id")
	clearList := fs.Bool("clear-list", false, "clear task list")
	projectID := fs.String("project", "", "re-file this task under that project (the account owner's to make; a session acting under a project scope asks for the move with --handoff-reason)")
	noProject := fs.Bool("no-project", false, "take this task out of every project (the account owner's to make)")
	fixesOpenItemID := fs.String("fixes-open-item-id", "", "attach this task as a concrete fix for an OPEN integration or TASK_FAILED item")
	clearFixesOpenItem := fs.Bool("clear-fixes-open-item", false, "detach this task from its exception item")
	handoffReason := fs.String("handoff-reason", "", "ask for the move --project names, and say why; the account owner's confirmation moves the task")
	parentTaskID := fs.String("parent-task-id", "", "make this task a subtask of that task")
	clearParent := fs.Bool("clear-parent", false, "detach this task from its parent task")
	verifiesTaskID := fs.String("verifies-task-id", "", "point this task at the task it verifies")
	clearVerifies := fs.Bool("clear-verifies", false, "detach this task from the task it verifies")
	dueDate := fs.String("due-date", "", "ISO due date")
	clearDueDate := fs.Bool("clear-due-date", false, "clear due date")
	runAt := fs.String("run-at", "", "set or move this task's one-time scheduled start (ISO 8601 date-time)")
	clearRunAt := fs.Bool("clear-run-at", false, "cancel this task's scheduled start")
	engine := fs.String("engine", "", "run on this engine (the CLI) instead of the assignee's")
	clearEngine := fs.Bool("clear-engine", false, "inherit the assignee's engine again")
	provider := fs.String("provider", "", "run on this provider (the credential) instead of the assignee's")
	clearProvider := fs.Bool("clear-provider", false, "inherit the assignee's provider again")
	model := fs.String("model", "", "run on this model instead of the assignee's")
	clearModel := fs.Bool("clear-model", false, "inherit the assignee's model again")
	modelHint := fs.String("model-hint", "", taskModelHintDescription)
	modelHintReason := fs.String("model-hint-reason", "", "replace the suggested tier's reason (max 500 characters)")
	clearModelHint := fs.Bool("clear-model-hint", false, "clear both the suggested tier and reason")
	acceptanceCriteria := fs.String("acceptance-criteria", "", "replace what would settle that this task is done")
	acceptanceCriteriaFile := fs.String("acceptance-criteria-file", "", "read the replacement acceptance criteria from stdin (-)")
	clearAcceptanceCriteria := fs.Bool("clear-acceptance-criteria", false, "leave the task with no acceptance criteria")
	criterionKey := fs.String("criterion-key", "", "declare or correct which of the project's acceptance criteria this task serves")
	clearCriterionKey := fs.Bool("clear-criterion-key", false, "take back this task's criterion declaration")
	codeless := fs.Bool("codeless", false, "declare (or, =false, take back) that this task produces no code")
	codelessReason := fs.String("codeless-reason", "", "why this task produces no code (required with --codeless)")
	landingCheckExempt := fs.Bool("landing-check-exempt", false, "exempt (or, =false, take back) this task from its project's landing check")
	landingCheckExemptReason := fs.String("landing-check-exempt-reason", "", "why the project's landing check has nothing to say about this task (at most 280 characters)")
	completionCriterion := fs.String("completion-criterion", "", "replace the completion criterion (EXECUTABLE|VERIFICATION|EVIDENCE_JUDGMENT)")
	completionCriterionOverrideReason := fs.String("completion-criterion-override-reason", "", "why this edit changes the completion criterion")
	ownerConfirmationReason := fs.String("owner-confirmation-reason", "", "replace why only the account owner can settle this OWNER_CONFIRMED task (DEPLOY|IRREVERSIBLE|OWNER_DEVICE_OR_ACCOUNT|OWNER_TRADE_OFF)")
	ownerConfirmationReasonNote := fs.String("owner-confirmation-reason-note", "", "replace the sentence beside that reason")
	clearOwnerConfirmationReason := fs.Bool("clear-owner-confirmation-reason", false, "clear the reason together with its sentence")
	acceptanceCommand := fs.String("acceptance-command", "", "replace the one EXECUTABLE shell acceptance command")
	acceptanceExpectedExitCode := fs.Int("acceptance-expected-exit-code", 0, "replace the exit code that derives DONE")
	acceptanceTimeoutSeconds := fs.Int("acceptance-timeout-seconds", 0, "replace the wall-clock budget for that command")
	clearExecutableAcceptance := fs.Bool("clear-executable-acceptance", false, "clear the command and expected exit code together")
	clearAcceptanceTimeout := fs.Bool("clear-acceptance-timeout", false, "return the command to the runner's default budget")
	var dependsOn csvFlag
	fs.Var(&dependsOn, "depends-on", "replace all prerequisite task ids (comma-separated, repeatable)")
	clearDependencies := fs.Bool("clear-dependencies", false, "clear all prerequisite task ids")
	var labels csvFlag
	fs.Var(&labels, "label", "replace all labels (comma-separated, repeatable)")
	clearLabels := fs.Bool("clear-labels", false, "clear all labels")
	autoRun := fs.Bool("auto-run-when-ready", false, "start without a manual start once ready. "+taskAutoRunUnfiledNoPrerequisites)
	priority := fs.Int("priority", 0, "where this task stands in its list's queue: higher is dispatched first")
	clearPriority := fs.Bool("clear-priority", false, "return this task's priority to the default, 0")
	completionPolicy := fs.String("completion-policy", "", "how this task's completion is decided (MANUAL|ALL_CHILDREN_DONE|VERIFICATION_PASSED)")
	verdict := fs.String("verdict", "", "this verification task's conclusion (PASS|FAIL|INCONCLUSIVE)")
	clearVerdict := fs.Bool("clear-verdict", false, "revoke this verification task's conclusion")
	supersededBy := fs.String("superseded-by-task-id", "", "the later attempt that replaced this one")
	clearSuperseded := fs.Bool("clear-superseded", false, "unlink the successor recorded for this task")
	terminalReason := fs.String("terminal-reason", "", "why this task stopped (SUPERSEDED|ABANDONED)")
	clearTerminalReason := fs.Bool("clear-terminal-reason", false, "leave this task with no terminal reason")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveTaskCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	if err := validateTaskCLIStatus(*status); err != nil {
		return err
	}
	if flagWasSet(fs, "status") && *status == "" {
		return fmt.Errorf("--status cannot be empty")
	}
	if *clearAssignee && flagWasSet(fs, "assignee-id") {
		return fmt.Errorf("--clear-assignee and --assignee-id cannot be used together")
	}
	if *clearList && flagWasSet(fs, "list-id") {
		return fmt.Errorf("--clear-list and --list-id cannot be used together")
	}
	if *noProject && flagWasSet(fs, "project") {
		return fmt.Errorf("--no-project and --project cannot be used together")
	}
	if *clearFixesOpenItem && flagWasSet(fs, "fixes-open-item-id") {
		return fmt.Errorf("--clear-fixes-open-item and --fixes-open-item-id cannot be used together")
	}
	if *clearParent && flagWasSet(fs, "parent-task-id") {
		return fmt.Errorf("--clear-parent and --parent-task-id cannot be used together")
	}
	if *clearVerifies && flagWasSet(fs, "verifies-task-id") {
		return fmt.Errorf("--clear-verifies and --verifies-task-id cannot be used together")
	}
	if *clearDueDate && flagWasSet(fs, "due-date") {
		return fmt.Errorf("--clear-due-date and --due-date cannot be used together")
	}
	if *clearRunAt && flagWasSet(fs, "run-at") {
		return fmt.Errorf("--clear-run-at and --run-at cannot be used together")
	}
	if *clearPriority && flagWasSet(fs, "priority") {
		return fmt.Errorf("--clear-priority and --priority cannot be used together")
	}
	if *clearSuperseded && flagWasSet(fs, "superseded-by-task-id") {
		return fmt.Errorf("--clear-superseded and --superseded-by-task-id cannot be used together")
	}
	if *clearTerminalReason && flagWasSet(fs, "terminal-reason") {
		return fmt.Errorf("--clear-terminal-reason and --terminal-reason cannot be used together")
	}
	if *clearEngine && flagWasSet(fs, "engine") {
		return fmt.Errorf("--clear-engine and --engine cannot be used together")
	}
	if *clearProvider && flagWasSet(fs, "provider") {
		return fmt.Errorf("--clear-provider and --provider cannot be used together")
	}
	if *clearModel && flagWasSet(fs, "model") {
		return fmt.Errorf("--clear-model and --model cannot be used together")
	}
	if *clearModelHint && (flagWasSet(fs, "model-hint") || flagWasSet(fs, "model-hint-reason")) {
		return fmt.Errorf("--clear-model-hint cannot be used with --model-hint or --model-hint-reason")
	}
	if flagWasSet(fs, "model-hint") {
		if err := validateTaskCLIModelHint(*modelHint); err != nil {
			return err
		}
	}
	if *clearDependencies && flagWasSet(fs, "depends-on") {
		return fmt.Errorf("--clear-dependencies and --depends-on cannot be used together")
	}
	if flagWasSet(fs, "depends-on") && len(dependsOn) == 0 {
		return fmt.Errorf("--depends-on cannot be empty; use --clear-dependencies")
	}
	if *clearLabels && flagWasSet(fs, "label") {
		return fmt.Errorf("--clear-labels and --label cannot be used together")
	}
	if flagWasSet(fs, "label") && len(labels) == 0 {
		return fmt.Errorf("--label cannot be empty; use --clear-labels")
	}
	// Clearing and replacing are opposite instructions about the same field, so naming both is not a
	// preference order to resolve — including when the replacement is on stdin, which is why this is
	// caught before anything reads it.
	if *clearAcceptanceCriteria && flagWasSet(fs, "acceptance-criteria") {
		return fmt.Errorf("--clear-acceptance-criteria and --acceptance-criteria cannot be used together")
	}
	if *clearAcceptanceCriteria && flagWasSet(fs, "acceptance-criteria-file") {
		return fmt.Errorf("--clear-acceptance-criteria and --acceptance-criteria-file cannot be used together")
	}
	if *clearCriterionKey && flagWasSet(fs, "criterion-key") {
		return fmt.Errorf("--clear-criterion-key and --criterion-key cannot be used together")
	}
	if flagWasSet(fs, "codeless-reason") && !flagWasSet(fs, "codeless") {
		return fmt.Errorf("--codeless-reason explains --codeless; pass them together")
	}
	if *clearExecutableAcceptance && flagWasSet(fs, "acceptance-command") {
		return fmt.Errorf("--clear-executable-acceptance and --acceptance-command cannot be used together")
	}
	if *clearExecutableAcceptance && flagWasSet(fs, "acceptance-expected-exit-code") {
		return fmt.Errorf("--clear-executable-acceptance and --acceptance-expected-exit-code cannot be used together")
	}
	if *clearExecutableAcceptance && flagWasSet(fs, "acceptance-timeout-seconds") {
		return fmt.Errorf("--clear-executable-acceptance and --acceptance-timeout-seconds cannot be used together")
	}
	if *clearAcceptanceTimeout && flagWasSet(fs, "acceptance-timeout-seconds") {
		return fmt.Errorf("--clear-acceptance-timeout and --acceptance-timeout-seconds cannot be used together")
	}
	if *clearAcceptanceTimeout && *clearExecutableAcceptance {
		return fmt.Errorf("--clear-executable-acceptance already clears the budget; --clear-acceptance-timeout is redundant")
	}
	if flagWasSet(fs, "acceptance-command") && strings.TrimSpace(*acceptanceCommand) == "" {
		return fmt.Errorf("--acceptance-command cannot be blank; use --clear-executable-acceptance")
	}
	if flagWasSet(fs, "completion-criterion") {
		if err := validateTaskCLICompletionCriterion(*completionCriterion); err != nil {
			return err
		}
	}
	// Two fields, one stdin — the same collision `orbit task create` has. readCLIText sees a single
	// field at a time, so nothing downstream can notice that the first read drains the stream and the
	// second gets an empty string: an update that silently blanks a task's criteria (or its
	// description) and reports success. Caught here, before either read and before any request; a
	// direct value for one and stdin for the other is unambiguous and stays legal.
	if flagWasSet(fs, "description-file") && flagWasSet(fs, "acceptance-criteria-file") {
		return fmt.Errorf("--description-file and --acceptance-criteria-file both read stdin and cannot be used together; pass one of them inline")
	}
	desc, descSet, err := readCLIText(in, *description, flagWasSet(fs, "description"), *descriptionFile, flagWasSet(fs, "description-file"), "description")
	if err != nil {
		return err
	}
	criteria, criteriaSet, err := readCLIText(in, *acceptanceCriteria, flagWasSet(fs, "acceptance-criteria"), *acceptanceCriteriaFile, flagWasSet(fs, "acceptance-criteria-file"), "acceptance-criteria")
	if err != nil {
		return err
	}
	body := map[string]interface{}{}
	if flagWasSet(fs, "title") {
		if strings.TrimSpace(*title) == "" {
			return fmt.Errorf("--title cannot be empty")
		}
		body["title"] = *title
	}
	if descSet {
		body["description"] = desc
	}
	if flagWasSet(fs, "status") {
		body["status"] = *status
	}
	if *clearAssignee {
		body["assigneeId"] = nil
	} else if flagWasSet(fs, "assignee-id") {
		if strings.TrimSpace(*assigneeID) == "" {
			return fmt.Errorf("--assignee-id cannot be empty; use --clear-assignee")
		}
		body["assigneeId"] = *assigneeID
	}
	if *clearList {
		body["listId"] = nil
	} else if flagWasSet(fs, "list-id") {
		if strings.TrimSpace(*listID) == "" {
			return fmt.Errorf("--list-id cannot be empty; use --clear-list")
		}
		body["listId"] = *listID
	}
	// Three-state like the id flags around it, and the only one of them whose value half crosses a
	// line somebody else guards: taking the task OUT of a project is always the caller's to do, but
	// filing it INTO another one is a cross-project crossing the account owner answers. Both
	// spellings are sent as given and the server's refusal is passed back verbatim — a client that
	// pre-judged which moves are allowed would be a second, weaker copy of that boundary.
	if *noProject {
		body["projectId"] = nil
	} else if flagWasSet(fs, "project") {
		if strings.TrimSpace(*projectID) == "" {
			return fmt.Errorf("--project cannot be empty; use --no-project")
		}
		body["projectId"] = *projectID
	}
	if *clearFixesOpenItem {
		body["fixesOpenItemId"] = nil
	} else if flagWasSet(fs, "fixes-open-item-id") {
		if strings.TrimSpace(*fixesOpenItemID) == "" {
			return fmt.Errorf("--fixes-open-item-id cannot be empty; use --clear-fixes-open-item")
		}
		body["fixesOpenItemId"] = *fixesOpenItemID
	}
	// Same spelling as `orbit task create`: passing it declares the crossing and says why. Sent as
	// given — what the server does with a declared MOVE today is the server's answer to state, not
	// this client's to pre-empt — and refused below if it named no destination.
	if flagWasSet(fs, "handoff-reason") {
		if strings.TrimSpace(*handoffReason) == "" {
			return fmt.Errorf("--handoff-reason cannot be blank: it is what whoever answers the crossing reads")
		}
		body["handoff"] = map[string]interface{}{"reason": *handoffReason}
	}
	// Membership, not ordering: this moves the task within the subtask tree and says nothing about
	// when it runs (--depends-on below is that). Blank is a typo or an unset shell variable, the
	// same rule the id flags above use — detaching is what --clear-parent says out loud.
	if *clearParent {
		body["parentTaskId"] = nil
	} else if flagWasSet(fs, "parent-task-id") {
		if strings.TrimSpace(*parentTaskID) == "" {
			return fmt.Errorf("--parent-task-id cannot be empty; use --clear-parent")
		}
		body["parentTaskId"] = *parentTaskID
	}
	// Three-state like --parent-task-id above, and refused outright by the server once this
	// verification has concluded anything: the consequences a verdict already caused name the
	// subject they were about.
	if *clearVerifies {
		body["verifiesTaskId"] = nil
	} else if flagWasSet(fs, "verifies-task-id") {
		if strings.TrimSpace(*verifiesTaskID) == "" {
			return fmt.Errorf("--verifies-task-id cannot be empty; use --clear-verifies")
		}
		body["verifiesTaskId"] = *verifiesTaskID
	}
	if *clearDueDate {
		body["dueDate"] = nil
	} else if flagWasSet(fs, "due-date") {
		if strings.TrimSpace(*dueDate) == "" {
			return fmt.Errorf("--due-date cannot be empty; use --clear-due-date")
		}
		body["dueDate"] = *dueDate
	}
	// Three-state like --due-date above: --clear-run-at cancels the schedule, --run-at sets or moves
	// it, and neither leaves it as it is.
	if *clearRunAt {
		body["runAt"] = nil
	} else if flagWasSet(fs, "run-at") {
		if strings.TrimSpace(*runAt) == "" {
			return fmt.Errorf("--run-at cannot be empty; use --clear-run-at")
		}
		body["runAt"] = *runAt
	}
	// Three-state like --provider: absent leaves the engine pin alone (a provider re-pinned alone then
	// takes its default engine, as it always did), null clears only it, a value pins it.
	if *clearEngine {
		body["engine"] = nil
	} else if flagWasSet(fs, "engine") {
		if strings.TrimSpace(*engine) == "" {
			return fmt.Errorf("--engine cannot be empty; use --clear-engine")
		}
		body["engine"] = strings.TrimSpace(*engine)
	}
	if *clearProvider {
		body["provider"] = nil
	} else if flagWasSet(fs, "provider") {
		if strings.TrimSpace(*provider) == "" {
			return fmt.Errorf("--provider cannot be empty; use --clear-provider")
		}
		body["provider"] = *provider
	}
	if *clearModel {
		body["model"] = nil
	} else if flagWasSet(fs, "model") {
		if strings.TrimSpace(*model) == "" {
			return fmt.Errorf("--model cannot be empty; use --clear-model")
		}
		body["model"] = *model
	}
	if *clearModelHint {
		body["modelHint"] = nil
		body["modelHintReason"] = nil
	} else {
		if flagWasSet(fs, "model-hint") {
			body["modelHint"] = *modelHint
		}
		if flagWasSet(fs, "model-hint-reason") {
			body["modelHintReason"] = *modelHintReason
		}
	}
	// Whole-field replacement with an explicit way to remove it: null clears, a string replaces, and
	// an absent flag sends nothing so the task keeps what it already states. Free text rather than an
	// id, so the blank-is-a-typo rule the id flags above use does not apply — `--acceptance-criteria
	// ""` is a caller deliberately recording none, and the server's DTO has no MinLength either.
	if *clearAcceptanceCriteria {
		body["acceptanceCriteria"] = nil
	} else if criteriaSet {
		body["acceptanceCriteria"] = criteria
	}
	// Three-state like the id flags above, and re-sending the SAME key is not a no-op: the server
	// re-records the criterion's current revision, which is how work declared against wording that
	// has since moved is brought back up to date.
	if *clearCriterionKey {
		body["criterionKey"] = nil
	} else if flagWasSet(fs, "criterion-key") {
		if strings.TrimSpace(*criterionKey) == "" {
			return fmt.Errorf("--criterion-key cannot be empty; use --clear-criterion-key")
		}
		body["criterionKey"] = *criterionKey
	}
	// SR5's declaration on the edit door. The reason is refused locally when blank, for the same
	// reason --criterion-key is; whether one is REQUIRED is the server's to say, since only it knows
	// whether this call changes anything — re-sending what the task has, or taking it back, needs none.
	if flagWasSet(fs, "codeless") {
		body["codeless"] = *codeless
	}
	if flagWasSet(fs, "codeless-reason") {
		if strings.TrimSpace(*codelessReason) == "" {
			return fmt.Errorf("--codeless-reason cannot be blank")
		}
		body["codelessReason"] = strings.TrimSpace(*codelessReason)
	}
	// §12.15 P-C2 on the edit door; the server judges the writer, the reason and the line.
	if flagWasSet(fs, "landing-check-exempt") {
		body["landingCheckExempt"] = *landingCheckExempt
	}
	if flagWasSet(fs, "landing-check-exempt-reason") {
		if strings.TrimSpace(*landingCheckExemptReason) == "" {
			return fmt.Errorf("--landing-check-exempt-reason cannot be blank")
		}
		body["landingCheckExemptReason"] = strings.TrimSpace(*landingCheckExemptReason)
	}
	if flagWasSet(fs, "completion-criterion") {
		body["completionCriterion"] = *completionCriterion
	}
	// Refused locally when it is blank, for the same reason --criterion-key is: an unset shell
	// variable arrives as "" and the server would refuse it anyway, so the terminal says which
	// flag was empty instead of returning a request the caller has to decode.
	if flagWasSet(fs, "completion-criterion-override-reason") {
		if strings.TrimSpace(*completionCriterionOverrideReason) == "" {
			return fmt.Errorf("--completion-criterion-override-reason cannot be blank")
		}
		body["completionCriterionOverrideReason"] = strings.TrimSpace(*completionCriterionOverrideReason)
	}
	if *clearOwnerConfirmationReason {
		if flagWasSet(fs, "owner-confirmation-reason") || flagWasSet(fs, "owner-confirmation-reason-note") {
			return fmt.Errorf("--clear-owner-confirmation-reason cannot be used with --owner-confirmation-reason or --owner-confirmation-reason-note")
		}
		body["ownerConfirmationReason"] = nil
	}
	if err := ownerConfirmationReasonBody(fs, body, *ownerConfirmationReason, *ownerConfirmationReasonNote); err != nil {
		return err
	}
	if *clearExecutableAcceptance {
		body["acceptanceCommand"] = nil
		body["acceptanceExpectedExitCode"] = nil
		// The budget belongs to the command; clearing the pair clears what bounded it.
		body["acceptanceTimeoutSeconds"] = nil
	} else {
		if flagWasSet(fs, "acceptance-command") {
			body["acceptanceCommand"] = *acceptanceCommand
		}
		if flagWasSet(fs, "acceptance-expected-exit-code") {
			body["acceptanceExpectedExitCode"] = *acceptanceExpectedExitCode
		}
		if flagWasSet(fs, "acceptance-timeout-seconds") {
			body["acceptanceTimeoutSeconds"] = *acceptanceTimeoutSeconds
		}
		if *clearAcceptanceTimeout {
			body["acceptanceTimeoutSeconds"] = nil
		}
	}
	if *clearDependencies {
		body["dependsOnTaskIds"] = []string{}
	} else if flagWasSet(fs, "depends-on") {
		body["dependsOnTaskIds"] = uniqueStrings(dependsOn)
	}
	// Whole-set replacement, like --depends-on above: --label states what the labels are now,
	// not what to add.
	if *clearLabels {
		body["labels"] = []string{}
	} else if flagWasSet(fs, "label") {
		body["labels"] = uniqueStrings(labels)
	}
	if flagWasSet(fs, "auto-run-when-ready") {
		body["autoRunWhenReady"] = *autoRun
	}
	// Three-state like --run-at above: --clear-priority sends null, which the server stores as the
	// default 0, --priority a number, and neither leaves it as it is. A number past the column's range
	// is refused here, where the flag can be named, rather than coming back as the server's 400.
	if *clearPriority {
		body["priority"] = nil
	} else if flagWasSet(fs, "priority") {
		if *priority < taskPriorityMin || *priority > taskPriorityMax {
			return fmt.Errorf("--priority must be between %d and %d", taskPriorityMin, taskPriorityMax)
		}
		body["priority"] = *priority
	}
	if flagWasSet(fs, "completion-policy") {
		if err := validateTaskCLICompletionPolicy(*completionPolicy); err != nil {
			return err
		}
		body["completionPolicy"] = *completionPolicy
	}
	// Three-state, like --provider above: revoking a verdict is a real edit — it reopens a subject
	// that VERIFICATION_PASSED had completed — so it needs its own flag rather than an empty string.
	if *clearVerdict {
		if flagWasSet(fs, "verdict") {
			return fmt.Errorf("--verdict and --clear-verdict cannot be combined")
		}
		body["verdict"] = nil
	} else if flagWasSet(fs, "verdict") {
		if err := validateTaskCLIVerdict(*verdict); err != nil {
			return err
		}
		body["verdict"] = *verdict
	}
	// Three-state like the verdict above. Unlinking is a real edit rather than an empty string: it
	// says the replacement is no longer the story, which is a different claim from never having
	// recorded one.
	if *clearSuperseded {
		body["supersededByTaskId"] = nil
	} else if flagWasSet(fs, "superseded-by-task-id") {
		if strings.TrimSpace(*supersededBy) == "" {
			return fmt.Errorf("--superseded-by-task-id cannot be empty; use --clear-superseded")
		}
		body["supersededByTaskId"] = *supersededBy
	}
	if *clearTerminalReason {
		body["terminalReason"] = nil
	} else if flagWasSet(fs, "terminal-reason") {
		switch strings.ToUpper(strings.TrimSpace(*terminalReason)) {
		case "SUPERSEDED", "ABANDONED":
			body["terminalReason"] = strings.ToUpper(strings.TrimSpace(*terminalReason))
		default:
			return fmt.Errorf("--terminal-reason must be one of SUPERSEDED, ABANDONED")
		}
	}
	if len(body) == 0 {
		return fmt.Errorf("no fields to update")
	}
	if err := requireMoveRequestNamesItsDestination(body); err != nil {
		return err
	}
	t, err := cliTaskTransport()
	if err != nil {
		return err
	}
	// The acting session, for the same reason create passes it: the server's independence rule
	// (§13.2) needs to know which run is writing, and a terminal outside a session simply has none.
	_, sessionID := cliTaskAttribution()
	cliRecord().sentBody(body)
	raw, err := t.updateTask(sessionID, id, body)
	if err != nil {
		// The server's refusal, exactly as it came back, plus the one thing it cannot say about
		// itself: where to read the crossing it names, or — one refusal earlier — how to declare one.
		return fmt.Errorf("update task: %w%s", err, crossProjectCrossingGuidance(err))
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliTaskDelete(args []string, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task delete")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveTaskCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	t, err := cliTaskTransport()
	if err != nil {
		return err
	}
	raw, err := t.deleteTask(id)
	if err != nil {
		return fmt.Errorf("delete task: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliTaskStart(args []string, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task start")
	triggerID := fs.String("trigger-id", "", "replay the run request this id names (from an earlier answer or error)")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveTaskCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	t, err := cliTaskTransport()
	if err != nil {
		return err
	}
	// One name for THIS `orbit task start`: --trigger-id when it replays an earlier one, otherwise
	// drawn once. Every resend below it is the same request, and the next invocation without
	// --trigger-id is a different one. A draw that fails stops the command rather than starting an
	// unnamed run.
	token, err := callIDOrNew(*triggerID)
	if err != nil {
		return fmt.Errorf("start task: %w", err)
	}
	raw, err := t.startTask(id, token)
	if err != nil {
		return fmt.Errorf("start task: %w", taskStartReplayError(err, false, id, token))
	}
	return writeCLIRawJSON(out, withCallID(raw, "triggerId", token), *jsonOut)
}

func cliTaskRequestConfirmation(args []string, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task request-confirmation")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveTaskCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	// The acting session is the declaration's subject, and the control plane takes it only from the
	// task's own execution session while that session is in a turn. A headless CLI run has no
	// session, so it has nothing to declare with.
	agentID, sessionID := cliTaskAttribution()
	if sessionID == "" {
		return fmt.Errorf("ORBIT_SESSION_ID is required: a declaration of completion comes from the run that did the work")
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	raw, err := t.claimOwnerConfirmation(id, agentID, sessionID)
	if err != nil {
		return fmt.Errorf("declare the task finished: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliTaskComment(args []string, in io.Reader, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task comment")
	bodyText := fs.String("body", "", "comment body")
	bodyFile := fs.String("body-file", "", "read body from stdin (-)")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveTaskCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	body, bodySet, err := readCLIText(in, *bodyText, flagWasSet(fs, "body"), *bodyFile, flagWasSet(fs, "body-file"), "body")
	if err != nil {
		return err
	}
	if !bodySet || strings.TrimSpace(body) == "" {
		return fmt.Errorf("--body or --body-file - is required")
	}
	t, err := cliTaskTransport()
	if err != nil {
		return err
	}
	// In-session comments are authored by the acting agent (same ORBIT_AGENT_ID the MCP path uses);
	// a headless comment stays runner-owner.
	agentID, sessionID := cliTaskAttribution()
	raw, err := t.commentTask(id, agentID, sessionID, body)
	if err != nil {
		return fmt.Errorf("comment on task: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliTaskListList(args []string, out io.Writer) error {
	fs := newCLIFlagSet("orbit task-list list")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	raw, err := t.listTaskLists()
	if err != nil {
		return fmt.Errorf("list task lists: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliTaskListGet(args []string, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task-list get")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	if id == "" {
		return fmt.Errorf("list id is required")
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	raw, err := t.getTaskList(id)
	if err != nil {
		return fmt.Errorf("get task list: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliTaskListUpdate(args []string, in io.Reader, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task-list update")
	title := fs.String("title", "", "task list title")
	instructions := fs.String("instructions", "", "standing instructions for every task in the list")
	instructionsFile := fs.String("instructions-file", "", "read instructions from a file, or - for stdin")
	paused := fs.String("paused", "", "true|false — hold or resume dispatch for the whole list")
	verifyOnDone := fs.String("verify-on-done", "", "true|false — file a verification run when a task here reports DONE")
	maxConcurrent := fs.Int("max-concurrent", 0, "cap the list's concurrently running tasks")
	clearMaxConcurrent := fs.Bool("clear-max-concurrent", false, "remove the concurrency cap")
	foremanWorkspace := fs.String("foreman-workspace-id", "", "workspace that runs this list's coordination")
	clearForeman := fs.Bool("clear-foreman", false, "stop filing a foreman for this list")
	foremanStall := fs.Int("foreman-stall-minutes", 0, "minutes of no activity before a foreman is filed")
	note := fs.String("note", "", "why this change is being made; recorded on the revision")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	if id == "" {
		return fmt.Errorf("list id is required")
	}
	body := map[string]interface{}{}
	// Only flags the caller actually passed are sent: a partial edit must never blank the rest of
	// the policy, and "absent" has to stay distinguishable from "cleared".
	if flagWasSet(fs, "title") {
		body["title"] = *title
	}
	text, textSet, err := readCLIText(in, *instructions, flagWasSet(fs, "instructions"),
		*instructionsFile, flagWasSet(fs, "instructions-file"), "instructions")
	if err != nil {
		return err
	}
	if textSet {
		body["instructions"] = text
	}
	if flagWasSet(fs, "paused") {
		switch *paused {
		case "true":
			body["paused"] = true
		case "false":
			body["paused"] = false
		default:
			return fmt.Errorf("--paused must be true or false")
		}
	}
	if flagWasSet(fs, "verify-on-done") {
		switch *verifyOnDone {
		case "true":
			body["verifyOnDone"] = true
		case "false":
			body["verifyOnDone"] = false
		default:
			return fmt.Errorf("--verify-on-done must be true or false")
		}
	}
	if *clearMaxConcurrent {
		body["maxConcurrent"] = nil
	} else if flagWasSet(fs, "max-concurrent") {
		body["maxConcurrent"] = *maxConcurrent
	}
	if *clearForeman {
		body["foremanWorkspaceId"] = nil
		body["foremanStallMinutes"] = nil
	} else {
		if flagWasSet(fs, "foreman-workspace-id") {
			body["foremanWorkspaceId"] = *foremanWorkspace
		}
		if flagWasSet(fs, "foreman-stall-minutes") {
			body["foremanStallMinutes"] = *foremanStall
		}
	}
	if flagWasSet(fs, "note") {
		body["note"] = *note
	}
	if len(body) == 0 {
		return fmt.Errorf("nothing to update")
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	cliRecord().sentBody(body)
	raw, err := t.updateTaskList(id, os.Getenv("ORBIT_AGENT_ID"), os.Getenv("ORBIT_SESSION_ID"), body)
	if err != nil {
		return fmt.Errorf("update task list: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliTaskListCreate(args []string, out io.Writer) error {
	fs := newCLIFlagSet("orbit task-list create")
	title := fs.String("title", "", "task list title")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	if strings.TrimSpace(*title) == "" {
		return fmt.Errorf("--title is required")
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	cliRecord().sentBody(map[string]interface{}{"title": *title})
	raw, err := t.createTaskList(*title)
	if err != nil {
		return fmt.Errorf("create task list: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

// cliStringList collects a flag given more than once, which is how a batch of edges is typed.
type cliStringList []string

func (l *cliStringList) String() string { return strings.Join(*l, ",") }

func (l *cliStringList) Set(v string) error {
	*l = append(*l, v)
	return nil
}

// cliTaskListProposeDag is the CLI door onto the same batch as the `tasklist_propose_dag` tool, and
// from a session it takes the same path: preview, the owner's card, apply on their yes
// (dag_approval.go). It used to apply with no approval at all, on the theory that at a terminal the
// human is already the one deciding — true of a person typing, false of the agent that reaches this
// same binary through its shell. A process in no session has nobody to ask and no conversation to
// ask in, so it sends the apply as it is, and the server refuses it (TASK_WRITE_NEEDS_OWNER_CARD).
func cliTaskListProposeDag(args []string, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task-list propose-dag")
	var adds, removes cliStringList
	fs.Var(&adds, "add", "add edge TASK_ID:DEPENDS_ON_ID (repeatable)")
	fs.Var(&removes, "remove", "remove edge TASK_ID:DEPENDS_ON_ID (repeatable)")
	note := fs.String("note", "", "why this restructure")
	apply := fs.Bool("apply", false, "write the change instead of only previewing it")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	if id == "" {
		return fmt.Errorf("list id is required")
	}
	ops := []interface{}{}
	for _, spec := range adds {
		op, err := parseDagEdge("add", spec)
		if err != nil {
			return err
		}
		ops = append(ops, op)
	}
	for _, spec := range removes {
		op, err := parseDagEdge("remove", spec)
		if err != nil {
			return err
		}
		ops = append(ops, op)
	}
	if len(ops) == 0 {
		return fmt.Errorf("at least one --add or --remove is required")
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	if !*apply {
		body := map[string]interface{}{"ops": ops}
		if *note != "" {
			body["note"] = *note
		}
		raw, err := t.dagPreview(id, body)
		if err != nil {
			return fmt.Errorf("propose dag: %w", err)
		}
		return writeCLIRawJSON(out, raw, *jsonOut)
	}
	_, sessionID := cliTaskAttribution()
	applied, declined, err := dagChangeWithApproval(t, sessionID, id, ops, *note)
	if err != nil {
		return fmt.Errorf("propose dag: %w", err)
	}
	if declined != nil {
		return errors.New(declinedCardRefusal(dagApprovalToolName, "this DAG change", declined))
	}
	return writeCLIRawJSON(out, applied, *jsonOut)
}

// parseDagEdge reads TASK_ID:DEPENDS_ON_ID. Ids are base62 or uuid, neither of which contains a
// colon, so splitting on the last one is unambiguous.
func parseDagEdge(op, spec string) (map[string]interface{}, error) {
	i := strings.LastIndex(spec, ":")
	if i <= 0 || i == len(spec)-1 {
		return nil, fmt.Errorf("--%s expects TASK_ID:DEPENDS_ON_ID, got %q", op, spec)
	}
	return map[string]interface{}{
		"op":              op,
		"taskId":          spec[:i],
		"dependsOnTaskId": spec[i+1:],
	}, nil
}

func cliTaskListDelete(args []string, out io.Writer) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit task-list delete")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	if id == "" {
		return fmt.Errorf("list id is required")
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	raw, err := t.deleteTaskList(id)
	if err != nil {
		return fmt.Errorf("delete task list: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

type cliCapabilitySpec struct {
	Tool        string
	Argv        []string
	Usage       string
	Arguments   []string
	Description string
	Mutates     bool
	// Human terminal doors are real CLI commands but must not be advertised to a running agent.
	// Their absence from the MCP descriptor set is intentional, so the capability document only
	// includes them when there is no acting Session.
	HeadlessOnly bool
	// The reverse: commands that act for the Session they run in and have nothing to act for at a
	// terminal outside one, like the watch commands, whose watches wake that Session.
	SessionOnly bool
	// And the one that spends the orchestration credential rather than the machine's own: the door
	// that OPENS a conversation, whose tool rides the orchestration gate. It is advertised where
	// that grant exists, so the two doors appear together — a capability the engine has no tool for
	// would be one no reader could act on, and the descriptor set is what gives it its schema.
	RequiresOrchestration bool
	// The input schema of a command no MCP tool stands beside (`orbit wiki verify` runs a model,
	// which is a runner's work rather than a tool call's): its own flags, in the JSON-schema form a
	// descriptor would give them, so the document describes every command it advertises the same
	// way. A command that has a tool takes the tool's schema, never this.
	InputSchema map[string]interface{}
}

type cliCapability struct {
	ID             string                 `json:"id"`
	Argv           []string               `json:"argv"`
	HelpArgv       []string               `json:"helpArgv"`
	Usage          string                 `json:"usage"`
	Arguments      []string               `json:"arguments"`
	Description    string                 `json:"description"`
	MCPInputSchema map[string]interface{} `json:"mcpInputSchema"`
	Mutates        bool                   `json:"mutates"`
	// Whether the command runs as this process's identity, and why not when it does not
	// (capabilityAvailability).
	Available         bool   `json:"available"`
	UnavailableReason string `json:"unavailableReason,omitempty"`
	// The same reason as a stable code (capabilityUnavailableCodes), which a consumer branches on;
	// the prose beside it is for a person and may change. Since catalogue v1.6.0.
	UnavailableCode string `json:"unavailableCode,omitempty"`

	// The operation catalogue's account of this command (operation_catalog.go). Additive to the
	// legacy fields above: a reader that knew only those still reads the same document.
	Object          operationObject           `json:"object"`
	Intent          string                    `json:"intent"`
	Risk            operationRisk             `json:"risk"`
	Approval        operationApproval         `json:"approval"`
	ApprovalKey     string                    `json:"approvalKey,omitempty"`
	ApprovalDetail  string                    `json:"approvalDetail,omitempty"`
	Destructive     bool                      `json:"destructive"`
	Idempotency     operationIdempotency      `json:"idempotency"`
	Retry           string                    `json:"retry"`
	SuccessEvidence string                    `json:"successEvidence"`
	NextStep        string                    `json:"nextStep,omitempty"`
	Returns         string                    `json:"returns"`
	Availability    cliCapabilityAvailability `json:"availability"`
	// The groups of arguments of which a call may send one (operationMeta.Exclusive); refused before
	// any request when two are sent together.
	MutuallyExclusive [][]string `json:"mutuallyExclusive,omitempty"`
	// What Plan mode does with the command: runs, refused, or own_gate (docs/orbit-agent-contract.md §4.1).
	PlanMode operationPlan `json:"planMode"`

	// Since catalogue v1.6.0 (capability_contract.go): the error.retry a call that got no answer
	// carries, with and without its key; the argument that carries the key (null when the operation
	// takes none); and who besides the caller takes part.
	RetryPolicy    cliRetryPolicy     `json:"retryPolicy"`
	IdempotencyArg *cliIdempotencyArg `json:"idempotencyArg"`
	Interaction    string             `json:"interaction"`
}

type cliCapabilityContext struct {
	Actor     string `json:"actor"`
	SessionID string `json:"sessionId,omitempty"`
	AgentID   string `json:"agentId,omitempty"`
	TaskID    string `json:"taskId,omitempty"`
	// Present when this process holds a minted service credential, so a headless operator can
	// see which grant is in play without decoding the token by hand.
	ServiceToken *cliServiceTokenContext `json:"serviceToken,omitempty"`
}

type cliServiceTokenContext struct {
	Scopes  []string `json:"scopes"`
	AgentID string   `json:"agentId,omitempty"`
}

type cliCapabilitiesDocument struct {
	SchemaVersion            int    `json:"schemaVersion"`
	CapabilityRevision       int    `json:"capabilityRevision"`
	ServerCapabilityRevision int    `json:"serverCapabilityRevision"`
	ServerSchemaRevision     int    `json:"serverSchemaRevision"`
	ContractDigest           string `json:"contractDigest"`
	// The operation catalogue this document was projected from (operation_catalog.go). The hash
	// covers every operation, its metadata and both surfaces' content, so it moves on any change
	// a caller could read; the version moves when the contract does.
	CatalogVersion    string               `json:"catalogVersion"`
	CatalogHash       string               `json:"catalogHash"`
	CapabilityCount   int                  `json:"capabilityCount"`
	CLIVersion        string               `json:"cliVersion"`
	SourceSha         string               `json:"sourceSha"`
	Registered        bool                 `json:"registered"`
	UnavailableReason string               `json:"unavailableReason,omitempty"`
	Context           cliCapabilityContext `json:"context"`
	// Who this process acts as and why (docs/personal-access-token-design.md §7.4): `orbit whoami`'s
	// answer, without the request that has the server confirm a personal access token.
	Identity cliIdentity `json:"identity"`
	// ReceiptFlag is the flag that makes any of these commands print the receipt its MCP tool answers
	// with, in place of its output (cli_receipt.go): "--receipt".
	ReceiptFlag  string          `json:"receiptFlag"`
	Capabilities []cliCapability `json:"capabilities"`
	// Every catalogue command this process is not offered, or is offered and cannot run: the same
	// entry shape, available false, with unavailableCode and unavailableReason. A command listed in
	// capabilities with available false appears here too, so this list alone answers "what can I not
	// do here, and why". Since catalogue v1.6.0; an older consumer that never reads it sees
	// capabilities unchanged.
	UnavailableCapabilities []cliCapability `json:"unavailableCapabilities"`
}

func buildCLICapabilities(executable string) cliCapabilitiesDocument {
	executable = orbitCLIArgvExecutable(executable)
	// Who this process acts as (docs/personal-access-token-design.md §7.2) decides what it is offered,
	// by the same resolution every command acts on.
	identity := resolveCLIIdentity()
	ctx := cliCapabilityContext{
		SessionID: strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID")),
		AgentID:   strings.TrimSpace(os.Getenv("ORBIT_AGENT_ID")),
		TaskID:    strings.TrimSpace(os.Getenv("ORBIT_TASK_ID")),
		// Derived from the write path itself rather than restated, so the document cannot claim
		// one author while the tasks it creates record another: in a session these commands
		// stamp the acting agent, logged in as you they are the person's own, and headless on the
		// runner credential they are the runner owner's — except the carded task writes, which
		// need a session and refuse a headless machine-credential caller altogether.
		Actor: cliCapabilityActor(),
	}
	// A minted service credential names its own scopes, so it decides what this process may do —
	// when it is who this process acts as. Inside a session the CLI acts as the session, and a token
	// in its environment changes nothing.
	var service *serviceTokenClaims
	if identity.Kind == identityService {
		service = decodeServiceTokenClaims(identity.token)
	}
	includeOrchestration := identity.Kind != identityService && mcpOrchestrationEnabled() && ctx.SessionID != ""
	scope := newCapabilityScope(identity, ctx.SessionID, includeOrchestration)
	// The person is offered every session command, each marked by whether it runs as them.
	asUser := identity.Kind == identityUser
	// No session context at all => a headless process (launchd/cron), which reaches only what its
	// credential grants. An in-session agent whose agent has orchestration off is NOT headless:
	// it keeps seeing no session_* capability.
	includeHeadlessSession := !asUser && (service != nil || (!includeOrchestration && ctx.SessionID == ""))
	if service != nil {
		ctx.ServiceToken = &cliServiceTokenContext{Scopes: service.Scopes, AgentID: service.WorkspaceID}
	}
	descriptors := make(map[string]map[string]interface{})
	for _, d := range toolDescriptors(false, includeOrchestration || includeHeadlessSession || asUser) {
		name, _ := d["name"].(string)
		descriptors[name] = d
	}
	specs := append([]cliCapabilitySpec{}, baseCLICapabilities...)
	// Ungated like the task commands, whose `provider` field it answers for.
	specs = append(specs, providerCLICapabilities...)
	// Also ungated: it only reads, and the agent that needs a project's goal and acceptance
	// criteria is the plain coordinator session that has no session_* tools at all.
	specs = append(specs, projectCLICapabilities...)
	// Also ungated, and for the same kind of reason: asking your own owner for a human is not an
	// orchestration power, and the agents most likely to need one are the plain single-session
	// ones this document is usually read by.
	specs = append(specs, notifyCLICapabilities...)
	specs = append(specs, ownerRequestCLICapabilities...)
	// Same argument again (§13.7): recording that a merge happened is evidence about the caller's
	// own work, not a power over somebody else's session.
	specs = append(specs, mergeReceiptCLICapabilities...)
	// The person's own commands (login, logout, whoami, api): HeadlessOnly, so a terminal outside a
	// session is offered them and a running agent is not.
	specs = append(specs, userCLICapabilities...)
	// Ungated like the task commands, but SessionOnly: a watch wakes the session that makes it.
	// session_await is not here; it rides the orchestration gate with the session commands.
	// Neither is listed in a session spawned with Watch off (watch_rollout.go).
	watches := watchesEnabledFromEnv()
	if watches {
		specs = append(specs, watchCLICapabilities...)
	}
	// Ungated in the orchestration sense — reading what your own workspace shares and proposing what
	// you learned is not a power over anybody else's session — but SessionOnly: what a session may
	// read is what its bound workspace is bound to, and a terminal outside one has nothing to act
	// for. Neither is it listed in a session spawned with the wiki off (wiki_tools.go).
	if wikiEnabledFromEnv() {
		specs = append(specs, wikiCLICapabilities...)
		specs = append(specs, wikiImportCLICapabilities...)
	}
	// Ungated too: keeping and reading back your own files is no power over anybody else's session. Upload and fetch
	// are SessionOnly, because a file stays with the session that uploads it.
	specs = append(specs, fileCLICapabilities...)
	// Not listed in a session spawned with Drive off (drive_switch.go).
	if documentsEnabledFromEnv() {
		specs = append(specs, driveCLICapabilities...)
	}
	specs = append(specs, subagentCLICapabilities...)
	// Ungated too, and SessionOnly: a proposal is a card in the session's conversation (settings_tools.go).
	specs = append(specs, settingsCLICapabilities...)
	// The browser commands only while the server's browser switch is on, as the engine was spawned with it: off, the
	// `orbit browser` family is absent (browser_tools.go).
	if browserToolsEnabledFromEnv() {
		specs = append(specs, browserCLICapabilitiesHere()...)
	}
	// The sandbox commands behind their own switch in a session, and always in the owner's own shell (S17).
	if sandboxCLIOffered() {
		specs = append(specs, sandboxCLICapabilities...)
	}
	// The guide reads the catalogue and asks the server nothing, so every process is offered it.
	specs = append(specs, guideCLICapabilities...)
	if includeOrchestration {
		specs = append(specs, sessionCLICapabilities...)
		// The agent verbs ride the same gate as the session ones and have no headless form:
		// no service-token scope names them, so they never appear outside a live session.
		specs = append(specs, agentCLICapabilities...)
		// And the runner list beside them, which answers for their --runner-id.
		specs = append(specs, runnerCLICapabilities...)
	} else if asUser {
		specs = append(specs, sessionCLICapabilities...)
	} else if includeHeadlessSession && scope.serviceCode == "" {
		// A service token that is not one, or has expired, reaches no session command: they all send
		// with it, and the server refuses it (scope.withheld says so for each).
		specs = append(specs, headlessSessionCLICapabilities(headlessAllowedActions(service))...)
	}
	built := operationCatalog()
	commands := make([]cliCapability, 0, len(specs))
	unavailable := []cliCapability{}
	for _, spec := range specs {
		if spec.SessionOnly && ctx.SessionID == "" {
			continue
		}
		if spec.HeadlessOnly && ctx.SessionID != "" {
			continue
		}
		// The grant, not the session: includeOrchestration already requires a session, so this
		// covers the headless half too — a terminal outside one has no conversation to replace.
		if spec.RequiresOrchestration && !includeOrchestration {
			continue
		}
		if spec.Tool == "session_await" && !watches {
			continue
		}
		command := projectCLICapability(spec, built.ByTool[spec.Tool], descriptors[spec.Tool], executable)
		if code, reason := scope.unusable(spec); code != "" {
			command.Available, command.UnavailableCode, command.UnavailableReason = false, code, reason
			unavailable = append(unavailable, command)
		}
		commands = append(commands, command)
	}
	// What the loop above left out, each with why, in catalogue order. Its schema comes from the
	// whole descriptor set, since the gated part of it is exactly what was left out.
	listed := make(map[string]bool, len(commands))
	for _, command := range commands {
		listed[command.ID] = true
	}
	var allDescriptors map[string]map[string]interface{}
	for _, op := range built.Ops {
		if op.CLI == nil || listed[op.Tool] {
			continue
		}
		// Off means absent: not withheld with a reason, not there (browser_tools.go).
		if browserOpAbsent(op) {
			continue
		}
		if allDescriptors == nil {
			allDescriptors = make(map[string]map[string]interface{})
			for _, d := range toolDescriptors(false, true) {
				name, _ := d["name"].(string)
				allDescriptors[name] = d
			}
		}
		command := projectCLICapability(*op.CLI, op, allDescriptors[op.Tool], executable)
		code, reason := scope.withheld(op)
		if code == "" {
			// Not reachable by the rules above (TestEveryWithheldCapabilityHasAStableReason): said
			// rather than dropped, so the list stays complete.
			code, reason = capabilityNoSessionContext, "not offered to this process"
		}
		command.Available, command.UnavailableCode, command.UnavailableReason = false, code, reason
		unavailable = append(unavailable, command)
	}
	registered := false
	unavailableReason := ""
	if err := configStoragePrivate(); err == nil {
		registered = loadConfig() != nil
	} else if !os.IsNotExist(err) {
		unavailableReason = "runner credential storage is not private; restart the Orbit runner once to migrate it"
	}
	return cliCapabilitiesDocument{
		SchemaVersion:            runnerWriteSchemaRevision,
		CapabilityRevision:       runnerWriteCapabilityRevision,
		ServerCapabilityRevision: runnerWriteCapabilityRevision,
		ServerSchemaRevision:     runnerWriteSchemaRevision,
		ContractDigest:           runnerWriteContractDigest,
		CatalogVersion:           operationCatalogVersion,
		CatalogHash:              built.Hash,
		CapabilityCount:          len(commands),
		CLIVersion:               version,
		SourceSha:                sourceSHA,
		Registered:               registered,
		UnavailableReason:        unavailableReason,
		Context:                  ctx,
		Identity:                 identity,
		ReceiptFlag:              "--receipt",
		Capabilities:             commands,
		UnavailableCapabilities:  unavailable,
	}
}

// projectCLICapability is one command's entry: its spec, described by its catalogue row and its MCP
// descriptor (d, nil for a command no tool stands beside), with argv[0] the absolute executable.
func projectCLICapability(spec cliCapabilitySpec, op *operation, d map[string]interface{}, executable string) cliCapability {
	description, _ := d["description"].(string)
	if spec.Description != "" {
		description = spec.Description
	}
	schema, _ := d["inputSchema"].(map[string]interface{})
	if schema == nil && d == nil {
		schema = spec.InputSchema
	}
	argv := append([]string{}, spec.Argv...)
	argv[0] = executable
	arguments := append([]string{}, spec.Arguments...)
	if op != nil {
		arguments = runtimeCLIArguments(op)
	}
	command := cliCapability{
		ID:             spec.Tool,
		Argv:           argv,
		HelpArgv:       append(append([]string{}, argv...), "--help"),
		Usage:          spec.Usage,
		Arguments:      arguments,
		Description:    description,
		MCPInputSchema: schema,
		Mutates:        spec.Mutates,
		Available:      true,
	}
	if op != nil {
		command.Object = op.Object
		command.Intent = op.Intent
		command.Risk = op.Risk
		command.Mutates = op.Mutates
		command.Approval = op.Approval
		command.ApprovalKey = op.ApprovalKey
		command.ApprovalDetail = op.ApprovalDetail
		command.Destructive = op.Destructive
		command.Idempotency = op.Idempotency
		command.Retry = op.Retry
		command.SuccessEvidence = op.SuccessEvidence
		command.NextStep = op.NextStep
		command.Returns = op.Returns
		command.Availability = op.availability()
		command.MutuallyExclusive = op.Exclusive
		command.PlanMode = op.Plan
		command.RetryPolicy = op.retryPolicy()
		command.IdempotencyArg = op.idempotencyArg()
		command.Interaction = op.interaction()
	}
	return command
}

// writeCapabilityView prints one graded view of the catalogue (operation_discovery.go).
func writeCapabilityView(d *cliDiscovery, summary bool, family, id string, jsonOut bool, out io.Writer) error {
	var doc interface{}
	var text string
	switch {
	case summary:
		view := d.summary()
		doc, text = view, writeCapabilitySummaryText(view)
	case id != "":
		view, err := d.id(id)
		if err != nil {
			return err
		}
		doc, text = view, writeCapabilityViewText(view.Capability)
	default:
		if family == "" {
			return fmt.Errorf("--family needs a family name; the families are %s", strings.Join(d.families(), ", "))
		}
		view, err := d.family(family)
		if err != nil {
			return err
		}
		var b strings.Builder
		for _, capability := range view.Capabilities {
			b.WriteString(writeCapabilityViewText(capability))
		}
		for _, unavailable := range view.Unavailable {
			fmt.Fprintf(&b, "\nNot available here (%s): %s\n", unavailable.Reason, strings.Join(unavailable.IDs, ", "))
		}
		doc, text = view, b.String()
	}
	if jsonOut {
		enc := json.NewEncoder(out)
		enc.SetEscapeHTML(false)
		return enc.Encode(doc)
	}
	_, err := io.WriteString(out, text)
	return err
}

func cmdCapabilitiesCLI(args []string, out io.Writer) error {
	fs := newCLIFlagSet("orbit capabilities")
	jsonOut := fs.Bool("json", false, "emit JSON")
	summary := fs.Bool("summary", false, "one row per command")
	family := fs.String("family", "", "the commands of one family")
	id := fs.String("id", "", "one operation in full")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	views := 0
	for _, asked := range []bool{*summary, flagWasSet(fs, "family"), flagWasSet(fs, "id")} {
		if asked {
			views++
		}
	}
	if views > 1 {
		return fmt.Errorf("--summary, --family and --id each ask for one view; pass one of them")
	}
	executable := orbitCLIExecutable()
	if executable == "" {
		return fmt.Errorf("cannot resolve a safe absolute path to the Orbit executable")
	}
	if views == 1 {
		return writeCapabilityView(newCLIDiscovery(executable), *summary, strings.TrimSpace(*family), strings.TrimSpace(*id), *jsonOut, out)
	}
	doc := buildCLICapabilities(executable)
	if *jsonOut {
		enc := json.NewEncoder(out)
		enc.SetEscapeHTML(false)
		return enc.Encode(doc)
	}
	shortHash := doc.CatalogHash
	if len(shortHash) > 12 {
		shortHash = shortHash[:12]
	}
	if _, err := fmt.Fprintf(out, "Orbit CLI %s — agent-safe capabilities (operation catalog v%s, %s)\n", doc.CLIVersion, doc.CatalogVersion, shortHash); err != nil {
		return err
	}
	for _, c := range doc.Capabilities {
		if _, err := fmt.Fprintf(out, "  %s\n      %s\n", c.Usage, c.Description); err != nil {
			return err
		}
		if !c.Available {
			if _, err := fmt.Fprintf(out, "      Not available here: %s\n", c.UnavailableReason); err != nil {
				return err
			}
		}
	}
	return nil
}
