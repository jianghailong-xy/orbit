# Account balance: design

Status: draft, revision 5 (2026-12-27), for the owner's review. Nothing here is built. Revision 1 was reviewed by Claude
Fable 5.2 and Gemini 4 Carbon against the code; §10 says what each finding changed. Revision 3 records the owner's
decision to bill in the user's local currency (§3.1). Revision 4 records two more: a prepaid balance, and US dollars and
Chinese yuan first; it adds what the payment providers allow (§7). Revision 5 records that the company will be in
Singapore and that a plan can be paid from the balance (§6.7). The reviewers have not seen revisions 3 to 5.

An account can add money to Orbit in advance, and cloud compute beyond its plan draws it down. **Each account has one
billing currency, and its prices, extra usage, cap, balance and bills are all in it.** There is no credit unit. Amounts
in this document are in US dollars, the base price list, unless they say otherwise.

It is not the balance behind a provider's API key, which Orbit already shows for DeepSeek
(`src/apiserver/src/providers/deepseek-balance.ts`).

§3 to §5 count, charge and limit usage. §6 is the prepaid balance, and §7 how money reaches it.

## 1. Where Orbit stands today

"The team branch" is `project/implement-team-accounts-35IN1V6e`, read at `f8e03e4bd6`. It has not landed, and this
design builds on it.

- **Published prices** (`src/web/src/pages/HomePage.tsx`, `#pricing`):

  | Plan | Price | Sandbox core-hours a month | Beyond that |
  | --- | --- | --- | --- |
  | Free | $0 | 10 | cloud pauses |
  | Pro | $15 a month, $1 the first | 100 | $0.04 per core-hour |
  | Team | $20 a seat a month | 200 a seat, pooled | $0.04 per core-hour |

  Extra usage is off until a monthly spend cap is set. Orbit never meters AI tokens.
- **Usage is recorded.** `managed_sandbox_run` and `managed_service_run` hold each run's millicores, start and end.
- **The team branch has** `Account.plan`, `seats` and `spendCapCents`, and holds a team's new sandbox in the queue
  when its hours are used up (`sandboxAllowanceHold`, `managed-runners/managed-sandbox-capacity.ts`).
- **Gaps on the team branch:**
  - Free and Pro have no core-hour limit, and nothing puts an account on Pro.
  - The limit is checked when a sandbox starts, never while it runs. One 16-core sandbox can go on for 8 hours: 128
    core-hours, $5.12.
  - Hosted services do not count towards the limit.
  - An owner sets their own seats and spend cap without paying.
  - An agent whose sandbox is held is told that the cloud has no room.
- **There is no payment code.**

## 2. Rules

1. An account sees one currency everywhere. Included usage is shown in core-hours, extra usage in money with its hours
   beside it: "$1.20 extra (30 core-hours)", or "¥9.00 extra (30 core-hours)".
2. The balance pays for compute beyond the plan and, for people without a card, for the plan (§6.7). It never pays for AI
   tokens, anything sold by someone else, or another account (§7).
3. Money belongs to the account, personal or team, never to a member.
4. Nothing is charged that a person did not turn on, by topping up or by setting a cap.
5. An agent can see the limits and why it is held. It can never top up, raise a cap or ask for a refund.
6. A self-hosted server has no billing.

## 3. Counting usage

**Units.** Amounts are whole millionths of the account's currency in `BIGINT` columns (a 32-bit integer overflows at
$2,147), always stored with the currency's code. A cost is worked out in whole numbers from the period's total extra
millicore-milliseconds and the price per core-hour, and rounded down once, so rounding does not add up. What is actually
paid is in the currency's smallest unit, rounded down: a cent or a fen.

**What counts.** Sandbox runs and, once Q3 is settled, hosted service runs, across every deployment. One function
answers it for the limit, the charge and the pages, so the three cannot disagree.

**Billing period.** The hours belong to a period:

- Pro and Team: the subscription's own period, for example Jan 14 to Feb 14, as the payment provider reports it.
- Free: the UTC calendar month.

This replaces the calendar month the team branch uses. With calendar months, someone could subscribe on Jan 31 for $1,
use 100 core-hours that day and another 100 on Feb 1.

**The period's terms are stored**, in one row per account and period: plan, seats, included hours, currency and
price. Today the allowance is worked out from current seats, so removing a member can turn hours that were covered into
a charge.

- A price change, fewer seats or a lower plan apply from the next period.
- More seats apply at once, with hours in proportion to what is left of the period. One seat added with 10 of 30 days
  left adds 66.7 core-hours, not 200.
- Moving from Free to Pro starts a new period with the full 100.

### 3.1 Currency

**Orbit sets the prices of each currency it sells in.** They are fixed amounts in a price list, not a daily conversion,
so the price a person sees is the price they pay. For example, at about ¥7.2 to the dollar (example rate and prices):

| | US dollar | Chinese yuan |
| --- | --- | --- |
| Pro, a month | $15 | ¥108 |
| Team, a seat a month | $20 | ¥144 |
| Extra core-hour | $0.04 | ¥0.30 |
| 30 extra core-hours | $1.20 | ¥9.00 |
| Pro with 30 extra core-hours | $16.20 | ¥117.00 |

- **Choosing it.** Checkout suggests the currency of the billing country, and the owner confirms it before the first
  payment. It is not guessed from the app's language.
- **The first two are US dollars and Chinese yuan.** Everyone else is billed in US dollars. The payment provider or the
  person's bank may still convert the payment.
- **Changing it** is possible from the start of a new period, once the balance is used or refunded. Nothing is converted
  inside an account, and its cap is set again.
- **Changing a price list.** An administrator does it, and is reminded when a price is more than 10% away from the
  dollar price at the current rate. Existing accounts get the new price from their next period, after 30 days' notice.
- **Exchange-rate risk is Orbit's** between two price changes.
- **Totals across accounts** are never added over currencies. Income in dollars comes from the provider's payouts.
- **Tax** is added at checkout or on the bill in the same currency. A bill in a local currency is not by itself a valid
  local tax invoice, such as a Chinese fapiao; that is a separate question for each country.

## 4. Charging

A job posts one charge per account, period and **UTC day of use**, after that day has closed:

```
charge for day D = cost of the period's extra usage through the end of D
                 − everything already charged for that period
```

- It runs an hour after midnight UTC and goes through every day not yet posted, oldest first. A day missed in an outage
  is posted later, not lost.
- `(account, period, day)` is unique, so running it twice charges once.
- **A charge can be negative.** A sandbox that crashed can have its end recorded late and dated back
  (`sandbox-lifecycle.ts`, `podEndedAt`). The next day's charge corrects it.
- 72 hours after a period ends, one last row corrects anything still off, and the period is closed.
- Before a refund, a plan change or an account closure, usage is charged up to that moment. Deleting an account deletes
  its run rows, so this must come first.

Example, a Pro account billed in US dollars, with 100 core-hours included:

| Day | Used that day | Used so far | Extra so far | Cost so far | Charged that day |
| --- | --- | --- | --- | --- | --- |
| 1 | 90 | 90 | 0 | $0.00 | $0.00 |
| 2 | 40 | 130 | 30 | $1.20 | $1.20 |
| 3 | 20 | 150 | 50 | $2.00 | $0.80 |
| 4 | 5, and day 3 is corrected down by 10 | 145 | 45 | $1.80 | −$0.20 |

## 5. Limits

**What is left** at any moment = included hours left, plus the extra hours that can be paid for at the
account's price. It is calculated from the run rows, so it includes usage that has not been charged yet.

**Starting.** A create, a wake or an extension passes only if what is left covers 10 minutes of everything the account
has running or starting, with the new one counted. Sandboxes that are still starting must count: their run row is
written only when they are ready, so today many could start at once on the last cent.

**Running together.** Free: 2 cores in all. Pro: 32 cores in all. Team: 2 sandboxes a seat, as the team branch has it.
These bound how far an account can overshoot. 32 cores cost $1.28 an hour, so one missed minute is about 2 cents.

**Held, not refused.** What does not pass waits in the existing queue, with its reason: included hours used, balance
empty, cap reached, member's cap, or too many running. The agent is told that reason and what the owner can do. A held
request:

- is checked before an old sandbox is recycled to make room for it;
- does not count in other accounts' queue positions;
- is looked at again on a top-up, a raised cap, more seats or a new period.

**While running.** The 60-second sweep compares what is left with the current rate:

- **30 minutes left or less:** the owners and the session are told once.
- **Nothing left:** running sandboxes stop with their own stop reason. Linux sandboxes keep their files. **Windows,
  Android and macOS sandboxes lose theirs**, and the warning says so.

**Hosted services** stop on the same rule and keep their files. Because they run for weeks, their owner is also told
when the hours are forecast to run out within 3 days. They start again by themselves once there are hours.

The homepage says that at the limit "new cloud runs wait for you". Stopping running ones is new, so that text changes
before this is switched on (§8).

## 6. The prepaid balance

### 6.1 Records

| Table | Holds |
| --- | --- |
| `billing_account` | one per account; its currency; the payment provider's customer id; a link to the account that is cleared when the account is erased |
| `billing_entry` | append-only: kind, amount in millionths of the currency, and what caused it |
| `billing_order` | one per checkout: the amount bought, its state, and the tax and total actually paid |

The balance is the sum of an account's entries. No total is stored, so none can drift.

| Entry | Sign | Written when |
| --- | --- | --- |
| `TOP_UP` | + | the provider confirms a payment |
| `GRANT` | + | an administrator gives a free amount |
| `CHARGE` | − (+ for a correction) | §4 |
| `PLAN` | − | a plan, or a seat added to it, is paid from the balance (§6.7) |
| `REFUND` | − | a refund is started |
| `DISPUTE` | − | a cardholder disputes a payment |
| `ADJUSTMENT` | ± | a refund failed, a dispute was won, or an administrator corrects something, with a reason |

**Available** = the balance minus extra usage not charged yet. Screens and limits use this figure, never the bare sum.

### 6.2 Topping up

1. An owner picks an amount from their currency's price list on the web: $10, $25 or $50, or for example ¥70, ¥180 or
   ¥360. Orbit saves an order with that amount and currency.
2. The provider's hosted page charges that amount in that currency, adds tax and takes the payment. Any conversion the
   provider offers on its page is switched off, so the currency cannot change there.
3. The provider's **signed webhook** reports it. Orbit checks the order, the currency, the price before tax and that it
   was paid, then writes one `TOP_UP` for the order's amount. The browser coming back proves nothing.
4. The payment id is unique, so a repeated webhook adds nothing. A payment that matches no order alerts an
   administrator; it is never dropped silently.

**Currency.** The balance is in the account's currency, so paying ¥70 gives ¥70.00, and exchange rates never move it.
The order also records the tax and the total, in the currency's smallest unit. Tax is never balance.

**Topping up is permission to spend.** The spend cap becomes optional: with none, an account can use its balance and no
more; with one, it stops at the cap first. On the team branch no cap means no extra usage, so that rule changes with
this part.

The Mac, iPhone, iPad and Android apps show the balance. Whether the phone apps may link to the top-up page depends on
the app stores' rules, to be checked before they do.

### 6.3 Refunds and disputes

- **An owner can refund** a top-up of the last 14 days if none of it has been used. It goes back in full, tax included,
  to the payment method it came from, in the same currency. Orbit works out no part amounts.
- Free amounts are used first, then the oldest top-up. So the newest top-up is untouched while the paid money left is at
  least its amount.
- **Any other refund** is made by an administrator with the provider, and its webhook writes the entry.
- The `REFUND` entry is written **before** the provider is asked, under the account's lock, so two requests cannot
  refund the same money. If the provider refuses, an `ADJUSTMENT` puts it back.
- **A dispute** takes its amount off at once. While one is open, or the balance is below zero, the account keeps its
  included hours but gets no extra usage and no refund.

### 6.4 Leaving

- **Pro ends:** Free has no extra usage, so the balance stays, unused. It can be refunded or used after returning to
  Pro.
- **The account is closed:** its sandboxes and services stop, usage is charged to that moment, and the owner is offered
  a refund of the paid money left. Then the account is closed.
- **The account is erased:** payment records stay, without the account's id, name or email. The erasure tests require
  that no other row names the erased account, so `billing_account` clears its link. How long the records must be kept,
  and whether the provider's customer id may stay, needs a lawyer's answer.
- **A team is deleted:** the same steps. The team branch cannot delete a team yet.

### 6.5 Who can do what

| | Owner | Admin, member | Viewer | Agent |
| --- | --- | --- | --- | --- |
| See hours left and why something is held | yes | yes | yes | yes |
| See the balance and the entries | yes | no | no | no |
| Top up, set the cap, refund | yes | no | no | no |

A team can have several owners. Warnings go to all of them, and every action records who did it in the team's audit log.

### 6.6 What people see

Settings → Billing, on the web first. A design board comes before any client work.

- **This period:** "62 of 100 core-hours used. Jan 14 to Feb 14."
- **Extra usage:** "$1.20 extra (30 core-hours)", with the cap when there is one.
- **Balance:** "$8.80 available", with **Add money**.
- **Plan paid from the balance:** "Pro renews on Feb 14 for ¥108.00. You have ¥95.00: add ¥13.00 to keep it."
- **History:** top-ups, daily charges, plan payments and refunds, each with its date and amount.

The Sandboxes page keeps its charts in the reader's time zone, but its allowance figure comes from the billing period,
so it always matches Billing.

### 6.7 Paying for a plan

- **With a card**, the provider's subscription renews the plan and the balance is not touched.
- **Without a card**, the owner chooses to pay from the balance. This is needed because Alipay and WeChat Pay cannot
  renew a subscription on Stripe (§7).

From the balance:

1. **Starting.** When the available balance covers the price, a `PLAN` entry takes it and the first period starts in the
   same transaction. The first-month price applies once per account, as with a card.
2. **Renewing.** When the period ends, its extra usage is charged first (§4). If what is available then covers the price
   in the account's price list, a `PLAN` entry takes it and the next period starts. A period is renewed once, by a
   unique key, so a repeat cannot charge twice.
3. **Too little money.** Nothing is taken in part. A personal account goes to Free and keeps its balance. A team stops
   starting cloud work until the plan is paid. Topping up and choosing the plan again starts a new period.
4. **Warnings.** Owners are told 7 days and 1 day before, with the amount missing after the extra usage so far.
5. **Seats added** during a period are paid at once, in the same proportion as their hours (§3): one seat at ¥144 with 10
   of 30 days left costs ¥48.00.
6. **Changing** between card and balance, or cancelling, takes effect at the next period.

**Extra usage can spend money meant for the plan.** The balance is one amount with no part set aside, so the page shows
the renewal next to it. An owner who wants to keep the plan safe sets a spend cap.

Example in yuan, for Pro at ¥108:

| Event | Entry | Balance |
| --- | --- | --- |
| Adds money | `TOP_UP` +¥180.00 | ¥180.00 |
| Starts Pro, not at the first-month price | `PLAN` −¥108.00 | ¥72.00 |
| Uses 30 extra core-hours | `CHARGE` −¥9.00 | ¥63.00 |
| 7 days before renewal: told that ¥45.00 is missing | | ¥63.00 |
| Adds money | `TOP_UP` +¥70.00 | ¥133.00 |
| Renews | `PLAN` −¥108.00 | ¥25.00 |

## 7. Payment methods and provider

Read from the providers' own pages on 2026-12-27. Their terms change, so check again before building.

| | Stripe | Paddle (sells on Orbit's behalf and handles sales tax) |
| --- | --- | --- |
| A prepaid balance | "Seller-maintained stored value or credits may be subject to limits" | **not allowed**: "stored value, including but not limited to store credit" |
| Alipay in yuan, one payment | yes | yes, after approval |
| Alipay, renewing | private preview, by invitation | yes, up to ¥1,600 a renewal |
| WeChat Pay in yuan, one payment | yes, for sales to consumers only; paying in a phone's browser is a private preview | yes, on a computer only |
| WeChat Pay, renewing | private preview | no |

Sources: Stripe [Alipay](https://docs.stripe.com/payments/alipay),
[WeChat Pay](https://docs.stripe.com/payments/wechat-pay) and
[restricted businesses](https://stripe.com/legal/restricted-businesses); Paddle
[Alipay](https://developer.paddle.com/concepts/payment-methods/alipay),
[WeChat Pay](https://developer.paddle.com/concepts/payment-methods/wechat-pay) and
[what cannot be sold](https://www.paddle.com/help/start/intro-to-paddle/what-am-i-not-allowed-to-sell-on-paddle).

**Stripe is the candidate, and Paddle is out** while the balance is prepaid.

**The company will be registered in Singapore** (owner, 2026-12-27; not registered yet). Stripe lists Singapore for both
wallets, with yuan. What follows from it:

- **Before the first real payment:** the company exists, Stripe has approved the account and both wallets, and Stripe has
  confirmed in writing that it accepts a prepaid balance for cloud compute, with any limit on it. Building and testing
  in Stripe's test mode can start sooner.
- **Teams and WeChat Pay:** Stripe offers it for sales to consumers only. Ask whether a team may use it; until then a
  team is offered cards and Alipay.
- **Stored value.** The [Payment Services Act 2019](https://upload.wikimedia.org/wikisource/en/c/cb/Payment_Services_Act_2019.pdf),
  as passed, counts prepaid value as e-money only when it "is accepted by a person other than its issuer". A balance that
  buys only Orbit's own services does not appear to be e-money. So it must never pay another seller, move to another
  account or be cashed out other than as a refund. **A Singapore lawyer confirms this** against the Act as it stands.
- **Goods and services tax.** Registration is required when taxable turnover is
  [more than S$1 million](https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/gst-registration-deregistration/do-i-need-to-register-for-gst)
  a year, and sales to customers abroad that are zero-rated count towards it. Tax owed in customers' own countries,
  China included, is a separate question for a tax adviser. Stripe leaves that work to Orbit.

**Alipay and WeChat Pay payments have no card-style disputes**, by Stripe's pages, so §6.3's dispute rules concern cards.
Stripe takes refunds for 90 days on Alipay and 180 on WeChat Pay, so the 14 days fit. An older top-up may have to be paid
back another way when an account is closed.

**Not chosen:** adding extra usage to the next subscription bill. It is less work, but it relies on a payment method that
renews, which Alipay and WeChat Pay on Stripe do not.

## 8. Text to change before limits are switched on

- "New cloud runs wait for you": running ones stop too, after a warning.
- "Off by default until you set a monthly spend cap": it is also on once money is added.
- "Billed per minute": usage is counted to the millisecond, which never costs more. "Per second" would be closer.
- Whether hosted services use the same core-hours (Q3).
- The prices: show a visitor's likely currency where there is a price list, with a way to change it.
- "Per month": a paid plan's month starts on the day it was bought.

## 9. Order of work

Each step is useful alone and has a check that settles it.

1. **Close the free-seats gap.** On the hosted server only an administrator sets seats and caps until step 5. Belongs in
   the team accounts work. *Check: an owner's request is refused.*
2. **The switch and the plan.** `ORBIT_BILLING_ENABLED`, off by default, and an administrator can put an account on Pro.
   *Check: with it off, nothing changes for anyone.*
3. **Counting and limits** (§3, §5), for sandboxes, then services. First only record who would have been held, for one
   billing period; then enforce. *Check: starting many at once on the last cent holds all but what 10 minutes covers.*
4. **Charges and the Billing page** (§4, §6.6), with the price list (§3.1), amounts granted by an administrator and no
   real money. *Check: the charges of a period add up to the usage page to the last unit, through a missed day, a late
   correction, a seat change and a period's end, in dollars and in yuan.*
5. **Payments:** real payments wait for the list in §7; the work can start in Stripe's test mode. Top-ups by card,
   Alipay and WeChat Pay, then plans. *Check, in test mode and in both currencies: a repeated webhook, two refunds at
   once, a dispute, a plan renewed from a balance that is short, and an erased account.*

## 10. What the reviews changed

| Finding | Fable | Carbon | Now |
| --- | --- | --- | --- |
| The last day of a month was never charged | ✓ | ✓ | charge by day of use, §4 |
| A refund could return money already spent today | ✓ | ✓ | charge to the moment first, §4, §6.3 |
| Disputes were missing | ✓ | ✓ | §6.3 |
| The allowance moved with seats inside a month | ✓ | ✓ | stored terms, §3 |
| Late-dated run ends overcharged | ✓ | ✓ | charges can be negative, §4 |
| With conversion at checkout, the amount cannot be matched | ✓ | ✓ | Orbit sets the local price, so it can, §3.1, §6.2 |
| Hosted services had no way to stop | ✓ | ✓ | §5 |
| Limits before plans would hold every personal account at 10 hours | ✓ | ✓ | §9 |
| Balance and a required cap are one control too many | ✓ | ✓ | optional cap, §6.2 |
| Prepaid may not be needed | ✓ | | the owner chose prepaid, §7 |
| $1 could buy two months' hours | ✓ | | billing periods, §3 |
| Owners set seats without paying | ✓ | | step 1, §9 |
| Many starts at once pass the balance | | ✓ | §5 |
| Erasure tests forbid naming a deleted account | | ✓ | §6.4 |
| A held sandbox is told there is no room | | ✓ | §5 |
| Two refunds at once | | ✓ | §6.3 |

The main code findings were checked against the team branch. The providers' published rules were read (§7); tax and
consumer law were not.

## 11. Decisions and questions

**Decided by the owner, 2026-12-27:**

- Bill in the user's local currency, one currency per account (§3.1).
- A prepaid balance (was Q1).
- US dollars and Chinese yuan first (was Q8).
- People without a card can pay for their plan from the balance (was Q2, §6.7).
- The company is expected to be registered in Singapore (§7).

**Open:**

| # | Question | Recommendation |
| --- | --- | --- |
| Q3 | Do hosted services use the same core-hours? | Yes, once the homepage says so. The smallest one running all month uses about 180: more than Pro's 100, about $3.20 extra |
| Q4 | Is Stripe the payment provider? | Yes, once it accepts the balance in writing (§7) |
| Q5 | Does a paid plan's month start on the day it was bought? | Yes (§3) |
| Q6 | How much may run at once? | Free 2 cores, Pro 32 cores (§5) |
| Q7 | At the limit, stop what is running, or let it finish? | Stop after a warning. Letting it finish could cost up to $10.24 for 32 cores over 8 hours |
