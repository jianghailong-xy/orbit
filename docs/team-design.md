# Teams in Orbit: design

Status: draft, revision 2 (2026-12-21), for the owner's review. Nothing here is built. Revision 2 checks the draft
against the code as it stands, folds in what the pricing page has promised for the Team plan since (§2.1, §6.1,
§8.1), and adds the surfaces revision 1 left out (§5.1, §7.1, §8.2). The open questions in §10 need the owner's
answers before any board or migration.

## 1. Where Orbit stands today

Orbit is a multi-user server made of single-person accounts. Every row that matters carries an `ownerId` that points
at one `User`. Isolation rests on that column: 142 of the 242 models carry it (60 with a foreign key to `user`),
596 handler parameters take `@CurrentUser()` and read its `userId` as "the owner", and
`auth/tenant-isolation-census.spec.ts` fails any route that a second account can reach.

The schema already keeps the two meanings of "user" apart. Rows that belong to a person, not to their work, are
keyed by `userId`: refresh tokens, identities, device tokens, avatars, pool people, session guests. Teams keep that
split and build on it: `ownerId` becomes the account, `userId` stays the person.

Some cross-person pieces already exist. Each one is narrow and was built for its own case:

| Piece | What it shares | Roles |
| --- | --- | --- |
| `User.role` ADMIN | the instance: users, sign-in, email, dispatch pause | ADMIN / MEMBER, server-wide |
| `ProviderPool` (shared) + `ProviderPoolPerson` | OpenAI org keys and ChatGPT logins behind the pool gateway | ADMIN / MEMBER per pool |
| `SessionGuest` (0560) | one session: a guest reads it and sends turns, with a daily cap | none: invited or not |
| `ShareLink` | a read-only view of a session | none |
| `ProjectMember` | agents (workspaces) on a project's team, not people | `ProjectRole` |
| Impersonation (`auth/impersonation.ts`) | an administrator reads Orbit as another account | read-only, time-limited |

Impersonation matters as a precedent: `JwtAuthGuard` already sets `req.user.userId` to an account other than the
person holding the token, and keeps the person in the credential. §3.1 does the same thing for a team member.

None of these lets two people own the same project, see the same task board, or decide on the same cards. That is
what "team" has to add.

## 2. What a team has to make possible

1. Several people work in one shared space: the same projects, tasks, sessions, wiki, Files, schedules and agents.
2. The work runs on shared resources (runners, providers, secrets) that one person set up and others use, without
   the others seeing a secret.
3. Every decision that today goes to "the owner" (confirmation cards, owner-only decisions, `ask_owner`,
   `request_owner_action`, verdicts, landings) goes to a person who can make it, and the record says who made it.
4. Every write records which person did it, and every cost records whose work it was.
5. Nobody's personal space changes. A person who never joins a team sees no difference.

### 2.1 What the pricing page already promises

The home page has listed a Team plan as "Coming soon" since 2026-12-19 (`src/web/src/pages/HomePage.tsx`). It is
the public statement of scope, so the design has to deliver each line:

| Pricing line | What it requires |
| --- | --- |
| $20 per seat per month | a team is billed as one account, by seats (§8.1) |
| Shared projects, runners, approvals | §3, §5, §6.1 |
| AI models: shared pools, $0 markup | team pools; Orbit still never meters tokens (§6.2) |
| Your machines: unlimited, shared fleet | team runners (§6.1) |
| Cloud Machine: 4 cores, 8 GiB, 512 GiB disk per seat | one managed runner per seat, not one per team (§6.1) |
| Sandboxes: 200 core-hours per seat, pooled, then $0.04 per core-hour | one monthly allowance for the account (§8.1) |
| Orbit Drive: 1 TiB per seat, shared pool | one Drive quota for the account (§8.1) |
| Past the limit: pauses, or team cap | a spend cap on the account, set by an OWNER (§8.1) |

Two of revision 1's questions are answered by this: teams are for the hosted server with many teams (Q1), and a team
pays as one account (Q5).

## 3. The core decision: a team is a kind of owner

The `ownerId` column stays the tenancy key. Its meaning changes from "the user" to "the account", and an account is
either a person's own or a team's.

```
Account (id, kind PERSONAL | TEAM, name, slug, createdAt)
  PERSONAL: id == the user's id, one per user, created with the user
  TEAM:     a new id; owned by no single user

AccountMember (accountId, userId, role OWNER | ADMIN | MEMBER | VIEWER, addedAt, addedById, removedAt)
  a PERSONAL account has exactly one member: its user, as OWNER
```

Why this shape, rather than a `teamId` next to every `ownerId`:

- **The isolation stays where it is.** The ~4,000 `ownerId` filters keep working unchanged. Only the place that
  turns a request into an `ownerId` changes, and it changes in one guard.
- **No data migration of owned rows.** A personal account's id equals its user's id, so every existing `ownerId`
  value is already a valid account id. The migration adds the `account` table, fills it with one PERSONAL row per
  user, and moves each `ownerId` foreign key from `user(id)` to `account(id)`. No owned row is rewritten.
- **The census keeps meaning something.** "A second account cannot reach this route" stays the test. Teams add cases
  to it (a member reaches, a non-member does not, a VIEWER cannot write). They do not replace it.
- **It is the model people already know** from GitHub organizations, Vercel teams and Linear workspaces: you act in
  one account at a time and switch between them.

Rejected: per-object sharing (an ACL on each project or session) as the main model. It multiplies the number of
places that decide access, so the census can no longer prove isolation. The existing session guest and share link
stay as the light way to bring one outsider into one thing.

### 3.1 Acting in an account

How a person sees which account they are in (switcher, cues, cards): board `docs/mocks/team-accounts/`.

Each request carries the account it acts in: a header (`X-Orbit-Account`) from the clients, defaulting to the
personal account. `JwtAuthGuard` checks membership once and sets two values the rest of the code reads:

- `ownerId`: the account. Every existing filter uses this, and the code stops reading `user.userId` as the owner.
- `actorId`: the person. Every write and every decision records it.

Both live on `AuthUser`, which all 596 `@CurrentUser()` sites already receive. Replacing each `user.userId` read
with `user.ownerId` or `user.actorId` is the mechanical bulk of the work. Removing `userId` from the type at the end
makes the compiler find any site that was missed, and a census like the PAT route census can require every route
to name which one it reads.

The membership check runs on every request, so it reads a cached set per person that is dropped when a membership
changes, the way `DisabledAccounts` works today. Removing a member takes effect on their next request and closes
their open streams (§8.2).

A runner, a session and an agent already belong to one owner, so the runner side needs no header: an agent working
for a team task acts in the team account because its session's `ownerId` is the team.

Personal access tokens (PATs) and device logins are issued for one account. A token made in a team account is that
team's, records its creating member as the actor, and stops working when that member leaves.

## 4. Roles

Four roles, kept as few as the decisions need:

| Role | Can |
| --- | --- |
| VIEWER | read everything in the team; comment; nothing else |
| MEMBER | create and start tasks, projects and sessions; talk to agents; decide on cards about their own work |
| ADMIN | everything a MEMBER can, plus runners, providers, pools, agents, secrets, schedules with LAND access, members up to ADMIN |
| OWNER | everything an ADMIN can, plus billing, deleting the team, and making or removing an OWNER. A team keeps at least one OWNER |

A role is a team-wide ceiling. Within it, a person's say over one piece of work comes from §5, not from extra roles.
Per-project roles are left out on purpose until a real team asks for them (§10, Q4).

`User.role` ADMIN stays what it is: the operator of the server. It does not make anyone a member of any team.

## 5. Who "the owner" is for a piece of work

This is the part that is specific to Orbit. Today every card, ask, verdict and notification has one obvious
addressee. In a team account each piece of work names its people:

- **Requester**: the member who created the task or project, or asked the agent that created it. Stored as
  `requestedById` on task, project, session and schedule.
- **Responsible**: who answers for it now. Defaults to the requester and can be handed to another member. A
  project's responsible person is its decider: they confirm criteria, accept evidence and request done.

Where each kind of decision goes:

| Decision | Goes to | Who else may decide |
| --- | --- | --- |
| Confirmation card for a task, batch or project | the responsible person of the work it lands in, or the requester of the session that filed it | any ADMIN |
| Card that widens access (agent, provider, runner, workspace write, secret, a member) | ADMINs | OWNER |
| `ask_owner`, `request_owner_action` | the responsible person | any MEMBER may answer; a secret only an ADMIN may type |
| Evidence verdict, criterion confirmation, project done | the project's responsible person | ADMINs |
| Landing to a protected branch | the responsible person, inside the team's landing rules | ADMINs |
| Notifications (`notify`, push, email) | the responsible person only, never the whole team | each member's own settings |

Every decision stores `decidedById`. When the responsible person leaves the team, their open work moves to its
requester, or to the OWNERs when the requester left too, and an open item says so.

The Agent Contract changes in one place: "the owner" becomes "the person this work answers to". Agents never pick
an addressee themselves. Orbit resolves it, so the tool surface stays the same.

### 5.1 Several people in one session

A personal session has one human voice. A team session can have several, so:

- Every user turn records the member who sent it, and the transcript shows their name when the session has had more
  than one sender. A turn already tells a person's turn from a session's, and names an outside sender (the
  `externalSender*` columns, written for Feishu). A member's turn gains the same thing as a `sentById`.
- A tool permission prompt goes to the member whose turn is running. An ADMIN may answer it too. Another MEMBER sees
  it and cannot answer it: otherwise one member could approve a command under another member's name.
- An agent's reply goes to the session, not to a person. Only the member whose turn it answers is notified.
- A turn sent while another member's turn is running queues behind it, as a second turn from one owner does today.

## 6. Shared resources

### 6.1 Runners

A runner runs agents as an operating-system account on a real machine, with that account's files and logins.
Letting member A's agent run on member B's laptop gives A's agent B's home directory. So:

- A runner belongs to exactly one account, as today. A **team runner** is registered into the team by an ADMIN and
  should be a machine or OS account set aside for it. The multi-user Linux host setup (`orbit host setup`) already
  gives each account its own runner unit, and a team is one more account there.
- A member's personal runner is never used for team work unless its person explicitly adds it to the team. Adding it
  says, in the card, that team agents will run with that machine account's files.
- Managed runners are made for the account that asks, so a team's managed runner is the team's.
- **Cloud Machines come one per seat** (§2.1). Proposed: each is a team runner, owned by the team account and
  assigned to one member. That member's sessions start there by default, an ADMIN can reassign it, and when the
  member leaves the machine and its disk stay with the team. The other choice is to upgrade each member's personal
  Cloud Machine. That keeps the member's own files on it, so team agents could not run there without the card
  above, and the team loses the work on it when the member leaves (§10, Q7).
- A team runner is shared capacity, so the queue takes turns between requesters when it is full. One member's batch
  of forty tasks must not hold every slot until it ends.

### 6.2 Providers, pools and engine logins

- API-key providers can belong to a team. ADMINs add them, and members use them through the existing key-redacting
  path. Nobody reads the key back.
- Subscription logins (Claude, ChatGPT, Kimi) are a person's. The vendors' terms usually forbid sharing them, so
  Orbit never moves one into a team. A team that wants subscription seats uses the vendor's team plan as a provider,
  or a shared pool where each member signs in their own account. `ProviderPoolPerson` already works that way for
  ChatGPT logins.
- A member who signs their own subscription into a team runner has put a personal login on a shared machine. Each
  engine login on a team runner therefore records who signed it in and is used only for sessions that member
  requested, unless they mark it as the team's (a vendor team-plan seat, for example). The runner already keeps
  several accounts per engine in slots and dispatch already chooses among them, so this is one more rule for that
  choice. Without it, "shared fleet" would quietly mean "shared subscriptions" (§10, Q8).
- The existing shared pool becomes a team pool: its people are the team's members, and pool ADMIN follows team
  ADMIN. Existing shared pools keep their own people lists until the owner migrates them (§9, phase 4).

### 6.3 Secrets, wiki, Files, memory

- `AccountSecret` is already per owner, so team secrets follow from §3. ADMINs type them, members' agents use them,
  and nobody reads them back.
- The wiki and Orbit Files of a team account are the team's. A member's personal wiki and drive stay private.
- An agent's engine memory (the per-runner memory directory) lives on the runner, so a team runner's memory is the
  team's. Orbit should say so on the runner's page.

## 7. Visibility inside a team

Everything in a team account is visible to every member. A private corner inside a team (a private session or task)
would mean per-object access again, which §3 rejected. Private work belongs in the person's own account, and
`session_move` already moves a session between owners. Moving work between a personal and a team account is an
explicit move, behind a card, and records who moved it.

### 7.1 Finding your own work in a team

Showing everything to everyone must not mean everyone's sidebar holds everyone's sessions. In a team account each
list (sessions, tasks, cards, open items) opens on "Mine": what the member requested or is responsible for.
"Team" is one tap away. Badges and counts follow "Mine". This is a filter on `requestedById` and the responsible
person, not an access rule.

## 8. Attribution, cost and audit

- Every write to a team-owned row records `actorId`. Many tables already have `updatedById` or `createdById`, and
  the rest gain one. A person's view in a team (their tasks, their cards, their cost) filters on it.
- Cost rows record the account and the actor. Budgets and caps can be set per account and per member, like the
  pool caps today.
- A team audit log lists membership, role, runner, provider, secret, landing-rule changes and every widening card,
  each with its actor.

### 8.1 Plans, seats and pooled allowances

Orbit has no plan or entitlement model today. Drive quota is two columns on `user`, the sandbox caps are
per-account constants (2 running, 1000 kept), and the Cloud Machine's size comes from the deployment. Teams should
not add a second scheme beside that. The plan goes on the account, for personal accounts as well:

```
Account.plan   FREE | PRO | TEAM      a PERSONAL account is FREE or PRO; a TEAM account is TEAM
Account.seats  Int                    TEAM only: the seats paid for
```

- **A seat** is a member with the role MEMBER, ADMIN or OWNER. Proposed: a VIEWER takes no seat, so a manager or a
  client can follow the work for free, and session guests stay free as today (§10, Q9). An invitation that would
  exceed the seats is refused until an OWNER adds one.
- **Allowances are computed, not stored**: sandbox core-hours = 200 × seats, Drive = 1 TiB × seats, Cloud Machines =
  seats, running sandboxes = 2 × seats. Each is one number for the account. Nothing is tracked per member, so a
  heavy member can use a light member's share. That is what "pooled" means on the pricing page.
- **Usage is still recorded per member** (`actorId` on each sandbox run, Drive write and LLM usage row), so an OWNER
  can see who used what, and can set an optional cap per member, like `ProviderPoolPerson` caps today.
- **Past the limit** is the same rule as a personal account: new cloud runs wait, files stay readable. The spend
  cap that turns overage on is the account's, and only an OWNER sets it.
- **A self-hosted server has no billing.** Its administrator sets a team's seats and quotas, as they set a
  person's Drive quota today.

`user.driveQuotaBytes` and `driveQuotaUnlimited` move to `account` in phase 2. Their meaning does not change.

### 8.2 What follows the person, not the account

A member is one person in several accounts. These surfaces are per person and have to span accounts:

- **Notifications and badges.** Device tokens are the person's. A push names the account it came from, the app
  badge adds up the person's accounts, and the switcher shows a count beside each.
- **Realtime.** The control stream is opened per owner (`realtime/open-list-hints.ts`). A client opens the stream
  of the account it is showing, and the server checks membership at subscribe and closes the stream when the
  membership ends.
- **Settings.** Appearance, notification choices and sign-in belong to the person. Default model, landing rules,
  providers and secrets belong to the account. `settings_get` and `settings_propose` need the same split, and an
  account setting can be proposed by a MEMBER but confirmed only by an ADMIN.
- **GitHub.** The GitHub App installation belongs to the account. A member's own GitHub connection stays theirs and
  is used only to attribute their landings.
- **Feishu.** A Feishu app belongs to one account, and its events already carry `openId`, the person who acted. In
  a team account `openId` has to map to a member before the action is taken, and an `openId` that maps to nobody
  is refused. Today every `openId` acts as the app's owner.

## 9. Delivery, in order

Each phase is useful and safe without the next.

1. **Actor everywhere.** Add `actorId` to the request, record it on writes, and add a route census for
   `req.ownerId` against `req.actorId`. Nothing visible changes. This finds every site that conflates the two.
2. **Account table.** Migration: `account` with one PERSONAL row per user (id = user id), `account_member`, and
   each `ownerId` foreign key moved to `account(id)`. The guard resolves the header. Clients show no switcher yet.
   The tenant-isolation census gains member cases.
3. **Team accounts, read and work.** Create a team, invite by email (through the existing email outbox), switch
   accounts in every client, roles enforced, requester and responsible stored, decision routing from §5. Boards
   first, iOS as the reference.
4. **Shared resources.** Team runners, providers, secrets and pools. Shared pools migrate into teams.
5. **Plans, seats, pooled allowances, per-member caps and the audit log** (§8.1). The Team plan can be sold when
   this phase is done, not before: phases 3 and 4 can run as the early access the pricing page offers.

`Account.plan` itself belongs to phase 2, because a paid personal plan needs the same column and should not wait
for teams.

Phases 1 and 2 are the risky ones (FK retargeting across 60 owner relations, and 596 call sites) and carry no
product change, so they can land and soak behind the current single-account behaviour.

## 10. Questions for the owner

1. ~~Who are teams for first?~~ Answered by the pricing page (§2.1): a hosted server with many teams. A self-hosted
   server gets the same model without billing.
2. **Is everything in a team visible to all members** (§7), or must a member keep some work private inside the team?
3. **Who may approve a confirmation card** for someone else's work: any ADMIN (as proposed), or only the
   responsible person?
4. **Are per-project roles needed now**, for example a contractor who sees one project only? Proposed: no. Such a
   person is a session guest or gets their own team.
5. ~~Billing.~~ Answered by the pricing page (§2.1): one account, per seat, with pooled allowances (§8.1).
6. **Personal runners in team work:** allowed with the explicit card in §6.1, or team runners only?
7. **Cloud Machines per seat:** team-owned machines assigned to members (proposed, §6.1), or each member's personal
   Cloud Machine made larger?
8. **A member's own subscription on a team runner:** used only for that member's sessions unless they share it
   (proposed, §6.2), or is any login on a team runner the team's?
9. **Does a VIEWER take a seat?** Proposed: no (§8.1).
