# DingTalk bot: images, model choice and streamed replies

> **Status:** Revision 3 (2026-12-30), after two rounds of review by Claude Fable 5.2 and Gemini 4 Carbon (§7). Part B is live. Part A is live, and was
> tried on a real organization on 2026-12-31. Part C waits for the owner's decisions (§6).
> **Builds on:** `docs/design/dingtalk-bot.md` (cited as "Bot §n", facts as F1 to F12).

## 0. Summary

A user of the DingTalk bot asked for three things: a model of their company's account instead of the default one, replies that show
while they are written, and pictures sent to the bot. They are built and released separately, in this order:

| Part | What changes | Size |
|---|---|---|
| A. Images | A picture sent to the bot reaches the session, as in Feishu | Small |
| B. Model | Settings has "Model for new sessions" for the bot | Medium |
| C. Live status & replies | In direct chats and groups, incoming messages get a thinking reaction and a live AI Card that shows status and evolves in place into the reply. On by default | Medium |

## 1. What happens today

- **Images.** `readMessage` (`dingtalk-protocol.ts`) keeps the words of `msgtype: "text"` only. Anything else has `text: null` and is answered
  with `unsupported`. (Until part A was built.)
- **Model.** `DingTalkDirectService.start` names no engine, provider or model. `sessions.create` then takes the engine and provider of the last
  session a *person* opened in the workspace (`workspace-provider.ts`), and `fromSeed` (`engine-provider.ts`) does not take that session's
  model. So the engine's or key's default model runs. Choosing another model in Orbit does not carry over to the bot.
- **Streaming.** turn-complete registers the turn's last assistant text in `dingtalk_outbox`, one row per turn, and a worker sends it. Bot §2 left
  streaming out.

## 2. Part A: images

**Read.** `InboundMessage` gets `images: string[]`, the download codes in order. DingTalk documents two shapes
(`development/robot-message-type`):

- `msgtype: "picture"`, `content.downloadCode`: one image, no words.
- `msgtype: "richText"`, `content.richText[]`: items with `text`, and items with `type: "picture"` and a `downloadCode`. The words are joined
  with a space, so `/new` in one item does not run into the next.

`text` stays null only for a message with neither words nor images. A picture alone has `text: ''`. The checks for "nothing to send" in
`planDirect` and in the group's `plan` look at both. `/new` with images and no words starts a session with the images alone: today's
`NEW_SESSION.exec(text)?.[1]?.trim() ?? text` would send the word "/new" as the prompt, so that line changes too.

A quote is recognised on these two as well: `readMessage` looks for it inside `d.text` and at the top level, and these messages have
`d.content` instead.

**Fetch.** `POST /v1.0/robot/messageFiles/download` with `downloadCode` and `robotCode` answers a temporary `downloadUrl`. The documented
permission is `qyapi_robot_sendmsg`, which the app has already. The exchange goes through `DingTalkClient`, so through the limiter, and may count
against the quota (F1): one call per image. A message with
more than 9 images is refused whole before anything is downloaded.

The file is then fetched from `downloadUrl` with no token, no redirects, at most `MAX_UPLOAD_BYTES` (25 MB), and never from a private or
link-local address: the address that was checked is the one connected to, so a name cannot resolve to another in between. DingTalk's own example is an `http://` address, so `http` cannot simply be refused. The link is asked
for over `https` whatever it says, since its signature does not cover the scheme, and nothing is ever fetched over `http`. A real
organization's links work that way (seen 2026-12-31). One that does not is refused, and the log names its host.

**Keep.** The half of `FeishuAttachments` after the download (temporary file, size limit, type from the first bytes, `createAttachment`) moves to a
shared helper that both bots use. An attachment's id is derived from the app, `msgId` and the image's place in the message, so a message handled
again downloads nothing twice and its turn compares equal.

**When.** In `carryOut`, after the words are translated and before the session or turn is written. One deadline of 25 s covers the exchanges and
the downloads together; `DingTalkClient` takes an `AbortSignal` for it. That leaves room in the inbox's 60 s lease for the rest. If any image
cannot be fetched, the message is refused whole with the reason, and what was kept is discarded, in `start` and in `continue`. A group's wording
does not name Orbit.

**A window that exists already.** `sessions.create` writes the session first and links its attachments after. A crash between the two leaves a
session without its images, and one opened with an image alone without its first turn. Every caller of `create` has this window. It is not
widened here, and closing it belongs in `create`, as a task of its own.

**Not in this part:** files, audio and video. DingTalk delivers them in direct chats only. They keep the `unsupported` answer, reworded to
say text and images.

**Checks:** specs for both shapes, a picture without words, `/new` with only a picture, a quote with a picture, redelivery, a worker that dies between
the download and the turn, a file over the limit, an expired code, a redirect, a private address. Then on a real organization: one picture and one
rich text, direct and in a group. That a picture in a rich text reaches a bot in a group is not documented; it does (seen 2026-12-31). There the
mention is the rich text's first item (`"@Orbitd"`), which `readMessage` takes off so that `/new` and the other commands are recognised.

## 3. Part B: model for new sessions

**Setting.** Settings → Integrations → DingTalk gets one row, "Model for new sessions", under the default workspace
(`docs/mocks/dingtalk-model/01-model-setting.png`). Its list starts with "Same as the workspace", which is today's behaviour, then the keys and the
pools. With one chosen, Model appears below it, starting as "Default model". Engine appears beside it only when the choice can run on more than one,
starting as the key's own default. If the choice is later turned off or removed, the row says so and that the bot cannot start new sessions.

**Data.** `dingtalk_app` gets `default_engine`, `default_provider` and `default_model`. Engine and provider are set and cleared together; the
model may be null, which is the key's own default. `PATCH /integrations/dingtalk` takes
`newSessionModel: { engine, provider, model: string | null } | null`.

**Which choices.** The account's API keys and account pools only, from `lib/sessionProviderChoices.ts`. An engine's sign-in on a machine is not
offered: a group can run on another machine, where the same choice would mean that machine's sign-in, or none.

**Behaviour.**

- Saving checks two things. `SessionsService.assertStartResolves` checks that the provider exists, is enabled and runs the engine. It checks the model
  for Codex pools only, so for a key the save also requires a model the key lists, or its default. Where Orbit has no list to go by (some pools, and
  keys whose models a machine reports), the model is saved as chosen and a wrong one fails when it runs.
- What depends on the machine (is the engine installed, is it recent enough) is known only when a session starts. `create` refuses then, and the
  chat gets the existing "The session was not started: ...".
- `start` passes the three to `sessions.create`, for direct messages and for groups that start sessions. A group that follows one session starts
  none, so nothing changes there.
- If the choice no longer resolves, nothing else runs in its place. A silent switch could send work to an account the owner did not choose.

**From a conversation.** An agent can read the choice and propose another, over MCP (`settings_get`, `settings_propose`) or with `orbit settings`,
as `dingtalkSessionModel`. The owner's card shows the old and the new choice and only their press writes it
(`docs/settings-from-conversation-design.md` §3.1). The DingTalk settings routes themselves stay closed to access tokens.

**What "company account" covers.** A company's API key or an account pool that is already in the Orbit account. Not a company sign-in on a machine,
which the workspace's own settings choose, and not an Orbit *team* account.

**Teams, found on the way.** A team's admin can connect a DingTalk app today, but its sessions cannot start: `DingTalkDirectService` names no
person, `create` falls back to the account's id as `creator_id`, and a team's id is no user's. Feishu solved this with a binding per member
(`docs/feishu-bot-design.md` §5.3). Until DingTalk has that, connecting one in a team should be refused with a clear sentence. That is a
separate fix, and does not wait for this design.

**Checks:** a spec for each of: unset is as today; set is what the session gets, model included; a null model; a model the key does not offer is
refused at save; a removed key is refused in the chat; a group session; a web test for the row.

## 4. Part C: live status and in-place card replies

**Upgraded 2027-01-02, on by default** (migrations 2541 and 2552, `dingtalk/dingtalk-progress.ts` and `dingtalk/dingtalk-outbox.ts`).

### 4.1 What people see

With "Show live status and replies" on (the default), in both direct chats and groups:

1. As soon as an inbound message starts or continues a turn, the bot attaches DingTalk's built-in thinking reaction (`2659900`) to the user's message via `POST /v1.0/robot/emotion/reply`.
2. The bot delivers one silent AI Card (`notificationOff: true`, `dtv1.card//im_robot.<staffId>` in direct chats and `dtv1.card//im_group.<openConversationId>` in groups) and redraws it with exponential backoff through thinking, desensitized tool-category counts, permission-approval waits, and streamed partial text. In groups, tool inputs, current step labels and Orbit links are never shown.
3. When the turn finishes (or fails), `DingTalkOutboxService` draws the finished reply (or failure notice) directly onto that same AI Card via idempotent `finishCard` (`outUpdateId: "final"`, `flowStatus: "FINISH"`) and recalls the thinking reaction via `POST /v1.0/robot/emotion/recall` — leaving a single bot bubble in the chat (no separate "Started a new session" message and no duplicate plain message).
4. If card creation was refused (for example, `AICard.Instance.Write` is not granted yet), or if the final reply exceeds `MAX_FINAL_CARD_BYTES` (12,000 bytes), `DingTalkOutboxService` automatically falls back to sending the full plain message (`sendToUser` / `sendToGroup`) so no reply is ever lost or truncated.

### 4.2 Which API

The JSON card calls the bot already uses for approvals (F7): `createAndDeliver` once, then `instances/update` with `flowStatus: "INPUTTING"` and at
the end `"FINISH"`. Same permission, `AICard.Instance.Write`. The card is sent with its notification off, so the phone's banner comes with the
reply, as now. DingTalk's other way, a template card with a streaming component, needs a template in every owner's organization, which Bot §4
already turned down.

### 4.3 How it works

`DingTalkProgress` is a small in-memory watcher in the process that handled the direct message. There is no new table and no worker pool.

1. When this handling itself wrote the session or the turn, and not when it found one written earlier, it subscribes with
   `RealtimeService.streamForRun(sessionId)`, without `owner`. So a message handled twice makes one card. The turn it follows is
   `openingTurnId(sessionId)` for a new session, whose turn row is made only when a runner claims it, and the written turn's id otherwise. A message
   that joined a running turn (`kind: 'steer'`) starts no card.
   A runner sends the words only of a session it knows is watched. A new session has no runner yet, so at the first event of its turn, seconds
   before the first word, the watcher opens its stream again. In the first real test (2026-12-31) it did not, and one of two replies had no card.
2. It adds up `text_delta` that name its turn. At an `assistant` event the text so far stays on the card until new words come. When the turn is
   started over, it begins again.
3. At the first `thinking_delta`, `thinking` or words, whichever comes first, it writes a `dingtalk_message` row with `posted_at` set, then creates the card, and puts the card's `carrierId` on the row. So quoting the
   card continues the session, and rule 4 of Bot §5 counts the card even when no answer came. The row is deleted only when DingTalk proved that it
   made no card. It is never left without `posted_at`: a process that died then would keep the chat from having a current session.
4. It redraws the card as §4.4 allows, one call at a time, so an older text can never overwrite a newer one, and moves `posted_at` along.
5. It draws the closing line once and unsubscribes when its turn ends (`TURN_END` or `INTERRUPT`), or on a final `STATUS`, which `/finalize` and the reaper
   send without a turn. Some endings only announce that the session changed, so on `sessionUpdatesForRun` it reads whether the turn is still open.
   When the turn succeeded, the line takes the place of the words, since all of them follow as the message; at any other end the last words stay
   above it. The closing call waits for its turn to call DingTalk, as a reply does.
   The line is the same for a stopped or failed turn, with "Any reply" for "The reply", since the watcher does not know which it was.

**Limits.** At most 50 watchers per process. One that has seen no text or thinking of its turn for 10 minutes stops, so a message that waits longer
behind another turn gets no card. One ends after an hour in any case. A card that is already out then closes with "Still working. The reply is sent as a message." Without a watcher there is simply no card.

**When no card appears, although it is on.**

- A runner on plain HTTPS sends partial text only to the apiserver it posts to (`publishBatch`). With several apiservers, the watcher may be on
  another one and sees nothing. Runners on the link reach every apiserver.
- The process stopped between the message and the first thought or words, for example at a deploy.

**A known blemish.** If the process stops while a card is out, the card keeps its last text and "Writing…", or "Thinking…", for good. The reply still comes.

**Sub-agents.** The runner marks a sub-agent's `assistant` text with `parentToolUseId`, but not its `text_delta` (`claude.go`). Claude Code 2.1.358 sends
none (one real run with a sub-agent, 2026-12-31), so the runner is unchanged. The watcher leaves out any that are marked.

### 4.4 Pacing and the quota

A standard organization has 10,000 calls a month for all its apps, and cards are not on the list of exempt calls. In S0 none had counted after 15
hours, in one organization (F1, Bot §7.1). So:

- Redraw after 1, 2, 4 and 8 seconds, then every 15 seconds, only when the text changed (thinking alone redraws nothing), and at most 20 times per reply. With the create, the
  closing line and the reply itself that is at most 23 calls, or about 430 of the longest replies a month if every call counts.
- A redraw that is refused, or that the limiter would make wait, is dropped and not retried: the next one carries all the text. The limiter gets a
  way to ask without waiting, which lets the card's calls through only while less than half of the app's and the deployment's calls of that second are used, so
  replies always have the other half.
- A create that the limiter would make wait is tried again a second later, until the turn ends: otherwise one busy second would cost the whole
  reply its card. Any other refusal of the create means no card for that reply.
- A long reply is shown by its last 4,000 characters.
- While the organization is over its quota, or DingTalk refuses this server's address, no card is made.

### 4.5 To find out first (S0-C, on a real organization)

1. Does `instances/update` redraw a Markdown component smoothly at these intervals, on iPhone, Android and desktop?
2. Do 200 updates move the paid API counter after a day?
3. How long can the Markdown be, and how do an open code fence and a table look halfway?
4. Does turning the card's notification off really keep the phone quiet?
5. Is the card followed by the message acceptable to read, or is it clutter?

If 1 fails, or 2 shows that every update counts, part C stops here and the owner decides again.

**Checks:** specs for a new session's first turn, a follow-up, a message that joins a running turn, a message handled twice, a turn that fails, is stopped or is retried, a create that is
refused or gets no answer, the limits, and in each of them that the reply arrives exactly as it does with the switch off.

## 5. Order and releases

| Step | Content | Done when |
|---|---|---|
| 1 | Part A | A picture sent in DingTalk is seen by the agent on a real organization |
| 2 | Part B | A direct message starts a session on the chosen key and model |
| 3 | S0-C | §4.5 has answers in this document |
| 4 | Part C | The specs of §4 pass; used by the owner's account first |

Each step can be released alone. A and B do not depend on each other.

## 6. Decisions for the owner

| # | Question | Recommendation |
|---|---|---|
| D1 | What is the user's "company account"? | Ask them. Build B for keys and pools now, which other users need as well |
| D2 | One model for direct messages and groups, or one per group? | One for the bot. Per group when somebody asks |
| D3 | Is streaming on or off at first? | Off, until §4.5 answers the quota question |
| D4 | Streaming in groups? | Not in this version |
| D5 | A progress card and then the reply, or one card that becomes the reply? | The first. The second reads better but puts replies at risk; it can follow once the first is in use |
| D6 | Teams: refuse connecting a DingTalk app until members can be bound? | Yes, as a fix of its own |

## 7. Review record

Both reviewers read revision 1 against the code and DingTalk's docs on 2026-12-30, separately. Both approved A and B with changes and rejected C.

| Point | Revision 1 | Outcome |
|---|---|---|
| C: the card becomes the reply | A `dingtalk_stream` table, a leased worker, the outbox finishing the card | Both: replies could be lost or doubled when a create goes unanswered, races the final text, or the worker dies. Fable proposed a card for progress only; Carbon proposed one card, kept in the outbox's own row. Revision 2 takes Fable's, with Carbon's in-memory watcher |
| C: a new session's first turn | Keyed on the turn's id | Both: that turn has no row yet. `openingTurnId` names it |
| C: partial text | `streamForRun` reaches every replica | Carbon: not for a runner on HTTPS. Accepted and written down |
| B: which choices | Sign-ins of the default workspace's machine too | Both: keys and pools only, and the model may be null |
| B: the check at save | `assertStartResolves` is enough | Both: it checks the model for Codex pools only |
| B: teams | Separate work | Carbon: a team can connect an app today and every message then fails |
| A: `downloadUrl` | https only | Both: DingTalk's example is `http`. Redirects and private addresses are refused |
| A: time | 45 s for downloads | Both: too long beside the 60 s lease. 25 s in all, after translating |
| A: `/new` with a picture | Said to work | Carbon: would have sent "/new" as the prompt |
| A: `create` links attachments late | Not mentioned | Carbon wanted it closed here, then agreed with Fable on a task of its own |

**Second round, on revision 2.** Both approve all three parts, C with changes that revision 3 makes: the card's row is written before the card, card calls get
at most half of the limiter, a message handled twice makes one card, and every way a turn ends is named. Carbon accepts the progress-only card for a first
version. Fable names its weak side: the same text appears twice, so if question 5 of §4.5 says "clutter", C has little value as it is. Fable
doubted that a DingTalk message can join a running turn; `createTurn` does that for a message that names no intent, so the case stays.
