# DingTalk bot integration: design proposal

> **Status:** Approved by the owner on 2026-12-23: D1 to D4 as recommended (§8), after two rounds of review by Gemini 4 Carbon
> and Claude Fable 5.2 (§9). S0 ran on a real organization on 2026-12-23 and 24; its answers are in §7.1.
> **Builds on:** `docs/feishu-bot-design.md` (the settled Feishu design; cited as "Feishu §n").

## 0. Summary

Each Orbit account connects its **own DingTalk internal app** (Client ID / Client Secret). Orbit receives messages over
DingTalk's **Stream mode**, an outbound WebSocket, so no public address is needed. In the first release the owner talks to
sessions by direct message, gets alerts, and allows or denies tool calls on a card. Groups come second.

Identity and approval boundaries follow Feishu's. What differs is what DingTalk forces: a monthly call quota, no topics,
one connection per app, and cards whose click payload is not documented. **The first step was a spike on a real tenant,
because the approval design depends on its answers (§7.1).**

## 1. What DingTalk does differently

Official docs are at `https://open.dingtalk.com/document/<path>.md`. "SDK" is `dingtalk-stream` 2.1.6-beta.1; "connector" is
`DingTalk-Real-AI/dingtalk-openclaw-connector` 0.8.27, whose behaviour is evidence, not a documented contract.

| # | Fact | Source | Consequence |
|---|---|---|---|
| F1 | A standard-edition org gets **10,000 API calls a month, shared by all its internal apps**. Token and contacts calls are exempt; bot sends and cards are not on the exempt list, yet none had counted 15 hours later in S0 (§7.1) | `development/how-to-process-api-throttling-on-the-dingtalk-server`, `development/basic-interfaces-such-as-log-off-and-address-book` | Sends are treated as a budget Orbit cannot measure, since other apps spend it too |
| F2 | "Webhook and Stream usage" is a counter of its own; it counts inbound messages and was unlimited in S0 (§7.1). Where it has a limit, over it **inbound messages arrive without their text**, with error code 20001. Upgrading or buying an add-on ends it | `development/develop-stream-mode-push-server`, `development/robot-message-type` | The bot is down in both directions, and can recover mid-month |
| F3 | On the standard edition, 20 calls a second per app per API. Per egress IP, 10,000 calls in 20 s, then **every API is refused for 5 minutes**, answered as HTML or `{"status":1111,…}`. There is also a limit per API across all of DingTalk (90002) | same as F1, `development/call-frequency-limit` | One account can cut off every account on a deployment |
| F4 | **One Stream service per Client ID at a time** | `development/intelligent-assistant-with-interactive-card-use-tutorial`, troubleshooting | Feishu's "every replica connects" does not carry over |
| F5 | An unacknowledged message is pushed again after 60 s, with a **new** `headers.messageId` and the same `data.msgId`. Seen **once**, with no third push in 3.5 minutes. A card click behaves the same and keeps its `eventId` | S0 (§7.1) | Deduplicate on `data.msgId`, and clicks on `eventId`. One repeat is not a delivery guarantee, and nothing is repeated that was sent while no connection was open |
| F6 | No topic API was found. A quoted reply carries `originalProcessQueryKey`, which the docs do not describe. It equals the id the send returned; for a `sessionWebhook` reply there is none to compare. The connector reports ids that are missing or conflict | S0 (§7.1); connector `src/messages/quoted-reference.ts` | §5 routes on this id, with a safe refusal |
| F7 | Cards can be sent as JSON with no template: `POST /v1.0/card/ai/instances/createAndDeliver`, `PUT /v1.0/card/ai/instances/update`. Needs `AICard.Instance.Write` and client 8.5.10+ | `development/json-build-card`, `development/api-createanddeliveraicard` | No per-owner template work |
| F8 | What a bot's JSON card sends back on a click is **not documented**. In practice it has the outer fields `userId` and `corpId`, as template cards do | S0 (§7.1); `development/event-callback-card` | Approvals can live on a card (§4) |
| F9 | Card callbacks must be answered in **2 seconds**, without calling the update API inside the callback | `development/event-callback-card` | Acknowledge, then update |
| F10 | Card updates are documented as idempotent by `outUpdateId`. **Creates are not idempotent by `outTrackId`: a repeat delivers a second card.** Plain sends have no idempotency key, and can report success with the recipient in `flowControlledStaffIdList` or `invalidStaffIdList` | S0 (§7.1); `development/robot-update-aicard`, `development/chatbots-send-one-on-one-chat-messages-in-batches` | HTTP 200 is not delivery (§6) |
| F11 | `senderStaffId` is empty until the app is published, and for people outside the org | `development/robot-message-type` | No binding without it |
| F12 | The SDK swallows connection failures, logs through `console`, and prints its config, secret included, in debug mode | SDK `dist/client.mjs` | §3.2 |

## 2. Scope

**First release:** connect an app, bind the owner, start and continue sessions by direct message, alerts, allow / deny on a card.
**Second:** group dispatch.
**Not planned here:** answering agent questions on cards, streaming output, attachments, access for the whole org,
template cards, HTTP callbacks. Agent-first setup was on this list and came later (§10).

## 3. Architecture

### 3.1 A parallel `dingtalk/` module

`src/apiserver/src/dingtalk/` has its own tables and the Feishu module's shape: link, inbox, router, outbound, outbox. Only pure
helpers are shared (connect codes, secret redaction, backoff), and approvals already go through `SessionsService.decideApproval`.
Merging the queues would mean reworking a Feishu integration in production to save some duplicated SQL.

`PushService` reaches Feishu from 26 `channels()` call sites, mostly through two helpers. Its seam for a second bot is made in S4,
when the second implementation exists to shape it. It takes neutral alerts ("approval raised", "alert", "reconcile"), not
Feishu's card spec, and each transport finds its own target (`push/chat-transport.ts`). Housekeeping alerts are not sent to DingTalk.
The DingTalk transport only writes `dingtalk_outbox` rows (`dingtalk-alerts.ts`), so an alert is sent, limited and retried as a reply is.

### 3.2 Connection

- A small client on `ws` (already a dependency) rather than the SDK, because of F12 and because the settings page needs DingTalk's
  real failure reason. The protocol is one POST for an endpoint and ticket, then JSON frames.
- **The `ControlPlaneLeader` holds every app's connection** (F4). A takeover takes time: a waiting replica asks for the lock every
  5 s, and the DingTalk module looks at it every 1 s. A connection that ends alone is reopened at once; when many are to be
  opened together (a takeover, a network that dropped them all), they start 20 ms apart, 50 a second, so 1,000 apps take 20 s. A
  failure waits 5 s and doubles, to at most 30 s, or 15 minutes after a refusal such as a wrong secret. A host that vanishes is
  noticed only after about 25 s. (`dingtalk-timing.ts`, `dingtalk-link.service.ts`)
- **What arrives while no connection is open is lost** (§7.1, answer 6). The 60 s redelivery only repeats what a connection received
  and did not acknowledge. **The remedy is short gaps;** users get no notice of one in the first release. DingTalk shows the sender
  no error either. A lost click can be pressed again; a lost message has to be sent again.
- DingTalk ends every connection after 12 hours, with a `disconnect` frame 10 s ahead (§7.1). The next connection is opened on that
  frame, not on the close.
- Sharing the connections between replicas waits until one process cannot hold them all.

### 3.3 Data

First release: `dingtalk_app` (with `robot_code`), `dingtalk_link`, `dingtalk_inbound_event`, `dingtalk_connect_code`,
`dingtalk_message`, `dingtalk_thread`, `dingtalk_outbox`. Groups add `dingtalk_chat_route` and `dingtalk_thread.is_group`.

- Messages are unique on `(app_id, data.msgId)`. A card click carries an `eventId` that stays the same when it is pushed again.
  It is undocumented, so safety does not rest on it: a decision applies only while the approval is still pending. The inbox keys a
  click on a hash of all it delivered, the `eventId` included.
- An approval's card is a `dingtalk_outbox` row too, unique on `(app_id, approval_id)`; the row's id is the card's `outTrackId`. The
  row stays open until the card was drawn with its approval's outcome.
- `dingtalk_message` keeps the id each send returned: `processQueryKey` for a message, `carrierId` for a card (§5).
- Store first, then acknowledge. A chat's messages are processed one at a time, in the order they came.
- **Decide, then do.** What a message comes to is written on its inbox row before it is carried out, and each effect has a key
  derived from the message: the session's id, the turn's client id, the activity's id. A worker that dies before the row is marked
  processed leaves a row that is routed again and repeats nothing.
- `FEISHU` is also a value outside its module, and each place needs `DINGTALK`: `AuthCredential`, credential kinds on `approval` and
  `activity`, `session.opened_by`, `sender_client` (`turn-sender-client.ts`, `session-tree-sql.ts`), an allowed-actions list like
  `feishu-actions.ts`, and a row in `human-only-authority.md`. Groups add `external_sender_source` and the runner's `external_sender.go`.

## 4. Identity and approvals

- A one-time code made in Orbit and sent to the bot by direct message binds the owner by `senderStaffId`. Without that id, binding is
  refused with "publish the app first"; the encrypted `senderId` is never used instead.
- Only the owner's click counts. The clicker is the callback's outer `userId`, never the card's own parameters (`value`, `content`),
  and a callback without one is refused. With `userIdType: 1` it equals the `senderStaffId` the owner was bound by; the outer
  `corpId` must equal the bound `senderCorpId` too. Cards are sent with forwarding off.
- The approval is found by the callback's `outTrackId`. Two copies of a card share it (F10), and both then settle the same approval.
- Only Allow once / Deny on tool approvals. Everything else opens Orbit. Approval is never taken from typed text.
- Two switches, both off by default: "Send alerts to DingTalk", and "Answer approvals in DingTalk", without which a card has no buttons.
- A third, "Show Orbit in DingTalk", is on by default, as in Feishu (added 2026-12-31 at the owner's request). Off, no message or card
  links to Orbit, a failed turn in a group included; the words may still name Orbit. Only the link of `@bot connect` is still sent: it
  goes to the owner alone, who asked for it, and there is no other way to connect a group.
- A fourth, "Show live status and replies", is on by default (added 2026-12-31, upgraded to Option A and default-on 2027-01-02): in direct chats and groups, the bot attaches a thinking reaction to incoming messages and updates one live AI Card with desensitized progress and the final reply in place ([design](dingtalk-images-model-streaming.md), §4).
- One card per approval, not one per stretch as in Feishu, so a click can mean no other approval. Every card has Open in Orbit while Orbit is shown,
  as a Markdown link, because DingTalk refuses the Link that opens a URL (§7.1).
- A call too long to show whole (4,000 characters) has no buttons: nobody should allow what they cannot see. The call is plain text,
  because Markdown written by the agent could hide part of it.
- An approval settled anywhere, on the card or in Orbit, is drawn on its card. The outbox finds it in the approval itself, so nothing
  has to report it, and an update that failed is sent again under the same `outUpdateId`.
- **S0 tied JSON card clicks to a person, so approvals live on the card.** Should DingTalk stop naming the clicker, approvals
  become a link to Orbit (D4). Template cards are not the fallback: each owner would have to import, publish and re-publish one,
  and the public shared templates belong to third parties, who could change what an approval says.

## 5. Which session a message belongs to

A direct chat has one **current session**: the last one started there, continued by quoting, or switched to.

*Changed 2026-12-28 at the owner's request: rule 6 used to send nothing and ask which session was meant; such a message now starts one.*

1. A quoted reply to a message Orbit sent goes to that message's session, which becomes current. The match is
   `originalProcessQueryKey` against the stored `processQueryKey` or `carrierId`, within the same app and conversation.
2. A quote with a missing or unknown id goes nowhere, and the bot says so. `originalMsgId` and `repliedMsg` are not used to route:
   no send returns that id.
3. `/new <text>` starts a session.
4. An unquoted message continues the current session only if it is live **and no other session has posted in the chat since the owner
   last spoke**, or within a few seconds of the message's own `createAt`.
5. Every other unquoted message starts a session, which becomes current: there is no live current session, or another session's post
   makes it unclear which one is meant.

**Every message that can be continued by quoting is sent through the send API, not `sessionWebhook`,** because a webhook reply returns
no id to match. The webhook is only for messages that belong to no session, such as the answer to an unknown quote.

Details the rules leave open, as built in S2:

- **The owner spoke** means a message of theirs reached a session. One that was only answered (rule 2) does not count. Times are the message's `createAt`; "a few seconds" is 5.
- A session's post counts from before its send, and also when DingTalk gave no answer to it.
- `/new` starts a session even when it is written as a quote.
- A message may be text, a picture, or both in a rich text, with at most 9 pictures of 25 MB. `/new` with only a picture starts a session with it.
  A picture that cannot be fetched refuses the whole message, and the bot says why (`dingtalk-images-model-streaming.md` §2). Files, audio and
  video are not read.
- `/switch <session link>` makes one of the owner's sessions the current one, wherever it was started (added 2026-12-30 at the owner's
  request). The session gets no turn; the bot confirms through the send API, so a quote of that continues it. It counts as the owner
  having spoken to the session, so rule 4 holds from there: another session's post still makes the next unquoted message start a new one.
  From then on the session's finished turns are answered in the chat, as for one started there. One that has ended is revived by the
  next message. One in Trash, one that is not the owner's and one that a group follows are refused.
  The bot does not know which member of a team its owner is, so in a team only a session the whole team sees, or one the chat has already,
  can be switched to. In a group it is §5.2's.
- `/help` answers with what can be sent, also under a quote (added 2026-12-31 at the owner's request). So does `help`, but under a quote
  or with a picture it goes to the session. Whole message only, in any case. It starts nothing and leaves the current session as it is. Only the
  owner in the direct chat; in a group, §5.1's.
- A quote revives a session that has ended, as a message from the App does. One in Trash is refused.
- A new session starts in the default workspace chosen in Settings, or the account's only workspace. With several and none chosen, the bot
  asks for a choice and starts nothing.
- It runs on the key or account pool, engine and model chosen in Settings ("Model for new sessions"), else on what the workspace last
  started on. A choice that can no longer start a session is refused in the chat, and nothing else is run in its place
  (`dingtalk-images-model-streaming.md` §3).
- With Settings › Translation on, the message that starts a session is translated before the session is created, as a later message is
  before its turn is written: the agent gets the translation, and Orbit shows the owner's own words. When it cannot be translated,
  nothing is created or sent and the bot says so in the chat. It is not held as the App's opening is: the hold and its Retry are
  only visible in Orbit, and the owner is in DingTalk.
- The answer of rule 2 says to quote one of the bot's replies, not a message of one's own.
- A session that starts is said at once (changed 2026-12-30 at the owner's request: a run that took minutes to fail looked like a bot
  that was broken), without what it runs on (changed 2026-12-31 at the owner's request). It goes through the send API, so a quote of it continues the session.
  A message that continues a session is not confirmed; the finished turn's reply is the answer (§6).

So "yes, go ahead" never reaches a session other than the one the owner was looking at; at worst it starts a new one. Feishu starts
a new session for every unquoted message; its topics and quotes make that workable, and DingTalk's do not.

### 5.1 Groups

`@bot <text>` starts a session and `@bot` quoting its message continues that session. Only the ids of a quoted message are used, never
its text. A group has no current session: an unquoted mention always starts one. The safety rules are Feishu §8.3's. As built in S5:

- **Open from the first mention** (changed 2026-12-31 at the owner's request: a group used to start nothing before `@bot connect`). DingTalk
  has no event for a bot being added, so the first mention by someone of the owner's organization opens the group: everyone there from
  that organization may send, in the bot's default workspace (or the account's only one), in Plan mode, within the default limits. The
  owner is told once in their direct chat, with alerts off too, since anybody who can add the bot to a group can open one. With several
  workspaces and none chosen, nothing starts and the group is told that the owner has to choose. A group the owner switched off or
  removed stays closed: a removed one keeps an unconfirmed row, off as `OWNER`, until the owner sends `@bot connect`.
- **Connecting**, for other choices than those, or to follow one session (§5.2). The owner sends `@bot connect`. The bot sends them a link in their direct chat, and the group reads one line that says
  so. The link works once, for 30 minutes, while whoever asked for it is still the owner. It opens a page of Orbit where they choose the
  workspace, the permission mode, who may send work and the limits; those routes take the owner's own sign-in and refuse a personal access
  token. Only the ticket's hash is stored, so the link does not go through the outbox.
- **Who may send.** The owner, and the people they allowed or everyone. A sender without a `senderStaffId`, or whose `senderCorpId` is not
  the owner's, may not, even when everyone may (F11). DingTalk does not tell an app who is in a group, so the page offers the people who
  mentioned the bot there in the last 7 days.
- **Limits.** Sessions at a time (2 unless changed) and a day, from midnight UTC (20). The slot is taken in the transaction that decides
  what the message comes to, with the group's row locked, so two requests at once cannot both have the last one. A quote takes no slot.
- **`@bot /help`** (added 2026-12-31 at the owner's request) answers whoever may send with what can be sent there, in the words for the kind
  of group: one that starts sessions, or one that follows a session (§5.2). So does `help`, but under a quote or with a picture it goes to
  the session. Whole message only, in any case. It starts nothing. Anyone else, and a group not connected or switched off, reads the line
  they read for any other message.
- **`@bot /off` and `@bot /on`** (added 2027-01-01 at a user's request), from the owner alone, for that group alone. `/off` switches the group
  off as Settings does, then stops what it has running: a turn is interrupted with its background work, a queued session is cancelled, an
  armed retry is dropped. That covers the sessions the group started and the one it follows (§5.2), not one it followed before. None is
  deleted: each goes on with the next message it is sent. In a group not open yet, `/off` keeps the first mention from opening it. `/on`
  brings the group back with the settings it had, unless its owner removed it, or another group follows its session by now. If something
  could not be stopped, the group is told to send `/off` again. In the direct chat both are answered with where they work.
- **What the group reads.** That a session started, each finished turn's last words under the session's title, with no link, at most
  15,000 bytes, and one line when something is refused. Of a failed turn, only that it failed and a link to the session, which opens for
  those who may see it: not the reason, the key or the bill. None of the bot's own words names Orbit. Approvals and questions go to the owner alone, when their alerts
  are on; an approval's card says who started the session and in which group.
- **Which chat an answer goes to.** A session of a group can be continued by its owner directly too, by quoting its card. An answer goes to
  the chat whose message it answers, and one that answers no chat's message (written in Orbit) to the chat that spoke last. A message sent
  again after a failure names no chat: the owner's is answered in their own chat when the session has one, anyone else's in the group.
- **Who sent it.** A turn from anyone but the owner has `external_sender_source = DINGTALK`, their staff id and their `senderNick`. Clients
  draw "From DingTalk · <name>", and the runner tells the agent that the message is not the owner's.
- **The bot is gone.** DingTalk has no event for that. When a send answers `resource.not.found` (what a removed bot really gets, §7.1),
  `group.disbanded`, `bot.stopped`, `resource.unavailable` or `invalid.openConversationId`, the group is switched off and Settings says
  why. The next mention there shows that the bot is back, and switches it on as it was set up.

### 5.2 A group that follows one session

For work that runs for days, or that others should see (added 2026-12-28 at the owner's request). The owner makes the group, adds the bot,
sends `@bot connect`, and on the page chooses "Follow one session" and one of the sessions they wrote to last
(`dingtalk_chat_route.session_id`, migration 2456). The bot then says so in the group.

- Every mention goes to that session, whatever it quotes; one that has ended runs again. `/new`, and a quote of another session's message,
  are refused: one group, one session. The limits of §5.1 do not apply, since nothing is started.
- Nobody but the owner may give instructions unless the owner allows them: the work was the owner's before the group could read it.
- The session keeps its own workspace and permission mode. The page says what the mode allows.
- A turn that no chat's message wrote (written in Orbit, or the session's own) is answered in the group. What the owner asks in the direct
  chat, by quoting, is answered there. The group reads no other session's answers, also after it was connected to another one.
- In the owner's direct chat the session is not the current one while the group is on: an unquoted message there starts another (§5, rule 5).
- `@bot /switch <session link>` from the owner has a connected group follow that session, whether it followed another or started sessions
  (added 2026-12-30 at the owner's request). The sessions allowed are those of the direct chat's `/switch` (§5), and none that another group
  follows. Whoever was allowed before was allowed for other work, so only the owner may instruct the new one until they send `@bot connect`
  or change it in Settings. As after connecting again, answers of earlier sessions no longer arrive in the group, and a group that is to
  start sessions again is connected again.
- Trash or a deleted session: the group is told that nothing was sent. It never turns into a group that starts sessions.
- The mention is still needed: DingTalk delivers no other message of a group to a bot.

### 5.3 The bot makes the group

`/group [name]` in the owner's direct chat makes a group for one session and has it follow that session (§5.2), added 2026-12-28 at the
owner's request. The session is the quoted one, or the chat's current one when there is no doubt which that is (§5, rule 4); else the bot
asks for a quote. The name is the session's title unless given, cut to what DingTalk takes. The owner is its owner and only member.

- **With a template** (Settings → Integrations → DingTalk, `dingtalk_app.group_template_id`): `POST /v1.0/im/sceneGroup/create`, names up to 30
  characters. The bots of the template join with the group.
- **Without one**, the default: the old API's `POST https://oapi.dingtalk.com/chat/create`, names up to 20 characters. It was seen to take
  a group of one member (2026-12-28), and the bot is not in it.
- **Adding the bot** is the owner's, by hand, and the answer says where. DingTalk's SDK has two calls for it and its documentation neither. Both were
  tried in a real organization (2026-12-30): `/v1.0/im/conversations/robots` answered `ServiceUnavailable`, and
  `/v1.0/robot/groups/orgRobots/add` asks for `Robot.GroupOrgRobot.Write`, which the console gave the app no way to be granted.
- Making a group needs `qyapi_chat_manage` either way. A refusal is answered with DingTalk's own words.
- **Once.** The old API makes a second group when asked again, so the message is given the answer "may or may not have been made" before the
  call and the real one after it. Handled again after a crash, it asks for nothing.
- **Whether the bot is in it** is tried, not assumed: it posts what the group follows. Refused, the group is off as `BOT_PENDING`, the session
  stays in the direct chat, and the first message in the group from someone allowed switches it on.
- A session with a group that is on or waiting gets no second one.
- **In the owner's own words** (2026-12-31): asked for a group in the direct chat, the session's agent calls `chat_group_create`
  (`POST /runner/chat-group`), which makes it the same way. The message is found from the running turn (`dingtalk_inbound_event.turn_id`, or the
  session it started) and must be the owner's, in the direct chat; any other turn is refused `CHAT_GROUP_NOT_ASKED`
  (docs/feishu-bot-design.md §8.5). The outcome is claimed on that same row, so one message makes one group however often the tool is called.

Not tried on a real organization yet: whether this app's bot can be in a template.

## 6. Sending

- One message when a session starts and one per finished turn, no other progress. A session spoken to in the chat sends its reply there,
  and no "finished" or "failed" alert beside it. Alerts are off by default. A card approval costs two calls.
- An alert is sent once and never edited. The same thing announced twice within 2 minutes, by two apiservers for example, is one message.
- **A failed turn** is answered with the failure card's own words (`sessionFailureCopy`), never its last text, which may be an engine's raw
  error. It is registered when the settlement is announced (`RealtimeService`), so a start that failed or a runner that was lost is told
  too. While the server is to send the message again, that is said once, with when; the last failure follows if it comes to one.
- **Over quota:** recognised from the send error or an inbound 20001, shown on the settings page, and probed occasionally rather than
  locked until next month. Orbit and phone notifications remain the dependable route for approvals. An old card's buttons may still
  show; clicking one finds the approval already settled.
- **IP ban:** one limiter for the deployment, well under F3, and a cap per app. A `1111` or HTML answer stops all DingTalk calls for
  5 minutes. A reply, an alert or an answer in the chat that meets it waits until it is over; the chat's next messages do not wait
  for that answer. An answer given up on, or whose `sessionWebhook` expired meanwhile, is shown in Settings.
- **Delivery:** the result lists are checked, not just the status. A refusal that proves nothing was delivered is retried with backoff.
  A send with no answer is not retried, to avoid duplicates; that includes a card create, whose `outTrackId` does not prevent a second
  card. It is recorded as "delivery unknown" where the owner can see it: Settings lists the last such replies with their sessions.
  A 5xx other than 503 counts as no answer. A call that never left (no token, no connection) proves nothing was delivered.
- Nothing here can hold up turn-complete (Feishu §7.5).

## 7. Steps

| Step | Content | Done when |
|---|---|---|
| S0 | Spike on a real tenant | Each question below has a recorded payload or answer |
| S1 | App, connection, inbox, settings page, admin switch, test message, limiter and breaker | A message is processed once across a redelivery and a leader change; a wrong secret shows DingTalk's reason |
| S2 | Owner binding, direct messages, replies | Every rule in §5 has a spec, including two sessions alerting in turn; DingTalk being down never holds turn-complete |
| S3 | Release S1 and S2 behind the admin switch | Used by the owner's account on a real tenant |
| S4 | The PushService seam, alerts, approvals | Feishu specs pass unchanged; only the owner's click decides |
| S5 | Groups, sender attribution on web, iOS and Android | Each rule of Feishu §8.3 has a spec |

**S0 asks:**

1. What does a click on a bot's JSON card send, and does it name the clicker? *(decides §4)*
2. Which ids does a quoted reply carry, for a plain message and for a card, and do they match what the send returned? *(decides §5)*
3. Is `senderStaffId` present in direct messages, and can its org be matched to the callback's `corpId`?
4. Does repeating a create with the same `outTrackId` deliver once?
5. Do opening a connection and replying through `sessionWebhook` count against the quota?
6. What happens to a message and a click while no connection is open?

If the answer to 2 is no, rules 1 and 2 of §5 cannot work and D2 has to be decided again. **It is yes, so D2 stands.**

### 7.1 S0 answers (2026-12-23 and 24, times in UTC)

Taken from one internal organization with a published internal app, over one Stream connection, with a script that is not in the
repository. Ids are replaced by labels: the same label is the same value. Fields that add nothing are left out.

**1. A click names the clicker.** It arrives on topic `/v1.0/card/instances/callback`, in a group and in a direct chat:

```json
{"type": "actionCallback", "outTrackId": "<track 1>", "userIdType": 1, "userId": "<staff A>", "corpId": "<corp 1>",
 "spaceType": "im", "spaceId": "<conversation 1>",
 "value": {"eventId": "<event 1>", "bizContext": {"which": "s0-group"},
           "conversationContextDTO": {"openConversationId": "<conversation 1>"}, "triggerTimestamp": 1798013491492,
           "a2uiEvent": {"action": {"name": "s0_allow", "context": {"which": "allow", "card": "s0-group"},
                                    "surfaceId": "s0-group", "sourceComponentId": "allow"}}}}
```

`value` and an identical `content` arrive as JSON strings. `<staff A>` is the `senderStaffId` of the same person's messages. Nothing
in the callback says which copy of a card was clicked.

**Two people are told apart.** In the group, the owner and then someone else clicked Allow once on one card, 8 seconds apart:

| Clicked | `outTrackId` | `userId` | `corpId` |
|---|---|---|---|
| 24 December, 07:24:31 | `<track 4>` | `<staff A>` | `<corp 1>` |
| 24 December, 07:24:39 | `<track 4>` | `<user B>` | `<corp 1>` |

Not determined: whether a click on an old card, or a click by a contact outside the organization, always arrives. One such contact
clicked a card about 17 hours old and the bot received nothing. Either could be the reason, or the time of the click. All clicks that
did arrive were made within 20 minutes of the card being sent. S4 has to test an old card, since an approval may be answered late.

**A click on an old card arrives** (S4, 26 and 27 December). A script connected with a second app sent four cards to the bound owner:

| Card | Sent | Clicked | Age | Connected since | Arrived |
|---|---|---|---|---|---|
| 1 | 26 December, 16:02:16 | 16:39:45 | 0.6 h | 16:15:31 | yes |
| 2 | 26 December, 16:02:14 | 27 December, 04:38:09 | **12.6 h** | 18:09:30 | yes |
| 3 | 26 December, 16:02:12 | 16:14:04 | 0.2 h | 16:02:10 | yes |
| 4, a spare | 26 December, 16:15 | not clicked | | | |

The click on card 2 named the owner as in answer 1, came over a connection opened after the card was sent, and its update was drawn. So
a late approval can be answered on its card. Clicks on cards older than this were not tried, and every card has Open in Orbit anyway.

**2. Quoted replies carry the id the send returned,** in groups and in direct chats:

| Quoted message | The send returned | The quote's `originalProcessQueryKey` |
|---|---|---|
| Plain message, `groupMessages/send` and `oToMessages/batchSend` | `processQueryKey` = `<key 1>` | `<key 1>` |
| Card, `card/ai/instances/createAndDeliver` | `carrierId` = `<key 2>` | `<key 2>` |
| Reply through `sessionWebhook` (group only) | `{"errcode": 0, "errmsg": "ok"}`, no id | an id that matches nothing |

```json
{"conversationType": "1", "msgId": "<msg 2>", "senderStaffId": "<staff A>", "senderCorpId": "<corp 1>",
 "originalProcessQueryKey": "<key 1>", "originalMsgId": "<msg 1>",
 "text": {"content": "<text>", "isReplyMsg": true,
          "repliedMsg": {"msgId": "<msg 1>", "msgType": "text", "senderId": "<bot>", "createdAt": 1798016730338,
                         "content": {"text": "S0 message 2 (direct, send)"}}}}
```

A quoted card has `msgType: "interactiveCard"`. No send returned `<msg 1>`.

**3. `senderStaffId` is present in direct messages, and the organization matches.** A direct message (`conversationType: "1"`) had
`senderStaffId: "<staff A>"` and `senderCorpId` = `chatbotCorpId` = `<corp 1>`, the same value as a click's `corpId`. `robotCode`
equalled the Client ID in every message.

**4. Repeating a create with the same `outTrackId` delivers twice.** The identical request, sent again within a second, was accepted,
and two cards appeared in the chat:

```json
{"success": true, "result": {"outTrackId": "<track 2>", "deliverResults": [{"spaceType": "IM_ROBOT", "success": true, "carrierId": "<key 2>"}]}}
{"success": true, "result": {"outTrackId": "<track 2>", "deliverResults": [{"spaceType": "IM_ROBOT", "success": true, "carrierId": "<key 3>"}]}}
```

A create for a user that does not exist also answered HTTP 200 and `success: true`; only `deliverResults[0].success` was false, with
`errorMsg: "spaceId is illegal"`.

**5. Opening a connection and replying through `sessionWebhook` did not count.** The console's usage page has one counter for paid API
calls and another for "Webhook and Stream usage". The owner read it three times:

| Reading | Paid API calls | Webhook and Stream usage | Logged since the reading before |
|---|---|---|---|
| 23 December, before 09:26 | 0 of 10,000 | 11, unlimited | |
| 23 December, about 09:27 | 0 of 10,000 | 12, unlimited | 1 inbound message, 30 connection requests, 10 `sessionWebhook` replies |
| 24 December, about 01:00 | 0 of 10,000 | 15, unlimited | 3 inbound messages, 2 connections opened, 3 `sessionWebhook` replies, 1 card, 1 click |

The second counter follows inbound messages only. Its total is one lower than the 16 messages the log holds; why is not known. Messages
sent while no connection was open (answer 6) did not raise it.

The paid counter also stayed at 0 although the bot had delivered 4 plain messages and 8 cards at least 15 hours before the last
reading. So sends did not use the quota here, but F1's documentation says they do. §6 keeps treating them as a budget, because one
organization's page does not show that this holds everywhere.

The page does not name the edition; its limits of 10,000 calls and 20 concurrent requests are the standard edition's.

**6. A message and a click made while no connection is open are lost.** The connection was closed from 09:29:57 to 09:31:53. In that
time the owner sent two messages and clicked two buttons on a card, one of each soon after the close and one of each after a prompt at
09:31:07, and then confirmed all four to the bot. None had arrived by 09:52, although the 60 s repeat of the later pair would have
fallen after the reconnect. The app showed the owner no error. The log around the gap, condensed:

```text
09:29:56.791 socket closed
09:31:06.998 prompt for the second message and click sent through sessionWebhook: {"errcode": 0, "errmsg": "ok"}
09:31:53.506 socket open
09:46:56.257 next frame received: text "s0 did gap 1 and deny and gap 2 and allow"
09:47:34.036 next frame received: text "s0 no error"
```

Not tested: a message that was pushed to a connection which then dropped before acknowledging it.

**A card cannot open a URL through an `action`** (S4, 26 December, a second app in the same organization). DingTalk documents
`"action": {"functionCall": {"call": "openUrl", ...}}` for Link and Button, but a create with one answers HTTP 400 `param.invalid`, with
or without a `catalogId`; `copyText` is refused the same way. The answer does not name the field. The same cards with an `event` action,
or with a Markdown link `[Open in Orbit](<url>)`, are taken. On an iPhone the Markdown link opened its page
inside DingTalk, and a Text drew a command with Markdown and HTML in it as it was written, over all its lines.

**A card in `FINISH` can still be changed** (S4, 26 December). A click's first update set `flowStatus: "FINISH"`, and a second one
5 seconds later, with another `outUpdateId`, answered `success: true` and replaced the line on the owner's screen. So a card that
says "Answer this in Orbit." can still show how its approval ended.

**The whole path on the real tenant** (S4, 27 December), with the apiserver built from this branch on an empty database. An alert and
an approval were delivered at 04:40. The owner pressed Allow once at 12:52, 8.2 hours later and after two restarts of that server: the
approval was allowed, and its card said "Allowed in DingTalk". With "Answer approvals in DingTalk" then off, their click on a second
card, whose buttons were still drawn, decided nothing and the card said "Answer this in Orbit." Once it was answered in Orbit, DingTalk
took the update of that card.

**DingTalk ends a connection after 12 hours.** A connection opened at 16:55:19 received a `disconnect` frame at 04:55:19 with the
reason `persistent connection is timeout`, and was closed 10 seconds later. DingTalk's protocol page says nothing new is pushed after
that frame, so waiting for the close, as the script did, left a gap of 14 seconds. The apiserver opens the next one on the frame:
a connection made at 08:49:52 on 27 December was asked to reconnect at 20:49:52, and the next was open at 20:49:54.

**Redelivery (F5).** Each was left unacknowledged for 3.5 minutes on an open connection, and came exactly twice:

| | First | Second |
|---|---|---|
| Message | 09:05:28, frame `<frame 1>`, `msgId` `<msg 3>` | 09:06:28, frame `<frame 2>`, `msgId` `<msg 3>` |
| Click | 08:11:35, frame `<frame 3>`, `eventId` `<event 2>` | 08:12:35, frame `<frame 4>`, `eventId` `<event 2>` |

**A real group** (S5, 28 December), with the apiserver built from this branch on an empty database, answers written by a script, and the
second app's bot in an internal group. Only the owner wrote in it, and the script confirmed the group on the page the link opens.
`@bot connect` sent the link to the owner's direct chat, a mention started a session, quoting its answer continued it, and an approval
was drawn in the direct chat alone and settled there. So the inbound `conversationId` works as `openConversationId`, a quote of a message
sent with `groupMessages/send` carries its `processQueryKey` in `originalProcessQueryKey`, and `senderCorpId` was present.

**A removed bot is answered `resource.not.found`.** While the bot was in the group a send was taken. The owner then removed it, and the
next send was refused with "robot 不存在" (the robot does not exist), and so was every retry. The group message document does not list
that code. With it added, the next refusal switched the group off. Not tried: a disbanded group, someone from another organization, and
the bot added back.

## 8. Decisions (owner, 2026-12-23: all as recommended)

| # | Question | Recommendation | Otherwise |
|---|---|---|---|
| D1 | What is in the first release? | Direct messages, alerts and approvals; groups second | Groups first: more people benefit sooner, but it meets the missing topics and the quota at their worst |
| D2 | What does an unquoted direct message do? | Continue the current session when that is unambiguous, otherwise start a new one (§5; until 2026-12-28 it asked) | Always start a new one, as Feishu does: simpler, but every follow-up must be quoted |
| D3 | Shared chat-platform layer? | No, a parallel module | Shared: less duplication, but reworks Feishu in production |
| D4 | What if JSON card clicks do not name the clicker? | Approvals become a link to Orbit | Template cards: buttons keep working, but each owner imports and maintains a template |

**Needed from the owner:** a DingTalk organization in which a test app can be created and published, and which edition the first real
users are on. The quota in F1 is the standard edition's.

## 9. Review record

Both reviewers read revision 1 against the code and DingTalk's docs on 2026-12-23, separately, then answered the points they differed on.

| Point | Revision 1 | Outcome |
|---|---|---|
| Unquoted messages | Always continue the current session | Both rejected it: a reply meant for one session could reach another. §5 combines Carbon's current-session rule and Fable's check on message time |
| Quota | Affects sending only | Both found that inbound text stops too (F2) |
| Connections | Every replica, as Feishu | Carbon found the one-service rule (F4). It proposed a lease per app, then agreed with Fable on the leader |
| Deduplication | As Feishu | Carbon: the frame id changes on redelivery (F5) |
| If JSON cards fail | Link to Orbit | Carbon proposed template cards, then agreed with Fable on the link |
| PushService seam | First step, "17 call sites" | Both: there are 26, the proposed methods were Feishu's, and it belongs just before alerts |
| IP ban | Named, not handled | Both: a limiter and a breaker for the whole deployment |

## 10. Agent-first setup

Asked for by the owner on 2026-12-28, as Feishu has it: `docs/design/feishu-agent-setup.md` holds the design and its decisions, and this
section only what is DingTalk's own. Web only, as all of DingTalk's settings are.

- **The hand-off is Feishu's.** Settings has a prompt for a coding agent, which follows `/dingtalk-setup.md` (`src/web/public/`). The agent
  prepares the app in DingTalk's console, stages its Client ID at `POST /integrations/dingtalk/setup-sessions` without signing in, and gives
  the owner a link with a code. The owner, signed in, checks both and enters the Client Secret in Orbit, so the agent never has it. The
  agent's poll token then shows the connection, the last error, the quota and whether the owner is bound, and nothing of another app.
- **Its own table,** `dingtalk_setup_session` (§3.1). The deadlines and limits are Feishu's: 10 minutes to approve, 30 to poll, five
  requests waiting per network. Staging asks DingTalk nothing, so it costs neither quota nor calls against the IP limit.
- **The console order differs.** Feishu's console saves the long connection only once Orbit is connected. DingTalk's takes Stream mode at
  any time, so the agent finishes the robot and the permissions before the owner is asked for anything, and only publishing comes after.
- **The Client ID and the Client Secret are on one console page,** so the runbook forbids a screenshot or a dump of that page.
- **Another app is replaced only after the owner ticks that they mean it,** since its groups and its owner go with it.
- **"Set up with Orbit agent"** starts the session on the account's Cloud Browser runner, and is offered only while that can run. With an
  app connected already the session is told to work on that one.

Not tried on a real tenant: the runbook's console steps, as an agent carries them out.
