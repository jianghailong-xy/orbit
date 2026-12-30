# DingTalk bot: images, model choice and streamed replies

> **Status:** Draft, revision 1 (2026-12-30). Nothing is built. Waiting for review and the owner's decisions (§6).
> **Builds on:** `docs/design/dingtalk-bot.md` (cited as "Bot §n", facts as F1 to F12).

## 0. Summary

A user of the DingTalk bot asked for three things: a model of their company's account instead of the default one, replies that show
while they are written, and pictures sent to the bot. They are built and released separately, in this order:

| Part | What changes | Size |
|---|---|---|
| A. Images | A picture sent to the bot reaches the session, as in Feishu | Small |
| B. Model | Settings has "Model for new sessions" for the bot | Medium |
| C. Streaming | In a direct chat the reply is a card that fills in while the agent writes. Off by default | Large |

## 1. What happens today

- **Images.** `readMessage` (`dingtalk-protocol.ts`) keeps the words of `msgtype: "text"` only. Anything else has `text: null` and is answered
  with `unsupported`.
- **Model.** `DingTalkDirectService.start` names no engine, provider or model. `sessions.create` then takes the engine and provider of the last
  session a *person* opened in the workspace (`workspace-provider.ts`), and `fromSeed` (`engine-provider.ts`) does not take that session's
  model. So the engine's or key's default model runs. Choosing another model in Orbit does not carry over to the bot.
- **Streaming.** turn-complete registers the turn's last assistant text in `dingtalk_outbox`, one row per turn, and a worker sends it. Bot §2 left
  streaming out.

## 2. Part A: images

**Read.** `InboundMessage` gets `images: string[]`, the download codes in order. DingTalk documents two shapes
(`development/robot-message-type`):

- `msgtype: "picture"`, `content.downloadCode`: one image, no words.
- `msgtype: "richText"`, `content.richText[]`: items with `text`, and items with `type: "picture"` and a `downloadCode`. The words are joined.

`text` stays null only for a message with neither words nor images. A picture alone has `text: ''`. The checks for "nothing to send" in
`planDirect` and in the group's `plan` look at both. `/new` with images starts a session with them.

**Fetch.** `POST /v1.0/robot/messageFiles/download` with `downloadCode` and `robotCode` answers a temporary `downloadUrl`. The documented
permission is `qyapi_robot_sendmsg`, which the app has already. The exchange goes through `DingTalkClient`, so through the limiter. The file itself
is then fetched from `downloadUrl`: https only, no access token sent, at most `MAX_UPLOAD_BYTES` (25 MB).

**Keep.** The half of `FeishuAttachments` after the download (temporary file, size limit, type from the first bytes, `createAttachment`) moves to a
shared helper that both bots use. An attachment's id is derived from the app, `msgId` and the image's place in the message, so a message handled
again downloads nothing twice and its turn compares equal.

**When.** In `carryOut`, before the session or turn is written, within 45 s, inside the inbox's 60 s lease. If any image cannot be fetched, the
message is refused whole with the reason, and what was kept is discarded. A group's wording does not name Orbit.

**Not in this part:** files, audio and video. DingTalk delivers them in direct chats only. They keep the `unsupported` answer, reworded to
say text and images.

**Checks:** specs for both shapes, a picture without words, `/new` with a picture, a quote with a picture, redelivery, a worker that dies between the
download and the turn, a file over the limit, an expired code. Then one picture and one rich text on a real organization, direct and in a group.

## 3. Part B: model for new sessions

**Setting.** Settings → Integrations → DingTalk gets one row under the default workspace:

```text
Model for new sessions                                  [ Company key · Claude Code · <model>  v ]
Sessions this bot starts use it. Leave it unset to follow
the workspace. Sessions already running keep theirs.
```

**Data.** `dingtalk_app` gets `default_engine`, `default_provider` and `default_model`, all nullable, set and cleared together. `PATCH
/integrations/dingtalk` takes `newSessionModel: { engine, provider, model } | null`.

**Behaviour.**

- Saving checks the choice with `SessionsService.assertStartResolves`, the resolution `create` itself makes.
- `start` passes the three to `sessions.create`. This covers direct messages and groups that start sessions. A group that follows one session
  starts none, so nothing changes there.
- If the choice no longer resolves (key removed or disabled), the chat gets the existing "The session was not started: ..." and nothing else runs in
  its place. A silent switch could send work to an account the owner did not choose.
- The choices come from `lib/sessionProviderChoices.ts`, as in the new-session screen, for the default workspace's machine. With no default
  workspace, only keys and pools are offered, because a sign-in belongs to a machine.

**What "company account" covers.** This part covers a company's API key or an account pool that is already in the Orbit account. It does not
choose between several sign-ins of one engine on a machine: the workspace's own setting still does. An Orbit *team* account is separate work:
`DingTalkDirectService` names no person for the sessions it starts (`requestedById`), and in a team there is nobody to assume.

**Checks:** a spec for each of: unset is as today; set is what the session gets, model included; removed key is refused in the chat; a group session;
a web test for the row.

## 4. Part C: streamed replies

### 4.1 What the owner sees

With "Show replies as they are written" on, in the direct chat only: when the first words of a reply arrive, the bot posts a card with the
session's title and the words so far. The card is redrawn while the agent writes. When the turn ends it shows the final reply and "Open in Orbit".
Quoting it continues the session. If streaming fails at any point, the reply arrives as today's message.

### 4.2 Which API

The JSON card calls the bot already uses for approvals (F7): `createAndDeliver` once, then `instances/update` with `flowStatus: "INPUTTING"` and at
the end `"FINISH"`. Same permission, `AICard.Instance.Write`. An update is applied once per `outUpdateId` (F10). DingTalk's other way, a
template card with a streaming component, needs a template in every owner's organization, which Bot §4 already turned down.

### 4.3 Who does what

```text
direct message -> turn written -> dingtalk_stream row (turn, app, chat)
                                       |
                       one worker holds the row's lease
                       and listens to the session's live stream
                                       |
              first words -> create card -> updates (paced, §4.4)
                                       |
turn-complete -> dingtalk_outbox row (as today) -> outbox worker
                       card there?  yes: final text, FINISH
                                    no: normal message, as today
```

- **`dingtalk_stream`** has one row per streamed turn: `turn_id` (unique), app, session, chat, `card_id` (the card's `outTrackId`), `state`, a lease and
  a count of updates. It is written with the turn a direct message writes. Turns from anywhere else are not streamed.
- **The worker** runs on any replica and subscribes with `RealtimeService.streamForRun`. That matters: a runner on the runner link sends its live
  text only for a session somebody watches, so listening to local publications would miss it. It takes events of its own turn only, adds up
  `text_delta`, and starts over at each `assistant` event, so the card shows the text being written now, as the final reply is the turn's last
  assistant text.
- **The outbox owns the final text.** `registerDingTalkReply` gives its row the stream's `card_id` as id, as an approval's row already is its card's
  `outTrackId`. `dingtalk_message` then has one id from the card's creation on, and rule 4 of Bot §5 counts it. Finishing the card sets
  `posted_at` again, so an unquoted message sent after the reply is judged as it is today.
- **No update after the final one.** The outbox worker takes the stream row (`CLOSED`) before it finishes the card. If an update is on its
  way, it waits for that update's answer or its 15 s timeout.

### 4.4 Pacing and the quota

A standard organization has 10,000 calls a month for all its apps, and cards are not on the list of exempt calls. In S0 none had counted after 15
hours, in one organization (F1, Bot §7.1). So:

- Redraw after 1, 2, 4 and 8 seconds, then every 15 seconds, only when the text changed, and at most 20 times per reply. With the create and the
  finish that is at most 22 calls, or about 450 of the longest replies a month if every call counts.
- An update that is refused or finds the limiter busy is dropped, not retried: the next one carries all the text.
- While the organization is over its quota, or DingTalk refuses this server's address, nothing is streamed.
- At most 50 turns are streamed at once by one replica. Others get the normal message.

### 4.5 Failures

| What happens | Result |
|---|---|
| The create is refused | Row `FAILED`; the reply goes as a normal message |
| The create gets no answer | Row `UNKNOWN`, no updates. The outbox tries to finish the card by its `outTrackId`: taken means the card is there; refused means it is not, and the message is sent |
| The worker dies | Its lease ends. Another replica does not resume: the card stays as it is until the outbox finishes it |
| Finishing the card is refused for good | The reply is sent as a normal message. The card keeps its unfinished text |
| The turn ends with no reply (stopped, failed, no text) | A sweep finishes the card with "Stopped before it finished. Open it in Orbit." |

### 4.6 Costs of the choice

- The phone's banner comes with the first words, not with the finished reply.
- A card is not a chat message: copying and searching its text may work less well. To be seen on a real client.

### 4.7 To find out first (S0-C, on a real organization)

1. Does `instances/update` redraw a Markdown component smoothly at these intervals, on iPhone, Android and desktop?
2. Do 200 updates move the paid API counter after a day?
3. How long can the Markdown be, and how do an open code fence and a table look halfway?
4. What does an update of an `outTrackId` that was never created answer? (§4.5 rests on it.)
5. Does quoting a streamed card carry its `carrierId`?

If 1 fails, or 2 shows that every update counts, part C stops here and the owner decides again.

## 5. Order and releases

| Step | Content | Done when |
|---|---|---|
| 1 | Part A | A picture sent in DingTalk is seen by the agent on a real organization |
| 2 | Part B | A direct message starts a session on the chosen key and model |
| 3 | S0-C | §4.7 has answers in this document |
| 4 | Part C | Each row of §4.5 has a spec; used by the owner's account first |

Each step can be released alone. A and B do not depend on each other.

## 6. Decisions for the owner

| # | Question | Recommendation |
|---|---|---|
| D1 | What is the user's "company account"? | Ask them. Build B for keys and pools now, which other users need as well |
| D2 | One model for direct messages and groups, or one per group? | One for the bot. Per group when somebody asks |
| D3 | Is streaming on or off at first? | Off, until §4.7 answers the quota question |
| D4 | Streaming in groups? | Not in this version |

## 7. Review record

Not reviewed yet.
