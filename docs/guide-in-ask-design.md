# A guide in Ask: setup, workspaces and problems, from one conversation

**Status:** **proposed** (2026-12-17), nothing built. No board yet. §7 lists the decisions the owner has not made.

The question this answers: should Orbit have a bot that guides a person through setting the system up, making a
workspace, and talking a problem through when one comes up? The answer this design gives: yes, but not as a new
bot. Orbit already ships most of one, the help drawer's **Ask**. Ask answers and changes nothing. This design
turns it into a guide in three stages. Each stage ships and is useful on its own:

1. Ask opens at the point of failure, already holding the failed object (still read-only).
2. Ask's answers can carry action cards. The server holds each one, and the owner's approval writes it.
3. Ask can hand a question to a read-only diagnostic session on the person's own machine.

The welcome card stays the backbone of setup. Ask is attached to each of its steps instead of replacing it.

## 1. What other products do

| Pattern | Examples | What Orbit takes from it |
|---|---|---|
| **An assistant that answers** | Supabase's dashboard Assistant (cmd+i, debugs SQL Editor errors); Userflow's adoption agent answers questions and launches guided flows | Cheap to build, but answering alone rarely unblocks anyone. Userpilot's argument is that a conversational agent works when it does the setup work, not when it describes it. |
| **A diagnosis button where the failure appears** | Netlify's **Why did it fail?** on a failed deploy is free; **Fix with agent** is a separate button that spends credits. Vercel Agent reads a failed deployment's logs, finds the config at fault, **asks permission** to change it, and tests the build in a sandbox. | Start from the failed object, not from an empty chat box. Keep the read-only diagnosis apart from the fix, which needs approval and costs money. An independent review found Netlify's diagnosis missed the real cause, so accuracy is the main risk (§6). |
| **An agent that sets up the environment** | Cursor cloud agents install dependencies, verify the environment and save it after a successful build. Devin's repo setup has an AI agent propose commands for each of eight ordered steps; the person saves them, and earlier snapshots can be restored. | Setup is a fixed list of steps with an end state that can be checked. The agent proposes and checks; the person saves. Anything set up can be undone. |
| **Setup docs written for coding agents** | Cloudflare's agent-setup hub: one guide per coding agent, and Markdown and `llms.txt` copies of each page | A person's own Claude Code or Codex can follow Orbit's setup if the steps are written for it. Orbit already serves its help library as Markdown (`GET /api/help`). |

Across these products the safety rule is the same: each action is gated on its own. Low-risk steps run, and anything
with consequences waits for a person (Adobe AEM's onboarding agent confirms before changing anything; Supabase's MCP
server confirms the resource and its price before creating a paid project).

## 2. What Orbit has today

### 2.1 The setup backbone

- **Welcome card** (`src/web/src/components/WelcomeCard.tsx`, `MachineSetupCard.tsx`): three steps, a machine, a
  model, a first message. It moves on by itself when the machine's handshake completes, and it is shown only to an
  account that has never had a session (`useNewAccount`). Walkthrough: [onboarding](onboarding.md) §2.
- **First workspace from a conversation** ([contract](first-workspace-contract.md)): a machine with no workspace
  gets a setup card in the conversation; the runner probes a folder before it is offered (`dir-probe/v1`).
- **Help library**: `docs/help/`, including `get-started/` (five articles), served at `/api/help`.

### 2.2 Ask

Server: `src/apiserver/src/help/help-ask*.ts`. Web: `src/web/src/components/help/HelpAsk.tsx`.

- The server answers on its own DeepSeek key (`helpAskCanAnswer`: `DEEPSEEK_API_KEY` is set). Nothing runs on the
  person's machines, so **Ask works before the account has a machine**. At that point no other agent in Orbit can run.
- What it sees: every help article the person may read, and four account reads (`HELP_ASK_READS`: `machines`,
  `sessions`, `tasks`, `quota`). It never sees a repository, a file, a transcript or a key.
- It suggests questions from the page's visible errors and from an offline machine (`suggestedQuestions`).
- Answers cite articles as `[n]`, and every `orbit:/…` link in an answer becomes a button under it (`parseAnswer`).
- **Still stuck** hands the conversation to an admin as a task (`POST /api/help/ask/:id/admin`), or opens a GitHub
  report whose body has keys removed (`stillStuck.ts`).
- Read-only by design, and the server refuses anything else (`HELP_ASK_READ_ONLY`).
- An earlier version answered with a session on the person's runner (`session.help_ask`, migration 0850,
  `src/runner-go/help_ask.go`): Claude Code with only Read, Grep and Glob, and an MCP server that serves the four
  reads alone. Asks made since migration 1668 are answered by the server; the runner's code path is still there.

### 2.3 Safe writes from a conversation

- `settings_propose` and the `SETTINGS_CHANGE` owner request ([design](settings-from-conversation-design.md)): the
  server holds the proposal, the owner's card writes it, and a change that gives agents more reach (tier 3,
  widening) cannot be proposed at all.
- Provider, agent and merge-check changes already go through confirmation cards.

### 2.4 Reaching the person when something breaks

The `account-needs-action` push ([contract](account-health-owner-surface-contract.md)), run failures stated as a
cause rather than the upstream's text ([design](wiki-run-failure-causes-design.md)), and the
[Feishu bot](feishu-bot-design.md).

## 3. Gaps

| # | Gap | Effect |
|---|---|---|
| G1 | Ask only links. | "Here is the article" never becomes "I can do this for you; confirm?", although the card that step needs already exists (§2.3). |
| G2 | Ask waits to be opened. | Nothing offers it where a failure is shown: an offline machine, a signed-out engine, a failed session, a failed merge. |
| G3 | Ask sees only what the server sees. | It cannot read the runner's log or an engine's state on the machine, which is where most setup problems are. |
| G4 | Ask needs `DEEPSEEK_API_KEY` on the server. | A self-hosted deployment without the key has no Ask at all. |
| G5 | Only the web has Ask. | No macOS, iOS or Android code calls `/help/ask`. |

## 4. Proposal

### 4.1 Stage 1: Why? at the failure point (read-only)

- Add a **Why?** button to each failure surface: a machine offline, an engine signed out, a session failed, a merge
  failed, an account that needs action.
- It opens Ask with the object attached as a chip, the way the page is attached today (`HelpAskPage`), and asks
  "Why did this fail?".
- One new read gives Ask that object's status and its stated cause (§2.4), with the same field discipline as the
  four reads: names, statuses, times, causes; never a prompt, a transcript, a file or a key.
- Still read-only. Closes G2.

### 4.2 Stage 2: answers carry action cards

- An answer may propose an action. The client draws it as a card, and the server holds the proposal as an owner
  request, the same shape as `SETTINGS_CHANGE`. Nothing is written until the owner approves it.
- Actions to start with:

  | Action | Backed by |
  |---|---|
  | Change one of the person's settings | `SETTINGS_CHANGE` (exists) |
  | Make the first workspace on a machine | the first-workspace flow ([contract](first-workspace-contract.md)) |
  | Retry a failed session | a new owner-request kind, or the existing retry route behind a card |
  | Copy the install or sign-in command for this machine and engine | no write: a button that copies |

- The rules that exist stay: a tier-3 widening is refused, and no Ask action skips its card.
- Closes G1.

### 4.3 Stage 3: Investigate on my machine

- When the machine in question is online, Ask offers **Investigate on my machine**. It starts a read-only diagnostic
  session on that runner, built on the runner's existing Ask mode (§2.2): no file edits, no shell writes, and a
  server-side fence that only admits the reads it is given.
- What it adds over the server's reads: the runner's own log, which engines are installed and signed in, and the
  workspace folder's state.
- Its findings come back into the same Ask conversation. Any fix it suggests is a stage-2 card.
- This also gives a deployment without `DEEPSEEK_API_KEY` an Ask once a machine is connected. Closes G3, and G4 once a
  machine exists.

### 4.4 Setup stays a card, with Ask beside each step

The welcome card's steps are fixed and checkable, like Cursor's and Devin's. Each step gets a **Stuck on this step?**
link that opens Ask holding that step's state: the machine waiting for its handshake, the engine not signed in, the
folder the probe rejected. The card stays the place where setup is done; Ask helps someone who is stuck on a step.

### 4.5 Not proposed

- A bot with its own name and persona, separate from Ask.
- A setup flow that is only a chat.
- Any write that does not go through a card.

## 5. Order and what proves each stage

```
1. Why? at the failure point   → verify: the help feedback votes and the Still stuck rate on Asks opened from a failure
2. Action cards                → verify: the share of Asks that end with an approved card; no write without one
3. Investigate on my machine   → verify: the fence refuses every route outside the diagnostic reads (spec, like help-ask-machine-redaction.pg.spec.ts)
```

Native clients (G5) follow the web, stage by stage, or join at stage 1 (§7 Q3).

## 6. Risks

| Risk | Mitigation |
|---|---|
| A wrong diagnosis (the Netlify review in §1) | Answers cite their sources; the existing votes measure answers; **Still stuck** stays one click away. |
| Token cost on the server's key | Rate-limit Asks per account; stage 3 moves the heavier work to the person's own engine. |
| The read-only boundary grows by accident | Every new read and action is listed by name, the way `HELP_ASK_ALLOWED_RUNNER_ROUTES` lists the four reads, and a spec pins the list. |
| The card and Ask give different instructions | Ask takes a step's state from the same reads the card draws, and the step links to the article the card follows. |
| Copy | All of it is English (CLAUDE.md §5); answers in another language come from the person's question, not from shipped strings. |

## 7. Open decisions

| # | Question | Options |
|---|---|---|
| Q1 | Who pays for answers? | **A:** the server's DeepSeek key only, as today. **B:** the server's key, falling back to the person's own engine on their machine when the server has none. |
| Q2 | Does every stage-2 action go through an owner-request card? | **A (recommended):** yes, the same as settings. **B:** low-risk actions (copying a command) skip it. Copying writes nothing, so it needs no card under either answer. |
| Q3 | When do the native clients get Ask? | **A:** in stage 1, alongside the web. **B:** after the web has shown stage 1 works. |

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
