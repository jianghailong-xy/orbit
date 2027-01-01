# Account balance: design

Status: revision 7 (2027-01-01). Steps 1 to 3 of §9 are built; payments are not. The owner's decisions are in §11.
Claude Fable 5.2 and Gemini 4 Carbon reviewed revisions 1 and 5 against the code; §10 says what each finding changed.
They have not seen revision 6, the yuan prices added to it since, or revision 7, in which a balance also pays on Free and
for Orbit's own models ([orbit-models-design.md](orbit-models-design.md)).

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

  Extra usage is off until a monthly spend cap is set. Orbit never meters AI tokens. This is what the homepage says: it
  does not yet say that a balance pays beyond Free's 10 (§9, step 2).
- **Usage is recorded.** `managed_sandbox_run` and `managed_service_run` hold each run's millicores, start and end.
- **The team branch had** `Account.plan`, `seats` and `spendCapCents`, and held a team's new sandbox in the queue
  when its hours were used up (`sandboxAllowanceHold`, `managed-runners/managed-sandbox-capacity.ts`).
- **Gaps on the team branch then** (what has been built since is in §9):
  - Free and Pro had no core-hour limit, and nothing put an account on Pro.
  - The limit was checked when a sandbox started, never while it ran. One 16-core sandbox could go on for 8 hours: 128
    core-hours, $5.12.
  - Hosted services did not count towards the limit.
  - An owner set their own seats and spend cap without paying. Anyone could also create a team, which was on the Team
    plan at once. With no seats set, it got 200 core-hours for every member who took a seat: 20 people made 4,000 free
    core-hours a month.
  - An agent whose sandbox was held was told that the cloud had no room.
- **There is no payment code.**

## 2. Rules

1. An account sees one currency everywhere. Included usage is shown in core-hours, extra usage in money with its hours
   beside it: "$1.20 extra (30 core-hours)", or "¥6.00 extra (30 core-hours)".
2. The balance pays for compute beyond the included core-hours, on Free, Pro and Team, for Orbit's own models once an owner
   turns that on ([orbit-models-design.md](orbit-models-design.md)) and, for people without a card, for the plan (§6.7). It
   never pays for a person's own AI sign-ins or keys, anything sold by someone else, or another account (§7).
3. Money belongs to the account, personal or team, never to a member.
4. Nothing is charged that a person did not turn on, by adding money or by setting a cap.
5. An agent can see the limits and why it is held. It can never top up, raise a cap or ask for a refund.
6. A self-hosted server has no billing.

## 3. Counting usage

**Units.** Amounts are whole millionths of the account's currency in `BIGINT` columns (a 32-bit integer overflows at
$2,147), always stored with the currency's code. A cost is worked out in whole numbers from the period's total extra
millicore-milliseconds and the price per core-hour, and rounded down once, so rounding does not add up. What is actually
paid is in the currency's smallest unit, rounded down: a cent or a fen.

**What counts.** Sandbox runs and hosted service runs, across every deployment. One function answers it for the limit, the
charge and the pages, so the three cannot disagree.

**Billing period.** Every included hour belongs to a period, and a period's terms are stored in one row: plan, seats,
included hours, currency and price. Limits and charges read that row, never the current seats or members.

- **Pro and Team:** one month from the day the plan was bought, for example Jan 14 to Feb 14. A period exists only once
  it is **paid for**. Before payments are built, an administrator starts it and a job renews it each month.
- **Free:** the UTC calendar month. After a paid plan ends, the first Free period runs from that moment to the end of
  the month, so hours used under Pro do not count against Free's 10. It is counted from the runs, with no row, until the
  person first has a balance (§3.2).
- **A team without a paid period has nothing:** no included hours and no extra usage, whatever seats or members it has.

Within a period:

- A price change, fewer seats or a lower plan apply from the next one.
- More seats apply at once, with hours in proportion to what is left. One seat added with 10 of 30 days left adds 66.7
  core-hours, not 200. If the period already had extra usage, some of it is now included and the next charge gives that
  money back. This is intended.

### 3.1 Currency

**Orbit sets the prices of each currency it sells in.** They are fixed amounts in a price list, not a daily conversion,
so the price a person sees is the price they pay. These are the prices on the homepage since 2026-12-27: dollars on
`orbitd.io` and yuan on `orbitd.work`.

| | US dollar | Chinese yuan |
| --- | --- | --- |
| Pro, a month | $15 | ¥99 |
| Pro, the first month | $1 | ¥1 |
| Team, a seat a month | $20 | ¥149 |
| Extra core-hour | $0.04 | ¥0.20 |
| 30 extra core-hours | $1.20 | ¥6.00 |
| Pro with 30 extra core-hours | $16.20 | ¥105.00 |

The two lists are set separately, so they differ in value. At an example ¥7.2 to the dollar, an extra core-hour costs
about 31% less in yuan, Pro 8% less and a Team seat 3% more. Limits, charges and the cap therefore always use the
account's own price: ¥10 buys 50 extra core-hours, not the 35 that converting to dollars would give.

- **Choosing it.** The website's domain decides only which prices a visitor sees. Anyone can open either one, so it does
  not decide what they pay. Yuan is offered when the billing country is China, and the owner confirms it before the
  first payment. It is not guessed from the app's language. Anyone else pays in dollars, so nobody can pick whichever
  list is cheaper.
- **The first two are US dollars and Chinese yuan.** Everyone else is billed in US dollars. The payment provider or the
  person's bank may still convert the payment.
- **Changing it** is done by an administrator on request: the balance is used or refunded, the last period is closed
  (§4) and no dispute is open. What is left below a cent or a fen is dropped with an `ADJUSTMENT`. Entries are only ever
  added up within one currency.
- **Changing a price list.** An administrator does it, and is reminded when the exchange rate has moved more than 10%
  since the list was set. Existing accounts get the new price from their next period, after 30 days' notice. The
  homepage and the charges read the same list; today the homepage has its prices written into `HomePage.tsx`.
- **Exchange-rate risk is Orbit's** between two price changes.
- **Totals across accounts** are never added over currencies. Income in dollars comes from the provider's payouts.
- **Tax** is added at checkout or on the bill in the same currency. A bill in a local currency is not by itself a valid
  local tax invoice, such as a Chinese fapiao; that is a separate question for each country.

### 3.2 Free with a balance

A person on Free uses the 10 core-hours of the UTC calendar month first. Beyond them the balance pays, at the account's
own price for an extra core-hour, the same as on Pro. A bigger balance does not raise the sizes: Free runs 2 cores at
once, whatever the balance.

**A Free period gets a row at the first moment a person on Free has, or has had, a balance above zero.** It is a
`billing_period` like a paid one, with `plan` `FREE` and price 0, so the charge, the limits and the pages read it with
the code they already had:

| Its terms | |
| --- | --- |
| Start | that moment, or the end of the paid plan. **Nothing before it can be charged**, because it lies in no period |
| End | the end of the UTC calendar month |
| Included | what the month still had at that moment: 10 core-hours, less what was used in the month before it |
| Price of an extra core-hour | the price list's, in the account's currency |

- **An account far over its 10 when it is first given an amount starts at a cost of zero**, with nothing included for the
  rest of the month. One that had used 4 still has 6 to use before the balance pays.
- **The next months follow by themselves**, with 10 core-hours each, whatever the balance is by then. A balance that
  reached zero still had its usage charged, and the next amount pays from where it stands.
- **Written by** the grant or adjustment that gives the balance, by the end of a paid plan, and by the hourly job for the
  months after and for accounts that had a balance before this was built. Those start at the job's first run, not
  earlier.
- **A late corrected run end** from before the row changes what the month had left. Each charge counts that again first.
- **It is not a plan.** Starting Pro charges it through that moment and ends it there. Ending Pro opens one, if the
  person ever had a balance. Nothing renews it as a plan, nobody can end it, and a team never has one.
- **A person who never had a balance has no row**, no charges and the limits they had.

## 4. Charging

A charge brings an account's period up to date **through a moment**:

```
charge through T = cost of the period's extra usage through T
                 − everything already charged for that period
```

- **When:** through the end of each UTC day, by a job an hour after midnight; and through this moment, at the end of a
  period and before a refund, a plan change or an account closure. Deleting an account deletes its run rows, so the
  charge comes first.
- **Each day has its own charge.** The job goes through every day not yet done, oldest first, so an outage delays
  charges and loses none.
- **Once only.** `(account, period, through)` is unique, and charges are written under the account's lock. Two charges
  on one day are fine: the second takes only what is new.
- **A charge can be negative.** A run that ended in a crash can have its end recorded late and dated back
  (`podEndedAt` in `sandbox-lifecycle.ts`, `recordLoss` in `service-lifecycle.ts`). The next charge corrects it.
- **Closing.** 72 hours after a period ends, one last charge corrects anything still off, and the period is closed.

Example, a Pro account billed in US dollars, with 100 core-hours included:

| Through the end of | Used that day | Used so far | Extra so far | Cost so far | Charged |
| --- | --- | --- | --- | --- | --- |
| Day 1 | 90 | 90 | 0 | $0.00 | $0.00 |
| Day 2 | 40 | 130 | 30 | $1.20 | $1.20 |
| Day 3 | 20 | 150 | 50 | $2.00 | $0.80 |
| Day 4 | 5, and day 3 is corrected down by 10 | 145 | 45 | $1.80 | −$0.20 |

## 5. Limits

**What is left** at any moment = included hours left, plus the extra hours that can be paid for at the account's price.
Free, Pro and Team are the same in this. On Free only a balance pays, so without one what is left is the 10 core-hours.
It is calculated from the run rows, so it includes usage that has not been charged yet.

**Running together.** Sandboxes and hosted services, running or starting, count by their cores: Free 2, Pro 32. A team
may run 2 sandboxes a seat, as the team branch has it. Sandboxes that are still starting must count: their run row is
written only when they are ready, so today many could start at once on the last cent.

**Starting** needs enough left for everything the account has running or starting, the new one included:

| Asked for | Enough left for | If not |
| --- | --- | --- |
| A Linux sandbox | 10 minutes | held |
| A Windows, Android or macOS sandbox, which loses its files when stopped | 30 minutes | held |
| More time for a running sandbox | 10 minutes at the current rate | refused; it runs on to its old end |
| A hosted service | 1 hour | refused; services have no queue |
| Anything larger than the plan ever allows, such as a 4-core macOS sandbox on Free | | refused, naming the plan's limit |

**Held** means waiting in the existing queue with its reason: included hours used, balance empty, cap reached, member's
cap, too many running, or plan not paid. The agent is told that reason and what the owner can do. A held request:

- is checked before an old sandbox is recycled to make room for it;
- does not count in other accounts' queue positions;
- is looked at again when money is added, a cap or seats go up, something stops, or a period starts;
- is dropped when the session that asked for it ends, so it does not start days later for nobody.

**While running.** The 60-second sweep compares what is left with the current rate:

- **30 minutes left or less:** the owners and the session are told once. A notice that could not be sent is tried again
  every minute while it still holds.
- **Nothing left:** what is running stops, with its own stop reason. Linux sandboxes and hosted services keep their
  files. **Windows, Android and macOS sandboxes lose theirs**, and the warning says so.

A missed minute costs about 2 cents on Pro (32 cores), and 21 cents for a team of 10 seats running 20 sandboxes of 16
cores.

**Hosted services** run for weeks, so their owner is also told when the hours are forecast to run out within 3 days. Only
those stopped by the limit start again by themselves, once there is an hour left for all of them together. One that a
person, an agent or a crash stopped stays stopped.

The homepage still says only that at the limit "new cloud runs wait for you". The text that running sandboxes and
hosted services stop after a warning, and which keep their files, goes back in when limits are enforced (§9, step 2).

## 6. The prepaid balance

### 6.1 Records

| Table | Holds |
| --- | --- |
| `billing_account` | one per account; its currency; its spend cap for each period; the payment provider's customer id; a link to the account that is cleared when the account is erased |
| `billing_entry` | append-only: kind, amount in millionths of the currency, and what caused it |
| `billing_order` | one per checkout: the amount bought, its state, and the tax and total actually paid |

`billing_period` holds the terms of each period (§3), a Free one of a person who has had a balance included (§3.2).

The balance is the sum of an account's entries. No total is stored, so none can drift.

| Entry | Sign | Written when |
| --- | --- | --- |
| `TOP_UP` | + | the provider confirms a payment |
| `GRANT` | + | an administrator gives a free amount |
| `CHARGE` | − (+ for a correction) | §4 |
| `MODEL` | − | once a day, for Orbit models an owner lets the balance pay for (orbit-models-design.md §6.2) |
| `PLAN` | − | a plan, or a seat added to it, is paid from the balance (§6.7) |
| `REFUND` | − | a refund is started |
| `DISPUTE` | − | a cardholder disputes a payment |
| `ADJUSTMENT` | ± | a refund failed, a dispute was won, or an administrator corrects something, with a reason |

**Available** = the balance minus extra usage not charged yet, over **every period not closed**, and minus the use of Orbit
models not charged yet and what their running requests hold. Around a renewal two periods can both have some. Screens and limits use this figure, never the bare sum.

The cap moves here from the team branch's `Account.spendCapCents`, which is whole US cents. It is in the account's
currency, applies to each period, and 0 means no extra usage. A person on Free can have one once they have a billing
currency, from an amount they were given or a plan they had.

### 6.2 Topping up

1. An owner picks 20, 50 or 100 in the account's currency on the web, or **Other** and types an amount. Other takes whole
   yuan or dollars, from ¥10 to ¥10,000 or from $10 to $1,000, and the server checks the limits. When it is opened from a
   notice that money is missing, it is filled in with the missing amount, rounded up. Orbit saves an order
   with that amount and currency.
2. The provider's hosted page charges that amount in that currency, adds tax and takes the payment. Any conversion the
   provider offers on its page is switched off, so the currency cannot change there.
3. The provider's **signed webhook** reports it. Orbit checks the order, the currency, the price before tax and that it
   was paid, then writes one `TOP_UP` for the order's amount. The browser coming back proves nothing.
4. The payment id is unique, so a repeated webhook adds nothing. A payment that matches no order alerts an
   administrator; it is never dropped silently.

**Currency.** The balance is in the account's currency, so paying ¥50 gives ¥50.00, and exchange rates never move it.
The order also records the tax and the total, in the currency's smallest unit. Tax is never balance.

**Free, Pro and Team can add money.** A team needs a plan before its balance pays for compute (§3), while any account with
a balance can let it pay for Orbit's own models ([orbit-models-design.md §6.2](orbit-models-design.md#62-balance)). Someone
on Free without a card can also start a plan with one payment of exactly its price, such as ¥99 (§6.7).

**Adding money is permission to spend it.** The spend cap becomes optional: with none, an account can use what is
available and no more; with one, it stops at the cap first. On the team branch no cap means no extra usage, so that rule
changes with this part.

The Mac, iPhone, iPad and Android apps show the balance. Whether the phone apps may link to the top-up page depends on
the app stores' rules, to be checked before they do.

### 6.3 Refunds and disputes

- **An owner can refund** a top-up of the last 14 days if none of it has been used. It goes back in full, tax included,
  to the payment method it came from, in the same currency. Orbit works out no part amounts.
- **What has been used** is worked out by going through the entries in the order they happened. Each charge uses the
  free amounts there **at that time**, then the oldest top-up. A total is not enough: someone who spent a ¥360 top-up and
  was then given ¥360 free could otherwise take the free amount out as cash.
- **Any other refund** is made by an administrator with the provider, and its webhook writes the entry.
- The `REFUND` entry is written **before** the provider is asked, under the account's lock, so two requests cannot
  refund the same money. An `ADJUSTMENT` puts it back only when the provider clearly says no. After a timeout the same
  request is sent again with the same idempotency key, so it cannot pay twice.
- **A dispute** takes its amount off at once. While one is open, or the balance is below zero, the account keeps its
  included hours but gets no extra usage and no refund.

### 6.4 Leaving

- **Pro ends:** the balance stays, and pays on Free for what is beyond the 10 core-hours (§3.2). It can also be
  refunded.
- **The account is closed:** its sandboxes and services stop, usage is charged to that moment, and unused top-ups
  of the last 14 days are refunded in full. An administrator handles any other paid money left (§6.3). A balance below
  zero is written off.
- **The account is erased:** payment records stay, without the account's id, name or email. The erasure tests require
  that no other row names the erased account, so `billing_account` clears its link, and the entries clear who acted. How
  long the records must be kept, and whether the provider's customer id may stay, needs a lawyer's answer.
- **A team is deleted** (docs/team-design.md §4.1): the same steps.

### 6.5 Who can do what

| | Owner | Admin, member | Viewer | Agent |
| --- | --- | --- | --- | --- |
| See hours left and why something is held | yes | yes | yes | yes |
| See the balance and the entries | yes | no | no | no |
| Top up, set the cap, refund | yes | no | no | no |

A team can have several owners. Warnings go to all of them, and every action records who did it in the team's audit log.

### 6.6 What people see

Settings → Billing, on the web first, as the last page under Resources. The design board is
`docs/mocks/account-billing/01-board.html`.

- **This period:** "62 of 100 core-hours used. Jan 14 to Feb 14."
- **Extra usage:** "$1.20 extra (30 core-hours)", with the cap when there is one.
- **Balance:** the whole balance as the large figure, less usage not charged yet, with **Add money**. Below it, what is
  kept for the renewal and what extra usage may spend: "¥99.00 kept for Pro on Feb 14", "¥75.00 for extra usage, about
  375 core-hours".
- **Plan paid from the balance:** "Pro renews on Feb 14 for ¥99.00. You have ¥90.00: add ¥9.00 to keep it."
- **On Free:** the balance and the history are always there, a zero before any amount, with what the balance pays for:
  "It pays for sandboxes and apps once the month's included core-hours are used, at $0.04 a core-hour." An account
  without a currency yet is shown the one of the domain's price list, as the homepage chooses it; nothing is saved.
  Usage beyond the 10 from before the first balance is shown in hours only, "31.3 beyond that, not charged". It
  has no cost and is never shown as owed.
- **History:** top-ups, daily charges, plan payments and refunds, each with its date and amount.

The Sandboxes page keeps its charts in the reader's time zone, but its allowance figure comes from the billing period,
so it always matches Billing. It warns when 30 minutes or less are left and when nothing is left (§5). The balance is
shown nowhere else outside Billing.

### 6.7 Paying for a plan

- **With a card**, the provider's subscription renews the plan and the balance is not touched.
- **Without a card**, the owner pays from the balance, because Alipay and WeChat Pay cannot renew a subscription on
  Stripe (§7).

**Starting from Free without a card.** One checkout takes exactly the plan's price. Its webhook writes a `TOP_UP` and a
`PLAN` entry and starts the period, in one transaction. The first-month price applies once per account.

**The next renewal is kept aside.** While a plan is paid from the balance, extra usage can spend only what is above the
next renewal's price. Otherwise an agent could use up the money meant for the plan. An owner can turn this off.

**Renewing.** At the end of a period its extra usage is charged (§4), whichever way the plan is paid. Then:

| | What happens |
| --- | --- |
| Paid | The next period starts where the old one ended |
| Card, the provider has not answered yet | Work goes on, for up to 24 hours, within the next period's included hours. Stripe can take an hour or more to report |
| Card refused, or balance too small | Nothing is taken in part. Nothing new starts, and what is running stops 30 minutes later, after a warning |
| Paid within 24 hours after that | The next period still starts where the old one ended, so nothing falls between them |
| Not paid within 24 hours | A personal account goes to Free. A team has no period (§3): its sandboxes and services stay stopped, its Cloud Machines sleep and its files stay readable. A card subscription is cancelled, so it cannot be taken later |

- A renewal from the balance is tried again whenever the balance goes up in those 24 hours, by a top-up or by a
  correction for a run that had already ended.
- **One period, one payment.** `(account, period start)` is unique for both ways of paying. Changing from card to balance
  takes effect only when the provider confirms that the subscription has ended. A card payment for a period that already
  exists is refunded.
- **Warnings:** owners are told 7 days and 1 day before, with the amount missing.
- **Seats added** during a period are paid at once, in the same proportion as their hours: one seat at ¥149 with 10 of
  30 days left costs ¥49.66.

Example in yuan, for Pro at ¥99:

| Event | Entry | Balance | Extra usage may spend |
| --- | --- | --- | --- |
| Starts Pro at the full price | `TOP_UP` +¥99.00, `PLAN` −¥99.00 | ¥0.00 | ¥0.00 |
| Adds money | `TOP_UP` +¥180.00 | ¥180.00 | ¥81.00 |
| Uses 30 extra core-hours | `CHARGE` −¥6.00 | ¥174.00 | ¥75.00 |
| Renews | `PLAN` −¥99.00 | ¥75.00 | ¥0.00 until more than ¥24.00 is added |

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
  confirmed in writing that it accepts a prepaid balance for cloud compute and Orbit's own AI models, with any limit on
  it. Building and testing in Stripe's test mode can start sooner.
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
- Hosted services use the same core-hours. The smallest one running all month uses about 180, more than Pro's 100.
- The prices: say on each domain who pays in which currency, with a link to the other. Someone outside China who reads
  ¥99 on `orbitd.work` would pay $15.
- "Per month": a paid plan's month starts on the day it was bought.

## 9. Order of work

Each step is useful alone and has checks that settle it. It builds on the team accounts work, and step 1 must be there
before teams open on the hosted server.

1. **The switch and the plan.** `ORBIT_BILLING_ENABLED`, off by default. With it on, only an administrator sets a plan,
   seats or a cap, and starts a period.
   *Checks:* with it off, nothing changes for anyone. With it on, an owner's request for seats is refused, and someone
   who creates a team and invites 20 people gets no cloud hours, Cloud Machine or Drive space of the Team plan.
   *Built* in `src/apiserver/src/accounts/billing*.ts`. Counting by the paid period came with step 2, and extra usage
   paid from the balance with step 3.
2. **Counting and limits** (§3, §5), for sandboxes and services. First only record what would have been held or stopped,
   for one billing period. Then change the homepage (§8), then enforce.
   *Built:* counting, the limits on starting, and warning and stopping what already runs (§5), all of which only record
   unless `ORBIT_BILLING_LIMITS=enforce`. The homepage's pricing text does not follow the switch: it keeps its earlier
   wording, so it does not yet say what §5 and §8 describe. Put back the text of commit 318ce32f8a
   (`src/shared/locales/*/home.json`) when limits are enforced on the hosted server. **It must then also say that a
   balance pays beyond Free's 10 core-hours** (§3.2): that commit is older than the decision, and sells
   extra compute on Pro and Team only.
   *Checks,* with a few core-minutes left: starting many at once lets through only what fits; what is running is warned
   once and stops at zero; a service counts; a 4-core request on Free is refused, not held; more time is refused; the
   agent is told the real reason; a run across a period's end is split between the two.
3. **Charges and the Billing page** (§4, §6.1, §6.6), with the price list (§3.1), amounts granted by an administrator and
   no real money.
   *Checks,* in dollars and in yuan: a period's charges add up to the counting function's cost to the last unit, through
   a missed day, two charges on one day, the job run twice at once, a late correction and an added seat; and many starts
   on the last cent.
   *Built,* and since 2027-01-01 for Free too (§3.2), without a change to the database's schema, plus **Admin → Billing** (`/admin/billing`) where an administrator views open accounts' plans and available balances and adds free amounts (`GRANT`) with the account's latest entries. A release from before
   that date works on the new rows: it charges a Free period by the row's own terms and never renews it. While it runs,
   it calls the plan of such an account `FREE` with a period, records its limits as if it might run 32 cores, and answers
   `PLAN_ALREADY_STARTED` to a request for Pro until that period is ended.
4. **Payments** (§6.2, §6.3, §6.7). Real payments wait for the list in §7; the work can start in Stripe's test mode.
   Top-ups by card, Alipay and WeChat Pay first, then plans.
   *Checks,* in test mode: a repeated webhook; two refunds at once; a refund that times out; a refund after a free
   amount; a dispute after a refund; a top-up at the moment of renewal; a renewal reported an hour late; a refused card;
   a team that does not pay; card and balance both paying one period; and an erased account.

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
| Owners set seats without paying | ✓ | | paid periods, §3; step 1, §9 |
| Many starts at once pass the balance | | ✓ | §5 |
| Erasure tests forbid naming a deleted account | | ✓ | §6.4 |
| A held sandbox is told there is no room | | ✓ | §5 |
| Two refunds at once | | ✓ | §6.3 |

**The second review**, of revision 5:

| Finding | Fable | Carbon | Now |
| --- | --- | --- | --- |
| Any new team gets free hours | ✓ | ✓ | no paid period, no hours, §3 |
| The switch must come before the rule that needs it | ✓ | ✓ | §9 |
| A team that does not pay keeps running | ✓ | ✓ | §6.7 |
| Two charges on one day collide | ✓ | ✓ | charged through a moment, §4 |
| A late payment or a slow provider ends the plan | ✓ | ✓ | 24 hours, §6.7 |
| Services restart for two minutes at a time | ✓ | ✓ | an hour left first, §5 |
| Checks missed failures | ✓ | ✓ | §9 |
| Extra usage spends the plan's money | ✓ | | kept aside, §6.7 |
| Card and balance pay the same period | ✓ | | one key, §6.7 |
| Starts that are stopped inside the warning lose files | ✓ | | 30 minutes, §5 |
| The cheaper price list can be picked | ✓ | | by billing country, §3.1 |
| A held request starts days later | ✓ | | dropped with its session, §5 |
| A request too large for the plan waits for ever | | ✓ | refused, §5 |
| A free amount can be refunded as cash | | ✓ | entries in order, §6.3 |
| A refund that times out pays twice | | ✓ | same key again, §6.3 |
| Uncharged usage of the last period is missed | | ✓ | every period not closed, §6.1 |
| Hours under Pro count against Free | | ✓ | §3 |
| Free had to add ¥70 to buy a cheaper plan | | ✓ | one payment of the price, §6.7 |
| Currencies could be added together | | ✓ | §3.1 |

Not taken: a limit on a new account's top-ups against stolen cards, left to the provider's fraud checks at first; and
Carbon's note that WeChat Pay cannot renew at all, because Stripe's page lists it as a private preview.

The main code findings were checked against the team branch. The providers' published rules were read (§7); tax and
consumer law were not.

## 11. Decisions and questions

**Decided by the owner, 2026-12-27:**

- Bill in the user's local currency, one currency per account (§3.1).
- A prepaid balance (was Q1).
- US dollars and Chinese yuan first (was Q8).
- Yuan prices: Pro ¥99 (first month ¥1), Team ¥149 a seat, ¥0.20 an extra core-hour (§3.1).
- People without a card can pay for their plan from the balance (was Q2, §6.7).
- The company is expected to be registered in Singapore (§7).
- Hosted services use the same core-hours, once the homepage says so (was Q3, §3, §8).
- A paid plan's month starts on the day it was bought (was Q5, §3).
- At once, Free may run 2 cores in all and Pro 32 (was Q6, §5).
- At the limit, what is running stops after a warning (was Q7, §5). Letting it finish could cost up to $10.24 for 32
  cores over 8 hours.
- Top-ups of 20, 50 and 100, and other amounts (§6.2).
- Billing is under Resources in Settings, its large figure is the whole balance, and outside it only the warning on
  Sandboxes appears (§6.6).

**Decided by the owner, 2026-12-30:** the balance may also pay for Orbit's own models, and Free can add money for them.
A person's own sign-ins and keys stay unmetered (§2). The 2026-12-30 limit of Free balances to models only is superseded
by the 2027-01-01 decision below.

**Decided by the owner, 2027-01-01:**

- A balance also pays on Free, for sandboxes and hosted services beyond the 10 core-hours of the month, at the account's
  own price for an extra core-hour (§3.2). Before, only Pro and Team had extra usage, and a balance left after Pro ended
  stayed unused.
- Free keeps its sizes: 2 cores at once in all, whatever the balance (§5).
- Nothing used before the account first had a balance is charged. What the month still included then stays usable (§3.2).
- Billing always shows a person on Free their balance, zero included, what it pays for and the history (§6.6).
- The homepage changes when limits are enforced, not before (§9, step 2).

**Open:**

- Q4, the payment provider. Stripe, once it accepts the balance in writing (§7).
- The smallest and largest amount for Other: ¥10 to ¥10,000 and $10 to $1,000 are proposals (§6.2).
