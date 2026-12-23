# DingTalk bot integration: design proposal

> **Status:** Approved by the owner on 2026-12-23: D1 to D4 as recommended (§8), after two rounds of review by Gemini 4 Carbon
> and Claude Fable 5.2 (§9). Nothing is implemented. S0 still needs a DingTalk organization from the owner.
> **Builds on:** `docs/feishu-bot-design.md` (the settled Feishu design; cited as "Feishu §n").

## 0. Summary

Each Orbit account connects its **own DingTalk internal app** (Client ID / Client Secret). Orbit receives messages over
DingTalk's **Stream mode**, an outbound WebSocket, so no public address is needed. In the first release the owner talks to
sessions by direct message, gets alerts, and allows or denies tool calls on a card. Groups come second.

Identity and approval boundaries follow Feishu's. What differs is what DingTalk forces: a monthly call quota, no topics,
one connection per app, and cards whose click payload is not documented. **The first step is a spike on a real tenant,
because the approval design depends on its answers.**

## 1. What DingTalk does differently

Official docs are at `https://open.dingtalk.com/document/<path>.md`. "SDK" is `dingtalk-stream` 2.1.6-beta.1; "connector" is
`DingTalk-Real-AI/dingtalk-openclaw-connector` 0.8.27, whose behaviour is evidence, not a documented contract.

| # | Fact | Source | Consequence |
|---|---|---|---|
| F1 | A standard-edition org gets **10,000 API calls a month, shared by all its internal apps**. Token and contacts calls are exempt; bot sends and cards are not on the exempt list | `development/how-to-process-api-throttling-on-the-dingtalk-server`, `development/basic-interfaces-such-as-log-off-and-address-book` | Sends are a budget Orbit cannot measure, since other apps spend it too |
| F2 | Over the quota, **inbound messages arrive without their text**, with error code 20001. Upgrading or buying an add-on ends it | `development/develop-stream-mode-push-server`, `development/robot-message-type` | The bot is down in both directions, and can recover mid-month |
| F3 | On the standard edition, 20 calls a second per app per API. Per egress IP, 10,000 calls in 20 s, then **every API is refused for 5 minutes**, answered as HTML or `{"status":1111,…}`. There is also a limit per API across all of DingTalk (90002) | same as F1, `development/call-frequency-limit` | One account can cut off every account on a deployment |
| F4 | **One Stream service per Client ID at a time** | `development/intelligent-assistant-with-interactive-card-use-tutorial`, troubleshooting | Feishu's "every replica connects" does not carry over |
| F5 | An unacknowledged message is pushed again after about 60 s, with a **new** `headers.messageId` and the same `data.msgId` | SDK comment; connector `src/utils/utils-legacy.ts` | Deduplicate on `data.msgId` |
| F6 | No topic API was found. Quoted replies carry `isReplyMsg` and `repliedMsg`, which the docs do not describe; the ids can be missing or conflict | connector `src/messages/quoted-reference.ts` | §5 needs its own rule, with a safe refusal |
| F7 | Cards can be sent as JSON with no template: `POST /v1.0/card/ai/instances/createAndDeliver`, `PUT /v1.0/card/ai/instances/update`. Needs `AICard.Instance.Write` and client 8.5.10+ | `development/json-build-card`, `development/api-createanddeliveraicard` | No per-owner template work |
| F8 | What a bot's JSON card sends back on a click is **not documented**, the clicker's id included. Template cards document `userId` and `corpId` | `development/json-card-listen-to-interaction-events`, `development/event-callback-card` | Decides whether approvals can live on a card (S0) |
| F9 | Card callbacks must be answered in **2 seconds**, without calling the update API inside the callback | `development/event-callback-card` | Acknowledge, then update |
| F10 | Card updates are idempotent by `outUpdateId`; creates appear to be by `outTrackId`. Plain sends have no idempotency key, and can report success with the recipient in `flowControlledStaffIdList` or `invalidStaffIdList` | `development/robot-update-aicard`, `development/api-createanddeliveraicard`, `development/chatbots-send-one-on-one-chat-messages-in-batches` | HTTP 200 is not delivery (§6) |
| F11 | `senderStaffId` is empty until the app is published, and for people outside the org | `development/robot-message-type` | No binding without it |
| F12 | The SDK swallows connection failures, logs through `console`, and prints its config, secret included, in debug mode | SDK `dist/client.mjs` | §3.2 |

## 2. Scope

**First release:** connect an app, bind the owner, start and continue sessions by direct message, alerts, allow / deny on a card.
**Second:** group dispatch.
**Not planned here:** answering agent questions on cards, streaming output, attachments, access for the whole org, agent-first
setup, template cards, HTTP callbacks.

## 3. Architecture

### 3.1 A parallel `dingtalk/` module

`src/apiserver/src/dingtalk/` has its own tables and the Feishu module's shape: link, inbox, router, outbound, outbox. Only pure
helpers are shared (connect codes, secret redaction, backoff), and approvals already go through `SessionsService.decideApproval`.
Merging the queues would mean reworking a Feishu integration in production to save some duplicated SQL.

`PushService` reaches Feishu from 26 `channels()` call sites, mostly through two helpers. Its seam for a second bot is made in S4,
when the second implementation exists to shape it. It takes neutral alerts ("approval raised", "alert", "reconcile"), not
Feishu's card spec, and each transport finds its own target. Housekeeping alerts are not sent to DingTalk.

### 3.2 Connection

- A small client on `ws` (already a dependency) rather than the SDK, because of F12 and because the settings page needs DingTalk's
  real failure reason. The protocol is one POST for an endpoint and ticket, then JSON frames.
- **The `ControlPlaneLeader` holds every app's connection** (F4). Takeover is within 5 seconds in an ordinary deploy; the 60 s
  redelivery should cover messages in the gap, and a click lost in it is pressed again. Reconnects after a takeover are spread out.
- Sharing the connections between replicas waits until one process cannot hold them all.

### 3.3 Data

First release: `dingtalk_app` (with `robot_code`), `dingtalk_link`, `dingtalk_inbound_event`, `dingtalk_connect_code`,
`dingtalk_message`, `dingtalk_thread`, `dingtalk_outbox`. Groups add `dingtalk_chat_route`.

- Messages are unique on `(app_id, data.msgId)`. A card click has no documented id; it is safe to repeat because a decision
  applies only while the approval is still pending.
- Store first, then acknowledge.
- `FEISHU` is also a value outside its module, and each place needs `DINGTALK`: `AuthCredential`, credential kinds on `approval` and
  `activity`, `session.opened_by`, `sender_client` (`turn-sender-client.ts`, `session-tree-sql.ts`), an allowed-actions list like
  `feishu-actions.ts`, and a row in `human-only-authority.md`. Groups add `external_sender_source` and the runner's `external_sender.go`.

## 4. Identity and approvals

- A one-time code made in Orbit and sent to the bot by direct message binds the owner by `senderStaffId`. Without that id, binding is
  refused with "publish the app first"; the encrypted `senderId` is never used instead.
- Only the owner's click counts. The clicker is read from the callback's outer fields, never from the card's own parameters, and a
  callback without one is refused. Cards are sent with forwarding off and `userIdType: 1`.
- Only Allow once / Deny on tool approvals. Everything else opens Orbit. Approval is never taken from typed text.
- **If S0 shows JSON card clicks cannot be tied to a person, approvals are a link to Orbit.** Template cards are not the fallback: each
  owner would have to import, publish and re-publish one, and the public shared templates belong to third parties, who could change
  what an approval says.

## 5. Which session a message belongs to

A direct chat has one **current session**: the last one started there, or continued by quoting.

1. A quoted reply to a message Orbit sent goes to that message's session, which becomes current.
2. A quote with missing, conflicting or unknown ids goes nowhere, and the bot says so.
3. `/new <text>` starts a session.
4. An unquoted message continues the current session only if it is live **and no other session has posted in the chat since the owner
   last spoke**, or within a few seconds of the message's own `createAt`.
5. With no live current session, an unquoted message starts one, unless a session has posted since the owner last spoke.
6. In every other case nothing is sent, and the bot asks the owner to quote a message or use `/new`.

So "yes, go ahead" never reaches a session other than the one the owner was looking at; at worst it gets a question back. Feishu starts
a new session for every unquoted message; its topics and quotes make that workable, and DingTalk's do not.

In groups (second release), `@bot <text>` starts a session and `@bot` quoting its message continues that session. Only the ids of a
quoted message are used, never its text.

## 6. Sending

- One message per finished turn, no progress messages. Alerts are off by default. A card approval costs two calls.
- **Over quota:** recognised from the send error or an inbound 20001, shown on the settings page, and probed occasionally rather than
  locked until next month. Orbit and phone notifications remain the dependable route for approvals. An old card's buttons may still
  show; clicking one finds the approval already settled.
- **IP ban:** one limiter for the deployment, well under F3, and a cap per app. A `1111` or HTML answer stops all DingTalk calls for
  5 minutes.
- **Delivery:** the result lists are checked, not just the status. A refusal that proves nothing was delivered is retried with backoff.
  A send with no answer is not retried, to avoid duplicates, and is recorded as "delivery unknown" where the owner can see it.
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

If the answer to 2 is no, rules 1 and 2 of §5 cannot work and D2 has to be decided again.

## 8. Decisions (owner, 2026-12-23: all as recommended)

| # | Question | Recommendation | Otherwise |
|---|---|---|---|
| D1 | What is in the first release? | Direct messages, alerts and approvals; groups second | Groups first: more people benefit sooner, but it meets the missing topics and the quota at their worst |
| D2 | What does an unquoted direct message do? | Continue the current session when that is unambiguous, otherwise ask (§5) | Always start a new one, as Feishu does: simpler, but every follow-up must be quoted |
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
