# Orbit models: design

Status: draft, revision 1 (2026-12-30), for the owner's review. Nothing here is built. §10 lists what is decided and
what is open.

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

**First message, with no model connected.** A card in the conversation, web first:

> **Start with Orbit's model**
> DeepSeek V4.1 Flash, with $0.50 of free use. Your messages, and the code the agent reads, go through Orbit to DeepSeek.
> **Use it** · **Connect your own**

**Use it** records the acceptance, grants the credit and sends the message. The session's model reads "DeepSeek V4.1
Flash · Orbit".

**Free credit used up.** The turn ends with "Your free credit is used up.", and **Add money** and **Connect your own**.

**Paying.** Settings → Billing has a section "Orbit models":

- **Pay from the balance:** off until an owner turns it on.
- **Monthly limit:** required when it is turned on; $20 or ¥100 is filled in.
- **When my own quota runs out, continue on Orbit models:** off.
- **This period:** "$3.42 of $20.00", with the use of each model and session below it.

**The model picker** shows Orbit models in a group of their own, with the current price. They are listed after the
person's own.

**Someone who connects their own model later** starts new sessions on it, not on the free credit. Once an owner has turned on
paying, Orbit models are an ordinary choice and the last one used is remembered as today.

## 4. Models and prices

**First: DeepSeek V4.1 Flash. Then V4 Pro**, only for accounts that pay.

DeepSeek's prices, read on 2026-12-30, and Orbit's at a 10% fee, in US dollars per million tokens:

| | DeepSeek off-peak | DeepSeek peak | Orbit off-peak | Orbit peak |
| --- | --- | --- | --- | --- |
| Flash, input from cache | 0.003 | 0.006 | 0.0033 | 0.0066 |
| Flash, other input | 0.15 | 0.30 | 0.165 | 0.33 |
| Flash, output | 0.60 | 1.20 | 0.66 | 1.32 |
| Pro, input from cache | 0.022 | 0.044 | 0.0242 | 0.0484 |
| Pro, other input | 0.66 | 1.32 | 0.726 | 1.452 |
| Pro, output | 1.98 | 3.96 | 2.178 | 4.356 |

Peak is 01:00–04:00 and 06:00–10:00 UTC, Monday to Friday, except Chinese public holidays. That is 9:00–12:00 and
14:00–18:00 in China, so many people there will mostly pay the peak price. The picker says which price applies now.

**Example, not a measurement.** A session with 5 million input tokens, 90% of them from cache, and 50,000 output tokens
on Flash costs DeepSeek's price of $0.12 off-peak or $0.24 at peak, and Orbit's of $0.13 or $0.26. The free $0.50 is about 2
to 4 such sessions, counted at Orbit's price.

- **A price list per currency**, as for compute (balance design §3.1). The yuan list is set separately
  and is not proposed yet.
- **Every usage row stores the price it was charged at.** A price is never worked out again later.
- **Price changes.** Orbit gives 30 days' notice of a higher fee. When DeepSeek changes its price, Orbit's follows, with
  whatever notice DeepSeek gives; the page says so.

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

### 5.2 The gateway

`/api/gw/models` reuses the relay, token and error code of `/api/gw/anthropic`. It passes Anthropic Messages through, so
it needs no translation.

- **Only `POST /v1/messages`** goes upstream. `count_tokens` is answered by Orbit's own estimate.
- **The model must be exactly one on Orbit's list.** DeepSeek serves any `claude-opus*` name as V4 Pro at Pro's price, so
  an unknown name is refused, never forwarded.
- **`max_tokens` is capped** at 32,000.
- **`metadata.user_id` is a random id per account.** DeepSeek keeps each id's cache separate, which stops one account's
  prompts being served from another's cache. DeepSeek asks for no personal information there.
- **Server-side web search and the Files API are removed** in the first version: their cost is not covered by the hold.
- **Prompts and answers are never logged or stored by the gateway.** The transcript keeps what it keeps today.

### 5.3 Hold, then settle

An agent can send many requests at once, so checking the balance alone is not enough.

1. **Hold**, under the account's billing lock: the estimated input at the full input price, plus `max_tokens` of output.
   If less than that is available, `max_tokens` is lowered to what fits; below 4,000 the request is refused.
2. **Relay** the stream without buffering it.
3. **Settle** with the usage in the final `message_delta`, and release the hold. One request settles once.

| What happens | Charged |
| --- | --- |
| DeepSeek refuses or fails before any output | nothing |
| The answer is complete | the usage DeepSeek reports |
| The person interrupts, or the runner disconnects | DeepSeek's request is stopped; input as reported at the start, plus an estimate of the output already sent |
| The server crashes | nothing; the hold expires after 15 minutes and is logged |
| The input estimate was too low | actual usage; the balance can go slightly below zero |

A daily job compares the total with DeepSeek's own usage and tells an administrator when they differ by more than 2%.

### 5.4 Engine

**OpenCode first**, talking to DeepSeek's Anthropic endpoint through the gateway. It is in the Cloud image and already
runs the free trial. Claude Code also works on DeepSeek keys today, but offering it as the standard way to use a model
Orbit sells needs a reading of Anthropic's terms first, so it comes later.

### 5.5 Capacity

DeepSeek allows an account 2,500 requests at once on Flash and 500 on Pro. Orbit allows an account 4 at once on the
free credit and 16 when it pays, and asks DeepSeek for a higher limit when total use passes half. A 429 from DeepSeek is
passed on as one, and the engine tries again.

## 6. The money

### 6.1 Free credit

- **$0.50 or ¥3.50, once for each person**, on their personal account. A team gets none.
- It is a `GRANT` marked **models only**: it cannot pay for compute or a plan, and is never refunded.
- It lasts 30 days.
- **A limit for the whole server each day**, $50 to begin with. When it is reached, free use waits until the next UTC day
  and says so. This is the most Orbit can lose in a day if somebody makes many accounts.

### 6.2 Balance

Free credit is used first, then the balance if an owner turned that on.

- **Available for models** = the balance, minus compute not charged yet, model usage not charged yet, open holds, and
  what is kept for the next renewal; and never more than what is left of the monthly limit.
- **Compute sees the same holds**, so the two cannot spend the same money.
- **Entries.** Usage is one row per request; the balance gets one `MODEL` entry a day per account, written by the job that
  charges compute, and under the same rules: once per day, through a moment, and before a refund or a closure.
- **Refunds.** Model usage counts as use of a top-up, in order, like any charge.
- **The monthly limit is separate from the compute cap.** It follows the billing period, or the calendar month on Free.

### 6.3 Free accounts can add money

The balance design let only Pro and Team add money, because Free has no extra compute. The people who need Orbit models
most are on Free, so **Free can add money too, and it pays for models only**. Extra compute still needs Pro. The page says
this before payment.

### 6.4 Records

| Table | Holds |
| --- | --- |
| `orbit_model_token` | §5.1 |
| `orbit_model_usage` | one per request: account, person, session, model, state (`HELD`, `SETTLED`, `RELEASED`), tokens, the price used, amount held and amount charged |
| `billing_entry` | gains the kind `MODEL`, and a models-only mark on `GRANT` |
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

1. **Probe** (no product change). OpenCode through a pass-through to DeepSeek.
   *Settles:* what usage an interrupted stream reports; which moment decides peak or off-peak; how far the input estimate
   is off, on real sessions; which status stops the engine from retrying when money runs out.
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
per person; and, when the credit ends, how many choose to pay, connect their own, or leave. These set the credit and the
fee. They do not decide whether paying is built.

## 10. Decisions and questions

**Decided by the owner, 2026-12-30:**

- Orbit offers official models, with a free credit first.
- The balance may pay for them. This replaces the rule that it never pays for AI tokens.
- People's own sign-ins and keys stay unmetered and without markup.
- Paying from the balance is in scope.

**Open,** with a recommendation for each:

| | Question | Recommended |
| --- | --- | --- |
| Q1 | The fee | 10% on DeepSeek's price, shown on the pricing page. Check it against real payment costs before step 4 |
| Q2 | The free credit | $0.50 or ¥3.50 a person, at most $50 a day for the server |
| Q3 | May Free accounts add money? | Yes, for models only (§6.3) |
| Q4 | Peak and off-peak prices | Pass both on. One flat price would overcharge at night or lose money by day |
| Q5 | The first engine | OpenCode (§5.4) |
