# Draft: request to OpenCode for written approval

Status: draft, 2026-12-02. Not sent. The account owner sends it from the company's own address; fill in
every `[bracket]` first. Background: `docs/opencode-free-model-trial-plan.md`; process:
`docs/mocks/free-model-trial/02-opencode-approval.png`.

**To:** help@anoma.ly (Anomaly Innovations, Inc. — the contact address in OpenCode's Terms of Service)
**Subject:** Written approval request: offering OpenCode's free models inside a hosted coding-agent platform

---

Hello OpenCode team,

I'm [name], [role] at [company], which builds Orbit, a platform where people run coding agents (Claude
Code, Codex, OpenCode and others) on their own machines or on machines we host for them.

We'd like to let new users who haven't connected any model yet try Orbit with OpenCode's free models, and
we want to do it within your terms. Your Terms of Service (2026-11-25) limit use to one's "own internal
use" and require your written approval for "making the Services available to any third party", so we're
asking before we build anything for our hosted machines.

**What we propose**

- Orbit runs the **unmodified OpenCode CLI** (currently 1.19.6). We don't call your API directly, proxy it
  or repackage it.
- **On a user's own machine**, the user runs OpenCode themselves; we understand that is their own use and
  needs no approval. Please tell us if you see it differently.
- **On Orbit Cloud**, each user gets their own isolated container on our infrastructure, with OpenCode
  installed. This is the part we're asking you to approve.
- We'd offer **only the zero-retention free models** (today DeepSeek V4.1 Flash Free and Hy4 flash Free),
  never pick a model that retains or trains on data for the user, and never charge for them.
- Users **opt in explicitly**, on a card that names the model and says their code goes to OpenCode and the
  model's provider. A user who connects their own model leaves the trial.
- Expected scale: about [N] new trial users a month, with a cap of [N] requests per user per day. We can
  lower that to whatever you set.
- We can send an identifying header or user agent of your choice, and we'll stop the same day if you ask.

**Our questions**

1. Do you approve offering OpenCode's free models to Orbit Cloud users as described? If so, under what
   conditions (rate limits, models, attribution, duration)?
2. Would you prefer each Cloud user to sign in to their own OpenCode account instead? Would that make it
   their own use under your terms?
3. Is there a partner programme or a paid arrangement you'd rather we use?
4. Is there a way to hear in advance when a free model is retired? Two models your CLI still lists
   (`beam-free`, `inkling-2-small-free`) already answer "deprecated".

Thank you. We're happy to set up a call, or to share more detail on how the containers are isolated.

[name]
[role], [company]
[website]

---

**After sending:** save the sent copy and any reply in Drive, and record the answer's date and conditions in
`docs/opencode-free-model-trial-plan.md`. Only a written approval counts.
