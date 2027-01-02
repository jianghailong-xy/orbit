# Orbit models: design

Status: draft, revision 2 (2026-12-30), for the owner's review. The gateway (§5.1, §5.2), per-request hold/settlement and
`orbit_model_usage` (§5.3, §6.4), the free credit with the server's daily limit (§6.1), and paying from the balance within a
monthly limit (§6.2, §6.3, §7) are built. Adding money needs payments; until then an administrator's grant is how money gets
there. §10 lists what is decided and what is open.
Boards: `docs/mocks/orbit-models/` (01 the first message, 02 Settings → Billing).

Orbit offers models of its own, on a key Orbit holds, so a person with no AI subscription and no key can work. A new
person gets a small free credit once. After that, usage is paid from the account's prepaid balance
([account-balance-design.md](account-balance-design.md)), at a published price.

## 1. Why

- Someone with no signed-in engine and no key cannot send a first message on Orbit Cloud (`MODEL_UNAVAILABLE`,
  `managed-runners/managed-runner-supply.ts`).
- The planned answer, OpenCode's free models, is off on Cloud until OpenCode approves it in writing
  (`ORBIT_OPENCODE_FREE_TRIAL_CLOUD`). Orbit controls neither that answer nor how long the models stay free.
- With a balance, a person can pay for a model without opening an account with its vendor.

It is for getting started and for convenience. It is not meant to earn much on tokens.

## 2. Rules

1. **A person's own sign-ins and keys stay as they are:** never metered for money, never marked up.
2. **Orbit models are the default only for someone with no model of their own.**
3. **Nothing moves to Orbit models silently.** When a subscription runs out of quota, work does not continue on Orbit
   models unless an owner turned that on beforehand.
4. **The free credit never turns into spending.** When it is used up, work stops until an owner turns on paying from the
   balance, even if the account already has one.
5. **Orbit's key never leaves the server.**
6. **An agent cannot** turn on paying, raise the limit or add money.
7. A self-hosted server does not have this: `ORBIT_MODELS_ENABLED` is off by default, and no upgrade turns it on.

## 3. What a person sees

**First message, with no model connected** (board 01). The message is held, and a card in the conversation says:

> **No model is connected yet**
> Start now on Orbit's model, **DeepSeek V4.1 Flash**. Your first $0.50 of use is free.
> Your messages, and the code the agent reads, go through Orbit to DeepSeek. When the free use is finished, the agent stops.
> Nothing is charged unless you turn it on.
> **Start free** · **Connect your own**

**Start free** records the acceptance, grants the credit and sends the message. The session's model reads "Orbit · DeepSeek
V4.1 Flash"; Orbit comes first so that a narrow screen cuts the model's name, not Orbit's.

**Free credit used up.** The turn ends with "Your free use is finished", and **Add money** and **Connect your own**. Add money
opens one dialog that takes an amount and a monthly limit, and says that Orbit models are paid from the balance once the
payment arrives.

**Paying** (board 02). Settings → Billing has a section "Orbit models":

- **Used this period**, against the monthly limit: "$3.42 of $20.00".
- **Pay from the balance:** off until an owner turns it on, here or in the dialog above.
- **Monthly limit:** always set while paying is on; $20 or ¥100 is filled in.
- **Continue when my own quota runs out:** off.
- **Each model** with its price, its sessions and a link to its use.

**The model picker** shows Orbit models in a group of their own, with their price, after the person's own.

**Someone who connects their own model later** starts new sessions on it, not on the free credit. Once an owner has turned on
paying, Orbit models are an ordinary choice and the last one used is remembered as today.

**As built (server).** `GET /api/free-model-trial` answers `orbitModels` while `ORBIT_MODELS_ENABLED` is on: whether they are
offered on that runner, why not, and whether the person has accepted. The rule is the free-model trial's
(`free-model-trial.ts`): no sign-in, key, pool or credential in the workspace, and OpenCode on the runner. Orbit Cloud is always
included, and a team's account never is. After `POST /api/orbit-models/credit`, a session that names nothing starts on them, also
in an agent made with it. Once the person has a model of their own, such a session starts on that one, whatever the last session
was on; Orbit models can still be named. A client shows this offer before OpenCode's free models.

**As built (web).** `OrbitModelCard` is the offer and `OrbitModelsStopCard` has one card for each refusal code in §7. Until
paying is built, those cards offer **Connect your own** only, and their words do not mention adding money. The model reads
"Orbit · DeepSeek V4.1 Flash" once the credit is accepted; before that the composer shows the plain model name, as board 01
draws it. Another provider picked for the new session wins over the offer: the message goes as it does without Orbit models.
The first-run guide's model step makes the same offer. Ask, opened from that guide, is told the step that is open and, for
someone with no model of their own, whether they accepted the credit (`orbitModel` in `help/help-ask-reads.ts`).

**As built (Mac, iPhone, iPad).** `OrbitModelOfferCard` and `OrbitModelsStopCardView` say the same as the web's cards, for the
same codes, and the label is the same. The apps show no price and no way to pay. A stop card opens the ways to connect a model
inside itself, where the web opens a dialog; "Add an API key" opens the web page in the browser. **Start free** reads the offer
again before it accepts, so a message held while the person signed in elsewhere goes on that sign-in. These apps have no card for
OpenCode's free models, and their first-run guide does not make the offer. In every app, Orbit's models are a group of their own in the
provider menu, and a new session never falls back onto them unless the person accepted them.

**As built (Android).** The app had no card for OpenCode's free models, so `OrbitModelCard` is its first and it offers Orbit's
model only. The message is held on the phone with "Not sent yet" and sent once, by **Start free** or once a model of the
person's own is connected. A message still held when the app is closed waits as an ordinary unsent one and never goes by itself.
`OrbitModelsStopCard` has the same five cards as the web, with **Connect your own** only. Adding an API key opens the browser. Drive's chat
and a coordinator's first message do not make the offer.

## 4. Models and prices

**First: DeepSeek V4.1 Flash. Then V4 Pro**, only for accounts that pay.

**One price at all hours, with no fee: DeepSeek's off-peak price.** In US dollars per million tokens, read on 2026-12-30:

| | Input from cache | Other input | Output |
| --- | --- | --- | --- |
| Flash | 0.003 | 0.15 | 0.60 |
| Pro | 0.022 | 0.66 | 1.98 |

**Orbit pays the difference.** DeepSeek charges twice as much from 01:00 to 04:00 and 06:00 to 10:00 UTC, Monday to Friday,
except Chinese public holidays. That is 9:00–12:00 and 14:00–18:00 in China. So:

- at those hours Orbit loses as much as the person pays: $1.00 of use costs Orbit $2.00;
- off-peak, Orbit earns nothing;
- the cost of taking payments comes on top, always.

The loss grows with use, and a person's monthly limit is also the most Orbit can lose on them in a month, before payment
costs. An administrator sees what was charged against what DeepSeek charged, each day, and can lower the largest monthly limit
that new accounts may set, $100 or ¥700 to begin with.

**Example, not a measurement.** A session with 5 million input tokens, 90% of them from cache, and 50,000 output tokens on
Flash costs the person $0.12 at any hour. It costs Orbit $0.12 off-peak and $0.24 at peak. The free $0.50 is about 4 such
sessions.

- **A price list per currency**, as for compute (balance design §3.1). In yuan it is DeepSeek's own off-peak yuan price, read
  on 2026-12-31, not the dollar price converted: the same price at all hours, and no fee. Per million tokens:

  | | Input from cache | Other input | Output |
  | --- | --- | --- | --- |
  | Flash | ¥0.02 | ¥1 | ¥4 |

- **Every usage row stores the price it was charged at.** A price is never worked out again later.
- **Price changes.** When DeepSeek changes its off-peak price, Orbit's follows, with whatever notice DeepSeek gives; the page
  says so.
- **A row also stores what DeepSeek charged**, so the loss can be seen, and when the request was sent and ended (§11.2).

**Not offered: Claude and GPT.** Anthropic's [commercial terms](https://www.anthropic.com/legal/commercial-terms) let a
customer power its own product, but bar reselling without approval and building a competing product. OpenAI's terms were
not read. [OpenRouter's](https://openrouter.ai/terms) bar reselling API access, so it is not a way round. DeepSeek's
[terms](https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html) allow applications for end
users, and no clause against reselling was found; DeepSeek should still confirm this use in writing.

## 5. How a request runs

```
engine on the runner ──orbit-gwm- token──▶ Orbit gateway ──Orbit's key──▶ DeepSeek
                                             1 check   2 hold   3 relay   4 settle
```

### 5.1 Identity

- **Not a `model_provider` row.** A session on a configured provider is handed the decrypted key in its engine's
  environment (`usableProviderScope`, `providers/custom-provider.ts`). Orbit's key lives only in the server's environment
  (`ORBIT_MODELS_DEEPSEEK_API_KEY`). It is a separate key from `DEEPSEEK_API_KEY`, which pays for titles and Ask, so that
  the two costs can be told apart.
- **The provider slug is `orbit-models`**, a reserved platform value. `orbit` is taken by landing sessions
  (`providers/provider-slug.ts`). Any key or pool already holding the slug is renamed, as was done for `orbit`.
- **The token** follows `key_gateway_token`, in a table of its own because that one requires a provider row. It names one
  session, person and account. It is stored as a hash, lasts 7 days, and stops working when the session ends or the
  account is disabled.
- **As built.** `providers/orbit-models-dispatch.ts` makes the row a session's environment is built from; it is never stored
  and holds no key. The claim, the reclaim, a provider switch and a SubAgent each put a token where a key would be. A session is
  refused the slug until the person has accepted the credit. `provider_list` names `orbit-models` before that as well, with
  `accepted: false`, so an agent can tell its owner; only the owner can accept.

### 5.2 The gateway

`/api/gw/models` reuses the relay, token and error code of `/api/gw/anthropic`. It passes Anthropic Messages through, so
it needs no translation.

- **Only `POST /v1/messages`** goes upstream; it is the only path OpenCode calls (§11.5). `count_tokens` is answered by
  Orbit's own estimate.
- **Only the fields on the list in §11.5** go upstream.
- **The model must be exactly one on Orbit's list.** DeepSeek serves any `claude-opus*` name as V4 Pro at Pro's price, so
  an unknown name is refused, never forwarded.
- **`max_tokens` is capped** at 32,000, which is what OpenCode asks for.
- **`metadata.user_id` is a random id per account** (`account.orbit_models_user_id`). DeepSeek keeps each id's cache separate, which stops one account's
  prompts being served from another's cache. DeepSeek asks for no personal information there.
- **Server-side web search and the Files API are removed** in the first version: their cost is not covered by the hold.
- **Only streamed requests are answered**, since only a stream says what a request cut short had used (§11.1).
- **An error from DeepSeek is told in Orbit's words.** Its own could name Orbit's key or repeat the prompt. One about Orbit's
  account there, such as an empty balance, is a 403 and never a 402, which would say that the person's money ran out.
- **Prompts and answers are never logged or stored by the gateway.** The transcript keeps what it keeps today.

### 5.3 Hold, then settle

An agent can send many requests at once, so checking the balance alone is not enough.

1. **Hold**, under the account's billing lock: the estimated input at the full input price, plus `max_tokens` of output.
   The estimate is **the UTF-8 bytes of `messages`, `system` and `tools`, without image data, divided by 3, plus 1,024 for
   each image** (§11.3), not `estimateInputTokens`.
   If less than that is available, `max_tokens` is lowered to what fits; below 4,000 the request is refused with **402 and
   the error type `billing_error`**, which ends the turn at once (§11.4). An answer cut short by a lowered `max_tokens` makes
   OpenCode ask for the rest, twice at most; each of those requests has a hold of its own.
2. **Relay** the stream without buffering it.
3. **Settle** with the usage in the final `message_delta`, and release the hold. One request settles once.

A new conversation sends two requests at the same moment, the answer and its title, so two holds are the ordinary case.

| What happens | Charged |
| --- | --- |
| DeepSeek refuses or fails before any output | nothing |
| The answer is complete | the usage DeepSeek reports |
| The person interrupts, or the runner disconnects, before `message_start` | nothing; the gateway keeps DeepSeek's request open until `message_start`, then closes it (§11.1) |
| The same, or DeepSeek's stream breaks, after `message_start` but before any output | nothing |
| The same, once output has begun | DeepSeek's request is stopped; input as reported in `message_start`, plus one output token for each `content_block_delta` received |
| The server crashes | nothing; the hold expires after 15 minutes and is logged |
| The input estimate was too low | actual usage; the balance can go slightly below zero |

**The input-estimate error** is the only way a request can cost more than its hold. In the probe 1 request of 106 did, by
about 6,500 tokens, or $0.001. The densest text tried would make the input 2.1 times its estimate (§11.3).

While a streamed request is alive, the gateway extends `hold_expires_at` every 5 minutes so only a dead server's hold
expires, and ends and settles any request that reaches 60 minutes. Rows released by the expiry sweep stamp `expired_at`
to tell them apart from holds released by their own request, so a live request that still finishes after its hold
expired settles and charges once while a crashed request stays released at zero. Settlement retries database errors with
short backoff, never emits an unhandled rejection, and logs the usage row's id, token counts, and amount (no prompt or
answer text) for reconciliation if every retry fails.

A request sent or ended in peak hours counts at the peak price (§11.2). DeepSeek's API exposes only the account's current
remaining balance (`GET /user/balance`, `src/apiserver/src/providers/deepseek-balance.ts`), with no per-day or per-request
spend endpoint for an API key, so no automated 2% daily comparison job can run against DeepSeek. Instead,
`GET /api/admin/orbit-models/usage` and **Admin → Orbit models** show administrators each UTC day's settled request count,
peak request count, recorded charges (per currency, never summed across currencies), and recorded DeepSeek USD cost.

### 5.4 Engine

**OpenCode first**, talking to DeepSeek's Anthropic endpoint through the gateway. It is in the Cloud image and already
runs the free trial. Claude Code also works on DeepSeek keys today, but offering it as the standard way to use a model
Orbit sells needs a reading of Anthropic's terms first, so it comes later.

### 5.5 Capacity

DeepSeek allows an account 2,500 requests at once on Flash and 500 on Pro. Orbit allows an account 4 at once on the
free credit and 16 when it pays, and asks DeepSeek for a higher limit when total use passes half. A 429 from DeepSeek is
passed on as one, and the engine tries again: 10 times over about 85 seconds, then the turn fails. OpenCode obeys
`retry-after` however long it is, so the gateway never sends one above 30 seconds. Orbit's own limit on requests at once
answers 429 in the same way; running out of money never does (§11.4).

## 6. The money

### 6.1 Free credit

- **$0.50 or ¥3.50, once for each person**, on their personal account. A team gets none.
- It has a record of its own, `orbit_model_credit`, and is **not a balance entry**: it cannot pay for compute or a plan, is
  never refunded, and can open before billing is built.
- It lasts 30 days.
- **A limit for the whole server each day**, $50 to begin with, counted at what DeepSeek charges Orbit. When it is reached,
  free use waits until the next UTC day and says so. This is the most Orbit can lose in a day on free use if somebody makes
  many accounts.

**As built.** `POST /api/orbit-models/credit` accepts it: a person signed in, in their own account. An access token, a session
acting for them and a team are refused, and a second acceptance answers the first credit. It is in the currency of the
person's billing account, and in US dollars until they have one. What is left is the credit minus the use paid from it (`orbit_model_usage.paid_from`), so use paid
from the balance never counts against it. Every refusal is a 402 `billing_error`, which ends the turn at once, with a code of
its own in `error.code`:

| Code | When |
| --- | --- |
| `ORBIT_MODELS_CREDIT_NONE` | nobody accepted it, or the account is a team's |
| `ORBIT_MODELS_CREDIT_USED_UP` | what is left does not cover the request with 4,000 tokens of output |
| `ORBIT_MODELS_CREDIT_ENDED` | the 30 days are over |
| `ORBIT_MODELS_CREDIT_HELD` | the rest is held for requests still running |
| `ORBIT_MODELS_FREE_DAILY_LIMIT` | the server's limit for the UTC day is reached |

The daily limit is `ORBIT_MODELS_FREE_DAILY_LIMIT_USD`. A request counts on the UTC day it was sent. An open hold counts at the
most it can cost, at the peak price when it may still be running in peak hours, and a request that would pass the limit is
refused. Only an input estimate that was too low (§5.3) can pass it, by the difference.

### 6.2 Balance

Free credit is used first, then the balance if an owner turned that on.

- **Available for models** = the balance, minus compute not charged yet, model usage not charged yet, open holds, and
  what is kept for the next renewal; and never more than what is left of the monthly limit.
- **Compute sees the same holds**, so the two cannot spend the same money.
- **Entries.** Usage is one row per request; the balance gets one `MODEL` entry a day per account, written by the job that
  charges compute, and under the same rules: once per day, through a moment, and before a refund or a closure.
- **Refunds.** Model usage counts as use of a top-up, in order, like any charge.
- **The monthly limit is separate from the compute cap.** It follows the billing period, or the calendar month on Free.

**As built.** `GET` and `PUT /api/account/orbit-models` read and set three things on the account's `billing_account`: `paying`
(off), `monthlyLimit` (required while paying, at most $100 or ¥700) and `continueOnQuota` (off, §7). Only an owner, signed in,
may: a team's administrators, members and viewers, an administrator of the server, every access token and a session acting for
the owner are refused. Each change is in the account's audit log.

- **Two switches.** Paying needs `ORBIT_MODELS_ENABLED` and `ORBIT_BILLING_ENABLED`. With only the first, the free credit works as
  in §6.1 and the balance is never read. With only the second, compute is charged as before and nothing here shows.
- **Available.** `availableForModels` (`accounts/billing-ledger.ts`) takes `availableBalance`, which already subtracts compute not
  charged yet, model use not charged yet and open holds, then the price of the next period when the plan renews, and
  answers the smaller of that and what is left of the monthly limit. An account without a plan keeps nothing for a renewal.
  The money kept for a renewal is kept from models only: extra compute could spend it before and still can.
- **One at a time.** A hold paid from the balance is written under the account's lock, the one compute is admitted and charged
  under. So neither a second request nor a sandbox reads the same money as free. Only an input estimate that was too low
  (§5.3) can pass the limit or the balance, by the difference.
- **Which one pays.** One request is paid whole from one of the two: the credit if what is left of it covers the request with
  4,000 tokens of output, else the balance. `orbit_model_usage.paid_from` says which.
- **The emails about compute running out** (migration 2550) read the same balance, so what models took shortens the forecast, and
  they name compute alone. Money held for a request still running is left in the forecast, and a hold that ends starts no new
  round of them. When compute stops while the rest is held, its stop email is sent, and no other for a day unless money is
  added or a new period begins.
- **The daily entry** sums the settled rows paid from the balance up to a moment and stores that moment, so a missed day is
  charged by the next run, and a run beside another writes nothing twice. A request that settles later counts towards the next
  entry. The rows outlive their session, so the entries and the rows always add up to the same amount.

| Code | When |
| --- | --- |
| `ORBIT_MODELS_BALANCE_EMPTY` | paying is on, and the balance does not cover the request with 4,000 tokens of output |
| `ORBIT_MODELS_MONTHLY_LIMIT` | paying is on, and what is left of the monthly limit does not |

### 6.3 Free accounts can add money

Under the owner's decision of 2027-01-01 ([account-balance-design.md §3.2](account-balance-design.md#32-free-with-a-balance)),
a Free account's balance pays for both cloud compute beyond its 10 included core-hours a month (at the account's own
core-hour price) and Orbit models once an owner turns paying on. This supersedes the earlier 2026-12-30 rule that a Free
account's balance paid for Orbit models only.

**As built.** A Free account's first positive balance opens a `FREE` `billing_period` row with the included core-hours
still left in the UTC month, and its balance pays for extra compute and (once turned on) Orbit models from the same
ledger. Orbit's one-time free model credit (§6.1) is not a balance entry: it never opens a `FREE` period and never pays
for core-hours.

### 6.4 Records

| Table | Holds |
| --- | --- |
| `orbit_model_token` | §5.1 |
| `orbit_model_usage` | one per request: account, person, session, model, state (`HELD`, `SETTLED`, `RELEASED`), tokens, the price used, amount held, amount charged and DeepSeek's cost |
| `orbit_model_credit` | one per person: the amount, its currency, when it was accepted and when it ends |
| `billing_entry` | gains the kind `MODEL` |
| `billing_account` | gains: paying for models on or off, the monthly limit, continuing on Orbit models on or off |

`orbit_model_usage` must outlive its session: deleting a session must not erase what it cost before it was charged. The
session's own `usage` and `cost_usd` are written too, as the other gateways do.

## 7. Where work may use it

| Who chooses | Orbit models |
| --- | --- |
| A person picks it for a session, task or schedule | yes, within the limit |
| The SubAgent router, in a session already on Orbit models | yes |
| The SubAgent router, in any other session | no, unless "continue on Orbit models" is on |
| Failover after a quota or capacity error | no, unless that is on |
| A Cloud runner with no other model | counts as ready once the person has accepted the card |

**When money runs out in the middle:** a conversation's turn ends with the reason. A task is held, not failed, and
continues when money is added, the limit is raised, or a new period starts.

**As built, for the free credit.** The gateway refuses with a code (`ORBIT_MODELS_FREE_REFUSALS`). OpenCode passes on the
sentence and drops the code, so the server reads it back (`runner-api/orbit-models-stop.ts`) and records it as the `failureCode`
of the turn and the session and as `code` on the error event. Nothing is sent again. A task's run stopped this way leaves the task
open with an `accountHold` of kind `ORBIT_MODELS_STOPPED`, which carries the code and the reason
(`tasks/orbit-models-hold.ts`); starting it answers 409 with the reason. The hold is asked of the run that would start, so it
lifts when the person connects a model of their own, on the next UTC day after the daily limit, or five minutes after a run
was stopped because the rest was held. A task that has never run carries the same hold when its first run would be refused,
the rest being held for other requests included, so its page says why before anybody starts it. The router reads Orbit models
only for work that already runs on them, or that may continue on them.

**As built, with paying on.** A hold for the free credit (used up, ended, held or never accepted) lifts as soon as the balance
can pay. One that the balance or the monthly limit caused lifts when money is added, when an owner raises the limit or turns
paying on, and, for the limit, when a new period starts.

**As built, "continue on Orbit models".** It counts only while the balance pays, and only after a quota or capacity error:

- **A SubAgent that fails** on a usage limit or on a model at capacity goes on to Orbit models when no other candidate is left. A
  sign-in to fix, any other error, a SubAgent whose model was named by the call or its definition, and a resumed one never do.
- **A SubAgent that cannot start** because the account's quota is spent starts there. The router stops offering an account at
  90%, so that is where this begins.
- **A task's new run** starts there when every account of the provider it would use is at 100%, or was last refused for its
  quota or capacity. A task that pins its engine, provider or model does not. The run after it goes back to the person's own
  account once that has room.
- **A conversation does not move** by itself; it waits for the reset, as before. A person may continue it on another engine
  (`docs/limit-engine-switch-design.md`), but never on Orbit models: the clients do not list them there and the server refuses
  them. A conversation that Orbit models stopped shows their own card, with no such list; once moved to an engine of the
  person's own, its token no longer opens the gateway.
- The gateway serves a session that is not on Orbit models only while such a SubAgent of it runs. Turning "continue" off refuses
  its next request.

## 8. Before opening it

1. DeepSeek confirms this use in writing.
2. A lawyer answers: may the prepaid balance pay for models under Singapore law (Orbit sells the model use itself, and
   the balance never pays another seller); what offering a model to people in China requires, such as registration; and
   what the privacy notice must say, DeepSeek being the one that processes the content.
3. The question to Stripe about a prepaid balance (balance design §7) names AI models as well as cloud compute.
4. The terms say that output is generated by AI, which DeepSeek requires, and what is not allowed.
5. The homepage changes, in both languages:
   - "Orbit never meters tokens or proxies your logins" becomes true only of a person's **own** logins and keys;
   - "Zero markup on AI" becomes "Zero markup on your own AI";
   - Orbit models and their prices are added.

Before the free credit opens: 1, 2, 4 and 5. Before anyone pays: all of them.

## 9. Order of work

Paying is part of this work, not an option for later. It waits only for the ledger and for payments.

The project "Cloud billing" builds steps 1 to 3 of the balance design. Steps 1 and 2 here do not need it. Step 3 starts once
it is on main. Step 4 needs real payments, which no project covers yet.

1. **Probe** (no product change). OpenCode through a pass-through to DeepSeek.
   *Settles:* what usage an interrupted stream reports; which moment decides DeepSeek's peak price; how far the input estimate
   is off, on real sessions; which status stops the engine from retrying when money runs out. *Answered* in
   §11, except the moment, which has an assumption.
2. **Gateway, usage and free credit.** Behind the switch, web first, then macOS, iOS and Android.
   *Checks:* the key appears in no runner environment, log or answer; 20 requests at once on the last cent hold no more
   than there is; an unknown model name is refused; each row of the table in §5.3; the server's daily limit; an account
   with its own model is not offered the card.
3. **Paying from the balance.** Needs steps 1 and 3 of the balance design (the switch and the ledger). It can be built and
   tested with amounts granted by an administrator, before any real payment.
   *Checks,* in dollars and yuan: daily entries equal the usage rows to the last unit; compute and models together cannot
   overspend; the money kept for a renewal is untouched; credit running out does not start using the balance; the limit
   holds with many requests at once; a deleted session is still charged.
4. **Real top-ups for it,** Free included. Needs step 4 of the balance design.
5. **V4 Pro, Claude Code, and a limit for each member of a team.**

**What to watch after step 2:** how many people without a model get a first answer; how many come back within 7 days; cost
per person; and, when the credit ends, how many choose to pay, connect their own, or leave. These set the size of the credit.
They do not decide whether paying is built. After step 4, watch the share of use at peak hours, which sets the loss.

## 10. Decisions and questions

**Decided by the owner, 2026-12-30:**

- Orbit offers official models, with a free credit first.
- The balance may pay for them. This replaces the rule that it never pays for AI tokens.
- People's own sign-ins and keys stay unmetered and without markup.
- Paying from the balance is in scope.
- No fee, and no peak price: one price at all hours (§4). Read as DeepSeek's off-peak price.
- The free credit is $0.50 or ¥3.50 a person, and at most $50 a day for the server.
- Free accounts can add money (originally for models only; superseded by the 2027-01-01 decision below, §6.3).
- OpenCode is the first engine (§5.4).

- The free use is shown as money (board 01, A1).
- Add money opens a dialog over the conversation, and it turns paying on (board 01, B1; board 02, B1).
- Cloud time and models have a limit each (board 02, A1).
- The largest monthly limit an account may set is $100 or ¥700.

**Decided by the owner, 2026-12-31:** the yuan prices are DeepSeek's own off-peak yuan prices, one price at all hours and no fee
(§4). What DeepSeek charged is stored at its own price, twice as much at peak hours.

**Decided by the owner, 2027-01-01:** a Free account's balance also pays for cloud compute beyond its 10 included
core-hours a month, at the account's own price for an extra core-hour, sharing the same balance as Orbit models
([account-balance-design.md §3.2, §11](account-balance-design.md#32-free-with-a-balance)). This supersedes the 2026-12-30
limit of Free balances to models only; the one-time free model credit (§6.1) still never opens a `FREE` period or pays for
core-hours.

**Open:** nothing about prices. V4 Pro has no yuan price here yet, and is not offered yet.

## 11. What the probe measured

2026-12-30, 01:47 to 06:05 UTC. OpenCode 2.7.0, the package the Cloud image pins, ran against a throwaway pass-through to
`https://api.deepseek.com/anthropic` with the model `deepseek-flash`. Only counts were kept. What DeepSeek billed was read from
the account's balance, which moves in steps of ¥0.01; other use of the account made small charges at times, so the
billed figures are good to about ¥0.04. Two passes are left out: one read the balance before the charges had arrived, and
during the other the account's other use was larger than the test.

### 11.1 What an interrupted stream reports, and what is billed

`message_start` already carries the final input count, split into cached and not: it equalled the last `message_delta` in 106
of 106 complete requests. Its output count is always 0. The final usage never arrives on a stream that was cut.

At peak prices, with about 70,000 input tokens that were not cached, unless the row says otherwise:

| Stopped | Requests | In full it would cost | DeepSeek billed |
| --- | --- | --- | --- |
| Not stopped (control) | 3 | ¥0.42 | ¥0.42 |
| 30 ms after sending, before any answer | 4 | ¥0.56 | ¥0.42 |
| 300 ms after sending, before any answer | 3, then 4 | ¥0.42, ¥0.56 | ¥0.29, ¥0.43 |
| At `message_start` | 3, then 4, then 4 | ¥0.42, ¥0.56, ¥0.56 | at most ¥0.01, ¥0.02, ¥0.10 |
| After 800 characters of output | 4 | ¥0.57 for the input and what was received | ¥0.60 |
| After 800 characters, short input | 30 | ¥0.06 for what was received | ¥0.10 |
| After 8,000 characters, short input | 12 | ¥0.10 for what was received | ¥0.11 |

- **Once output has begun, the whole input is billed, and the output up to about where it was cut.** Generation stops; it
  does not run on to `max_tokens`.
- **A request cut before `message_start` is usually billed in full**, about three in four, though it reported nothing.
- **A request cut at `message_start` was not billed**, in 11 of 11. This is observed, not documented, so it may change. The
  gateway therefore waits for `message_start`, which came 0.1 to 0.9 seconds after sending, before it closes a request
  nobody wants any more. The daily comparison would show a change.
- **One `content_block_delta` is one output token:** 25,022 of each over four long answers, and the same with thinking.
  Chinese text with emoji had 583 for 600 tokens.
- OpenCode closes its connection within 60 ms of being stopped.
- When a stream breaks in the middle, OpenCode sends the request again, 7 times in 50 seconds, so each try can be
  billed.

### 11.2 Which moment decides the peak price

**Not settled.** DeepSeek's [price page](https://api-docs.deepseek.com/quick_start/pricing) gives the hours and does not say
which moment counts, so it was measured across two price changes.

| Boundary | Answers that crossed it | At the price when sent | At the price when ended | What the balance showed |
| --- | --- | --- | --- | --- |
| 04:00 UTC, peak to off-peak | 1 of 8; the others stopped early | ¥0.13 | ¥0.06 | too small to tell from other use |
| 06:00 UTC, off-peak to peak | 12 of 14, 12,000 tokens each | ¥0.58 | ¥1.15 | ¥2.26 in the two minutes they were due |

The second leans towards the price when the request **ends**, but other use of the account was at least ¥1.06 in those two
minutes, more than the ¥0.57 between the two answers. It is not proof.

**The assumption to use: a usage row records DeepSeek's cost at the peak price when the request was sent or ended in peak
hours.** The surprise can then only be a smaller bill. It touches only requests that cross one of the four changes a working
day, and never what a person pays (§4). The gateway stores both times (`sent_at` and `ended_at`), and because DeepSeek's
API exposes only `GET /user/balance` (no daily usage or spend endpoint), **Admin → Orbit models** shows each UTC day's
recorded charges and DeepSeek costs for manual review against DeepSeek's console on a dedicated account.

### 11.3 How far the input estimate is off

106 requests from 18 OpenCode runs on a copy of this repository: reading and editing code, long documents in English and
Chinese, running commands, and 10 requests with one to three images. Input was 485 to 97,747 tokens.

| Estimate | Reported ÷ estimate: median | 99% are below | Highest |
| --- | --- | --- | --- |
| `estimateInputTokens`: characters ÷ 4 | 1.02 | 1.51 | 1.65 |
| Characters ÷ 4, images as 1,024 | 1.02 | 1.51 | 1.65 |
| UTF-8 bytes ÷ 4, images as 1,024 | 1.02 | 1.14 | 1.65 |

- **`estimateInputTokens` needs a margin of 1.51 for 99%,** because Chinese text has more tokens for each character. It also
  counts an image's base64 as text, which made requests with images 8 to 24 times too high: one 1370×1146 screenshot
  would hold about 44,000 tokens for at most 1,024.
- **DeepSeek counts at most 1,024 tokens for an image**, whatever its size
  ([Vision](https://api-docs.deepseek.com/guides/vision)).
- **Use bytes ÷ 3 plus 1,024 an image.** It covered 105 of 106. The one it missed held a printed file of random ids and hashes.
- **The worst text** is random base64, at 0.70 tokens a byte against the 0.33 held. Random ids are 0.62, hexadecimal 0.57,
  emoji 0.50, JSON 0.40 and Chinese 0.27. Holding for the worst would double every hold.
- Requests of one run resemble each other, so 99% is a guide, not a guarantee. The gateway should record estimate and
  reported input for each request, and the divisor should be looked at again after step 2.

### 11.4 What ends a turn, and what a 429 does

| The gateway answers | OpenCode |
| --- | --- |
| **402 `billing_error`** | **one request, then the turn ends with our message, marked `provider.quota`** |
| 400 `invalid_request_error`, 401 `authentication_error`, 403 `permission_error` | one request, then the turn ends |
| 429 `rate_limit_error` | 11 requests over 80 to 87 seconds, 2 to 12 seconds apart, then the turn fails |
| 429 with `retry-after: 5` | the same, never sooner than 5 seconds |
| 429 with `retry-after: 3600` | waits the whole hour, and the turn looks stuck |
| 429 with `billing_error`, or with `x-should-retry: false` | one request, then the turn ends |
| 500 `api_error`, 503 or 529 `overloaded_error` | 11 requests, as for 429 |
| 200, then an `error` event with `billing_error` | one request, then the turn ends |
| 200, then an `error` event with `overloaded_error` | 11 requests |

The body is Anthropic's: `{"type":"error","error":{"type":"billing_error","message":"…"}}`. The message is shown to the person
as it is, so it is the place to say "Your free use is finished". The title request is sent once and never retried.

**`max_tokens` limits the output.** DeepSeek's documents say it may be raised for some OpenCode requests in thinking mode. It
was not: with 300, each of 6 such requests stopped at exactly 300. If that changes, the output a hold covers is no longer
the most a request can cost, so the gateway logs any answer longer than its `max_tokens`.

### 11.5 What OpenCode sends

**Path:** `POST /v1/messages`, always streamed. No `count_tokens`, no list of models, in 106 requests.

**Top-level fields:** `model`, `system`, `messages`, `tools` (not on the title request), `stream`, `max_tokens` (32,000). With
a thinking budget in its configuration it also sends `thinking` (`type`, `budget_tokens`). It sent no `metadata`,
`temperature`, `tool_choice` or `output_config`. Without `thinking`, DeepSeek thinks by default.

**Inside them:**

- `system[]`: `text` blocks.
- `tools[]`: `name`, `description`, `input_schema`; no `type`, so no server tools.
- `messages[]`: `role` and `content[]`, with the blocks `text`; `thinking` (`thinking`, `signature`); `tool_use` (`id`, `name`,
  `input`); `tool_result` (`tool_use_id`, `content[]` of `text` and `image`); and `image` (`source`: `type` `base64`,
  `media_type`, `data`).
- `cache_control` (`type: ephemeral`) on system, tool, text and tool-result blocks; DeepSeek ignores it.

**Headers:** `x-api-key`, `anthropic-version`, `anthropic-beta` (`interleaved-thinking-2025-05-14`), `user-agent`, `b3`,
`traceparent`, `x-session-affinity`, `x-session-id`, and `x-opencode-client`, `-project`, `-session` and `-session-id`. The
gateway sends none of the last eight on: they name a person's session and project to DeepSeek and are not needed.
