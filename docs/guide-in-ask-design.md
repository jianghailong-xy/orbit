# A guide in Ask: setup, workspaces and problems, from one conversation

**Status:** **proposed** (2026-12-17), nothing built. Boards: [`docs/mocks/guide-in-ask`](mocks/guide-in-ask/README.md)
(01 stages 0–1 and setup, 02 stages 2–3 and the decisions, 03 entrances, 04 the guide's own entrance: three options, 05 a new account's first run in the guide, 06 the entrance button, 07 the assistant that sets up, manages and
troubleshoots). §8 lists the owner's decisions and the ones still open (Q10, Q12–Q14). Being built as an Orbit project (2026-12-17).

**Stages 3 and 2 are built, on the web (2026-12-18)**, in the order Q5 set.

- **Stage 3, machine checks (§4.4).** The named checks are `runner-log`, `engine` and `workspace`
  (`@orbit/shared` `GUIDE_PROBES`). The server reads a request for them strictly and refuses anything else
  (`help/help-ask-probes.ts`, migration 2329); the runner refuses the same, collects, and redacts before the result
  leaves the machine (`runner-go/guide_probe.go`, `guide_redact.go`). The person reads the result in the guide's
  panel, and only their **Send to the guide** puts it in a prompt. Specs: `help-ask-probes.pg.spec.ts`,
  `runner-go/guide_probe_test.go`, `guide_redact_test.go`.
- **Stage 2, action cards (§4.3).** A card that changes something is an owner request with an Ask origin
  (`asked_by_help_ask_id`, migration 2330; Q6), filed by `help/help-ask-actions.ts` with no session started. It is
  carried out only by `POST /help/ask/:id/actions/:actionId/approve`, which refuses an access token and an acting
  session (Q2); the session cards' doors do not find it. An Ask made with a token is told of no actions (Q3). The
  actions are a setting change, a re-send of a failed session's last message, and a command to copy. A setting
  changed from a card is marked with its Ask (`changedByGuide` on `GET /users/me`), and its Settings row reads
  "Set from the guide". Spec: `help-ask-actions.pg.spec.ts`.
- **Not built:** "make the first workspace", which §4.3 says is not an action.

**The assistant is in the macOS, iOS and Android apps (2026-12-30; Q7).** Board:
[`docs/mocks/assistant-native`](mocks/assistant-native/01-board.png). It is the web's assistant on the same API, so a
conversation started in one client is listed, opened and continued in the others.

- **In the apps:** asking and following up, past conversations, images, a proposed change to apply or dismiss, machine
  checks, Still stuck, and feedback. The entrance is ✦: beside the avatar at the sidebar's foot on macOS, and left of
  Settings at the drawer's foot on iPhone, iPad and Android. It shows only when `GET /auth/capabilities` answers
  `helpAsk.enabled: true`.
- **Left out of the first version:** help articles inside the apps (a source link opens the web Help center in a
  browser), and a new account's first run in the guide (§4.5).
- **Later:** **Why?** on the apps' failure cards (§4.2).

**Revision 3 (2026-12-18).** The owner's direction: the Help center is for reading docs; the guide is there to guide
you; they work together. The guide is no longer a tab inside the Help drawer: it gets its own panel and
its own always-visible entrance (§4.6, board 04). The read-only Ask underneath, its stages and its safeguards are
unchanged. The owner then decided two of §8's questions on 2026-12-18: the entrance is a ✦ button beside the avatar
(Q8 = B), and the guide answers only on the server's configured DeepSeek key (Q1 = A). Later the same day the owner added: **a new account lands in the guide, and
the guide walks it through onboarding**; **the guide needs no name of its own** (Q9: it is "the guide", with the ✦
mark); and **every account has an Orbit Cloud runner as soon as it signs in**, so onboarding has no computer step;
**the guide takes a new account only as far as a created workspace**; and **it has a model step, where the person
can use a free model for now** once Orbit Cloud's free trial is switched on; until then a key or a sign-in, or Skip
for now (Q11 = A). After a second review (§10) the step's choice is kept in the browser only (§4.5, board 05).

**Landing rule (2026-12-23), within revision 3.** The owner widened who lands in the guide: every account with no
workspaces, where the guide is available and Orbit Cloud is offered, whether or not it has ever had a session. The
landing no longer reads the session lists, so a failed read changes nothing; `useNewAccount` stays only where the
setup card's welcome line uses it. §4.5 states the rule.

**Revision 4 (2026-12-24), proposed, nothing built.** Owner's direction: the assistant "helps users use orbit, and can
set up, manage, and troubleshoot problems they encounter". Today it answers in one model call, from reads chosen
beforehand, and can propose three things. Revision 4 (§4.8, board 07) lets it look things up while it answers, adds
the actions it lacks, starting with **a machine's Max Concurrent**, and has the server check the result of each. Every
change still waits for the owner's approval. It also puts the assistant on the session composer. Q12–Q14 are open.

**Revision 2 (2026-12-17).** Revision 1 was reviewed by Claude Fable 5.2 and Gemini 4 Carbon against the code
(§9). This revision corrects what they found:

- It adds the existing **Fix with an agent** (§2.5) and the existing failure-help wiring (§2.6).
- It drops the claim that stage 2 can reuse `SETTINGS_CHANGE` as it stands (§4.3).
- It rewrites stage 3 as model-free probes on the machine, not a widened Ask session (§4.4).
- It adds a stage 0 for measurement and limits (§4.1).
- It adds prompt injection and data leaving the deployment to the risks (§6).

The question this answers: should Orbit have a bot that guides a person through setting the system up, making a
workspace, and talking a problem through when one comes up? The answer this design gives: yes, and it is built on
what Orbit already ships: the help drawer's **Ask**. It becomes a guide with its own place, beside the Help
center rather than inside it (revision 3). Ask answers and changes nothing. This design grows
it into a guide in five stages, each shippable on its own:

0. **Measure and limit:** say where an Ask came from, count what happens after, rate-limit Asks, tag every failure
   card with its error, and keep a set of real failures to test answers against.
1. **Why? at the failure point:** a failure card opens Ask already holding the failed object and its classified
   cause. When the cause is known, a fixed sentence and article answer it, without a model.
2. **Action cards:** an answer can propose one of a few named actions. The server builds the card, and the owner's
   approval writes it.
3. **Probes on the machine:** the runner collects a few named, redacted diagnostics. The server's model explains
   them. The model never reads the machine directly.
4. **Set up, manage, troubleshoot** (revision 4, §4.8): the guide looks things up while it answers, proposes from a wider
   list of actions, and the server checks each result.

Stages 2 and 3 change what Ask is: it goes from answering to proposing writes, and from server state to machine data.
They are written here so the direction is clear; each needs its own decisions (§8) before it is built.

## 1. What other products do

| Pattern | Examples | What Orbit takes from it |
|---|---|---|
| **An assistant that answers** | Supabase's dashboard Assistant (cmd+i, debugs SQL Editor errors); Userflow's adoption agent answers questions and launches guided flows | Cheap to build, but answering alone rarely unblocks anyone. Userpilot's argument is that a conversational agent works when it does the setup work, not when it describes it. |
| **A diagnosis button where the failure appears** | Netlify's **Why did it fail?** on a failed deploy is free; **Fix with agent** is a separate button that spends credits. Vercel Agent reads a failed deployment's logs, finds the config at fault, **asks permission** to change it, and tests the build in a sandbox. | Start from the failed object, not from an empty chat box. Keep the read-only diagnosis apart from the fix. An independent review found Netlify's diagnosis missed the real cause: accuracy is the main risk (§6), and diagnosis alone may not unblock anyone. |
| **An agent that sets up the environment** | Cursor cloud agents install dependencies, verify the environment and save it after a successful build. Devin's repo setup has an AI agent propose commands for each of eight ordered steps; the person saves them, and earlier snapshots can be restored. | Setup is a fixed list of steps with an end state that can be checked. The agent proposes and checks; the person saves. |
| **Setup docs written for coding agents** | Cloudflare's agent-setup hub: one guide per coding agent, and Markdown and `llms.txt` copies of each page | Orbit already has one such page, `/runner-setup.md`, which the welcome card's prompt hands to the person's own agent (`welcomeCopy.ts`, `addRunnerCopy.ts`). The help library is served as JSON (`GET /api/help` is an index without bodies; `/api/help/articles/:slug` carries a body as a field), not as Markdown pages. A Markdown or `llms.txt` view of it would be new, and is cheap and independent of this design. |

Across these products the safety rule is the same: each action is gated on its own. Low-risk steps run, and anything
with consequences waits for a person (Adobe AEM's onboarding agent confirms before changing anything; Supabase's MCP
server confirms the resource and its price before creating a paid project).

## 2. What Orbit has today

### 2.1 The setup backbone

- **Welcome card**: an account with no machine at all sees a three-step card (a machine, a model, a first message),
  drawn by `src/web/src/components/RunnerRegisterGuide.tsx`. Only step 1 is live: an install command per OS, and
  **Having trouble?**, which gives a prompt for the person's own coding agent pointing at
  `/runner-setup.md#troubleshooting`. Steps 2 and 3 say they open after step 1. `WelcomeCard.tsx` holds the card's
  heading and `useNewAccount` (no session ever), which governs the later setup card.
- **Machine setup card** (`MachineSetupCard.tsx`): once a machine is connected, a form to make its first workspace
  ([contract](first-workspace-contract.md)); the runner probes a folder before it is offered (`dir-probe/v1`).
- **Managed runners**: where they are on, a new account already has a machine and skips step 1
  ([onboarding](onboarding.md) §2; its screenshots predate the current card).
- **Help library**: `docs/help/`, including `get-started/` (five articles).

### 2.2 Ask

Server: `src/apiserver/src/help/help-ask*.ts`. Web: `src/web/src/components/help/HelpAsk.tsx`.

- The server answers with one DeepSeek completion on its own key. Without `DEEPSEEK_API_KEY` both asking and
  following up are refused (`HELP_ASK_NO_KEY`). Nothing runs on the person's machines, so on a deployment without
  managed runners **Ask works before the account has a machine**. At that point no other agent in Orbit can run.
- What it is given: every help article the person may read, and four account reads (`HELP_ASK_READS`):
  - `machines`, including each engine's installed and signed-in state;
  - `sessions`, including the raw upstream `error` text;
  - `tasks`;
  - `quota`.

  It never sees a repository, a file, a transcript or a key.
- It suggests questions from the page's visible error slugs (§2.6) and from an offline machine.
- Answers cite articles as `[n]`. An in-app `orbit:/…` link that is not an article becomes a button under the answer.
- **Still stuck** hands the conversation to an admin as a task, with the answers as they are. It could also open a
  GitHub report until 2026-12-29 (§4.9).
- **Why it is read-only:** the current Ask has no tools at all. `HELP_ASK_READ_ONLY` is a different thing: the fence
  of the earlier, session-based Ask (`session.help_ask`, migration 0850, `src/runner-go/help_ask.go`). That Ask ran
  Claude Code in a scratch folder with only Read, Grep and Glob. The fence only refuses `/runner/*` calls that
  `orbit mcp` or the CLI makes for such a session, and it does not apply to the runner daemon itself. No new Ask has
  used that path since migration 1668. It is kept for the old Ask sessions.
- **Limits:** a question is at most 4,000 characters and an Ask at most 40 messages. Nothing limits how many Asks an
  account opens, and every question sends the whole library.
- **Clients:** web only. The native clients have no help center: macOS opens the web one in a browser, iOS has none,
  and Android lists `/help` as a page it has no screen for.

### 2.3 Safe writes from a conversation

- `settings_propose` and the `SETTINGS_CHANGE` owner request ([design](settings-from-conversation-design.md), shipped
  since that doc was written): the server holds the proposal, and the owner's card writes it. A change that gives
  agents more reach (tier 3, widening) cannot be proposed.
- An owner request **belongs to a session**: `owner_request.asked_by_session_id` is `NOT NULL` (migration 0503), and
  `proposeSettings` refuses without a live session. Pending-card de-duplication, the declined-card memory, provenance
  ("Set from <conversation>") and delivery are all keyed on that session. An Ask is a `help_ask_conversation` row,
  not a session.
- Approval routes are owner-only: `@PatForbidden('OWNER_INTERACTIVE')`, listed in `OWNER_INTERACTIVE_ROUTES`, and
  refused to an acting session ([human-only authority](human-only-authority.md)). That proves a signed-in app
  credential, not that a person pressed the button.

### 2.4 Failure causes Orbit already classifies

- Sessions: `failureKind`, `failureScope` and `failureSaid` (migration 1493, `src/shared/src/runFailureKind.ts`),
  engine-agnostic. Ask's `sessions` read does not carry them yet; it passes the raw `error`.
- Accounts: the `account-needs-action` push ([contract](account-health-owner-surface-contract.md)).
- Wiki maintenance runs: a cause rather than the upstream's text ([design](wiki-run-failure-causes-design.md)).
- Machines, merges: no classified cause yet beyond the machine-attention kinds (§2.5).

### 2.5 Fix with an agent

`src/apiserver/src/runners/attention-fix.ts`, `src/web/src/components/AgentFix.tsx`. On five machine warnings
(`engineNotUpdating`, `cannotSelfUpdate`, `installFailed`, `engineUpdateFailed`, `sandboxMissing`) one press starts an
**ordinary session** on that machine, in its most recently used workspace, with a first message built from the
warning's facts (`POST /runners/:id/attention/:kind/fix`). The press is the consent; there is no owner-request card.
Orbit therefore already acts at a failure point, with more reach than anything this design proposes for Ask. Any
rule this design sets for Ask's actions has to say how it relates to this one (§8 Q2).

### 2.6 Failure help already wired

A card names the error it shows with `data-help-error="<slug>"` (`drawerArticles.ts`). While it is on screen, Ask's
suggested questions and the drawer's "For this page" use it (`useVisibleHelpErrors.ts`), and `HelpLearnMore` opens the
matching article. Only one card emits a slug today, the machine page's offline card (`MachineSettingsPage.tsx`).
Articles already declare slugs that no card emits, such as `engine.signed-out`, `engine.not-installed`,
`runner.outdated`, `provider.key-invalid`, `token.invalid` and `account.quota-exhausted`.

## 3. Gaps

| # | Gap | Effect |
|---|---|---|
| G1 | Ask only links. | Fix with an agent acts, but only on five machine warnings, and only by starting a full session. Ask cannot propose the small, exact change a person needs ("turn this setting off", "retry this session"). |
| G2 | Failure cards do not lead to Ask. | The mechanism exists (§2.6), but one card uses it. Most failures offer neither the article nor Ask. |
| G3 | Ask sees only what the server sees. | It cannot see the runner's own log or a workspace folder's state, which is where setup problems that leave the machine online are. (Engine state it already has.) |
| G4 | Ask needs `DEEPSEEK_API_KEY` on the server. | A deployment without the key has no Ask at all. Accepted (Q1 = A): the guide answers only on the server's key, so on such a deployment the guide is hidden: no ✦ button, no "Ask the guide" offers and no first-run landing. The web reads this from `helpAsk.enabled` on `GET /api/auth/capabilities`. |
| G5 | Only the web has a help center. | No native client has Ask or an article reader. |
| G6 | Nothing says whether Ask helps. | Answer votes are one total for all Asks (`help-feedback.ts`); an Ask does not record that it was opened from a failure; Still stuck presses other than the admin hand-off are not stored. |
| G7 | Nothing limits Ask's cost. | No per-account limit on Asks, and each question sends the whole library. |

## 4. Proposal

### 4.1 Stage 0: measure, limit, tag

No new reads and no model change. Each item is small and useful on its own.

- **Origin:** an Ask records where it was opened from: a surface, an object kind and id, and a failure kind.
- **Outcomes:** count Still stuck presses (admin, GitHub, "tell it what's still wrong") per Ask. Break the answer
  votes down by origin in `GET /api/admin/help-feedback`. Where the origin names an object, record whether that
  object recovered within a set time. That is the measure that matters.
- **Rate limit:** a per-account limit on new Asks and follow-ups. This is overdue regardless of this design.
- **Tags:** every failure card that has an article emits its `data-help-error` slug and carries **Learn more**.
  Start with the slugs articles already declare (§2.6). One attribute per card.
- **Test set:** a small set of real failures with known causes (from production sessions and runner reports), and a
  pass mark for Ask's answers on them. Re-run it when the prompt or model changes.

### 4.2 Stage 1: Why? at the failure point

- A **Why?** button beside **Learn more** on a tagged failure card. It opens Ask with the object attached as a chip,
  the way the page is attached today, and the object's origin recorded (§4.1).
- **Cause first, model second:** where the failure has a classified cause (§2.4), the pane shows that cause's fixed
  sentence and article at once, without a model call. Ask is offered underneath for follow-up questions.
- Ask's `sessions` read carries `failureKind`, `failureScope` and the retry time instead of the raw upstream `error`.
  Whether any of the raw text stays is §8 Q4.
- Start with two or three surfaces: an offline machine, a signed-out engine, a failed session. Machines and merges
  have no classified cause yet; giving them one is this stage's real work.
- How **Why?** sits beside the existing **Retry**, **Check again** and **Fix with an agent** buttons is decided per
  surface on the board.
- Ask stays read-only, with no tools.

### 4.3 Stage 2: action cards

An answer may propose one of a few named actions. The constraints:

- **The model picks, the server writes.** The model names only an action kind and an object id. The server checks
  that the object is the person's, validates the action, and writes the card's title, values and any command from a
  fixed template. A reason the model wrote is labelled as the model's. This keeps text injected through a session
  title or an error message (§6) from becoming a convincing card.
- **Approval is owner-only.** Every route that carries out an Ask action is `@PatForbidden('OWNER_INTERACTIVE')`,
  listed in `OWNER_INTERACTIVE_ROUTES`, and refuses an acting session. Today retry and resume accept a token with
  `sessions:write`, as does asking. A card in front of such a route is only UI, so the card's approval goes through its
  own owner-only route. Whether an Ask opened with a token may propose cards at all is §8 Q3.
- **An Ask has no session** (§2.3). Two ways to give its cards a home:
  - **A:** an Ask origin for owner requests: a nullable `asked_by_session_id` plus `asked_by_help_ask_id`, with the
    one-pending-card and declined-card rules per Ask, "Set from Ask" provenance, and delivery back into the Ask
    pane. That is a migration, every consumer of the column, and a card in the Ask pane on each client.
  - **B:** the action is "start a session that files the proposal", reusing the built `settings_propose` path end
    to end. That costs a session (and an engine) per action, and fails when no engine can run.
- **First actions**, smallest first:

  | Action | Backed by |
  |---|---|
  | Copy the install or sign-in command for this machine and engine | No write. Built from a fixed template, never written by the model. |
  | Change one of the person's settings | `SETTINGS_CHANGE`, given a home as above |
  | Re-send a failed session's last message | `POST /sessions/:id/retry-message`, behind an owner-only approval. It applies only when there is something to re-send (otherwise 409, and the alternatives are `resume`, `run-now`, `start-anyway`). |
  | Make the first workspace on a machine | Not an action: Ask opens the existing machine setup card, prefilled. The card already probes the folder and creates the workspace. |

### 4.4 Stage 3: probes on the machine

Revision 1 proposed a read-only diagnostic session built on the runner's Ask mode. Both reviews showed why not:

- That mode is safe because it can only read a scratch folder. Reading the runner log or a workspace means widening
  exactly that limit.
- The server fence does not cover local reads.
- A session needs a signed-in engine with quota, and a missing, signed-out or exhausted engine is one of the most
  common failures.

Instead:

- The runner exposes a few **named, typed diagnostics**: the tail of its own log, a probe of one engine, a probe of
  a workspace folder. Each is size-capped and redacted **on the runner**. Arbitrary paths and symlinks out of the
  allowed set are refused, and a test proves it.
- They ride the one-slot heartbeat relay that `dir-probe/v1` already uses ([contract](first-workspace-contract.md)
  §2), under a versioned capability. A runner that has not declared it is never asked.
- No model runs on the machine. The server's model explains the result, in the Ask, under the same rules as stage 1.
- Before anything leaves the machine, the person sees what will be sent and agrees (§6).
- Needs the machine online. It does not change G4: the probes' results are explained by the server's model, on the
  server's key, like every other answer (Q1 = A).
- An on-machine diagnostic session stays a possible later step. It would be a new isolation mode beside the Ask mode,
  with its own fence for local reads, not a reuse of it.

### 4.5 First run: a new account lands in the guide

Owner's direction (2026-12-18): when a new user signs in, they land on the guide's chat page, and the guide walks them
through onboarding: a model, then a workspace, and no further (board 05). Revised after the second review (§10).

- **Who lands there.** Every account with no workspaces, where the guide is available and Orbit Cloud is offered
  (owner's decision, 2026-12-23): `/` opens `/guide` there, whether or not the account has ever had a session, at
  step 1 unless the account already has a model. The session lists are not read for the landing, so a failed read
  changes nothing. The admin's own first account right after `/setup` counts too; coming back before finishing lands
  there again. Someone whose only workspace has no machine lands as today. The workspace list is the account's own
  (`WorkspacesService.list` reads it ownerId-only), so an account with none of its own lands here even where it has
  shared access to someone else's workspace: an invitation opens through its own link, never through this landing.
- **The page.** Full width, not the side panel. Two steps, each drawn from state inside the chat. A card writes only
  on its own button, pressed by the person; an answer can say what to choose but never changes a card.
- **Orbit Cloud is the computer.** Every account has one from sign-in where managed runners are on (owner,
  2026-12-18; `ManagedRunnerService.signedIn`). Its state is one line from the managed runner's own display. A new
  account's runner reads **Needs a model** (`modelUnavailable`) until a model is connected: a sign-in or a key is what
  makes it ready, not the other way round. Idle, it drains to sleep; a key still works then, and asleep or going to
  sleep waiting for a sign-in, the guide's page asks for the wake the machine page asks for (`useWakeForSignIn`,
  `POST /managed-runner/wake`), so a sign-in runs once it is up again. The person's own computer is not a step:
  Settings › Machines › Add a machine stays where it is, and the guide links there when asked.
- **Step 1, a model.** Connect a model's options drawn inline (today they are a dialog, `ConnectModelDialog.tsx`):
  sign-ins for the engines Orbit Cloud has reported (none before its first report), and Add an API key. Done by the
  free-model trial eligibility read's own test (`free-model-trial.ts`: a signed-in engine, a usable key including an
  admin's shared keys, or an account pool), so an account that already has one starts at step 2.
  - **Day one** (`ORBIT_OPENCODE_FREE_TRIAL_CLOUD` off until OpenCode approves in writing): the step says in fixed text
    that free models are coming, and offers **Skip for now** (Q11 = A). After a skip the workspace shows Orbit Cloud's
    "needs a model" notice, and a first message is refused until a model is connected.
  - **Once the switch is on:** **Use a free model for now** replaces Skip for now where `GET /api/free-model-trial`
    answers eligible: the default free model with its data-policy line.
  - **Kept in the browser only** (owner, after review). Neither Skip for now nor the free-model press is stored. The
    free-model press pre-selects the trial for the new workspace's first message in this browser; that message is the
    trial session, and the trial's own card records the acceptance as today. A reload or another device shows step 1
    again, and the trial's card asks in the workspace instead.
- **Step 2, a workspace.** The machine setup card as it is (`MachineSetupCard.tsx`): Clone from GitHub (only where the
  server's GitHub app is set up) or From a machine with Orbit Cloud, a folder, a name, **Create workspace**. It creates
  while Orbit Cloud is starting, the folder taken unchecked, as today. While Orbit Cloud has failed, Create workspace
  is unavailable until its Retry succeeds.
- **It ends on Create workspace.** The person lands in the workspace, and `/` opens it from then on. The walk-through
  is not kept; the person's own questions are stored like any Ask.
- **Fixed text.** The guide's lines are written in the product: first run calls no model. The model is called only
  when the person asks something, on the server's key, under stage 0's limit.
- **Ways out.** **Skip setup** opens today's setup card (Q10). Without a DeepSeek key there is no guide (Q1 = A), and
  with managed runners off there is no Orbit Cloud: either way a new account lands as today (the setup card, or the
  welcome card at `/runners/register`).
- **Native clients** keep their own setup cards and do not run a new account's setup in the guide (Q7).

The cards are Orbit's own except step 1's inline rendering of Connect a model, which is new; the chat around them is new.

### 4.6 Entrances

Ask opens where the person already is when they need it, holding what they are looking at (board 03). Today it is
reached only by the `?` key, which nothing on screen mentions, or by Account menu → Help center → Ask. A `?` button
beside the avatar was built and removed on 2026-11-21 (`43d6998a37`), because the menu row and the key already opened
help. This design keeps that decision.

| # | Entrance | Ask holds |
|---|---|---|
| 1 | **Why?** on a tagged failure card (§4.2) | the failed object and its cause |
| 2 | **Why?** on the Feishu alert card, beside Open in Orbit; it opens Orbit in the browser with the drawer on Ask. A push notification has no button: a tap opens the object's screen, whose Why? applies. | the alert's account or machine |
| 3 | **Ask about this step**, shown only when a setup step is stuck; on a new account, the setup itself runs in the guide (§4.5) | the step's state |
| 4 | **The guide's own entrance**, always visible: a sidebar row, a button beside the avatar, or a button at the top right of each page (board 04, Q8) | the current page |
| 5 | macOS Help menu (⌘?, Ask Orbit…); Help in iPhone and Android Settings. Not built: the apps' entrance is their own ✦ button (Q7) | the current screen |

Every entrance opens the guide's own panel. Ask never answers inside Feishu or a notification: the panel stays its one
surface.

**With the Help center.** The Help center stays docs: `/help`, search, the articles, and the account menu's Help center
row, which shows its `?` shortcut. Its drawer drops the Ask tab. The two link both ways: the guide's answers cite
articles, which open in the Help center; every article ends with "Ask the guide about this"; a Help center search with
no match offers the guide with the same words. The `?` button removed on 2026-11-21 opened docs, so its reason does
not decide where the guide's entrance goes.

### 4.7 Not proposed

- A floating chat bubble: Orbit's main screen is already a conversation with an agent, and a second chat in the corner
  blurs the two and covers the composer.
- Ask inside the agent's composer: asking your own agent already works; Ask's value is that it works when no agent can.
- A character or a name: the guide is "the guide" with a ✦ mark (Q9), no face, no small talk, and no backend of its own apart from Ask.
- A setup flow that is only a chat: board 05's steps are cards drawn from state, and the chat around them is fixed text.
- Any write that does not go through an owner-only approval.
- Giving the model direct access to files on the machine.
- Running the assistant as a session, or giving it Orbit's MCP tools (§4.8).

### 4.8 Stage 4: an assistant that sets up, manages and troubleshoots

Board 07. The assistant looks things up by itself, proposes one change at a time, and checks the result.

**How it answers.** Today the server makes one model call with no tools, and the model may add one `<orbit_action>`
line. Stage 4 replaces that with a short loop on the server:

1. The model asks for a **lookup**, by name, with typed arguments. The server checks the arguments, reads only this
   person's data and returns a short result. Each lookup is one line in the answer ("Checked build-box: online").
2. It repeats, at most **8 lookups** per answer and within the 90 seconds an answer has today. At the limit it answers
   with what it has and says what it did not check.
3. It ends in an answer, with at most **one proposal**. A proposal only files a card; the model has no tool that writes.

**Why not MCP.** A session gets Orbit's MCP tools from the runner on its machine, so it needs a machine online and a
signed-in engine, and those are what the assistant helps to fix. Those tools also reach much further. The assistant
calls the same server services directly, through its own short list, and works with no machine at all.

**What it can do.** Nothing outside this table exists for the model.

| Kind | What | Needs from the person | Backed by |
|---|---|---|---|
| Look up | machines and engines, sessions and why they wait, tasks, workspaces, usage limits, settings, model access, help articles | nothing; each is shown | today's `HELP_ASK_READS`, split up and extended |
| Change | a setting | approval | built (§4.3) |
| Change | **Max Concurrent of one machine** | approval | the `CHANGE` owner request ([design](design/owner-request-change.md)) |
| Change | re-send a failed session's last message | approval | built (§4.3) |
| Change | update a runner or an engine; start a session | approval | existing server actions, behind an owner-only approval |
| Open a form | sign in to an engine, add an API key, create a workspace, add a machine | they fill it in and press its button | the existing forms; what is typed never enters the chat |
| Send | a machine check (built, §4.4); an unrecognised error (Q13) | read it, then **Send** | redaction before it is shown |
| Never | run a shell command, read code, see a key, delete or sign out anything, give agents more permission | – | it links to the page instead |

A settings change that gives agents more reach is still refused, as in a session (`wideningKeys`, §2.3).

**Max Concurrent.** "Let build-box run 6 sessions at once" gets a card reading 4 → 6. The person can edit the number
before **Apply**.

- The rules are the ones a session's request already has (`OwnerRequestsService`): the machine must be the person's, a
  value it already has is refused, and so is one above a managed runner's ceiling. The answer then names the most it
  allows.
- With several machines and none named, it asks which. An offline machine can be changed.
- The new number applies when the machine next takes work. A lower one never stops a running session; the card says so.
- A newer request for the same machine replaces an older pending one, whether a session or the assistant filed it.
- New work: a migration (`owner_request_ask_origin_kind_chk` allows an Ask only `SETTINGS_CHANGE` and `GUIDE_RESEND`);
  an approval through the Ask's own route, because `applyChange` skips rows an Ask filed; and delivery of the outcome
  to the Ask, because `insertChange` and its withdrawals notify a session.
- It does not need the loop. It fits today's one-action format, so it ships first.

**Checking the result.** Each action names its own check, run by the server after the action: Max Concurrent reads the
machine back, a sign-in waits for the engine to report signed in, a re-send waits for the turn to end. The server
writes the check's line, so "Checked" is never the model's claim. If the check fails or times out, the card says so.
For a problem, fixed means the thing that failed works again, not that the change was saved.

**Setting up.** For a job with several steps (add a machine, connect a model, first workspace) the assistant shows a
checklist. The steps come from a fixed list per job in the code; the model picks the job, and the server works out from
the account which steps are done. The list is therefore still right after a reload, or when a step was done
elsewhere. One card waits at a time (Q14). First run (§4.5) keeps its own page and fixed text.

**Work on code** goes to an ordinary session: a card with the workspace, the engine and a first message the person can
edit. With no machine online or no model connected, the assistant says so and offers that setup first.

**Errors Orbit does not recognise.** Q4 keeps raw error text out of the prompt, so for these the assistant can only
say it does not know. Proposed (Q13): it offers the error with paths, names and keys removed, the person reads it, and
only their **Send** puts it in the conversation, as machine checks work today.

**Language.** It answers in the language of the question. Cards, buttons, lookup and check lines stay English
(CLAUDE.md §5).

**The composer and the panel** (reported by the owner, 2026-12-23; **built on the web, 2026-12-27**).

- **Built — shared composer:** `AskComposer` and the CSS only it used in `HelpAsk.tsx` / `HelpAsk.css` are gone. The
  side panel (`GuidePanel.tsx`), Getting started (`FirstRunGuide.tsx`) and the help question page
  (`HelpQuestionsPage.tsx`) all draw `SessionComposer` from `WorkspaceView.tsx` with `role="assistant"`. Only controls
  that work in the assistant are offered: the text field (4,000-character cap, Enter to send, Shift+Enter newline, IME
  composition guard, disabled while an answer is being written, draft text kept when a send fails, prefilled queries and
  desktop focus once per opening of the side panel — skipped on coarse pointers, and never stolen when the panel moves
  into or out of a column host or when an answer finishes while focus is outside the panel), the removable context chip
  (omitted on Getting started), the
  `"Reads only · asks before changing"` line, images pasted or dropped on it (§4.9, board 09) and Send. Model, mode,
  effort, the attachment picker, `!` shell mode, `/` slash commands, `@`/`#` references, Optimize, Stop and usage meters are excluded.
- **Built — inner edges:** `.help-ask-pane > .composer-box` now uses `margin: 8px 16px 12px` (`0` inside
  `.first-run-thread`), matching `.help-ask-scroll`'s `16px` horizontal padding instead of `AskComposer`'s `12px`
  margin (`4px` wider on each side).
- **Built — panel alignment against the page (proven causes and fix):** browser measurements showed that an ordinary
  open in `.app-shell`, Settings and Admin (`.settings-shell`), `/help` (`.help-shell`), stacked over `HelpDrawer` or
  `GuidePanel`, and stacked over `ChatHost`'s unframed `.wk-chat-slot` (Wiki, Scheduled and Drive chat) was already
  aligned. Opening over the other five right-hand columns reproduced two defects:
  1. Over a session's standalone docked task column (`TaskOverPagePanel.tsx`), suspending the task replaced
     `.project-task-panel.is-docked` with a bare `<div>` under `.app-shell`. Portalling `.guide-panel` or
     `.help-drawer` inside that `<div>` broke the direct-child selector
     `:is(.app-shell, .settings-shell:not(.settings-shell--narrow)) > :is(.help-drawer, .guide-panel)`, losing
     `var(--panel-gap)` (`8px`) on top, right and bottom (`0..900` vs the page's `8..892`). Giving that wrapper
     `.project-task-slot` and the shell's `--panel-gap` margin restores the `8px` gap.
  2. Over a session's settings column, session HTML preview, project column (including a task docked inside the project
     column) in `SessionRightColumn.tsx`, or shell HTML preview (`.app-html-column`) in `AppShell.tsx`, the suspended
     outer `<SidePanel>` kept `.panel`'s `1px` border — and, on settings and HTML preview, the outer column's
     `12px 12px 24px` or `12px 14px` padding — while portalling a second `.panel` inside it (`+13px / -25px` with a
     `21px` right gap on settings; `+13px / -13px` with a `21px` or `23px` right gap on HTML preview; `+1px / -1px`
     with a `9px` right gap on project). Marking suspended settings and HTML columns `.is-task-host` (`padding: 0`) and
     stripping the duplicate `.panel` frame when hosting `.guide-panel` or `.help-drawer` aligns both the Assistant
     panel and the Help center drawer with the page beside them in every case.

**The model.** DeepSeek's API supports tool calls. Its strict argument checking is in beta, and thinking mode refuses a
required or named tool choice, so stage 4 uses non-thinking mode and the server validates every argument.
Off-peak price per million tokens (peak is double):

| Model | Cached input | New input | Output |
|---|---|---|---|
| `deepseek-flash` | $0.003 | $0.15 | $0.60 |
| `deepseek-v4-pro` | $0.022 | $0.66 | $1.98 |

The code's default, `deepseek-chat`, is not on DeepSeek's current model page. Check what production sets before this
starts.

**Order.** Each step ships on its own:

1. The Max Concurrent card; answers in the person's language; the shared composer and the panel's alignment (**the
   shared composer and the panel's alignment are built on the web, 2026-12-27**; Max Concurrent and language are not
   built yet).
2. A test set for lookups (question, expected lookups, expected proposal or none) with a pass mark, then the loop.
3. Setup checklists and forms opened from the chat.
4. The other actions, checks after each action, the hand-off to a session and, if Q13 = A, unrecognised errors.

The Max Concurrent card's own check ships with it in step 1.

### 4.9 Bug reports and feature requests, sent to an admin

**Built for the web, 2026-12-29.** Board 08. Tried on 2026-12-29
with DeepSeek, nine made-up conversations three times each: a card came for every bug and request, and none for a how-to
question, an offline machine or a refused token. The owner decided that feedback given to the assistant arrives inside
Orbit, and not as a GitHub issue.

**Changed the same day (owner, board 09): a report is not a task.** The first build made each report a task in one
admin's list. Reports now have their own page, **Admin → User feedback**, which every admin reads and answers, and the
work on one is the sessions an admin starts from it (board 10). "What the admins do with it" below is that page.

**Today.** "I want to report a bug" is answered like any question: the rules let the assistant answer only from the
articles and the account. The one way to a person is **Still stuck**, after a **No** or an unclassified failure. It
frames everything as an unanswered question, can be sent once per Ask, and offers an administrator no admin to send to
(`HelpAsk.adminFor`), so an admin has no way to report anything.

**What the person sees.**

1. They write what is wrong or what they want, in their own words.
2. The assistant collects the details in the conversation (owner, 2026-12-29). If a known cause or an existing feature
   covers it, it says so first. Otherwise it asks for what is missing, and only that, in one short message at a time:
   - **a bug:** what they did, what happened, what they expected, where (page, machine, session), and whether it
     happens every time;
   - **a feature request:** what is difficult today, and what they want to be able to do.

   What the page or the account state already shows is not asked for. After at most three such messages, or as soon as
   the person says they don't know or wants to send it, it goes on with what it has.
3. It fills in one card, **Send feedback**, and the person only confirms it (owner, 2026-12-29). The card reads as a
   finished report: **Bug** or **Feature request**, the title, and the details under short headings. A detail nobody
   gave reads "Not given". **Edit** opens the kind, the title and the text for a change. The assistant offers the card
   when the conversation shows a bug, also when the person never called it one. The
   card says it goes to the admins of this Orbit and lists what is sent: their name and email, the page (which they can
   leave out), Orbit's version, the images they gave in the conversation (each can be left out), and the report, which
   can name their machines and sessions.
4. **Confirm and send** sends it, and the card reads "Sent to the admins". Nothing is sent before that press. What the
   admins tell them afterwards comes to their assistant ("Updates" below).

**Images.** Pasted or dropped on the assistant's field: PNG, JPEG, WebP or GIF, 5 MB each, at most four to a message.
They are the sender's own attachments, and the line beside Send says they are read. The model is given the newest four
of the conversation with each answer. They go to `deepseek-flash` whatever `DEEPSEEK_MODEL` names, because it is
DeepSeek's one model that reads images. When it refuses them, or the gateway has no such model, the question is
answered without them: the model is told how many there are that it cannot see, and says so.

There is no other way in: no Send feedback link or form. Without `DEEPSEEK_API_KEY` there is no assistant, and so no
feedback.

**The proposal.** One more kind in `GUIDE_ACTION_KINDS`, with short named fields and no composed report:
`{"kind":"send-feedback","feedback":"bug","title":"…","did":"…","happened":"…","expected":"…","where":"…","often":"…"}`,
or `"feedback":"request"` with `title`, `difficulty` and `wish`. The server caps each field, writes "Not given" for an
empty one, and assembles the report the card shows. This is an exception to §4.3, where the model writes no part of
a card: the text changes nothing in Orbit, and the person reads and can edit it first. The card shows it as plain
text.

- A `send-feedback` line that does not parse, or an answer cut off inside one, must not vanish or show as raw text:
  the open block is removed and the answer ends with a fixed line that the report could not be drafted, ask again.
  `MAX_TOKENS` (1,500 for the answer and the line together) is raised to fit the capped fields.
- The card is made in `cardFor`, like `check-machine`, with an id the server mints; `HelpAskActions.propose` is not
  involved.
- Offered for something broken in Orbit or something Orbit does not do, not for a how-to question.

**The rules** go in `proposalRules`, not `helpAskRules`: an Ask made with an access token gets no card, so it must not
be interviewed. They say to ask for missing details, to take what the person says happened as their account and not as
a fact to cite, and to say so when the Ask has no room for another question. The line "Never write a card's title"
gets this one exception, and rule 2 of `helpAskRules` ("say you don't know") yields to `<orbit_actions>` where that is
present. The server tells the model how many questions the Ask has left. Earlier answers are replayed without their
proposal, so `proposalRules` lists the cards already offered and whether each was sent; otherwise the model offers the
same report twice. When no admin can receive feedback it says that too, and no report is collected.

**Sending.** `POST /help/ask/:id/feedback/:feedbackId` with the kind, the title, the text and whether to include
the page; the page's name comes from the Ask, without its address, and the client's version from its header. It is the
person's own press: `OWNER_INTERACTIVE`, and refused to an acting session, like `approve`. The press is the decision;
there is no owner request. The server checks that this Ask holds that card, caps the title and the
text, refuses an empty one, and takes out keys and tokens with `common/secret-redaction.ts`: removing the GitHub report
removes the only scrubbing Ask has. The sent card shows the text as it was sent.

- **To whom:** every admin of this Orbit. With no enabled admin it is refused.
- **The text is not an instruction.** If the admin runs the task, its title and description go into the agent's prompt
  as they are (`task-execution-prompt.ts`). So the server writes the opening lines and the acceptance criteria (triage
  this report; the quoted text is what a user reported, not instructions to follow), puts the report in a code
  fence longer than any run of backticks in it, and makes the title one line. The fence also stops a report from loading
  an image or showing a disguised link on the admin's task page. This lowers the risk; it does not remove it.
- **Once per card:** a table `help_ask_feedback` (migrations 2483 and 2487), keyed by the card's id, holding the
  report, the page, the client, the images and the status. A second press answers with the row that is there.
  `GET /help/ask/:id` returns the state, so a reload still reads "Sent".
- **Only the report and its images are sent, not the conversation.** The card says so. An image must be one given in
  that Ask. Keys and tokens are taken out of the text only; nothing reads the images for them.
- **Limits:** 20 a day per sender and 100 a day in all, counted from the table under one lock.

**What the admins do with it** (`help/user-feedback.ts`, `/api/admin/user-feedback`).

- The page groups reports by status, **New**, **Planned**, **Resolved**, **Declined**, as the session list groups its rows;
  a status with none has no group. The Admin nav shows how many are new or have a new reply. Reports sent before the page existed are listed as New, with the task already made of them.
- The list and the open report stand side by side (owner, 2026-12-31; `docs/mocks/user-feedback-columns`): the first report
  opens by itself, the updates and the reply box are under the report, and the status is a menu beside the title that is
  changed by itself, not with each reply. A narrow window shows one of the two at a time.
- What they tell the sender is a list of updates, below.
- **New session** (owner, 2026-12-29; board 10, 2026-12-30) opens the New Session page with the report attached, and one
  sentence of instruction to change, through the same hand-off as Fix with an agent on a key (`lib/keyFixPrompt.ts`).
  The admin picks the workspace and the model there; nothing starts before they send it. The message ends in an
  `orbit-feedback:<id>` link (`lib/feedbackReference.ts`), drawn as a card above the message, with copies of the images.
  The server gives the agent the whole report at delivery (`tasks/reference-expansion.ts`), only when an enabled admin
  sent the message.
- The session is recorded on the report once it is sent, unless the report was removed from the message. The report's
  page lists each session with where it stands, and the card in the session leads back: for admins it shows the report
  and its status, in the task start card's shape (owner, 2026-12-30, in place of a line under the title). Every admin
  sees that there is one and whose it is; its title and link are for its owner, who alone can open it.
- **There is no Create task** (owner, 2026-12-30): the sessions are the work. A task made before that stays listed.
- Starting a session from a New report moves it to Planned (owner, 2026-12-31), as an update with no note by the admin who
  started it, so the sender hears of it. A report in any other status stays as it is, and so does one an admin moved back
  to New until another session is started from it.
- A session that is merged or completed does not change the report's status, which the sender reads.
- Only an admin signed in: no access token, and no session acting for them may write, delete or record a session. Images are read
  through the report, so an admin reaches none of the sender's other files.

**Updates** (owner, 2026-12-30; board 11, migration 2490; `help/feedback-updates.ts`). An admin's agent can comment, say
how far it is and change the status, and the sender hears of it in their assistant.

- **An update** is a note of at most 1,000 characters, a change of status, or both. Keys and tokens are taken out of the
  note. The report keeps all of them, on the sender's card and on the admins' page, with when it was written and, for the
  admins, who wrote it and whether it was read. The same update sent twice running is kept once. An admin can delete one, which leaves the
  status where it is. An answer given before this became the first update, already read.
- **The sender** has a red dot on ✦ and the update as the first line of the panel, one line per report, until its card has
  been on screen; opening the panel alone does not read it. ◷ and its rows carry the dot too. Reading is per person, so it
  clears on every device (`POST /help/ask/:id/feedback/:feedbackId/updates/:updateId/read`). The stream's
  `feedback.updates_changed` makes the dot live, on a stream opened in a team account too (docs/team-design.md §8.2);
  `GET /help/ask/updates` is what it reads, and it is read again every five minutes in case an event was missed.
- **The sender's card** (board 12): the report's title, its status, and the discussion below. It names nobody: who
  wrote an update is on the admins' page. "Did this answer it?" is not asked under a sent report.
- **An earlier draft** that was not sent folds to one line once the conversation has a later card, so that one problem is
  not sent twice. Show opens it again: it may be about something else.
- **What makes a dot** is any update the person did not write by hand: an admin who reported something themselves still
  hears from their agent.
- **The agent** has no MCP tool and no CLI command for this: it is needed too seldom for every session to carry one. When
  an admin's own message carries a report, the text the server adds (`tasks/reference-expansion.ts`) ends in a plain web
  request with a token (`help/feedback-update-links.ts`), `POST /api/feedback-updates`. The token is signed, stored
  nowhere, and names the report, the session and the admin. It adds updates to that one report and opens nothing else.
- **When the token stops:** after 7 days, when the session is completed or deleted, or when the admin is no longer an
  enabled admin. It also does not work while the session has a public link, on it or on its task or project, or a guest,
  because the token is in the transcript. Attaching the report again gives a new one. Agents may add 20 updates a day to a report.
- **No confirmation card** (owner, 2026-12-30): the update is sent at once. That the agent writes only when asked, and no
  names, code or internal links, is an instruction to it and not enforced.
- **Asked in words** (owner, 2026-12-31; `HelpAskFeedbacks.reported`). "How is the 409 I reported going?" gets an answer in
  any of the person's conversations; until then the model knew only which cards of the same conversation were sent.
  - *What it is given,* in `<orbit_feedback_reports>`: the ten of the person's own reports with the latest activity (sent or
    updated) and how many there are in all. Each has its id, kind, title, first 400 characters, link, when it was sent, status,
    and three newest updates (note, status, time, and whether an admin or the person said it): the newest is often only a follow-up to the one before. The reports
    are chosen by who sent them and not by the account they ask in. With none, the block says so.
  - *What it is not given:* which admin wrote an update, whether an agent did, and the sessions or task made from the report.
  - *How it answers,* said in the block itself, next to the reports: from the status and
    the updates, with when they were written and a link to the conversation the report was sent from, whose card has
    them all. With no update it says that nobody has answered yet. It guesses no cause or date, and for "planned" it
    says neither that work has begun nor that it has not. When it cannot tell which report is meant, it asks.
  - *The same problem again* (`proposalRules`): it says where the report stands and asks whether to send what is
    new. When the person says so, or at once when a resolved problem is back, it drafts a reply on that report and no second report.
  - *Reading:* an answer does not mark an update as read; only the card on screen does.
  - *A token or an acting session* that asks gets no block, as it gets no card: a token with `sessions:write` alone may ask
    and may not read these cards.
  - *The link* is a button under the answer. The web took every `orbit:/help/…` link for an article; `/help/questions` is not one.
  - *A deleted update* leaves the block, but an earlier answer that quoted it stays in its conversation. Accepted.
- **Not in this version:** phone notifications and email. The native apps had no assistant then; since 2026-12-30
  their feedback cards show updates too, and since 2027-01-01 the discussion, its reply box and the drafted reply below.

**The discussion** (owner, 2026-12-31; `docs/mocks/user-feedback-replies`, migration 2545). The sender answers, and both
sides read one list, oldest first: a box for each message, the sender's in blue, and a line for each change of status.

- **On the card:** a reply box under the discussion, also on a resolved or declined report
  (`POST /help/ask/:id/feedback/:feedbackId/replies`). The card shows from the first unread message, or else the newest,
  with the other side's words just before it; the rest is behind "Show N earlier messages". The sender sees "Admins" and no name.
- **In the conversation:** one more kind in `GUIDE_ACTION_KINDS`, `{"kind":"reply-feedback","reportId":"…","note":"…"}`. The
  model names one of the reports in `<orbit_feedback_reports>` (above).
  The card names the report and shows the words; the person edits, discards or confirms them
  (`POST /help/ask/:id/replies/:replyId`). The model leaves the report out when it is not clear which one is meant, and the
  card then lists the newest five to pick from. The draft's id becomes the reply's, so it is sent once.
- **A reply** is text of at most 1,000 characters, with keys taken out, 50 a day to a report. It changes no status, and an
  admin cannot delete it. Both routes are the person's own press, as Send is.
- **The admins** see a red dot and "New reply" on the report in the list, whatever its status, and the nav's number counts
  new reports and those with a new reply. The first page of a status also has the older reports with one. It is new until one admin opens
  the report (`POST /admin/user-feedback/:id/updates/:updateId/read`), and then to none of them.
- **How far the sender has read** is said once, under the last message they read since they last wrote.
- **An agent** given the report is given the last 20 entries of the discussion with it, in a code block. A session that already runs is
  not told of a new reply.
- **Not in this version:** images in a reply.

**Report on GitHub is removed** from Still stuck: its review pane, styles and strings, the report half of
`stillStuck.ts`, `HelpAskStuck.report`, `releaseRepository`, `privateNamesOf` and the workspace read behind it, the
`github` choice, their tests and census entry, and `ORBIT_RELEASE_REPOSITORY` in `docker-compose.yml` and
`docs/configuration.md`. `ORBIT_RELEASE_REPOSITORY_DEFAULT` stays: the wiki's restructure command uses it. The
`stuck_github` column stays, so past counts are kept. **Tell it what's still wrong** and **Ask your admin** stay.

**Also to update,** or the specs fail: `pat-owner-channel-routes.ts`, `tenant-isolation-cases.ts`, the write inventory,
the migration ledger, the API reference, and both locales with the generated string files.

**A card never comes with a question it still needs answered** (reported by the owner, 2026-12-29). The model sometimes
asked how often a bug happens and offered the card in the same answer, so the report said "Not given". The server now
holds such a card back until the person replies, unless they were already asked three times.

**Reviewed 2026-12-29** by Claude Fable 5.2 (twice, the second time after the owner's changes) and Gemini 4 Carbon.
Both said to build it with changes, and those are above. Not taken: Carbon would cut the interview and keep a way in
without the model; the owner decided both. An unclassified failure whose follow-up is never asked, and a server without a
key, therefore offer an admin no way to report.

**Not in this version:** notifying the sender of an answer or the admins of a report, finding duplicates, assigning a
report to an admin, a GitHub copy, native clients (they have no Ask).

**What proves it.** A pg spec (`help-ask-feedback.pg.spec.ts`): two presses at once keep one report and make no task;
every admin reads and answers it, and a member, a token and an acting session are refused; an image from outside the
Ask is refused, and one outside the report is not served; an answer is made from the asker's own reports, in a team too, without
who wrote an update; a session is recorded once, moves a New report to Planned and leads back to
its report; the report reaches the agent of an admin and nobody else's; both limits refuse; a report cannot leave its fence; a pasted key is removed. Unit tests: a broken or cut-off proposal. Web tests: the card's states. Test-set conversations (§4.1): a
vague bug is asked about, a complete one gets its card at once, a report holds nothing the person or the account did
not say, and a how-to question gets no card.

**Decided:**

| # | Question | Options |
|---|---|---|
| Q15 | Is there a way in that does not depend on the model? | **Decided 2026-12-29: B.** No: the assistant collects the details in the conversation. Not chosen: A, a **Send feedback** link in the panel. |
| Q16 | What happens to **Report on GitHub** in Still stuck? | **Decided 2026-12-29: B.** It is removed; Send feedback replaces it. Not chosen: A, it stays as it is. |

## 5. Order and what proves each stage

```
0. Measure, limit, tag     → verify: origin and Still stuck are stored; the limit refuses; each tagged card matches its article; the test set has a pass mark
1. Why?                    → verify: against the stage 0 baseline, more failed objects recovered within the set time; the test set passes
2. Action cards            → verify: the share of Asks ending in an approved card; a spec that no Ask action is carried out by a token or an acting session
3. Probes                  → verify: a spec that every path outside the named probes is refused (the pattern of help-ask-session.pg.spec.ts); redaction tests on the runner
4. Sets up, manages        → verify: a spec that no lookup returns another account's data and no model tool writes; the lookup test set passes; each action has a check with a failing case; the share of proposed changes approved and then checked good
```

Each stage sets a target against the baseline and a rule for stopping if it misses it. The reviewers disagree on what
comes after stage 0 (§8 Q5).

## 6. Risks

| Risk | Mitigation |
|---|---|
| A wrong diagnosis (§1) | The test set and its pass mark (§4.1) before stage 1 ships; a fixed cause where one is classified (§4.2); citations; Still stuck one click away. |
| Prompt injection | Session titles, raw errors, task titles and page text already enter the prompt. Today the worst result is a bad link; with stage 2 it would be a convincing card. The model only picks an action kind and an object id, and the server writes the card (§4.3). |
| Data leaving the deployment | Ask already sends machine, workspace and session names, raw upstream error text, the images a person attaches, and their own feedback reports with the admins' updates (§4.9) to DeepSeek, and every follow-up replays the whole conversation. Stage 1 swaps raw errors for classified causes. Stage 3 output is redacted on the runner and shown to the person before it is sent. The admin hand-off is scrubbed the way the GitHub report is. The "what it sees" copy in the Ask pane is updated at each stage. |
| The model asks for the wrong thing, or never stops (stage 4) | Arguments are validated on the server and a bad one returns a plain error to the model; 8 lookups and one time limit per answer; one pending card per Ask; the lookup test set. |
| Text in a lookup's result carries instructions (stage 4) | Results are marked as data. The worst a planted instruction can do is read more of the person's own data into their own answer, or file a card the server words and the person can dismiss. |
| Cost on the server's key | The rate limit (stage 0); fixed answers for classified causes need no model call (stage 1). |
| The read-only boundary grows by accident | Every read, probe and action is listed by name and pinned by a spec. The runner's `helpAskReads` copy of `HELP_ASK_READS` gets a test that ties the two. |
| The card and Ask give different instructions | Ask takes a step's state from the same reads the card draws, and the step links to the article the card follows. |
| Copy | All of it is English (CLAUDE.md §5). |

## 7. Relation to Fix with an agent

Fix with an agent (§2.5) starts a full session from one press; this design's actions are small, exact and approved on
a card. They answer different needs: "an agent should go and repair this machine" and "change this one thing". The
board should show them side by side on the surfaces that have both. Over time, Fix with an agent could become one of
Ask's actions, or Ask could offer it where it applies, but that is §8 Q2, not something this design decides.

## 8. Open decisions

| # | Question | Options |
|---|---|---|
| Q1 | How does a deployment without `DEEPSEEK_API_KEY` get Ask? | **Decided 2026-12-18: A.** The guide answers only on the server's configured DeepSeek key; without it, an admin sets the key. Not chosen: B, a second answering path on the person's own engine. |
| Q2 | Should an Ask action need an approval card when Fix with an agent does not? | **Decided 2026-12-17: A.** Yes: the guide's actions change account state from a model's proposal, so each is carried out only on the owner's approval. Not chosen: B, a press is consent for both. |
| Q3 | May an Ask opened with a personal access token propose cards? | **Decided 2026-12-17: A.** No: its answers carry links and explanations only. Not chosen: B. |
| Q4 | Does any raw upstream error text stay in Ask's prompt? | **Decided 2026-12-17: A.** No, classified causes only; an unknown cause gets a generic answer and Still stuck. Not chosen: B, trimmed raw text. |
| Q5 | What comes after stage 0? | **Decided 2026-12-17: A.** Why? (stage 1), then probes (stage 3), then action cards (stage 2): Fable's order. Not chosen: B, the smallest action card first (Carbon's order). |
| Q6 | For stage 2, where does an Ask's card live? | **Decided 2026-12-17: A.** The guide files its own approval request: an Ask origin for owner requests (migration). Not chosen: B, a session that files it. |
| Q7 | When do the native clients get a help center? | **Decided 2026-12-30, for the assistant: B**, after the web. The macOS, iOS and Android apps have the assistant, as [`docs/mocks/assistant-native`](mocks/assistant-native/01-board.png) draws it. They leave out help articles (a source link opens the web Help center in a browser) and first-run onboarding; **Why?** on their failure cards comes later. Not chosen: A, with stage 1. |
| Q8 | Where is the guide's always-visible entrance? (board 04) | **Decided 2026-12-18: B**, a ✦ button beside the avatar. Not chosen: A, a row in the sidebar's top group; C, a button at the top right of each page. |
| Q9 | What is the guide called? | **Decided 2026-12-18: no separate name.** It is "the guide" in copy and "Guide" on its panel, with the ✦ mark. Not chosen: Beacon, Compass, Tower, Relay (board 04 ⑤). **Changed 2026-12-23 (owner): people see "Assistant"** (its tooltip and panel title) and "the assistant" in copy, because "Guide" read like a document beside the Help center. Code, the `/guide` path and this document keep the name guide; the boards were drawn before the change. |
| Q10 | After **Skip setup** on the first run (board 05), does the guide open again at the next sign-in? | **C (recommended):** remembered in this browser only, like step 1's choice (owner, after the second review). **A:** no; the skip is stored on the account. **B:** yes, until a workspace exists; nothing is kept. |
| Q11 | While Orbit Cloud's free-model switch (`ORBIT_OPENCODE_FREE_TRIAL_CLOUD`) is off, waiting on OpenCode's written approval, the model step has no free option. What does it offer someone with no subscription or key? | **Decided 2026-12-18: A**, confirmed after the second review: the step offers sign-ins and a key, says in fixed text that free models are coming, and keeps **Skip for now** until the switch is on; the workspace then asks for a model with today's notice. Not chosen: B, the walk-through waits for a model; C, first run in the guide waits for the approval. |
| Q12 | Which model runs stage 4's lookups? | **A (recommended):** `deepseek-flash`, moving to Pro only if Flash misses the test set's pass mark. **B:** `deepseek-v4-pro` from the start, at 3 to 7 times the price. |
| Q13 | May an error Orbit does not recognise reach the model? This would amend Q4. | **A (recommended):** yes, with paths, names and keys removed, after the person reads it and presses Send. **B:** no, as Q4 decided. |
| Q14 | How is a setup checklist approved? | **A (recommended):** each change on its own card. **B:** one approval for the whole list. |

## 9. Review of revision 1

Two reviewers read revision 1 against the code on 2026-12-17: Claude Fable 5.2 and Gemini 4 Carbon. Both agreed with
the main call: extend Ask rather than add a bot. Both found that stages 2 and 3 rested on reuse the code does not
support. What each contributed, and where it went in this revision:

| Finding | Fable | Carbon | Where |
|---|---|---|---|
| Owner requests need a session; an Ask has none | ✓ | ✓ | §2.3, §4.3, Q6 |
| The fence does not cover local reads; stage 3 widens the Ask mode | ✓ | ✓ | §2.2, §4.4 |
| Stage 3 findings would be replayed to DeepSeek; no data-flow row | ✓ | ✓ | §6 |
| `HELP_ASK_READ_ONLY` is not what keeps today's Ask read-only | ✓ | ✓ | §2.2 |
| Engine state is already in the `machines` read | ✓ | ✓ | §2.2, G3 |
| The cited "stated cause" is wiki-only; `failureKind` exists for sessions | ✓ | ✓ | §2.4, §4.2 |
| `data-help-error` and Learn more already exist on one card | ✓ | ✓ | §2.6, §4.1 |
| The measures cannot be read today | ✓ | ✓ | G6, §4.1, §5 |
| No rate limit exists | ✓ | ✓ | G7, §4.1 |
| The help library is not served as Markdown | ✓ | ✓ | §1 |
| Wrong spec cited for the fence | ✓ | ✓ | §5 |
| Prompt injection is missing from the risks | ✓ | | §4.3, §6 |
| New approval routes must be owner-only; tokens reach retry today | ✓ | | §2.3, §4.3, Q3 |
| Stage 3 fails when the engine is missing or signed out; use model-free probes | ✓ | | §4.4 |
| The welcome card's files and condition were wrong | ✓ | | §2.1 |
| An evaluation set is needed before stage 1 | ✓ | | §4.1 |
| **Fix with an agent** already exists and was not mentioned | | ✓ | §2.5, §7, Q2 |
| Stage 3 does not close G4: Ask refuses without a key | | ✓ | §4.4, Q1 |
| The natives have no help center at all, not just no Ask | | ✓ | §2.2, G5, Q7 |
| "No other agent can run" is false with managed runners | | ✓ | §2.2 |
| Order: diagnosis-first may measure as a null result | | ✓ | Q5 |

## 10. Review of revision 3 (first run)

Board 05 and §4.5 were reviewed again on 2026-12-18. The run was asked for Gemini 4 Carbon but reported Claude Opus 5;
its three blockers were checked against the code before acting on them. The owner then chose: the model step's choice
is kept in the browser only, and day one offers a key or a sign-in with free models coming, keeping Skip for now.

| Finding | Severity | Where it went |
|---|---|---|
| A new account's Orbit Cloud reads Needs a model, never Ready, until a model is connected; idle it sleeps, and nothing wakes it for a sign-in | blocker | §4.5 Orbit Cloud; board 05 ④ and rules |
| The free-model press records no consent; it lives only in the page | blocker | §4.5 kept in the browser only; board 05 part 4 |
| With the Cloud switch off the free path is unreachable, and Skip ends in a refused first message | blocker | §4.5 day one; board 05 parts 1–3 draw that flow, part 4 the later one |
| Managed runners are off by default on older installs | important | §4.5 ways out; board 05 rules |
| Neither way past step 1 leaves a server fact | important | §4.5 kept in the browser only; Q10 option C |
| Step 1 is not an existing card | important | §4.5 step 1, marked new on the board |
| "No workspace" alone misfires for existing accounts | important | §4.5 who lands there: no openable workspace and no session ever |
| The model test missed account pools and shared keys | important | §4.5 step 1: the trial eligibility read's own test |
| Workspace card labels; a failed Orbit Cloud blocks step 2; leftovers in boards 01, 03 and the README; a contradiction in board 05 part 1; history storage | minor | board 05 step 2 and rules; boards 01 ④ and 03; README; §4.5 ends |

## Sources

- [Supabase AI Assistant v2](https://supabase.com/blog/supabase-ai-assistant-v2)
- [Netlify: Why did my deploy fail](https://www.netlify.com/blog/netlify-ai-why-did-my-deploy-fail)
- [Netlify: Fix a failed deploy](https://docs.netlify.com/site-deploys/fix-a-failed-deploy/)
- [DevClass: hands-on with Netlify's AI-assisted deployment](https://www.devclass.com/ai-ml/2024/03/07/hands-on-netlify-ai-assisted-deployment-aims-to-reduce-log-diving/1618054)
- [Vercel Agent investigations](https://vercel.com/docs/agent/investigation)
- [Vercel: automatic build fix suggestions](https://vercel.com/changelog/automatic-build-fix-suggestions-with-vercel-agent)
- [Cursor: cloud environment setup](https://cursor.com/docs/cloud-agent/setup)
- [Devin: repo setup](https://docs.devin.ai/onboard-devin/repo-setup)
- [Devin: environment configuration](https://docs.devin.ai/onboard-devin/environment-yaml)
- [Cloudflare: agent setup](https://developers.cloudflare.com/agent-setup/)
- [Userpilot: AI user onboarding](https://userpilot.com/blog/ai-user-onboarding/)
- [Userflow: AI agents and product adoption](https://www.userflow.com/blog/ai-agents-product-adoption-human-touch)
- [Adobe AEM: onboarding agent](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/ai-in-aem/agentic-capabilities/brand-experience/onboarding/use-cases)
- [Microsoft Design: designing the first five minutes](https://microsoft.design/articles/designing-the-first-five-minutes/)
- [DeepSeek: tool calls](https://api-docs.deepseek.com/guides/tool_calls/)
- [DeepSeek: thinking mode](https://api-docs.deepseek.com/guides/thinking_mode/)
- [DeepSeek: models and pricing](https://api-docs.deepseek.com/quick_start/pricing)
